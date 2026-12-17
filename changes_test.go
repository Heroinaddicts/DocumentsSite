package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

type fixture struct {
	t *testing.T
	editor
	revision string
}

func fresh(t *testing.T) *fixture {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "Documents")
	if err := os.Mkdir(dir, 0755); err != nil {
		t.Fatal(err)
	}
	lib, err := loadLibrary(dir)
	if err != nil {
		t.Fatal(err)
	}
	return &fixture{t: t, editor: editor{dir: dir, index: filepath.Join(root, "catalog.js")}, revision: lib.Revision}
}

func item(id, parent, name string) Node {
	n := Node{Content: Content{ID: id, Name: name}}
	if parent != "" {
		n.ParentID = &parent
	}
	return n
}

func sampleVersion() Version {
	line, value, nullable := 12, "0", false
	return Version{
		Kind: "function", Symbol: "count", Header: "Count.h", Source: "lib/Count.h",
		Signatures: []Signature{{
			Line: &line, Condition: "DEBUG", Declaration: "int count(int limit = 0);",
			Parameters: []Parameter{{
				Name: "limit", Type: "int", Direction: "in", Required: false,
				DefaultValue: &value, Nullable: &nullable, Unit: "items", Description: "上限",
				Constraints: []Constraint{{Operator: "gte", Value: "0", Description: "下限"}},
			}},
			Returns: []ReturnValue{{Type: "int", Description: "数量"}},
		}, {
			Declaration: "void count();", Parameters: []Parameter{}, Returns: []ReturnValue{{Type: "void"}},
		}},
		Members:   []Member{{Name: "limit", Type: "int", Value: "0", Description: "上限"}},
		Errors:    []ErrorCase{{When: "越界", Effect: "返回零"}},
		Threading: "主线程", Lifetime: "调用期间", Usage: "统计", Example: "count();",
	}
}

func page(id, parent, name string) Node {
	n := item(id, parent, name)
	n.API = Languages{"C++": sampleVersion()}
	return n
}

func (f *fixture) save(action string, n Node) {
	f.t.Helper()
	result, err := saveChange(f.dir, f.index, change{f.revision, action, n})
	if err != nil {
		f.t.Fatal(err)
	}
	f.revision = result.Revision
	loaded, err := loadLibrary(f.dir)
	if err != nil {
		f.t.Fatal(err)
	}
	if err = loaded.publish(f.index, true); err != nil {
		f.t.Fatal(err)
	}
	if result.Revision != loaded.Revision {
		f.t.Fatal("重新加载后的版本不一致")
	}
}

func (f *fixture) reject(action string, n Node) {
	f.t.Helper()
	if _, err := saveChange(f.dir, f.index, change{f.revision, action, n}); err == nil {
		f.t.Fatalf("意外允许 %s %s", action, n.Name)
	}
	lib, err := loadLibrary(f.dir)
	if err != nil || lib.Revision != f.revision {
		f.t.Fatalf("拒绝写入后内容发生变更 %v", err)
	}
}

