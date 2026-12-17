package main

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"testing"
)

func sampleRPC() *RPCVersion {
	timeout, zero := 60000, "0"
	field := RPCField{
		Name: "rows[].id", Type: "unsigned integer", Required: true, DefaultValue: &zero,
		Min: "0", Max: "18446744073709551615", Enum: []string{"small value", "LARGE"},
	}
	return &RPCVersion{
		Kind: "subscribe", Service: "Stats API", Method: "Watch", Source: "Stats.go",
		Access: []RPCAccess{
			{Audience: "SDK", Routing: "gateway", Permission: "可读", Example: "watch(<id>)"},
			{Audience: "Internal", Routing: "both"},
		},
		TimeoutMs: &timeout,
		Request:   []RPCField{field}, Response: []RPCField{{Name: "$", Type: "bool", Enum: []string{}}},
		Event: []RPCField{field}, Errors: []RPCError{{Code: "Not Ready", Description: "尚未就绪"}},
		Usage: "观察", ExampleRequest: " \n{\"id\":18446744073709551615} ", ExampleResponse: "true", ExampleEvent: "[1, 2]",
	}
}

func TestRPCDocumentAndManifest(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Project"))
	n := item("id", "p", "Watch")
	rpc := sampleRPC()
	n.API = Languages{"RPC": {RPC: rpc}}
	handler := f.handler(8765)
	post := func(action string, status int) {
		t.Helper()
		body, err := json.Marshal(change{f.revision, action, n})
		if err != nil {
			t.Fatal(err)
		}
		req := httptest.NewRequest(http.MethodPost, "http://127.0.0.1:8765/api/change", bytes.NewReader(body))
		req.Header.Set("Content-Type", "application/json")
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, req)
		if w.Code != status {
			t.Fatalf("响应 %d %s", w.Code, w.Body.String())
		}
		if status == http.StatusOK {
			var snapshot Snapshot
			if err := decode(w.Body.Bytes(), &snapshot); err != nil || len(snapshot.Nodes) != 2 || !reflect.DeepEqual(snapshot.Nodes[1].Content, n.Content) {
				t.Fatalf("保存响应与提交内容不一致 %v %s", err, w.Body.String())
			}
			f.revision = snapshot.Revision
		}
	}
	post("create", http.StatusOK)
	path := filepath.Join(f.dir, "Project", "Watch.json")
	original := read(t, path)
	if bytes.Contains(original, []byte(`"signatures"`)) || bytes.Contains(original, []byte(`"symbol"`)) ||
		!bytes.Contains(original, []byte("watch(<id>)")) {
		t.Fatal(string(original))
	}
	row := getManifest(t, f).Entries[0]
	if len(row.Languages) != 1 || row.Languages["RPC"] != (languageSummary{Kind: "subscribe", Symbol: "Stats API.Watch"}) {
		t.Fatal(row.Languages)
	}
	rpc.Kind = "request"
	post("update", http.StatusBadRequest)
	if !bytes.Equal(read(t, path), original) {
		t.Fatal("非法请求改变了原文档")
	}
	getManifest(t, f)

	rpc.Event, rpc.ExampleEvent, rpc.Method, rpc.TimeoutMs = []RPCField{}, "", "Read", nil
	for _, lang := range []string{"C++", "Go", "SQL"} {
		n.API[lang] = sampleVersion()
	}
	post("update", http.StatusOK)
	got, err := readDocument(path, true)
	if err != nil || !reflect.DeepEqual(got.Content, n.Content) {
		t.Fatalf("多语言写回不一致 %v %+v", err, got.Content)
	}
	row = getManifest(t, f).Entries[0]
	if len(row.Languages) != 4 || row.Languages["RPC"] != (languageSummary{Kind: "request", Symbol: "Stats API.Read"}) ||
		row.Languages["C++"] != (languageSummary{Kind: "function", Symbol: "count"}) {
		t.Fatal(row.Languages)
	}
	lib, err := loadLibrary(f.dir)
	if err != nil {
		t.Fatal(err)
	}
	if err = lib.publish(f.index, true); err != nil {
		t.Fatal(err)
	}
	f.save("remove", n)
}

