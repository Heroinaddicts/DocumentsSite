package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"path"
	"strconv"
	"strings"
)

type goReference struct {
	Types map[string]string `json:"types"`
}

type goTypeKey struct{ header, pkg, name string }
type goFileKey struct{ header, pkg, source string }

type goIndex struct {
	types map[goTypeKey]*goDoc
	paths map[string]string // package name -> unique import path
	names map[string]string // import path -> unique declared package name
	files map[goFileKey]map[string]string
}

type goDoc struct {
	index                *goIndex
	id, pkg, owner, name string
	version              Version
	imports              map[string]string
	bound                map[string]bool
	extra                []ast.Expr
}

// An empty value records a conflict. A subsequent match cannot undo it.
func bindGoName(names map[string]string, name, value string) {
	if old, exists := names[name]; exists && old != value {
		value = ""
	}
	names[name] = value
}

func (lib *library) buildGoReferences() (map[string][]string, map[string]goReference) {
	projects := map[string]*goIndex{}
	var docs []*goDoc
	for _, n := range lib.Nodes {
		v, ok := n.API["Go"]
		if !ok || strings.TrimSpace(v.Header) == "" || n.ParentID == nil {
			continue
		}
		d := &goDoc{id: n.ID, version: v, bound: map[string]bool{}}
		if !d.readSymbol() {
			continue
		}
		project := lib.project(n.ID)
		idx := projects[project]
		if idx == nil {
			idx = &goIndex{
				types: map[goTypeKey]*goDoc{}, paths: map[string]string{},
				names: map[string]string{}, files: map[goFileKey]map[string]string{},
			}
			projects[project] = idx
		}
		d.index = idx
		docs = append(docs, d)
		bindGoName(idx.paths, d.pkg, v.Header)
		bindGoName(idx.names, v.Header, d.pkg)
		if d.isType() {
			key := goTypeKey{v.Header, d.pkg, d.name}
			if _, exists := idx.types[key]; exists {
				idx.types[key] = nil
			} else {
				idx.types[key] = d
			}
		}
	}

	// Imports are file scoped. Collect them before resolving any document,
	// including a method documented before its receiver in another directory.
	for _, d := range docs {
		d.readDeclarations()
	}
	members := map[string][]string{}
	refs := map[string]goReference{}
	for _, d := range docs {
		if d.owner != "" {
			owner := d.index.types[goTypeKey{d.version.Header, d.pkg, d.owner}]
			if owner != nil && owner.version.Kind == "type" {
				members[owner.id] = append(members[owner.id], d.id)
				// An interface method or a bare method signature may omit the
				// receiver's type parameters. Explicit receiver names win.
				if len(d.bound) == 0 {
					d.bound = owner.bound
				}
			}
		}
		if links := d.references(); len(links) > 0 {
			refs[d.id] = goReference{Types: links}
		}
	}
	return members, refs
}

func (d *goDoc) isType() bool {
	switch d.version.Kind {
	case "type", "alias", "callback", "enum":
		return true
	}
	return false
}

func (d *goDoc) readSymbol() bool {
	pkg, name, ok := strings.Cut(d.version.Symbol, ".")
	if !ok || !token.IsIdentifier(pkg) || pkg == "_" {
		return false
	}
	d.pkg = pkg
	if d.version.Kind == "method" {
		i := strings.LastIndexByte(name, '.')
		if i <= 0 {
			return false
		}
		receiver, err := parser.ParseExpr(name[:i])
		if err != nil {
			return false
		}
		d.owner = goReceiver(receiver, d.bound)
		if d.owner == "" {
			return false
		}
		name = name[i+1:]
	} else if strings.HasSuffix(name, "]") {
		// A symbol may keep the declaration's type parameter list.
		expr, err := parser.ParseExpr(name)
		if err != nil {
			return false
		}
		name = goReceiver(expr, d.bound)
	}
	d.name = name
	return token.IsIdentifier(name) && name != "_"
}

func goReceiver(expr ast.Expr, bound map[string]bool) string {
	expr = ast.Unparen(expr)
	if ptr, ok := expr.(*ast.StarExpr); ok {
		expr = ast.Unparen(ptr.X)
	}
	var params []ast.Expr
	switch t := expr.(type) {
	case *ast.IndexExpr:
		expr, params = t.X, []ast.Expr{t.Index}
	case *ast.IndexListExpr:
		expr, params = t.X, t.Indices
	}
	for _, p := range params {
		id, ok := p.(*ast.Ident)
		if !ok {
			return ""
		}
		bound[id.Name] = true
	}
	if id, ok := expr.(*ast.Ident); ok && id.Name != "_" {
		return id.Name
	}
	return ""
}

