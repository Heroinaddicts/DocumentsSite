package main

import (
	"bytes"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
)

func writeAuditFixture(t *testing.T, path string, value any) {
	t.Helper()
	raw, err := pretty(value)
	if err != nil {
		t.Fatal(err)
	}
	if err = os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err = os.WriteFile(path, raw, 0644); err != nil {
		t.Fatal(err)
	}
}

func auditVersion() Version {
	v := sampleVersion()
	v.Signatures[1].Returns[0].Description = "无返回值。"
	return v
}

func auditTree(t *testing.T) string {
	t.Helper()
	root := filepath.Join(t.TempDir(), "Documents")
	for _, dir := range []string{"P", "P/Editor", "P/Editor/Module"} {
		writeAuditFixture(t, filepath.Join(root, dir, metadata), document{
			Content: Content{ID: dir, Name: filepath.Base(dir)}, Order: 1,
		})
	}
	writeAuditFixture(t, filepath.Join(root, "P/Editor/Module/Count.json"), document{
		Content: Content{ID: "a", Name: "Count", Description: "统计", API: Languages{"C++": auditVersion()}},
		Order:   1,
	})
	return root
}

func TestAuditIsolatedScope(t *testing.T) {
	root := auditTree(t)
	const scope = "P/Editor/Module"
	// A sibling being written, a missing index, and a stale snapshot must not
	// influence the reader or get rewritten by it.
	writeAuditFixture(t, filepath.Join(root, "P/Editor/View", metadata), false)
	index := filepath.Join(filepath.Dir(root), "data", "catalog.js")
	writeAuditFixture(t, index, "untouched")
	before := read(t, index)
	var out bytes.Buffer
	if err := audit(root, scope, "", true, &out, io.Discard); err != nil {
		t.Fatal(err)
	}
	var rows []inventoryRow
	if err := decode(out.Bytes(), &rows); err != nil || len(rows) != 1 || rows[0].Project != "P" ||
		rows[0].Symbol != "count" || len(rows[0].Signatures) != 2 {
		t.Fatalf("%s %v", out.String(), err)
	}
	for _, bad := range []string{".", "P/Editor", "P/Editor/Other", "P/Editor/../Editor", "../Documents", root, ""} {
		if err := audit(root, bad, "", false, io.Discard, io.Discard); err == nil {
			t.Fatalf("未拒绝范围 %q", bad)
		}
	}
	if !bytes.Equal(before, read(t, index)) {
		t.Fatal("静态快照被改写")
	}
	if _, err := os.Stat(manifestPath(index)); !os.IsNotExist(err) {
		t.Fatal("校验不应生成索引")
	}
}

func TestAuditCoverage(t *testing.T) {
	root := auditTree(t)
	want := inventoryRow{
		symbolKey:  symbolKey{"P", "C++", "count", "lib/Count.h", "function"},
		Signatures: []declaration{{"DEBUG", "int count(int limit = 0);"}, {"", "void count();"}},
	}
	path := filepath.Join(filepath.Dir(root), "expected.json")
	check := func(rows []inventoryRow, message string) {
		t.Helper()
		writeAuditFixture(t, path, rows)
		err := audit(root, ".", path, false, io.Discard, io.Discard)
		if (message == "" && err != nil) || (message != "" && (err == nil || !strings.Contains(err.Error(), message))) {
			t.Fatalf("预期 %q，实际 %v", message, err)
		}
	}
	check([]inventoryRow{want}, "")
	slices.Reverse(want.Signatures)
	check([]inventoryRow{want}, "")
	check([]inventoryRow{}, "清单外接口")
	check([]inventoryRow{want, want}, "预期清单重复")
	missing := want
	missing.Symbol = "other"
	check([]inventoryRow{missing, want}, "缺少接口")
	want.Signatures[0].Condition = "FEATURE"
	check([]inventoryRow{want}, "签名不符")
	want.Signatures = want.Signatures[:1]
	check([]inventoryRow{want}, "签名不符")
	check(nil, "需要 JSON 数组")
}

func TestAuditDuplicateDefinitions(t *testing.T) {
	root := auditTree(t)
	path := filepath.Join(root, "P/Editor/Module/Other.json")
	doc := document{Content: Content{ID: "b", Name: "Other", Description: "另一个来源"}, Order: 2}
	probe := func(v Version, problem string) {
		t.Helper()
		doc.API = Languages{"C++": v}
		writeAuditFixture(t, path, doc)
		var diagnostics bytes.Buffer
		err := audit(root, ".", "", false, io.Discard, &diagnostics)
		if problem == "" {
			if err != nil || !strings.Contains(diagnostics.String(), "同名待核对") {
				t.Fatalf("跨来源同名 %v %s", err, diagnostics.String())
			}
		} else if err == nil || !strings.Contains(err.Error(), problem) {
			t.Fatalf("未发现 %s，返回 %v", problem, err)
		}
	}
	v := auditVersion()
	probe(v, "重复定义")
	v.Source = "other/Count.h"
	probe(v, "")
	v.Signatures[0].Parameters[0].Description = ""
	probe(v, "缺少参数说明")
	v.Signatures[0] = v.Signatures[1]
	probe(v, "重复签名")
	doc.ID = "P"
	probe(v, "id 重复")
}

func TestAuditRPC(t *testing.T) {
	root := auditTree(t)
	doc, err := readDocument("docs/examples/RegisterBuild.json", true)
	if err != nil {
		t.Fatal(err)
	}
	writeAuditFixture(t, filepath.Join(root, "P/Editor/Module/RegisterBuild.json"), doc)
	var out bytes.Buffer
	if err := audit(root, ".", "", true, &out, io.Discard); err != nil {
		t.Fatal(err)
	}
	var rows []inventoryRow
	if err := decode(out.Bytes(), &rows); err != nil || len(rows) != 2 ||
		rows[1].Symbol != "HostingDeploy.RegisterBuild" || rows[1].Signatures == nil || len(rows[1].Signatures) != 0 {
		t.Fatalf("%s %v", out.String(), err)
	}
}
