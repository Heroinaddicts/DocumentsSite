package main

import (
	"bytes"
	"reflect"
	"testing"
)

func goPage(id, parent, header, source, kind, symbol, declaration string, params ...string) Node {
	n := item(id, parent, id)
	sig := Signature{Declaration: declaration, Parameters: []Parameter{}, Returns: []ReturnValue{}}
	for _, typ := range params {
		sig.Parameters = append(sig.Parameters, Parameter{Type: typ, Direction: "in", Constraints: []Constraint{}})
	}
	n.API = Languages{"Go": {
		Kind: kind, Symbol: symbol, Header: header, Source: source, Signatures: []Signature{sig},
		Members: []Member{}, Errors: []ErrorCase{},
	}}
	return n
}

func goTestIndex(nodes ...Node) (map[string][]string, map[string]goReference) {
	lib := &library{Snapshot: Snapshot{Nodes: nodes}, entries: map[string]entry{}}
	for _, n := range nodes {
		lib.entries[n.ID] = entry{Node: n}
	}
	return lib.buildGoReferences()
}

func TestGoMembersAndTypeScope(t *testing.T) {
	f := func(id, kind, symbol, decl string, params ...string) Node {
		return goPage(id, "a", "project/Kit", "Kit.go", kind, "kit."+symbol, decl, params...)
	}
	get := f("get", "method", "Service.Get", "Get() *Rows")
	get.API["Go"].Signatures[0].Returns = []ReturnValue{{Type: "*Rows"}}
	get.Description = "Unused"
	owner := goPage("owner", "b", "project/Kit", "Other.go", "type", "kit.Service", "type Service interface")
	v := owner.API["Go"]
	v.Members = []Member{{Name: "Get", Type: "func(Unused int) *Rows", Description: "Unused"}}
	owner.API["Go"] = v
	call := f("call", "function", "Call", "func Call[T any](input T)",
		"map[Key][]*Row", "func(Unused Row, input ...Reply[T]) (Unused *Rows, err error)",
		"[Unused]Row", "<-chan []Row", "...Option", "any", "int", "error", "T", "missing.Row", "Unknown", "bad *")
	call.API["Go"].Signatures[0].Parameters[0].Name = "Unused"
	call.API["Go"].Signatures[0].Parameters[0].Description = "Unused"
	members, refs := goTestIndex(
		item("p", "", "Project"), item("q", "", "Other"), item("a", "p", "A"), item("b", "p", "B"),
		get, call,
		f("success", "method", "Reply.Success", "func (r *Reply[U]) Success(v U) bool", "U"),
		f("fail", "method", "Reply[T].Fail", "", "T"),
		f("bare", "method", "Box.Read", "Read(T)", "T"),
		f("box", "type", "Box", "type Box[T any]"),
		f("invalid", "method", "Reply", "", "Unknown"),
		f("duplicate-method", "method", "Duplicate.ID", "", "Duplicate"),
		f("alias-method", "method", "Rows.Clear", ""),
		goPage("docs", "b", "project/Kit", "Docs.go", "method", "kit.Service.Docs", ""),
		goPage("foreign", "q", "project/Kit", "Kit.go", "type", "kit.Service", ""),
		goPage("unrelated", "q", "project/Kit", "Kit.go", "type", "kit.Unknown", ""),
		goPage("other-folder", "b", "vendor/Kit", "Kit.go", "type", "kit.Row", ""),
		goPage("wrong-owner", "b", "vendor/Kit", "Kit.go", "method", "kit.Service.Get", ""),
		goPage("missing-header", "a", "", "Kit.go", "method", "kit.Service.Hidden", ""),
		owner,
		f("reply", "type", "Reply[T]", "type Reply[T any] struct"),
		f("key", "type", "Key", "type Key string"),
		f("row", "type", "Row", "type Row struct { hidden Unused }"),
		f("rows", "alias", "Rows", "type Rows = []Row"),
		f("option", "callback", "Option", "type Option func(Unused *Row) error"),
		f("bound", "type", "T", ""), f("renamed", "type", "U", ""),
		f("builtin", "type", "any", ""), f("other-builtin", "type", "int", ""),
		f("unused", "type", "Unused", ""), f("self", "type", "Self", "type Self []Self"),
		f("one", "type", "Duplicate", ""), f("two", "type", "Duplicate", ""),
		f("bad-alias", "alias", "Bad", "type Wrong = Unused"),
	)
	wantMembers := map[string][]string{"owner": {"get", "docs"}, "reply": {"success", "fail"}, "box": {"bare"}}
	wantRefs := map[string]goReference{
		"get":    {Types: map[string]string{"Rows": "rows"}},
		"owner":  {Types: map[string]string{"Rows": "rows"}},
		"call":   {Types: map[string]string{"Key": "key", "Row": "row", "Rows": "rows", "Reply": "reply", "Option": "option"}},
		"rows":   {Types: map[string]string{"Row": "row"}},
		"option": {Types: map[string]string{"Row": "row"}},
	}
	if !reflect.DeepEqual(members, wantMembers) || !reflect.DeepEqual(refs, wantRefs) {
		t.Fatalf("Go 成员或引用不符合包作用域 %v %v", members, refs)
	}
}