func read(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestDocumentLifecycle(t *testing.T) {
	f := fresh(t)
	p := item("p", "", "Project")
	a, b := item("a", "p", "A"), item("b", "p", "子目录")
	api := page("id", "a", "Vector::operator*")
	other := page("other", "a", "Count")
	for _, n := range []Node{p, a, b, api, other} {
		f.save("create", n)
	}
	old := filepath.Join(f.dir, "Project", "A", "Vector~3A~3Aoperator~2A.json")
	sibling := filepath.Join(f.dir, "Project", "A", "Count.json")
	before := read(t, sibling)
	if !bytes.Contains(read(t, old), []byte("统计")) {
		t.Fatal("缺少中文说明")
	}
	api.Description = "updated"
	api.API["Go"] = Version{
		Kind: "function", Signatures: []Signature{{
			Declaration: "func count(int) (int, error)",
			Parameters:  []Parameter{{Type: "int", Direction: "unknown", Required: true, Constraints: []Constraint{}}},
			Returns:     []ReturnValue{{Type: "int"}, {Type: "error"}},
		}}, Members: []Member{}, Errors: []ErrorCase{},
	}
	api.API["SQL"] = Version{
		Kind: "query", Example: "select 1",
		Signatures: []Signature{{Parameters: []Parameter{}, Returns: []ReturnValue{}}},
		Members:    []Member{}, Errors: []ErrorCase{},
	}
	f.save("update", api)
	if !bytes.Equal(before, read(t, sibling)) {
		t.Fatal("修改影响了无关接口")
	}
	updated, err := readDocument(old, true)
	if err != nil || !reflect.DeepEqual(updated.Content, api.Content) {
		t.Fatalf("修改未写入 %v", err)
	}
	api.Name = "改名"
	api.ParentID = &b.ID
	f.save("update", api)
	if _, err = os.Stat(old); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("旧文件仍然存在")
	}
	b.Name = "B"
	b.ParentID = &a.ID
	f.save("update", b)
	moved := filepath.Join(f.dir, "Project", "A", "B", "改名.json")
	d, err := readDocument(moved, true)
	if err != nil || !reflect.DeepEqual(d.Content, api.Content) {
		t.Fatalf("移动后子文档丢失 %v", err)
	}
	p.Name = "project"
	f.save("update", p)
	for _, n := range []Node{api, other, b, a, p} {
		f.save("remove", n)
	}
	files, err := os.ReadDir(f.dir)
	if err != nil || len(files) != 0 {
		t.Fatalf("目录未清空 %v", err)
	}
}

func TestVersionFields(t *testing.T) {
	raw, err := json.Marshal(sampleVersion())
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err = json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	first := func(parent map[string]any, name string) map[string]any {
		return parent[name].([]any)[0].(map[string]any)
	}
	sig := first(fields, "signatures")
	param := first(sig, "parameters")
	limit := first(param, "constraints")
	result := first(sig, "returns")
	reject := func(field string) {
		t.Helper()
		data, err := json.Marshal(fields)
		if err != nil {
			t.Fatal(err)
		}
		var v Version
		if err := decode(data, &v); err == nil {
			t.Fatalf("接受了无效字段 %s %s", field, data)
		}
	}
	for _, object := range []map[string]any{fields, sig, param, limit, result, first(fields, "members"), first(fields, "errors")} {
		object["unknown"] = ""
		reject("unknown")
		delete(object, "unknown")
		keys := make([]string, 0, len(object))
		for key := range object {
			keys = append(keys, key)
		}
		for _, key := range keys {
			value := object[key]
			delete(object, key)
			reject(key)
			if key != "nullable" && key != "line" && key != "defaultValue" {
				object[key] = nil
				reject(key)
			}
			object[key] = value
		}
	}
	for _, c := range []struct {
		object map[string]any
		key    string
		value  any
	}{
		{fields, "kind", "other"}, {fields, "signatures", []any{}}, {fields, "members", "text"},
		{sig, "line", 0}, {sig, "line", -1}, {sig, "line", 1.25}, {sig, "line", 1 << 53},
		{sig, "line", "12"}, {sig, "parameters", []any{nil}}, {result, "type", "  "},
		{param, "type", ""}, {param, "direction", "output"}, {param, "required", 0},
		{param, "nullable", "false"}, {param, "defaultValue", 0},
		{limit, "operator", "min"}, {limit, "value", true},
	} {
		old := c.object[c.key]
		c.object[c.key] = c.value
		reject(c.key)
		c.object[c.key] = old
	}
}

func TestInvalidChangesAndStaleEdits(t *testing.T) {
	f := fresh(t)
	p := item("p", "", "P")
	a, b := item("a", "p", "A"), item("b", "a", "B")
	api := page("c", "b", "C")
	for _, n := range []Node{p, item("q", "", "Q"), a, b, api} {
		f.save("create", n)
	}
	f.reject("remove", a)
	f.reject("create", page("new", "b", "c"))
	f.reject("create", page("new", "c", "D"))
	f.reject("create", page("new", "", "D"))
	f.reject("update", item("a", "b", "A"))
	f.reject("update", item("b", "q", "B"))
	f.reject("update", item("c", "b", "C"))
	f.reject("create", item("new", "b", ".."))
	f.reject("create", item("new", "b", "../bad"))
	f.reject("create", item("new", "b", "C.json"))
	invalid := page("new", "b", "Bad")
	invalid.API["C++"].Signatures[0].Parameters[0].Type = ""
	f.reject("create", invalid)
	old := f.revision
	api.Description = "other edit"
	f.save("update", api)
	if _, err := saveChange(f.dir, f.index, change{old, "remove", api}); !errors.Is(err, errStale) {
		t.Fatalf("过期请求 %v", err)
	}
	for _, name := range []string{"CON", "_meta", "A~3AB", "A:B", "LPT1", "Last."} {
		f.save("create", page(name, "b", name))
	}
}

