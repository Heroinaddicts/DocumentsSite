// Command goengine-check compares GoEngine's public Go declarations with the
// site documents. It parses source files on every platform without importing,
// compiling or executing any engine package.
package main

import (
	"bytes"
	"encoding/json"
	"flag"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/scanner"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	apiDir    = "GFoundationApi"
	utilsDir  = "GFoundationUtils"
	rpcDir    = utilsDir + "/Rpc"
	clientDir = utilsDir + "/WinDll/Client"
	getRPC    = "GFoundationApi.GFoundationApi.GetRpcApi"
)

type field struct{ Name, Type string }
type signature struct {
	Line                   int
	Declaration, Condition string
	Parameters, Returns    []field
}
type version struct {
	Source, Symbol, Kind string
	Signatures           []signature
	Members              []field
}
type definition struct {
	signature
	source, platform, kind, head string
	imports                      map[string]string
	members                      []field
	isInterface                  bool
}
type inventory map[string][]definition

func render(fset *token.FileSet, n ast.Node) string {
	var b bytes.Buffer
	if err := format.Node(&b, fset, n); err != nil {
		panic(err)
	}
	return b.String()
}

func fields(fset *token.FileSet, list *ast.FieldList, exported bool) []field {
	var result []field
	if list == nil {
		return nil
	}
	for _, f := range list.List {
		t := render(fset, f.Type)
		if len(f.Names) == 0 {
			name := ""
			if exported {
				name = receiver(f.Type)
				if !ast.IsExported(name) {
					continue
				}
			}
			result = append(result, field{name, t})
		}
		for _, n := range f.Names {
			if !exported || n.IsExported() {
				result = append(result, field{n.Name, t})
			}
		}
	}
	return result
}

func receiver(t ast.Expr) string {
	switch n := t.(type) {
	case *ast.StarExpr:
		return receiver(n.X)
	case *ast.IndexExpr:
		return receiver(n.X)
	case *ast.IndexListExpr:
		return receiver(n.X)
	case *ast.Ident:
		return n.Name
	case *ast.SelectorExpr:
		return n.Sel.Name
	}
	return ""
}

func importName(spec *ast.ImportSpec) string {
	if spec.Name == nil {
		return ""
	}
	return spec.Name.Name
}