func TestGoImportsAndAmbiguity(t *testing.T) {
	fn := func(name, source, prefix, typ string) Node {
		return goPage(name, "p", "app/client", source, "function", "client."+name, prefix+"func "+name+"()", typ)
	}
	_, got := goTestIndex(
		item("p", "", "P"), item("q", "", "Q"),
		goPage("node", "p", "lib/v1", "A.go", "type", "core.Node", ""),
		goPage("node2", "p", "lib/v2", "A.go", "type", "core.Node", ""),
		goPage("local", "p", "app/client", "X.go", "type", "client.Node", ""),
		goPage("base", "p", "lib/base", "X.go", "type", "base.Context", ""),
		goPage("foreign", "q", "lib/v1", "A.go", "type", "core.Node", ""),
		fn("Before", "Call.go", "", "map[string][]*api.Node"),
		fn("Call", "Call.go", "import api \"lib/v1\"\n", "func(api.Node, base.Context) Node"),
		fn("Default", "A.go", "import \"lib/v2\"\n", "core.Node"),
		fn("NoLeak", "Other.go", "", "api.Node"),
		fn("NoFallback", "Other.go", "", "core.Node"),
		fn("Conflict", "Conflict.go", "import api \"lib/v1\"\n", "api.Node"),
		fn("Conflict2", "Conflict.go", "import api \"lib/v2\"\n", "api.Node"),
		fn("Missing", "Missing.go", "import base \"unknown\"\n", "base.Context"),
		fn("Self", "Self.go", "import api \"app/client\"\n", "api.Node"),
		fn("NotType", "NotType.go", "import api \"lib/v1\"\ntype NotType = api.Node\n// ", "api.Node"),
		fn("Comment", "Comment.go", "// import api \"lib/v1\"\n", "api.Node"),
		goPage("forged", "p", "app/client", "Forged.go", "function", "client.Original", "import api \"lib/v1\"\nfunc Unrelated()", "api.Node"),
	)
	want := map[string]goReference{
		"Before":  {Types: map[string]string{"api.Node": "node"}},
		"Call":    {Types: map[string]string{"api.Node": "node", "base.Context": "base", "Node": "local"}},
		"Default": {Types: map[string]string{"core.Node": "node2"}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("错误的 Go 包名或导入别名关系 %v", got)
	}
}

func TestGoRelationsAfterEdit(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Project"))
	method := goPage("load", "p", "project/store", "Method.go", "method", "store.Entry.Load", "Load(Entry)", "Entry")
	owner := goPage("entry", "p", "project/store", "Type.go", "type", "store.Entry", "type Entry struct")
	f.save("create", method)
	for _, action := range []string{"create", "remove"} {
		s, err := saveChange(f.dir, f.index, change{f.revision, action, owner})
		if err != nil {
			t.Fatal(err)
		}
		f.revision = s.Revision
		_, data, ok := bytes.Cut(read(t, f.index), []byte("window.DocumentsSnapshot = "))
		var published Snapshot
		if !ok || decode(bytes.TrimSuffix(data, []byte(";\n")), &published) != nil {
			t.Fatal("静态快照无法解析")
		}
		m := getManifest(t, f)
		members, refs := map[string][]string{}, map[string]goReference{}
		if action == "create" {
			members[owner.ID] = []string{method.ID}
			refs[method.ID] = goReference{Types: map[string]string{"Entry": owner.ID}}
		}
		for _, got := range []Snapshot{s, published, {GoMembers: m.GoMembers, GoReferences: m.GoReferences}} {
			if !reflect.DeepEqual(got.GoMembers, members) || !reflect.DeepEqual(got.GoReferences, refs) {
				t.Fatalf("%s 后 Go 快照或清单关系有误 %v %v", action, got.GoMembers, got.GoReferences)
			}
		}
	}
}
