package main

import (
	"cmp"
	"errors"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
)

// An inventory describes public declarations, not the site-specific IDs or
// folder hierarchy. An independent extractor can produce the same records.
type symbolKey struct {
	Project  string `json:"project"`
	Language string `json:"language"`
	Symbol   string `json:"symbol"`
	Source   string `json:"source"`
	Kind     string `json:"kind"`
}

type declaration struct {
	Condition string `json:"condition"`
	Text      string `json:"declaration"`
}

type inventoryRow struct {
	symbolKey
	Signatures []declaration `json:"signatures"`
}

func (d *declaration) UnmarshalJSON(data []byte) error { return readVersionObject(data, d) }

func (k symbolKey) String() string {
	return fmt.Sprintf("%s %s %s %s (%s)", k.Project, k.Language, k.Kind, k.Symbol, k.Source)
}

// Read only the ancestors' own metadata and the selected subtree. In
// particular, don't even enumerate siblings that other writers are updating.
func readScope(root, scope string) (*library, error) {
	if !filepath.IsLocal(scope) || strings.Contains(scope, ":") {
		return nil, fmt.Errorf("校验范围须为 Documents 下的相对路径或 .，收到 %q", scope)
	}
	if err := ordinaryDirectory(root); err != nil {
		return nil, err
	}
	lib := &library{dir: root, entries: map[string]entry{}}
	dir := root
	var parent *string
	var segments []string
	if scope != "." {
		segments = strings.Split(filepath.ToSlash(scope), "/")
	}
	for _, name := range segments {
		if name == ".." || name == "." || name == "" {
			return nil, fmt.Errorf("校验范围有无效路径段 %q", name)
		}
		dir = filepath.Join(dir, name)
		if err := ordinaryDirectory(dir); err != nil {
			return nil, err
		}
		path := filepath.Join(dir, metadata)
		info, err := os.Lstat(path)
		if err != nil {
			return nil, err
		}
		if !info.Mode().IsRegular() {
			return nil, fmt.Errorf("需要普通文件 %s", path)
		}
		d, err := readDocument(path, false)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", path, err)
		}
		if name != d.filename() {
			return nil, fmt.Errorf("%s 的目录名应为 %q", path, d.filename())
		}
		if old, ok := lib.entries[d.ID]; ok {
			return nil, fmt.Errorf("重复 id %q，位于 %s 和 %s", d.ID, old.path, path)
		}
		node := Node{Content: d.Content, ParentID: parent, Order: d.Order}
		lib.entries[d.ID] = entry{Node: node, path: dir}
		lib.Nodes = []Node{node} // Exclude ancestor directories from scoped counts.
		parent = &node.ID
	}
	if err := lib.walk(dir, parent); err != nil {
		return nil, err
	}
	return lib, nil
}

func checkRow(row inventoryRow) error {
	for _, value := range []string{row.Project, row.Language, row.Symbol, row.Source, row.Kind} {
		if strings.TrimSpace(value) == "" {
			return errors.New("缺少项目、格式、完整符号、源码或类别")
		}
	}
	if row.Signatures == nil {
		return errors.New("signatures 必须是数组")
	}
	if row.Language == "RPC" {
		if len(row.Signatures) != 0 || (row.Kind != "request" && row.Kind != "subscribe") {
			return errors.New("RPC 需要 request 或 subscribe 和空签名表")
		}
		return nil
	}
	if !slices.Contains([]string{"C++", "Go", "SQL"}, row.Language) || len(row.Signatures) == 0 {
		return errors.New("接口格式无效或缺少签名")
	}
	slices.SortFunc(row.Signatures, func(a, b declaration) int {
		return cmp.Or(cmp.Compare(a.Condition, b.Condition), cmp.Compare(a.Text, b.Text))
	})
	for i, sig := range row.Signatures {
		if strings.TrimSpace(sig.Text) == "" {
			return errors.New("声明为空")
		}
		if i > 0 && row.Signatures[i-1] == sig {
			return fmt.Errorf("重复签名 %s %s", sig.Condition, sig.Text)
		}
	}
	return nil
}

