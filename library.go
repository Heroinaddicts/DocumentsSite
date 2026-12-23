package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"unicode/utf8"
)

const metadata = "_meta.json"

type Languages map[string]Version

func (api *Languages) UnmarshalJSON(data []byte) error {
	var versions map[string]json.RawMessage
	if err := json.Unmarshal(data, &versions); err != nil {
		return err
	}
	if len(versions) == 0 {
		return errors.New("接口至少需要一种格式")
	}
	result := make(Languages, len(versions))
	for lang, raw := range versions {
		var version Version
		var err error
		switch lang {
		case "RPC":
			version.RPC = new(RPCVersion)
			err = version.RPC.UnmarshalJSON(raw)
		case "C++", "Go", "SQL":
			err = version.UnmarshalJSON(raw)
		default:
			return fmt.Errorf("不支持的接口格式 %q", lang)
		}
		if err != nil {
			return fmt.Errorf("api.%s: %w", lang, err)
		}
		result[lang] = version
	}
	*api = result
	return nil
}

type Content struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	API         Languages `json:"api,omitempty"`
}

// Parentage belongs to the directory structure. Only the browser needs parentId.
type Node struct {
	Content
	ParentID *string `json:"parentId"`
	Order    int     `json:"order,omitempty"`
}

type document struct {
	Content
	Order int `json:"order"`
}

type entry struct {
	Node
	path string // directory for a group, JSON path for an API
}

type Snapshot struct {
	Revision      string                  `json:"revision"`
	Nodes         []Node                  `json:"nodes"`
	CPPMembers    map[string][]string     `json:"cppMembers"`
	CPPReferences map[string]cppReference `json:"cppReferences"`
	GoMembers     map[string][]string     `json:"goMembers"`
	GoReferences  map[string]goReference  `json:"goReferences"`
}

type library struct {
	Snapshot
	entries map[string]entry
	dir     string
}

