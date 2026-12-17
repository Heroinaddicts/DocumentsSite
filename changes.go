package main

import (
	"bytes"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

type change struct {
	Revision string `json:"revision"`
	Action   string `json:"action"`
	Node     Node   `json:"node"`
}

var errStale = errors.New("磁盘内容已变化，请先保留编辑内容并刷新页面。")

// Stage in the destination directory, never truncate an existing document in place.
func replaceFile(path string, data []byte) error {
	f, err := os.CreateTemp(filepath.Dir(path), ".documents-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(data)
	if err == nil {
		err = f.Sync()
	}
	if closeErr := f.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), path)
}

func (lib *library) publish(path string, check bool) error {
	script, err := lib.script()
	if err != nil {
		return err
	}
	manifest, err := lib.manifest()
	if err != nil {
		return err
	}
	index, err := pretty(manifest)
	if err != nil {
		return err
	}
	// Inspect both outputs before modifying either. Write the smaller manifest
	// first when both need updating, so it is cheap to keep a rollback copy.
	var pending []publishedFile
	for _, file := range []publishedFile{{path: manifestPath(path), data: index}, {path: path, data: script}} {
		info, err := os.Lstat(file.path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if err == nil {
			if !info.Mode().IsRegular() {
				return fmt.Errorf("静态索引必须为普通文件 %s", file.path)
			}
			file.existed = true
			file.previous, err = os.ReadFile(file.path)
			if err != nil {
				return err
			}
			if bytes.Equal(bytes.ReplaceAll(file.previous, []byte("\r\n"), []byte("\n")), file.data) {
				continue
			}
		}
		if check {
			return fmt.Errorf("静态索引 %s 与 Documents 不一致，请运行 go run . -build", file.path)
		}
		pending = append(pending, file)
	}
	switch len(pending) {
	case 0:
		return nil
	case 1:
		return replaceFile(pending[0].path, pending[0].data)
	default:
		return publishPair(pending[0], pending[1])
	}
}

func (e entry) jsonPath() string {
	if e.API != nil {
		return e.path
	}
	return filepath.Join(e.path, metadata)
}

func (lib *library) project(id string) string {
	for lib.entries[id].ParentID != nil {
		id = *lib.entries[id].ParentID
	}
	return id
}

func parentOf(n Node) string {
	if n.ParentID == nil {
		return ""
	}
	return *n.ParentID
}

func (lib *library) destination(c change, old entry) (entry, error) {
	n := c.Node
	if err := n.validate(); err != nil {
		return entry{}, err
	}
	parent := parentOf(n)
	dir := lib.dir
	if n.ParentID == nil {
		if n.API != nil {
			return entry{}, errors.New("接口必须归属项目或子集。")
		}
	} else {
		dest, ok := lib.entries[parent]
		if !ok || dest.API != nil {
			return entry{}, errors.New("无效的上级目录。")
		}
		dir = dest.path
	}
	if c.Action == "update" {
		if (n.API == nil) != (old.API == nil) || (n.ParentID == nil) != (old.ParentID == nil) {
			return entry{}, errors.New("不能改变节点类型。")
		}
		if n.ParentID != nil {
			if lib.project(old.ID) != lib.project(parent) {
				return entry{}, errors.New("不能跨项目移动。")
			}
			for id := parent; id != ""; id = parentOf(lib.entries[id].Node) {
				if id == n.ID {
					return entry{}, errors.New("不能移到自身或下级目录。")
				}
			}
		}
	}
	order := 1
	for _, other := range lib.entries {
		if other.ID == n.ID || parentOf(other.Node) != parent {
			continue
		}
		if strings.EqualFold(n.Name, other.Name) {
			return entry{}, errors.New("目录下已有同名子集或接口。")
		}
		if other.Order >= order {
			order = other.Order + 1
		}
	}
	if c.Action == "update" && parentOf(old.Node) == parent {
		order = old.Order
	}
	name := n.filename()
	if !filepath.IsLocal(name) || filepath.Base(name) != name {
		return entry{}, errors.New("无效的文件名。")
	}
	path := filepath.Join(dir, name)
	if old.path != path {
		stat, err := os.Lstat(path)
		if err == nil {
			// A change of letter case can refer to the same file on Windows.
			previous, oldErr := os.Lstat(old.path)
			if oldErr != nil || !strings.EqualFold(path, old.path) || !os.SameFile(previous, stat) {
				return entry{}, fmt.Errorf("目标文件已存在 %s", path)
			}
		} else if !errors.Is(err, os.ErrNotExist) {
			return entry{}, err
		}
	}
	n.Order = order
	return entry{Node: n, path: path}, nil
}

// Each request touches one JSON document and, for a move, one path. Undo these
// operations in reverse order if rebuilding the static copy fails.
type undo func() error

func (lib *library) apply(c change) (undo, error) {
	old, found := lib.entries[c.Node.ID]
	if c.Action == "create" && found {
		return nil, errors.New("节点标识已存在。")
	}
	if c.Action != "create" && !found {
		return nil, errors.New("找不到要修改的条目。")
	}
	if c.Action != "create" && c.Action != "update" && c.Action != "remove" {
		return nil, errors.New("未知的编辑操作。")
	}
	var original []byte
	var err error
	if found {
		original, err = os.ReadFile(old.jsonPath())
		if err != nil {
			return nil, err
		}
	}
	if c.Action == "remove" {
		if old.API == nil {
			files, err := os.ReadDir(old.path)
			if err != nil {
				return nil, err
			}
			if len(files) != 1 || files[0].Name() != metadata {
				return nil, errors.New("仅能删除空目录。")
			}
		}
		if err = os.Remove(old.jsonPath()); err != nil {
			return nil, err
		}
		if old.API == nil {
			if err = os.Remove(old.path); err != nil {
				return nil, errors.Join(err, replaceFile(old.jsonPath(), original))
			}
		}
		return func() error {
			if old.API == nil {
				if err := os.Mkdir(old.path, 0755); err != nil {
					return err
				}
			}
			return replaceFile(old.jsonPath(), original)
		}, nil
	}
	next, err := lib.destination(c, old)
	if err != nil {
		return nil, err
	}
	raw, err := pretty(document{Content: next.Content, Order: next.Order})
	if err != nil {
		return nil, err
	}
	undoPath := func() error { return nil }
	if !found && next.API == nil {
		if err = os.Mkdir(next.path, 0755); err != nil {
			return nil, err
		}
		undoPath = func() error { return os.Remove(next.path) }
	}
	if found && next.path != old.path {
		if err = os.Rename(old.path, next.path); err != nil {
			return nil, err
		}
		undoPath = func() error { return os.Rename(next.path, old.path) }
	}
	if err = replaceFile(next.jsonPath(), raw); err != nil {
		return nil, errors.Join(err, undoPath())
	}
	return func() error {
		var err error
		if found {
			err = replaceFile(next.jsonPath(), original)
		} else {
			err = os.Remove(next.jsonPath())
		}
		return errors.Join(err, undoPath())
	}, nil
}

func saveChange(dir, index string, c change) (Snapshot, error) {
	before, err := loadLibrary(dir)
	if err != nil {
		return Snapshot{}, err
	}
	if c.Revision != before.Revision {
		return Snapshot{}, errStale
	}
	rollback, err := before.apply(c)
	if err != nil {
		return Snapshot{}, err
	}
	after, err := loadLibrary(dir)
	if err == nil {
		err = after.publish(index, false)
	}
	if err != nil {
		if undoErr := rollback(); undoErr != nil {
			return Snapshot{}, fmt.Errorf("静态索引生成失败 %v，恢复文件失败 %w", err, undoErr)
		}
		return Snapshot{}, fmt.Errorf("保存未完成，原文档已恢复。%w", err)
	}
	return after.Snapshot, nil
}