func documentRow(project, lang string, v Version) (inventoryRow, error) {
	row := inventoryRow{symbolKey: symbolKey{project, lang, v.Symbol, v.Source, v.Kind}, Signatures: []declaration{}}
	if r := v.RPC; r != nil {
		row.Symbol, row.Kind, row.Source = r.Service+"."+r.Method, r.Kind, r.Source
		for _, a := range r.Access {
			if strings.TrimSpace(a.Example) == "" {
				return row, fmt.Errorf("%s 缺少调用示例", a.Audience)
			}
		}
		for _, fields := range [][]RPCField{r.Request, r.Response, r.Event} {
			for _, field := range fields {
				if strings.TrimSpace(field.Description) == "" {
					return row, fmt.Errorf("RPC 字段 %q 缺少说明", field.Name)
				}
			}
		}
	} else {
		if strings.TrimSpace(v.Usage) == "" || strings.TrimSpace(v.Example) == "" {
			return row, errors.New("缺少调用说明或调用示例")
		}
		for i, sig := range v.Signatures {
			row.Signatures = append(row.Signatures, declaration{sig.Condition, sig.Declaration})
			for j, p := range sig.Parameters {
				if strings.TrimSpace(p.Description) == "" {
					return row, fmt.Errorf("signatures[%d].parameters[%d] 缺少参数说明", i, j)
				}
			}
			for j, ret := range sig.Returns {
				if strings.TrimSpace(ret.Description) == "" {
					return row, fmt.Errorf("signatures[%d].returns[%d] 缺少返回说明", i, j)
				}
			}
		}
		for i, m := range v.Members {
			if strings.TrimSpace(m.Description) == "" {
				return row, fmt.Errorf("members[%d] 缺少成员说明", i)
			}
		}
	}
	return row, checkRow(row)
}

func compareInventory(file string, rows []inventoryRow, paths map[symbolKey]string) error {
	raw, err := os.ReadFile(file)
	if err != nil {
		return err
	}
	var expected []inventoryRow
	if err := decode(raw, &expected); err != nil {
		return fmt.Errorf("%s: %w", file, err)
	}
	if expected == nil {
		return fmt.Errorf("%s 需要 JSON 数组", file)
	}
	actual := make(map[symbolKey][]declaration, len(rows))
	for _, row := range rows {
		actual[row.symbolKey] = row.Signatures
	}
	var problems []error
	seen := map[symbolKey]bool{}
	for i, want := range expected {
		key := want.symbolKey
		if err := checkRow(want); err != nil {
			return fmt.Errorf("%s[%d] %s: %w", file, i, key, err)
		}
		if seen[key] {
			return fmt.Errorf("%s[%d] 预期清单重复 %s", file, i, key)
		}
		seen[key] = true
		if got, ok := actual[key]; !ok {
			problems = append(problems, fmt.Errorf("缺少接口 %s", key))
		} else if !slices.Equal(got, want.Signatures) {
			problems = append(problems, fmt.Errorf("%s %s 签名不符，预期 %q，实际 %q", paths[key], key, want.Signatures, got))
		}
	}
	for _, row := range rows {
		if !seen[row.symbolKey] {
			problems = append(problems, fmt.Errorf("清单外接口 %s %s", paths[row.symbolKey], row.symbolKey))
		}
	}
	return errors.Join(problems...)
}

func audit(root, scope, expected string, inventory bool, out, diagnostics io.Writer) error {
	lib, err := readScope(root, scope)
	if err != nil {
		return err
	}
	rows := []inventoryRow{}
	paths := map[symbolKey]string{}
	bySymbol := map[[3]string]string{}
	counts := map[string]int{}
	pages, signatures, review := 0, 0, 0
	var problems []error
	for _, node := range lib.Nodes {
		if node.API == nil {
			continue
		}
		pages++
		path := lib.entries[node.ID].path
		project := node
		for project.ParentID != nil {
			project = lib.entries[*project.ParentID].Node
		}
		if strings.TrimSpace(node.Description) == "" {
			problems = append(problems, fmt.Errorf("%s 缺少功能说明", path))
		}
		for _, lang := range slices.Sorted(maps.Keys(node.API)) {
			row, err := documentRow(project.Name, lang, node.API[lang])
			if err != nil {
				problems = append(problems, fmt.Errorf("%s %s: %w", path, lang, err))
			}
			key := row.symbolKey
			short := [3]string{key.Project, lang, key.Symbol}
			if old, exists := paths[key]; exists {
				problems = append(problems, fmt.Errorf("重复定义 %s，位于 %s 和 %s", key, old, path))
			} else if old, exists := bySymbol[short]; exists {
				review++
				fmt.Fprintf(diagnostics, "同名待核对 %s，位于 %s 和 %s\n", key, old, path)
			}
			paths[key], bySymbol[short] = path, path
			rows = append(rows, row)
			counts[lang]++
			signatures += len(row.Signatures)
		}
	}
	if expected != "" {
		problems = append(problems, compareInventory(expected, rows, paths))
	}
	if err := errors.Join(problems...); err != nil {
		return err
	}
	if inventory {
		data, err := pretty(rows)
		if err != nil {
			return err
		}
		_, err = out.Write(data)
		return err
	}
	coverage := "未提供独立清单，未核对源码覆盖"
	if expected != "" {
		coverage = "与预期清单一致"
	}
	_, err = fmt.Fprintf(out, "%s · %d 个目录，%d 个接口文件，%d 个格式条目（C++ %d，Go %d，SQL %d，RPC %d），%d 个声明，%d 项同名待核对。%s。\n",
		scope, len(lib.Nodes)-pages, pages, len(rows), counts["C++"], counts["Go"], counts["SQL"], counts["RPC"], signatures, review, coverage)
	return err
}