func (inv inventory) readFile(root, rel string, rpcOnly bool) error {
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, filepath.Join(root, rel), nil, parser.SkipObjectResolution)
	if err != nil {
		return err
	}
	imports := map[string]string{}
	for _, spec := range file.Imports {
		p, err := strconv.Unquote(spec.Path.Value)
		if err != nil {
			return err
		}
		imports[p] = importName(spec)
	}
	var platform string
	for _, osName := range []string{"darwin", "linux", "windows"} {
		if strings.HasSuffix(rel, "_"+osName+".go") {
			platform = osName
		}
	}
	add := func(name, kind, decl string, pos token.Pos, fn *ast.FuncType, typ ast.Expr) {
		symbol := file.Name.Name + "." + name
		if rpcOnly && rel == apiDir+"/GFoundationApi.go" && symbol != getRPC {
			return
		}
		if strings.HasPrefix(rel, clientDir+"/") {
			// Adapter.Wrap is an exported field, checked in Adapter.members.
			switch symbol {
			case "client.Adapter", "client.Export", "client.Module", "client.Module.Has", "client.Module.Invoke":
			default:
				return
			}
		}
		d := definition{source: rel, platform: platform, kind: kind, imports: imports}
		d.Line = fset.Position(pos).Line
		d.Declaration = decl
		switch x := typ.(type) {
		case *ast.StructType:
			d.members = fields(fset, x.Fields, true)
			d.head, _, _ = strings.Cut(decl, "{")
		case *ast.InterfaceType:
			d.members = fields(fset, x.Methods, true)
			d.isInterface = true
			d.head, _, _ = strings.Cut(decl, "{")
		case *ast.FuncType:
			fn = x
			d.kind = "callback"
		}
		if fn != nil {
			d.Parameters = fields(fset, fn.Params, false)
			d.Returns = fields(fset, fn.Results, false)
		}
		inv[symbol] = append(inv[symbol], d)
	}
	for _, node := range file.Decls {
		switch d := node.(type) {
		case *ast.FuncDecl:
			if !d.Name.IsExported() {
				continue
			}
			name, kind := d.Name.Name, "function"
			if d.Recv != nil {
				base := receiver(d.Recv.List[0].Type)
				if !ast.IsExported(base) {
					continue
				}
				name, kind = base+"."+name, "method"
			}
			d.Body = nil
			add(name, kind, render(fset, d), d.Pos(), d.Type, nil)
		case *ast.GenDecl:
			for _, spec := range d.Specs {
				switch s := spec.(type) {
				case *ast.ValueSpec:
					kind := "constant"
					if d.Tok == token.VAR {
						kind = "variable"
					}
					for _, n := range s.Names {
						if n.IsExported() {
							add(n.Name, kind, d.Tok.String()+" "+render(fset, s), n.Pos(), nil, nil)
						}
					}
				case *ast.TypeSpec:
					if !s.Name.IsExported() {
						continue
					}
					kind := "type"
					if s.Assign.IsValid() {
						kind = "alias"
					}
					add(s.Name.Name, kind, "type "+render(fset, s), s.Pos(), nil, s.Type)
					if iface, ok := s.Type.(*ast.InterfaceType); ok {
						for _, m := range iface.Methods.List {
							for _, method := range m.Names {
								if !method.IsExported() {
									continue
								}
								fn := m.Type.(*ast.FuncType)
								add(s.Name.Name+"."+method.Name, "method", method.Name+strings.TrimPrefix(render(fset, fn), "func"), method.Pos(), fn, nil)
							}
						}
					}
				}
			}
		}
	}
	return nil
}

func collect(root string, rpcOnly bool) (inventory, error) {
	dirs := []string{apiDir, rpcDir}
	if !rpcOnly {
		dirs = append(dirs, utilsDir, utilsDir+"/DbValue", clientDir)
	}
	inv := inventory{}
	for _, dir := range dirs {
		files, err := os.ReadDir(filepath.Join(root, dir))
		if err != nil {
			return nil, err
		}
		for _, f := range files {
			name := f.Name()
			if f.IsDir() || !strings.HasSuffix(name, ".go") || strings.HasSuffix(name, "_test.go") {
				continue
			}
			if rpcOnly && dir == apiDir && name != "GFoundationApi.go" && name != "IRpcApi.go" {
				continue
			}
			if err := inv.readFile(root, dir+"/"+name, rpcOnly); err != nil {
				return nil, err
			}
		}
	}
	if len(inv) == 0 {
		return nil, fmt.Errorf("没有找到可核对的导出项")
	}
	return inv, nil
}

// Compare Go tokens independently of gofmt, comments and trailing commas.
func tokens(text string) string {
	var s scanner.Scanner
	f := token.NewFileSet().AddFile("", -1, len(text))
	s.Init(f, []byte(text), func(token.Position, string) {}, 0)
	var parts []string
	for {
		_, tok, lit := s.Scan()
		if tok == token.EOF {
			break
		}
		if tok == token.SEMICOLON {
			continue
		}
		if lit == "" {
			lit = tok.String()
		}
		if n := len(parts); n > 0 && parts[n-1] == "," && (tok == token.RPAREN || tok == token.RBRACK) {
			parts = parts[:n-1]
		}
		parts = append(parts, lit)
	}
	return strings.Join(parts, " ")
}