func TestRPCStrictFields(t *testing.T) {
	raw, err := json.Marshal(sampleRPC())
	if err != nil {
		t.Fatal(err)
	}
	type object = map[string]any
	var rpc object
	if err := json.Unmarshal(raw, &rpc); err != nil {
		t.Fatal(err)
	}
	check := func(key string, valid bool) {
		t.Helper()
		data, err := json.Marshal(object{"RPC": rpc})
		if err != nil {
			t.Fatal(err)
		}
		if err := decode(data, new(Languages)); (err == nil) != valid {
			t.Fatalf("%s 校验结果异常 %v %s", key, err, data)
		}
	}
	check("基准", true)
	first := func(name string) object { return rpc[name].([]any)[0].(object) }
	for _, obj := range []object{rpc, first("access"), first("request"), first("response"), first("event"), first("errors")} {
		obj["unknown"] = ""
		check("未知字段", false)
		delete(obj, "unknown")
		for _, key := range slices.Collect(maps.Keys(obj)) {
			old := obj[key]
			delete(obj, key)
			check(key+" 缺失", false)
			obj[key] = nil
			check(key+" null", key == "timeoutMs" || key == "defaultValue")
			obj[key] = old
		}
	}
	sdk := first("access")
	internal := rpc["access"].([]any)[1].(object)
	for _, c := range []struct {
		obj    object
		key    string
		values []any
	}{
		{rpc, "kind", []any{"function", "Request", "request"}},
		{rpc, "service", []any{"", " Stats", "\uFEFFStats", 123}},
		{rpc, "method", []any{"", "Read\t"}},
		{rpc, "timeoutMs", []any{0, -1, 60001, 1.5, "1", true}},
		{rpc, "access", []any{[]any{}, []any{sdk, sdk}, []any{nil}}},
		{sdk, "audience", []any{"sdk", "public"}},
		{sdk, "routing", []any{"service", "instance", "both"}},
		{internal, "routing", []any{"gateway", ""}},
		{rpc, "errors", []any{[]any{first("errors"), first("errors")}}},
		{first("errors"), "code", []any{"", "OK", " error", "error "}},
		{first("request"), "name", []any{"", " x", "x "}},
		{first("response"), "type", []any{"", "\tbool"}},
		{first("event"), "required", []any{"true", 0}},
		{first("request"), "defaultValue", []any{0, false}},
		{first("request"), "min", []any{0}},
		{first("request"), "max", []any{1}},
		{first("event"), "enum", []any{[]string{"x", "x"}, []string{""}, []string{" y"}, []any{nil}, []any{1}}},
		{rpc, "exampleRequest", []any{"null", "[]", "1", "true", "\"text\"", "{}{}", "{", " ", object{}}},
		{rpc, "exampleResponse", []any{"{", " ", true}},
		{rpc, "exampleEvent", []any{"[1,]", "null null"}},
	} {
		old := c.obj[c.key]
		for _, v := range c.values {
			c.obj[c.key] = v
			check(c.key, false)
		}
		c.obj[c.key] = old
	}
	for _, table := range []string{"request", "response", "event"} {
		old := rpc[table]
		rpc[table] = []any{first(table), first(table)}
		check(table+" 字段名重复", false)
		rpc[table] = old
	}
	rpc["timeoutMs"], rpc["exampleRequest"], rpc["exampleResponse"], rpc["exampleEvent"] = 1, "{}", "null", "\"event\""
	rpc["access"] = []any{internal}
	for _, route := range []string{"service", "instance", "both"} {
		internal["routing"] = route
		check(route, true)
	}
	rpc["kind"], rpc["event"] = "request", []any{}
	check("request 事件示例", false)
	rpc["exampleEvent"], rpc["event"] = "", rpc["request"]
	check("request 事件字段", false)
	rpc["access"] = []any{sdk}
	rpc["errors"], rpc["request"], rpc["response"], rpc["event"] = []any{}, []any{}, []any{}, []any{}
	rpc["exampleRequest"], rpc["exampleResponse"], rpc["timeoutMs"] = "", "", nil
	check("空消息", true)
}

func TestRPCDisjointFormats(t *testing.T) {
	ordinary, remote := sampleVersion(), Version{RPC: sampleRPC()}
	for _, api := range []Languages{{"RPC": ordinary}, {"C++": remote}, {"Go": remote}, {"SQL": remote}, {"rpc": remote}} {
		content := Content{ID: "i", Name: "Entry", API: api}
		if content.validate() == nil {
			t.Fatal("接受了与语言不符的格式")
		}
		raw, err := json.Marshal(api)
		if err != nil {
			t.Fatal(err)
		}
		if decode(raw, new(Languages)) == nil {
			t.Fatal(string(raw))
		}
	}
	mixed := ordinary
	mixed.RPC = sampleRPC()
	if _, err := json.Marshal(mixed); err == nil {
		t.Fatal("序列化时丢弃了混合字段")
	}
	type plain Version
	ordinary.Example = "std::vector<int> &out"
	for _, encode := range []func(any) ([]byte, error){json.Marshal, pretty} {
		want, err := encode(plain(ordinary))
		if err != nil {
			t.Fatal(err)
		}
		got, err := encode(ordinary)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("普通版本序列化发生变化 %v %s", err, got)
		}
		want, err = encode(remote.RPC)
		if err != nil {
			t.Fatal(err)
		}
		got, err = encode(remote)
		if err != nil || !bytes.Equal(got, want) {
			t.Fatalf("RPC 序列化发生变化 %v %s", err, got)
		}
	}
}
