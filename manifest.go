package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"slices"
)

const schemaFile = "schema/api.schema.json"

type languageSummary struct {
	Kind   string `json:"kind"`
	Symbol string `json:"symbol"`
}

type manifestEntry struct {
	ID        string                     `json:"id"`
	Name      string                     `json:"name"`
	Path      []string                   `json:"path"`
	File      string                     `json:"file"`
	URL       string                     `json:"url"`
	Languages map[string]languageSummary `json:"languages"`
}

type apiManifest struct {
	SchemaVersion int                     `json:"schemaVersion"`
	Schema        string                  `json:"schema"`
	Revision      string                  `json:"revision"`
	Entries       []manifestEntry         `json:"entries"`
	CPPMembers    map[string][]string     `json:"cppMembers"`
	CPPReferences map[string]cppReference `json:"cppReferences"`
	GoMembers     map[string][]string     `json:"goMembers"`
	GoReferences  map[string]goReference  `json:"goReferences"`
}

func manifestPath(indexPath string) string {
	return filepath.Join(filepath.Dir(indexPath), "index.json")
}

// Keep the human-readable path separate from the on-disk name and escaped URL.
// All paths are relative to the site root, including on a project subpath.
func (lib *library) manifest() (apiManifest, error) {
	m := apiManifest{
		SchemaVersion: 1, Schema: schemaFile, Revision: lib.Revision,
		Entries: []manifestEntry{}, CPPMembers: lib.CPPMembers, CPPReferences: lib.CPPReferences,
		GoMembers: lib.GoMembers, GoReferences: lib.GoReferences,
	}
	for _, n := range lib.Nodes {
		if n.API == nil {
			continue
		}
		rel, err := filepath.Rel(lib.dir, lib.entries[n.ID].path)
		if err != nil || !filepath.IsLocal(rel) {
			return apiManifest{}, fmt.Errorf("无法定位接口文档 %q", n.ID)
		}
		file := documents + "/" + filepath.ToSlash(rel)
		row := manifestEntry{ID: n.ID, Name: n.Name, File: file, URL: (&url.URL{Path: file}).EscapedPath(),
			Languages: make(map[string]languageSummary, len(n.API))}
		for id := n.ID; id != ""; id = parentOf(lib.entries[id].Node) {
			row.Path = append(row.Path, lib.entries[id].Name)
		}
		slices.Reverse(row.Path)
		for lang, version := range n.API {
			summary := languageSummary{Kind: version.Kind, Symbol: version.Symbol}
			if rpc := version.RPC; rpc != nil {
				summary = languageSummary{Kind: rpc.Kind, Symbol: rpc.Service + "." + rpc.Method}
			}
			row.Languages[lang] = summary
		}
		m.Entries = append(m.Entries, row)
	}
	return m, nil
}

type publishedFile struct {
	path     string
	data     []byte
	previous []byte
	existed  bool
}

// The two snapshots are in the same directory. Preserve the first file before
// replacing it so a failed second write can be undone even when the disk is full.
func publishPair(first, second publishedFile) error {
	var backup string
	if first.existed {
		dir, err := os.MkdirTemp(filepath.Dir(first.path), ".documents-publish-")
		if err != nil {
			return err
		}
		defer os.Remove(dir)
		backup = filepath.Join(dir, "previous")
		if err = replaceFile(backup, first.previous); err != nil {
			return err
		}
	}
	if err := replaceFile(first.path, first.data); err != nil {
		if backup != "" {
			return errors.Join(err, os.Remove(backup))
		}
		return err
	}
	if err := replaceFile(second.path, second.data); err != nil {
		var rollback error
		if first.existed {
			rollback = os.Rename(backup, first.path)
		} else {
			rollback = os.Remove(first.path)
		}
		if rollback != nil {
			return errors.Join(err, fmt.Errorf("无法恢复旧快照 %s: %w", first.path, rollback))
		}
		return err
	}
	if backup != "" {
		os.Remove(backup)
	}
	return nil
}

// Only serve files represented by verified API entries. Never build a filesystem
// path from a request. Refresh on a new index read or after an edit.
func (e *editor) readPublic(path string) ([]byte, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if path == "/data/index.json" || path == "/data/catalog.js" || e.files == nil {
		lib, err := loadLibrary(e.dir)
		if err != nil {
			e.files = nil
			return nil, err
		}
		m, err := lib.manifest()
		if err != nil {
			return nil, err
		}
		e.files = make(map[string]document, len(m.Entries))
		for _, row := range m.Entries {
			entry := lib.entries[row.ID]
			e.files["/"+row.File] = document{Content: entry.Content, Order: entry.Order}
		}
		switch path {
		case "/data/index.json":
			return pretty(m)
		case "/data/catalog.js":
			return lib.script()
		}
	}
	doc, ok := e.files[path]
	if !ok {
		return nil, os.ErrNotExist
	}
	return pretty(doc)
}

func (e *editor) readSchema() ([]byte, error) {
	file := filepath.Join(filepath.Dir(e.dir), schemaFile)
	parent, err := os.Lstat(filepath.Dir(file))
	if err != nil || !parent.IsDir() {
		return nil, os.ErrNotExist
	}
	stat, err := os.Lstat(file)
	if err != nil || !stat.Mode().IsRegular() {
		return nil, os.ErrNotExist
	}
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	if !json.Valid(data) {
		return nil, fmt.Errorf("%s 不是有效的 JSON", schemaFile)
	}
	return data, nil
}