func stripImports(text string, want map[string]string) (string, error) {
	text = strings.TrimSpace(text)
	if !strings.HasPrefix(text, "import") {
		return text, nil
	}
	const preamble = "package doc\n"
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "", preamble+text, parser.ImportsOnly)
	if err != nil || len(file.Imports) == 0 {
		return "", fmt.Errorf("import 语法错误")
	}
	for _, imp := range file.Imports {
		p, err := strconv.Unquote(imp.Path.Value)
		name, ok := want[p]
		if err != nil || !ok || name != importName(imp) {
			return "", fmt.Errorf("import 路径或别名与源文件不符")
		}
	}
	end := file.Decls[len(file.Decls)-1].End()
	return text[fset.Position(end).Offset-len(preamble):], nil
}

// Go permits grouped names (a, b T) and expanded ones (a T, b T).
// Normalize these only when the simpler token comparison did not match.
func expanded(text string, method bool) string {
	text = strings.TrimSpace(text)
	if method && !strings.HasPrefix(text, "func ") {
		text = "func " + text
	}
	set := token.NewFileSet()
	file, err := parser.ParseFile(set, "", "package doc\n"+text, parser.SkipObjectResolution)
	if err != nil || len(file.Decls) != 1 {
		return ""
	}
	ast.Inspect(file, func(n ast.Node) bool {
		fields, ok := n.(*ast.FieldList)
		if !ok {
			return true
		}
		var out []*ast.Field
		for _, f := range fields.List {
			if len(f.Names) <= 1 {
				out = append(out, f)
				continue
			}
			for _, name := range f.Names {
				item := *f
				item.Names = []*ast.Ident{name}
				out = append(out, &item)
			}
		}
		fields.List = out
		return true
	})
	return tokens(render(set, file.Decls[0]))
}

func compareFields(label string, got, want []field) error {
	if len(got) != len(want) {
		return fmt.Errorf("%s数量 %d，源码 %d", label, len(got), len(want))
	}
	for i, f := range got {
		if f.Name != want[i].Name {
			return fmt.Errorf("%s第 %d 项名称或顺序不符", label, i+1)
		}
		if tokens(f.Type) != tokens(want[i].Type) {
			// Nested callbacks can group their own parameter names too.
			a := expanded("type Field "+f.Type, false)
			if a == "" || a != expanded("type Field "+want[i].Type, false) {
				return fmt.Errorf("%s第 %d 项类型不符", label, i+1)
			}
		}
	}
	return nil
}

func (d definition) check(v version, s signature) error {
	if d.kind != v.Kind && !(d.kind == "callback" && (v.Kind == "alias" || v.Kind == "type")) {
		return fmt.Errorf("kind 为 %s，源码类别 %s", v.Kind, d.kind)
	}
	if s.Line != d.Line {
		return fmt.Errorf("行号 %d，源码 %d", s.Line, d.Line)
	}
	decl, err := stripImports(s.Declaration, d.imports)
	if err != nil {
		return err
	}
	// A document can quote one source line from a parenthesized const or
	// var block, where the keyword appears only on the enclosing block.
	if d.kind == "constant" || d.kind == "variable" {
		keyword, _, _ := strings.Cut(d.Declaration, " ")
		if !strings.HasPrefix(tokens(decl), keyword+" ") {
			decl = keyword + " " + decl
		}
	}
	if t := tokens(decl); t != tokens(d.Declaration) && (d.head == "" || t != tokens(d.head)) {
		method := d.kind == "method"
		if a := expanded(decl, method); a == "" || a != expanded(d.Declaration, method) {
			return fmt.Errorf("声明与源码不一致")
		}
	}
	if err = compareFields("参数", s.Parameters, d.Parameters); err != nil {
		return err
	}
	if err = compareFields("返回值", s.Returns, d.Returns); err != nil {
		return err
	}
	if d.isInterface && len(v.Members) == 0 {
		return nil
	}
	return compareFields("导出成员", v.Members, d.members)
}

var platforms = regexp.MustCompile(`(?i)\b(darwin|linux|windows)\b`)