func (d *goDoc) readDeclarations() {
	v := d.version
	d.imports = map[string]string{}
	if v.Source != "" {
		key := goFileKey{v.Header, d.pkg, v.Source}
		if existing := d.index.files[key]; existing != nil {
			d.imports = existing
		} else {
			d.index.files[key] = d.imports
		}
	}
	for _, sig := range v.Signatures {
		src := strings.TrimSpace(sig.Declaration)
		if src == "" {
			continue
		}
		if !strings.HasPrefix(src, "package ") {
			src = "package " + d.pkg + "\n" + src
		}
		// Public documentation can contain only the head of a type or a
		// bare interface method. Wrap these for parsing without guessing links.
		if v.Kind == "type" && (strings.HasSuffix(src, " struct") || strings.HasSuffix(src, " interface")) {
			src += " {}"
		}
		if v.Kind == "method" {
			if i := strings.Index(src, "\n"+d.name+"("); i >= 0 {
				src = src[:i+1] + "func " + src[i+1:]
			}
		}
		file, err := parser.ParseFile(token.NewFileSet(), "", src, parser.SkipObjectResolution)
		if err != nil && v.Kind == "type" {
			// Some extracts stop after the type name and parameter list.
			file, err = parser.ParseFile(token.NewFileSet(), "", src+" struct{}", parser.SkipObjectResolution)
		}
		if err != nil || file.Name.Name != d.pkg || !d.readMatchingDecl(file) {
			continue
		}
		for _, spec := range file.Imports {
			header, err := strconv.Unquote(spec.Path.Value)
			if err != nil || header == "" {
				continue
			}
			alias := d.index.names[header]
			if spec.Name != nil {
				alias = spec.Name.Name
			} else if alias == "" {
				// An unresolved import still shadows a similarly named package.
				alias = path.Base(header)
			}
			if alias != "_" && alias != "." {
				bindGoName(d.imports, alias, header)
			}
		}
	}
}

// Only a declaration for this symbol can contribute imports or generic names.
// Function bodies, field names, tags, and prose are never parsed as types.
func (d *goDoc) readMatchingDecl(file *ast.File) bool {
	for _, decl := range file.Decls {
		switch node := decl.(type) {
		case *ast.FuncDecl:
			if node.Name.Name != d.name || (d.version.Kind != "function" && d.version.Kind != "method") {
				continue
			}
			if node.Recv != nil {
				params := map[string]bool{}
				if len(node.Recv.List) != 1 || d.owner == "" || goReceiver(node.Recv.List[0].Type, params) != d.owner {
					continue
				}
				for name := range params {
					d.bound[name] = true
				}
			}
			d.bindParams(node.Type.TypeParams)
			return true
		case *ast.GenDecl:
			if node.Tok != token.TYPE || !d.isType() {
				continue
			}
			for _, spec := range node.Specs {
				t := spec.(*ast.TypeSpec)
				if t.Name.Name != d.name {
					continue
				}
				d.bindParams(t.TypeParams)
				// Named composite types expose public fields via Version.Members.
				// Aliases and defined types can reference another type directly.
				switch t.Type.(type) {
				case *ast.StructType, *ast.InterfaceType:
				default:
					d.extra = append(d.extra, t.Type)
				}
				return true
			}
		}
	}
	return false
}

func (d *goDoc) bindParams(list *ast.FieldList) {
	if list == nil {
		return
	}
	for _, f := range list.List {
		for _, name := range f.Names {
			d.bound[name.Name] = true
		}
		d.extra = append(d.extra, f.Type)
	}
}

func (d *goDoc) references() map[string]string {
	links := map[string]string{}
	read := func(text string) {
		text = strings.TrimPrefix(strings.TrimSpace(text), "...")
		if expr, err := parser.ParseExpr(text); err == nil {
			d.readType(expr, links)
		}
	}
	for _, sig := range d.version.Signatures {
		for _, p := range sig.Parameters {
			read(p.Type)
		}
		for _, r := range sig.Returns {
			read(r.Type)
		}
	}
	for _, member := range d.version.Members {
		read(member.Type)
	}
	for _, expr := range d.extra {
		d.readType(expr, links)
	}
	return links
}

func (d *goDoc) readType(expr ast.Expr, links map[string]string) {
	link := func(key goTypeKey, name string) {
		if target := d.index.types[key]; target != nil && target.id != d.id {
			links[name] = target.id
		}
	}
	read := func(child ast.Expr) { d.readType(child, links) }
	fields := func(list *ast.FieldList) {
		if list != nil {
			for _, f := range list.List {
				read(f.Type)
			}
		}
	}
	switch t := expr.(type) {
	case *ast.Ident:
		if !d.bound[t.Name] && types.Universe.Lookup(t.Name) == nil {
			link(goTypeKey{d.version.Header, d.pkg, t.Name}, t.Name)
		}
	case *ast.SelectorExpr:
		qualifier, ok := t.X.(*ast.Ident)
		if !ok || d.bound[qualifier.Name] || !t.Sel.IsExported() {
			return
		}
		header, imported := d.imports[qualifier.Name]
		if !imported {
			header = d.index.paths[qualifier.Name]
		} else if header == d.version.Header {
			return // a file cannot import its own package
		}
		if pkg := d.index.names[header]; pkg != "" {
			link(goTypeKey{header, pkg, t.Sel.Name}, qualifier.Name+"."+t.Sel.Name)
		}
	case *ast.StarExpr:
		read(t.X)
	case *ast.ParenExpr:
		read(t.X)
	case *ast.Ellipsis:
		read(t.Elt)
	case *ast.MapType:
		read(t.Key)
		read(t.Value)
	case *ast.ArrayType:
		read(t.Elt) // length is an expression, not a type
	case *ast.ChanType:
		read(t.Value)
	case *ast.IndexExpr:
		read(t.X)
		read(t.Index)
	case *ast.IndexListExpr:
		read(t.X)
		for _, arg := range t.Indices {
			read(arg)
		}
	case *ast.FuncType:
		fields(t.Params)
		fields(t.Results)
	case *ast.StructType:
		fields(t.Fields)
	case *ast.InterfaceType:
		fields(t.Methods)
	case *ast.UnaryExpr:
		if t.Op == token.TILDE {
			read(t.X)
		}
	case *ast.BinaryExpr:
		if t.Op == token.OR {
			read(t.X)
			read(t.Y)
		}
	}
}
