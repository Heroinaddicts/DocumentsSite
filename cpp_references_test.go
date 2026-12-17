package main

import (
	"reflect"
	"testing"
)

func cppDoc(id, parent, source, kind, name, declaration string, fields ...string) Node {
	n := cppPage(id, parent, source, kind, name)
	v := n.API["C++"]
	v.Signatures = []Signature{{Declaration: declaration, Parameters: []Parameter{}, Returns: []ReturnValue{}}}
	v.Members = []Member{}
	for _, f := range fields {
		v.Members = append(v.Members, Member{Type: f})
	}
	n.API["C++"] = v
	return n
}

func cppTestRefs(nodes ...Node) map[string]cppReference {
	lib := &library{Snapshot: Snapshot{Nodes: nodes}, entries: map[string]entry{}}
	for _, n := range nodes {
		lib.entries[n.ID] = entry{Node: n}
	}
	return lib.buildCPPReferences()
}

func TestCPPTypeLookup(t *testing.T) {
	method := cppDoc("create", "editor", "Scene.h", "method", "Scene::Create", "")
	v := method.API["C++"]
	for _, typ := range []string{"GameSproutRuntime::PrimitiveType", "const std::vector<SceneSourceEdit>&", "const OnEdit&", "Other::IKnown*", "PrimitiveType", "Missing::IKnown", "Unrelated", "Shared", "OtherProject", "void", "int"} {
		v.Signatures[0].Parameters = append(v.Signatures[0].Parameters, Parameter{Type: typ})
	}
	v.Signatures = append(v.Signatures, Signature{Returns: []ReturnValue{{Type: "IIDEDocker *"}}})
	v.Example, v.Usage = "IUnused", "IUnused"
	method.API["C++"] = v
	method.Description = "IUnused"
	got := cppTestRefs(
		item("p", "", "P"), item("q", "", "Q"), item("editor", "p", "Editor"), item("runtime", "p", "Runtime"), item("rhi", "p", "RHI"),
		method,
		cppDoc("runtime-type", "runtime", "R.h", "enum", "GameSproutRuntime::PrimitiveType", ""),
		cppDoc("rhi-type", "rhi", "G.h", "enum", "GRHI::PrimitiveType", ""),
		cppDoc("scene", "editor", "Scene.h", "type", "Scene", "class Scene"),
		cppDoc("local", "editor", "Scene.h", "type", "SceneSourceEdit", ""),
		cppDoc("callback", "editor", "Scene.h", "callback", "Scene::OnEdit", ""),
		cppDoc("other", "editor", "Scene.h", "callback", "OnEdit", ""),
		cppDoc("docker", "editor", "Scene.h", "type", "IIDEDocker", ""),
		cppDoc("unused", "editor", "Scene.h", "type", "IUnused", ""),
		cppDoc("not-a-type", "editor", "Scene.h", "constant", "Unrelated", ""),
		cppDoc("builtin", "editor", "Scene.h", "type", "int", ""),
		cppDoc("foreign", "q", "Scene.h", "alias", "OtherProject", ""),
		cppDoc("known", "runtime", "API.h", "alias", "Other::IKnown", ""),
		cppDoc("shared", "editor", "Scene.h", "alias", "A::Shared", ""),
		cppDoc("elsewhere", "runtime", "API.h", "alias", "B::Shared", ""),
		cppDoc("lexical", "runtime", "R.h", "type", "GameSproutRuntime::Struct", "", "PrimitiveType", "Struct*"),
		cppDoc("global", "editor", "Scene.h", "type", "Value", ""),
		cppDoc("nested", "editor", "Scene.h", "type", "Scene::Value", ""),
		cppDoc("collision", "editor", "Scene.h", "type", "Scene::Conflicting", "", "Value", "::Value"),
	)
	want := map[string]cppReference{
		"create": {Types: map[string]string{
			"GameSproutRuntime::PrimitiveType": "runtime-type", "SceneSourceEdit": "local", "OnEdit": "callback",
			"Other::IKnown": "known", "Shared": "shared", "IIDEDocker": "docker",
		}, Bases: []string{}},
		"lexical": {Types: map[string]string{"PrimitiveType": "runtime-type"}, Bases: []string{}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("错误的类型关联 %+v", got)
	}
}

func TestCPPBasesAndAliases(t *testing.T) {
	makeDoc := func(id, kind, name, decl string, fields ...string) Node {
		return cppDoc(id, "p", "Api.h", kind, name, decl, fields...)
	}
	got := cppTestRefs(item("p", "", "P"),
		makeDoc("base", "type", "ns::Base", "template<typename Arg,int N> class Base"),
		makeDoc("mixin", "type", "ns::Mixin", ""),
		makeDoc("hidden", "type", "Hidden", ""),
		makeDoc("row", "type", "ns::Row", ""),
		makeDoc("size", "type", "Size", ""),
		makeDoc("bound", "type", "Param", ""),
		makeDoc("derived", "type", "ns::Derived", "template<class Param> class Derived final : virtual public Base<Row, Size>, private Hidden, public virtual Mixin, protected Hidden { Hidden internal; };",
			"std::array<Param, Size>", "decltype(Hidden)", "std::function<void(ns::Row* Hidden)>"),
		makeDoc("implicit", "type", "Child", "struct Child : ns::Derived, protected Hidden"),
		makeDoc("private", "type", "Other", "class Other : Hidden"),
		makeDoc("ordinary", "method", "ns::Derived::Run", "void Run(Hidden);"),
		makeDoc("alias", "alias", "ns::Rows", "using Rows = std::vector<Row>;"),
		makeDoc("fp", "alias", "ns::Make", "typedef Row * (*Make)(const Rows& Hidden);"),
		makeDoc("not-alias", "alias", "Bad", "using SomethingElse = Hidden;"),
		makeDoc("empty", "type", "Blank", "struct Blank { Hidden internal; };"),
	)
	want := map[string]cppReference{
		"derived":  {Types: map[string]string{"Base": "base", "Row": "row", "Mixin": "mixin", "ns::Row": "row"}, Bases: []string{"base", "mixin"}},
		"implicit": {Types: map[string]string{"ns::Derived": "derived"}, Bases: []string{"derived"}},
		"alias":    {Types: map[string]string{"Row": "row"}, Bases: []string{}},
		"fp":       {Types: map[string]string{"Row": "row", "Rows": "alias"}, Bases: []string{}},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("继承或别名解析错误 %+v", got)
	}
}

func TestCPPReferencesAfterEdit(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Project"))
	n := cppDoc("a", "p", "A.h", "type", "IPrimitiveAuthoring", "class IPrimitiveAuthoring : public GameSproutEditor::IGameSproutModule")
	f.save("create", n)
	base := cppDoc("b", "p", "B.h", "type", "GameSproutEditor::IGameSproutModule", "class IGameSproutModule")
	for _, action := range []string{"create", "remove"} {
		s, err := saveChange(f.dir, f.index, change{f.revision, action, base})
		if err != nil {
			t.Fatal(err)
		}
		f.revision = s.Revision
		want := map[string]cppReference{}
		if action == "create" {
			want["a"] = cppReference{Types: map[string]string{"GameSproutEditor::IGameSproutModule": "b"}, Bases: []string{"b"}}
		}
		if !reflect.DeepEqual(s.CPPReferences, want) || !reflect.DeepEqual(getManifest(t, f).CPPReferences, want) {
			t.Fatalf("编辑后引用未同步 %s %+v", action, s.CPPReferences)
		}
	}
}