func checkPage(v version, defs []definition) error {
	if !slices.ContainsFunc(defs, func(d definition) bool { return d.source == v.Source }) {
		return fmt.Errorf("source 不匹配，预期 %s", defs[0].source)
	}
	if len(defs) != len(v.Signatures) {
		return fmt.Errorf("签名数 %d，源码 %d", len(v.Signatures), len(defs))
	}
	seen := map[string]bool{}
	for _, d := range defs {
		if len(defs) > 1 && (d.platform == "" || seen[d.platform]) {
			return fmt.Errorf("源码存在重复定义 %s", d.source)
		}
		seen[d.platform] = true
		i := 0
		if len(defs) > 1 {
			i = slices.IndexFunc(v.Signatures, func(s signature) bool {
				osNames := platforms.FindAllString(s.Condition, -1)
				return len(osNames) == 1 && strings.EqualFold(osNames[0], d.platform)
			})
			if i < 0 {
				return fmt.Errorf("缺少 condition 对应 %s 的独立签名", d.platform)
			}
		}
		if err := d.check(v, v.Signatures[i]); err != nil {
			return fmt.Errorf("%s:%d %w", d.source, d.Line, err)
		}
	}
	return nil
}

func audit(root string, inv inventory, rpcOnly bool) error {
	paths := map[string]string{}
	failures := 0
	report := func(format string, args ...any) { failures++; fmt.Fprintf(os.Stderr, format+"\n", args...) }
	err := filepath.WalkDir(root, func(path string, f fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if f.IsDir() || f.Name() == "_meta.json" || !strings.HasSuffix(f.Name(), ".json") {
			return nil
		}
		rel, err := filepath.Rel(root, path)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		var doc struct{ API map[string]version }
		if err = json.Unmarshal(data, &doc); err != nil {
			return fmt.Errorf("%s %w", path, err)
		}
		v, ok := doc.API["Go"]
		if !ok {
			return nil
		}
		defs, known := inv[v.Symbol]
		if rpcOnly && !known && !strings.HasPrefix(v.Symbol, "rpc.") &&
			v.Source != apiDir+"/IRpcApi.go" && !strings.HasPrefix(v.Source, rpcDir+"/") {
			return nil
		}
		if prev, dup := paths[v.Symbol]; dup {
			report("重复 %s %s 和 %s", v.Symbol, prev, rel)
			return nil
		}
		paths[v.Symbol] = rel
		if !known {
			report("未匹配到公开符号 %s %s", rel, v.Symbol)
			return nil
		}
		if err = checkPage(v, defs); err != nil {
			report("%s %s %v", rel, v.Symbol, err)
		}
		return nil
	})
	if err != nil {
		return err
	}
	type count struct{ all, found int }
	byFile := map[string]count{}
	var missing, files []string
	for symbol, defs := range inv {
		_, ok := paths[symbol]
		if !ok {
			missing = append(missing, defs[0].source+" "+symbol)
		}
		for _, d := range defs {
			row, exists := byFile[d.source]
			if !exists {
				files = append(files, d.source)
			}
			row.all++
			if ok {
				row.found++
			}
			byFile[d.source] = row
		}
	}
	slices.Sort(files)
	for _, file := range files {
		n := byFile[file]
		fmt.Printf("%d/%d %s\n", n.found, n.all, file)
	}
	slices.Sort(missing)
	for _, name := range missing {
		report("缺少 %s", name)
	}
	fmt.Printf("Go 符号已收录 %d/%d，问题 %d\n", len(inv)-len(missing), len(inv), failures)
	if failures > 0 {
		return fmt.Errorf("Go 文档与源码不一致")
	}
	return nil
}

func run() error {
	engine := flag.String("engine", "../GameSproutHosting/GoEngine", "GoEngine 源码根目录")
	docs := flag.String("docs", "Documents/GoEngine", "GoEngine 文档根目录")
	rpc := flag.Bool("rpc", false, "仅核对 RPC 公开接口、GetRpcApi 和绑定包")
	flag.Parse()
	if flag.NArg() != 0 {
		return fmt.Errorf("请使用 -engine 和 -docs 指定路径")
	}
	inv, err := collect(*engine, *rpc)
	if err != nil {
		return err
	}
	return audit(*docs, inv, *rpc)
}

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
