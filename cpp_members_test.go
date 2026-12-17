package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"reflect"
	"testing"
)

func cppPage(id, parent, source, kind, symbol string) Node {
	n := item(id, parent, id)
	v := sampleVersion() // Two overloads still identify one document.
	v.Kind, v.Symbol, v.Source = kind, symbol, source
	n.API = Languages{"C++": v}
	return n
}

func TestCPPMembersExactScope(t *testing.T) {
	nodes := []Node{
		cppPage("z", "a", "A.h", "method", "ns::T::run"),
		cppPage("nested", "a", "A.h", "type", "ns::T::Inner"),
		cppPage("child", "a", "A.h", "callback", "ns::T::Inner::next"),
		cppPage("parent", "a", "A.h", "type", "ns::T"),
		cppPage("a1", "a", "A.h", "alias", "ns::T::Key"),
		cppPage("flag", "a", "A.h", "constant", "ns::T::Flag"),
		cppPage("mode", "a", "A.h", "enum", "ns::T::Mode"),
		cppPage("other-source", "a", "B.h", "type", "ns::T"),
		cppPage("second", "a", "B.h", "method", "ns::T::run"),
		cppPage("other-folder", "b", "A.h", "type", "ns::T"),
		cppPage("third", "b", "A.h", "method", "ns::T::run"),
		cppPage("missing-folder", "c", "A.h", "method", "ns::T::run"),
		cppPage("case", "a", "a.h", "method", "ns::T::run"),
		cppPage("short", "a", "A.h", "method", "T::run"),
		cppPage("empty-symbol", "a", "A.h", "type", ""),
		cppPage("missing-prefix", "a", "A.h", "method", "::run"),
		cppPage("missing-suffix", "a", "A.h", "method", "ns::T::"),
		cppPage("no-scope", "a", "A.h", "method", "run"),
		cppPage("no-file", "a", "", "type", "T"),
		cppPage("unattached", "a", "", "method", "T::run"),
		cppPage("not-type", "a", "A.h", "enum", "E"),
		cppPage("value", "a", "A.h", "constant", "E::value"),
	}
	goOnly := cppPage("go", "a", "A.h", "method", "ns::T::run")
	goOnly.API = Languages{"Go": goOnly.API["C++"]}
	nodes = append(nodes, goOnly)
	want := map[string][]string{
		"parent": {"z", "nested", "a1", "flag", "mode"},
		"nested": {"child"}, "other-source": {"second"}, "other-folder": {"third"},
	}
	if got := buildCPPMembers(nodes); !reflect.DeepEqual(got, want) {
		t.Fatalf("未按目录、源码及完整符号建立有序关联 %v", got)
	}
	delete(want, "parent")
	for _, id := range []string{"duplicate", "third-owner"} {
		nodes = append(nodes, cppPage(id, "a", "A.h", "type", "ns::T"))
		if got := buildCPPMembers(nodes); !reflect.DeepEqual(got, want) {
			t.Fatalf("歧义类型影响了其他分组或被误关联 %v", got)
		}
	}
}

func TestCPPMembersAfterEdit(t *testing.T) {
	f := fresh(t)
	f.save("create", item("p", "", "Project"))
	owner := cppPage("type", "p", "A.h", "type", "Box")
	member := cppPage("z", "p", "A.h", "method", "Box::run")
	edit := func(action string, node Node, want map[string][]string) {
		t.Helper()
		s, err := saveChange(f.dir, f.index, change{f.revision, action, node})
		if err != nil {
			t.Fatal(err)
		}
		f.revision = s.Revision
		raw, err := json.Marshal(s.Nodes)
		if err != nil || fmt.Sprintf("%x", sha256.Sum256(raw)) != s.Revision {
			t.Fatal("revision 应仅由节点计算")
		}
		var published Snapshot
		script := read(t, f.index)
		_, data, ok := bytes.Cut(script, []byte("window.DocumentsSnapshot = "))
		if !ok || decode(bytes.TrimSuffix(data, []byte(";\n")), &published) != nil {
			t.Fatal("无法解析静态快照")
		}
		manifest := getManifest(t, f)
		if !reflect.DeepEqual(s.CPPMembers, want) || !reflect.DeepEqual(published.CPPMembers, want) || !reflect.DeepEqual(manifest.CPPMembers, want) {
			t.Fatalf("编辑响应 %v、快照 %v、清单 %v，预期 %v", s.CPPMembers, published.CPPMembers, manifest.CPPMembers, want)
		}
	}
	empty := map[string][]string{}
	edit("create", member, empty)
	edit("create", owner, map[string][]string{"type": {"z"}})
	edit("create", cppPage("a", "p", "A.h", "method", "Box::get"), map[string][]string{"type": {"z", "a"}})
	edit("update", cppPage("z", "p", "B.h", "method", "Box::run"), map[string][]string{"type": {"a"}})
	edit("remove", owner, empty)
}
