package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func getManifest(t *testing.T, f *fixture) apiManifest {
	t.Helper()
	var result apiManifest
	if err := decode(read(t, filepath.Join(filepath.Dir(f.index), "index.json")), &result); err != nil {
		t.Fatal(err)
	}
	if result.SchemaVersion != 1 || result.Schema != "schema/api.schema.json" || result.Revision != f.revision || result.Entries == nil {
		t.Fatalf("清单版本、结构或引用无效 %+v", result)
	}
	return result
}

func TestManifestPathsAndMoves(t *testing.T) {
	f := fresh(t)
	p := item("p", "", "Project")
	group := item("g", "p", "子集 #1")
	pageA := page("a", "g", "Clock::Rate%")
	pageA.API["Go"] = sampleVersion()
	pageB := page("b", "p", "Count")
	for _, node := range []Node{p, group, pageA, pageB} {
		f.save("create", node)
	}
	m := getManifest(t, f)
	if len(m.Entries) != 2 || m.Entries[0].ID != "a" || m.Entries[1].ID != "b" {
		t.Fatalf("仅应收录两个接口并使用目录顺序 %+v", m.Entries)
	}
	row := m.Entries[0]
	if !reflect.DeepEqual(row.Path, []string{p.Name, group.Name, pageA.Name}) || row.Name != pageA.Name ||
		row.File != "Documents/Project/子集 #1/Clock~3A~3ARate%.json" {
		t.Fatalf("显示路径与文件路径不符 %+v", row)
	}
	u, err := url.Parse(row.URL)
	if err != nil || u.Path != row.File || u.Fragment != "" || !strings.Contains(row.URL, "%23") || !strings.Contains(row.URL, "%25") {
		t.Fatalf("URL 编码不正确 %q", row.URL)
	}
	for _, language := range []string{"C++", "Go"} {
		if row.Languages[language] != (languageSummary{Kind: "function", Symbol: "count"}) {
			t.Fatal(row.Languages)
		}
	}
	group.Name = "Renamed"
	f.save("update", group)
	renamed := getManifest(t, f).Entries[0]
	if renamed.ID != row.ID || renamed.Path[1] != group.Name || !strings.Contains(renamed.File, "/Renamed/") {
		t.Fatal(renamed)
	}
	for _, node := range []Node{pageA, pageB} {
		f.save("remove", node)
	}
	if len(getManifest(t, f).Entries) != 0 {
		t.Fatal("删除接口后清单仍有条目")
	}
}

func TestManifestCheckIsReadOnly(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Root"))
	f.save("create", page("a", "p", "Entry"))
	lib, err := loadLibrary(f.dir)
	if err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{f.index, manifestPath(f.index)} {
		original := read(t, path)
		if err := os.Remove(path); err != nil {
			t.Fatal(err)
		}
		if lib.publish(f.index, true) == nil {
			t.Fatal("接受了缺失的快照")
		}
		if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("检查创建了文件")
		}
		if err := os.WriteFile(path, []byte("outdated"), 0644); err != nil {
			t.Fatal(err)
		}
		if lib.publish(f.index, true) == nil || string(read(t, path)) != "outdated" {
			t.Fatal("检查接受或改写了过期快照")
		}
		if err := lib.publish(f.index, false); err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(original, read(t, path)) {
			t.Fatal("重建未还原快照")
		}
	}
}

func TestManifestPublishFailure(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Root"))
	file := manifestPath(f.index)
	original := read(t, f.index)
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(file, 0755); err != nil {
		t.Fatal(err)
	}
	f.reject("create", page("a", "p", "Entry"))
	if !bytes.Equal(original, read(t, f.index)) {
		t.Fatal("清单失败时脚本被替换")
	}
}

func TestPublishPairRollsBackFirstOutput(t *testing.T) {
	for _, exists := range []bool{true, false} {
		dir := t.TempDir()
		first := publishedFile{path: filepath.Join(dir, "index.json"), existed: exists, previous: []byte("old"), data: []byte("new")}
		if exists {
			if err := os.WriteFile(first.path, first.previous, 0644); err != nil {
				t.Fatal(err)
			}
		}
		second := publishedFile{path: filepath.Join(dir, "absent", "catalog.js"), data: []byte("new script")}
		if err := publishPair(first, second); err == nil {
			t.Fatal("第二个文件写入失败未报错")
		}
		if exists {
			if !bytes.Equal(read(t, first.path), first.previous) {
				t.Fatal("原清单未恢复")
			}
		} else if _, err := os.Stat(first.path); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("生成了部分清单")
		}
		if files, err := filepath.Glob(filepath.Join(dir, ".documents-*")); err != nil || len(files) != 0 {
			t.Fatalf("残留临时文件 %v %v", files, err)
		}
	}
}

func TestManifestHTTP(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Project"))
	n := page("a", "p", "计数 # 50%")
	f.save("create", n)
	row := getManifest(t, f).Entries[0]
	schema := filepath.Join(filepath.Dir(f.dir), schemaFile)
	if err := os.Mkdir(filepath.Dir(schema), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(schema, []byte(`{"type":"object"}`), 0644); err != nil {
		t.Fatal(err)
	}
	h := f.handler(8765)
	const host = "http://127.0.0.1:8765/"
	get := func(path string, want int) []byte {
		t.Helper()
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, host+path, nil))
		if w.Code != want {
			t.Fatalf("%s: HTTP %d, want %d", path, w.Code, want)
		}
		if want == 200 && path != "data/catalog.js" && (!strings.HasPrefix(w.Header().Get("Content-Type"), "application/json") || !json.Valid(w.Body.Bytes())) {
			t.Fatalf("%s 响应无效", path)
		}
		return w.Body.Bytes()
	}
	if !bytes.Equal(get("data/index.json", 200), read(t, manifestPath(f.index))) ||
		!bytes.Equal(get("data/catalog.js", 200), read(t, f.index)) ||
		!bytes.Equal(get(row.URL, 200), read(t, filepath.Join(filepath.Dir(f.dir), row.File))) ||
		!bytes.Equal(get(schemaFile, 200), read(t, schema)) {
		t.Fatal("HTTP 响应与发布产物不一致")
	}
	for _, path := range []string{"Documents/Project/_meta.json", "Documents/Project/", "Documents/Project/absent.json", "Documents/Project/readme.md", "schema/other.json"} {
		get(path, 404)
	}

	n.Name = "Changed"
	body, err := json.Marshal(change{f.revision, "update", n})
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodPost, host+"api/change", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Code != 200 {
		t.Fatal(w.Body.String())
	}
	get(row.URL, 404)
	get("Documents/Project/Changed.json", 200)

	for _, path := range []string{f.index, manifestPath(f.index)} {
		if err := os.WriteFile(path, []byte("stale"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	get("data/index.json", 200)
	get("data/catalog.js", 200)
	if string(read(t, f.index)) != "stale" || string(read(t, manifestPath(f.index))) != "stale" {
		t.Fatal("GET 修改了静态文件")
	}
}