func decode(data []byte, dst any) error {
	if !utf8.Valid(data) {
		return errors.New("文件包含无效的 UTF-8 文本")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(new(any)); err != io.EOF {
		return errors.New("JSON 末尾包含多余内容")
	}
	return nil
}

func (c Content) validate() error {
	if c.ID == "" || strings.TrimSpace(c.ID) != c.ID {
		return errors.New("节点标识无效")
	}
	if c.Name == "" || strings.TrimSpace(c.Name) != c.Name || c.Name == "." || c.Name == ".." ||
		strings.ContainsAny(c.Name, "/\\") || strings.IndexFunc(c.Name, func(r rune) bool { return r < 32 || r == 127 }) >= 0 {
		return errors.New("请填写有效名称，避免路径分隔符、控制字符及单独的点或双点。")
	}
	if c.API != nil && len(c.API) == 0 {
		return errors.New("接口至少需要一种格式")
	}
	for lang, version := range c.API {
		var err error
		switch lang {
		case "RPC":
			if !version.rpcOnly() {
				return errors.New("api.RPC 必须是独立的 RPC 对象")
			}
			err = version.RPC.validate()
		case "C++", "Go", "SQL":
			if version.RPC != nil {
				return fmt.Errorf("api.%s 不能使用 RPC 格式", lang)
			}
			err = version.validate()
		default:
			return fmt.Errorf("不支持的接口格式 %q", lang)
		}
		if err != nil {
			return fmt.Errorf("api.%s: %w", lang, err)
		}
	}
	return nil
}

// Escape individual reserved characters so C++ names such as A::operator* round-trip on Windows.
func (c Content) filename() string {
	var b strings.Builder
	for i, r := range c.Name {
		if strings.ContainsRune(`~<>:*?"|`, r) || r == '.' && (i == 0 || i == len(c.Name)-1) {
			fmt.Fprintf(&b, "~%02X", r)
		} else {
			b.WriteRune(r)
		}
	}
	name := b.String()
	head, _, _ := strings.Cut(strings.ToUpper(name), ".")
	head = strings.TrimSpace(head)
	if head == "CON" || head == "AUX" || head == "NUL" || head == "PRN" || head == "CONIN$" || head == "CONOUT$" ||
		(len(head) > 3 && (head[:3] == "COM" || head[:3] == "LPT") && utf8.RuneCountInString(head[3:]) == 1 && strings.Contains("0123456789¹²³", head[3:])) ||
		strings.EqualFold(name, "_meta") || strings.EqualFold(name, metadata) {
		name = "~00" + name
	}
	if c.API != nil {
		name += ".json"
	}
	return name
}

func readDocument(path string, isAPI bool) (document, error) {
	var d document
	data, err := os.ReadFile(path)
	if err != nil {
		return d, err
	}
	if err = decode(data, &d); err != nil {
		return d, err
	}
	var fields map[string]json.RawMessage
	if err = json.Unmarshal(data, &fields); err != nil {
		return d, err
	}
	for key := range fields {
		switch key {
		case "id", "name", "description", "order", "api":
		default:
			return d, fmt.Errorf("未知字段 %q", key)
		}
	}
	if description := fields["description"]; len(description) == 0 || description[0] != '"' {
		return d, errors.New("缺少 description 文本")
	}
	if _, ok := fields["api"]; ok != isAPI || (d.API != nil) != isAPI || d.Order < 1 || int64(d.Order) > 1<<53-1 {
		return d, errors.New("目录和接口类型或 order 序号无效")
	}
	return d, d.validate()
}

func ordinaryDirectory(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&os.ModeSymlink != 0 {
		return fmt.Errorf("需要普通目录 %s", path)
	}
	return nil
}

func loadLibrary(dir string) (*library, error) {
	if err := ordinaryDirectory(dir); err != nil {
		return nil, err
	}
	lib := &library{dir: dir, entries: map[string]entry{}, Snapshot: Snapshot{Nodes: []Node{}}}
	if err := lib.walk(dir, nil); err != nil {
		return nil, err
	}
	data, err := json.Marshal(lib.Nodes)
	if err != nil {
		return nil, err
	}
	lib.Revision = fmt.Sprintf("%x", sha256.Sum256(data))
	lib.CPPMembers = buildCPPMembers(lib.Nodes)
	lib.CPPReferences = lib.buildCPPReferences()
	lib.GoMembers, lib.GoReferences = lib.buildGoReferences()
	return lib, nil
}

// Members can precede their type in display order. Index unique owners first,
// then append one ID per document, independent of its overload count.
func buildCPPMembers(nodes []Node) map[string][]string {
	type owner struct{ parent, source, symbol string }
	types := map[owner]string{}
	for _, n := range nodes {
		v := n.API["C++"]
		if n.ParentID == nil || v.Kind != "type" || strings.TrimSpace(v.Source) == "" || strings.TrimSpace(v.Symbol) == "" {
			continue
		}
		key := owner{*n.ParentID, v.Source, v.Symbol}
		if _, exists := types[key]; exists {
			types[key] = "" // Ambiguous even if more definitions follow.
		} else {
			types[key] = n.ID
		}
	}
	members := map[string][]string{}
	for _, n := range nodes {
		v := n.API["C++"]
		i := strings.LastIndex(v.Symbol, "::")
		if n.ParentID == nil || i <= 0 || strings.TrimSpace(v.Symbol[i+2:]) == "" {
			continue
		}
		if id := types[owner{*n.ParentID, v.Source, v.Symbol[:i]}]; id != "" {
			members[id] = append(members[id], n.ID)
		}
	}
	return members
}

func (lib *library) walk(dir string, parent *string) error {
	files, err := os.ReadDir(dir)
	if err != nil {
		return err
	}
	var siblings []entry
	names := map[string]bool{}
	for _, file := range files {
		path := filepath.Join(dir, file.Name())
		if file.Type()&os.ModeSymlink != 0 {
			return fmt.Errorf("文档中不能包含链接 %s", path)
		}
		if file.Name() == metadata && parent != nil {
			continue
		}
		isAPI := !file.IsDir()
		if isAPI && !strings.EqualFold(filepath.Ext(path), ".json") {
			continue
		}
		if isAPI && parent == nil {
			return fmt.Errorf("项目根目录下不能直接放置接口 %s", path)
		}
		jsonPath := path
		if !isAPI {
			jsonPath = filepath.Join(path, metadata)
		}
		stat, err := os.Lstat(jsonPath)
		if err != nil {
			return err
		}
		if !stat.Mode().IsRegular() {
			return fmt.Errorf("文档必须为普通文件 %s", jsonPath)
		}
		d, err := readDocument(jsonPath, isAPI)
		if err != nil {
			return fmt.Errorf("%s: %w", jsonPath, err)
		}
		if file.Name() != d.filename() {
			return fmt.Errorf("%s 的名称与内容不一致，预期 %q", path, d.filename())
		}
		key := strings.ToLower(d.Name)
		if names[key] {
			return fmt.Errorf("同级重名 %s", path)
		}
		names[key] = true
		if old, exists := lib.entries[d.ID]; exists {
			return fmt.Errorf("%s 中的 id 重复 %s，原位置 %s", jsonPath, d.ID, old.path)
		}
		item := entry{Node: Node{Content: d.Content, ParentID: parent, Order: d.Order}, path: path}
		lib.entries[d.ID] = item
		siblings = append(siblings, item)
	}
	sort.SliceStable(siblings, func(i, j int) bool { return siblings[i].Order < siblings[j].Order })
	for _, item := range siblings {
		lib.Nodes = append(lib.Nodes, item.Node)
		if item.API == nil {
			if err = lib.walk(item.path, &item.ID); err != nil {
				return err
			}
		}
	}
	return nil
}

func pretty(value any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(value); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func (lib *library) script() ([]byte, error) {
	body, err := pretty(lib.Snapshot)
	if err != nil {
		return nil, err
	}
	code := []byte("// Generated from Documents by go run . -build. Edit the JSON files or use the local editor.\nwindow.DocumentsSnapshot = ")
	code = append(code, bytes.TrimSuffix(body, []byte("\n"))...)
	return append(code, ';', '\n'), nil
}