func TestIndexFailureRestoresDisk(t *testing.T) {
	f := fresh(t)
	dir := item("root", "", "Root")
	api := page("id", "root", "Foo")
	f.save("create", dir)
	f.save("create", api)
	before := read(t, filepath.Join(f.dir, "Root", "Foo.json"))
	f.index = f.dir // Cannot publish a regular file over a directory.
	f.reject("create", page("x", "root", "Bar"))
	f.reject("update", page("id", "root", "Bar"))
	f.reject("update", item("root", "", "Rename"))
	f.reject("remove", api)
	if !bytes.Equal(before, read(t, filepath.Join(f.dir, "Root", "Foo.json"))) {
		t.Fatal("原文件未恢复")
	}
}

func TestBadJSONPreservesSnapshot(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "P"))
	f.save("create", page("id", "p", "Api"))
	file := filepath.Join(f.dir, "P", "Api.json")
	original := read(t, f.index)
	if err := os.WriteFile(file, []byte(`{"name":"broken"}`), 0644); err != nil {
		t.Fatal(err)
	}
	if _, err := loadLibrary(f.dir); err == nil || !strings.Contains(err.Error(), "Api.json") {
		t.Fatalf("缺少文件诊断 %v", err)
	}
	if !bytes.Equal(original, read(t, f.index)) {
		t.Fatal("损坏文档覆盖了静态索引")
	}
}

func TestHTTPChanges(t *testing.T) {
	f := fresh(t)
	handler := f.handler(8765)
	const base = "http://127.0.0.1:8765"
	call := func(origin string, payload []byte, want int) []byte {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, base+"/api/change", bytes.NewReader(payload))
		r.Header.Set("Origin", origin)
		r.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("HTTP %d, want %d: %s", w.Code, want, w.Body)
		}
		return w.Body.Bytes()
	}
	payload, err := json.Marshal(change{f.revision, "create", item("id", "", "Project")})
	if err != nil {
		t.Fatal(err)
	}
	call("https://example.org", payload, 403)
	call(base, []byte("@"), 400)
	call(base, []byte(`{"node":{"api":null}}`), 400)
	call(base, []byte(`{"node":{"api":{"Go":{"kind":"function","signatures":[]}}}}`), 400)
	var snapshot Snapshot
	if err := decode(call(base, payload, 200), &snapshot); err != nil {
		t.Fatal(err)
	}
	call(base, payload, 409)

	api := page("count", "id", "Count")
	api.API["Go"] = sampleVersion()
	sig := &api.API["Go"].Signatures[0]
	empty := ""
	sig.Parameters = append(sig.Parameters, Parameter{
		Type: "string", Direction: "inout", DefaultValue: &empty, Constraints: []Constraint{},
	})
	sig.Returns = append(sig.Returns, ReturnValue{Type: "error"})
	payload, err = json.Marshal(change{snapshot.Revision, "create", api})
	if err != nil {
		t.Fatal(err)
	}
	if err := decode(call(base, payload, 200), &snapshot); err != nil {
		t.Fatal(err)
	}
	api.Order = 1 // First child receives its on-disk order from the server.
	if len(snapshot.Nodes) != 2 || !reflect.DeepEqual(snapshot.Nodes[1], api) {
		t.Fatal("服务端快照丢失接口字段或改变了签名顺序")
	}
	snapshot.Nodes[1].API["Go"].Signatures[0].Parameters[0].Constraints[0].Value = "1"
	if !reflect.DeepEqual(snapshot.Nodes[1].API["C++"], api.API["C++"]) {
		t.Fatal("修改 Go 约束影响 C++ 版本")
	}
}
