package main

import (
	"regexp"
	"slices"
	"strings"
)

type cppReference struct {
	Types map[string]string `json:"types"`
	Bases []string          `json:"bases"`
}

type cppSymbol struct {
	id, parent, source, header, name string
	params                           []cppParam
}

func cppDocSymbol(n Node, v Version) cppSymbol {
	return cppSymbol{id: n.ID, parent: parentOf(n), source: v.Source, header: v.Header, name: strings.TrimPrefix(v.Symbol, "::")}
}

type cppIndex struct {
	full, short map[string][]cppSymbol
}

func cppOuter(name string) string {
	if i := strings.LastIndex(name, "::"); i >= 0 {
		return name[:i]
	}
	return ""
}

func cppLeaf(name string) string {
	return strings.TrimPrefix(name, cppOuter(name)+"::")
}

// Construct a separate symbol table per project. All documents in the project
// are indexed before resolving uses, regardless of folder or display order.
func (lib *library) buildCPPReferences() map[string]cppReference {
	projects := map[string]cppIndex{}
	for _, n := range lib.Nodes {
		v := n.API["C++"]
		switch v.Kind {
		case "type", "enum", "callback", "alias":
		default:
			continue
		}
		if strings.TrimSpace(v.Symbol) == "" {
			continue
		}
		p := lib.project(n.ID)
		idx, exists := projects[p]
		if !exists {
			idx = cppIndex{map[string][]cppSymbol{}, map[string][]cppSymbol{}}
			projects[p] = idx
		}
		s := cppDocSymbol(n, v)
		if len(v.Signatures) > 0 && strings.Contains(v.Signatures[0].Declaration, "template") {
			s.params, _ = cppHead(v.Signatures[0].Declaration)
		}
		idx.full[s.name] = append(idx.full[s.name], s)
		leaf := cppLeaf(s.name)
		idx.short[leaf] = append(idx.short[leaf], s)
	}
	result := map[string]cppReference{}
	for _, n := range lib.Nodes {
		v, ok := n.API["C++"]
		if !ok {
			continue
		}
		idx := projects[lib.project(n.ID)]
		r := idx.references(cppDocSymbol(n, v), v)
		if len(r.Types) > 0 || len(r.Bases) > 0 {
			result[n.ID] = r
		}
	}
	return result
}

// Exact matches stop lookup, including a shadowing declaration with no unique
// target. Never strip a failed qualifier to search unrelated namespaces.
func (idx cppIndex) find(doc cppSymbol, scope, name string, global bool) cppSymbol {
	if !global {
		for ; scope != ""; scope = cppOuter(scope) {
			if candidates := idx.full[scope+"::"+name]; len(candidates) > 0 {
				return closestCPP(doc, candidates)
			}
		}
	}
	if exact := idx.full[name]; len(exact) > 0 {
		return closestCPP(doc, exact)
	}
	if global || strings.Contains(name, "::") || len(name) == 1 {
		return cppSymbol{}
	}
	// A nested declaration is visible through its enclosing type, not by
	// virtue of being the only callback or alias of that name in a project.
	var visible []cppSymbol
	for _, s := range idx.short[name] {
		if len(idx.full[cppOuter(s.name)]) == 0 {
			visible = append(visible, s)
		}
	}
	return closestCPP(doc, visible)
}

func closestCPP(doc cppSymbol, candidates []cppSymbol) cppSymbol {
	var selected cppSymbol
	best := -1
	for _, s := range candidates {
		rank := 0
		if s.source != "" && s.source == doc.source {
			rank += 4
		} else if (s.source == "" || doc.source == "") && s.header != "" && s.header == doc.header {
			rank += 2
		}
		if s.parent == doc.parent {
			rank++
		}
		if rank > best {
			best, selected = rank, s
		} else if rank == best {
			selected = cppSymbol{}
		}
	}
	return selected
}

// Read just the declarator head for base lists, aliases and template bindings.
// Class bodies, defaults, prose and example code are not type evidence.
var cppLexer = regexp.MustCompile(`(?s)/\*.*?\*/|//[^\n]*|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[a-zA-Z_]\w*(?:::[a-zA-Z_]\w*)*|::|[^\s]`)
var cppName = regexp.MustCompile(`^[a-zA-Z_]\w*(?:::[a-zA-Z_]\w*)*$`)
var cppBuiltin = regexp.MustCompile(`^(?:std::)?(?:void|auto|bool|char|char8_t|char16_t|char32_t|wchar_t|short|long|signed|unsigned|int|float|double|size_t|ptrdiff_t|nullptr_t|u?int(?:8|16|32|64|ptr|max)_t)$`)

func cppTokens(text string) []string {
	tokens := cppLexer.FindAllString(text, -1)
	return slices.DeleteFunc(tokens, func(t string) bool { return strings.HasPrefix(t, "//") || strings.HasPrefix(t, "/*") })
}

// Return comma-separated items at this depth and the remainder after close.
// An unbalanced group yields no candidates.
func cppList(tokens []string, close string) ([][]string, []string) {
	var parts [][]string
	depth, start := 0, 0
	for i, t := range tokens {
		if depth == 0 && (t == close || t == ",") {
			parts = append(parts, tokens[start:i])
			if t == close {
				return parts, tokens[i+1:]
			}
			start = i + 1
		}
		switch t {
		case "<", "(", "[":
			depth++
		case ">", ")", "]":
			depth--
		}
	}
	if depth == 0 && close == "" {
		return append(parts, tokens[start:]), nil
	}
	return nil, nil
}

type cppParam struct {
	name  string
	value bool
}

func cppHead(text string) ([]cppParam, []string) {
	if i := strings.IndexAny(text, "{;"); i >= 0 {
		text = text[:i]
	}
	t := cppTokens(text)
	var params []cppParam
	for len(t) >= 2 && t[0] == "template" && t[1] == "<" {
		var args [][]string
		args, t = cppList(t[2:], ">")
		for _, a := range args {
			if i := slices.Index(a, "="); i >= 0 {
				a = a[:i]
			}
			if len(a) == 0 {
				continue
			}
			p := cppParam{value: a[0] != "class" && a[0] != "typename" && a[0] != "template"}
			if len(a) > 1 {
				p.name = a[len(a)-1]
			}
			params = append(params, p)
		}
	}
	return params, t
}

func (idx cppIndex) references(doc cppSymbol, v Version) cppReference {
	ref := cppReference{Types: map[string]string{}, Bases: []string{}}
	scope := cppOuter(doc.name)
	if v.Kind == "type" {
		scope = doc.name
	}
	bound := map[string]bool{}
	for s := scope; s != ""; s = cppOuter(s) {
		for _, p := range closestCPP(doc, idx.full[s]).params {
			bound[p.name] = true
		}
	}
	for _, sig := range v.Signatures {
		var head []string
		if v.Kind == "type" || v.Kind == "alias" || strings.Contains(sig.Declaration, "template") {
			params, t := cppHead(sig.Declaration)
			head = t
			for _, p := range params {
				bound[p.name] = true
			}
		}
		use := func(text string) { idx.readType(doc, scope, cppTokens(text), bound, &ref, 0) }
		for _, p := range sig.Parameters {
			use(p.Type)
		}
		for _, r := range sig.Returns {
			use(r.Type)
		}
		if len(head) < 3 {
			continue
		}
		name, _, _ := strings.Cut(cppLeaf(doc.name), "<")
		switch v.Kind {
		case "alias":
			if head[0] == "using" && head[1] == name && head[2] == "=" {
				idx.readType(doc, scope, head[3:], bound, &ref, 0)
			} else if head[0] == "typedef" && slices.Contains(head[1:], name) {
				idx.readType(doc, scope, head[1:], bound, &ref, 0)
			}
		case "type":
			pos := slices.Index(head, ":")
			if pos < 2 || !slices.Contains(head[:pos], name) || (head[0] != "class" && head[0] != "struct") {
				continue
			}
			bases, _ := cppList(head[pos+1:], "")
			for _, base := range bases {
				public := head[0] == "struct"
				for len(base) > 0 && (base[0] == "public" || base[0] == "protected" || base[0] == "private" || base[0] == "virtual") {
					if base[0] != "virtual" {
						public = base[0] == "public"
					}
					base = base[1:]
				}
				if !public {
					continue
				}
				id := idx.readType(doc, cppOuter(scope), base, bound, &ref, 0)
				if id != "" && !slices.Contains(ref.Bases, id) {
					ref.Bases = append(ref.Bases, id)
				}
			}
		}
	}
	if v.Kind == "type" {
		for _, m := range v.Members {
			idx.readType(doc, scope, cppTokens(m.Type), bound, &ref, 0)
		}
	}
	// A token has only one slot for the whole page. Drop it if overloads
	// shadow it with a template parameter or resolve it to different types.
	for name, id := range ref.Types {
		root, _, _ := strings.Cut(name, "::")
		if id == "" || bound[root] {
			delete(ref.Types, name)
		}
	}
	return ref
}

// Only the leading type of each declarator can be linked. Recurse into type
// arguments and function parameter lists, leaving names and expressions alone.
// The return value identifies the outer type, never a template argument.
func (idx cppIndex) readType(doc cppSymbol, scope string, t []string, bound map[string]bool, ref *cppReference, depth int) string {
	if depth > 32 {
		return ""
	}
	for len(t) > 0 && slices.Contains([]string{"const", "volatile", "static", "mutable", "constexpr", "inline", "extern", "struct", "class", "enum", "typename"}, t[0]) {
		t = t[1:]
	}
	global := len(t) > 0 && t[0] == "::"
	if global {
		t = t[1:]
	}
	if len(t) == 0 || !cppName.MatchString(t[0]) {
		return ""
	}
	name := t[0]
	t = t[1:]
	root, _, _ := strings.Cut(name, "::")
	if bound[root] || slices.Contains([]string{"decltype", "sizeof", "alignof", "static_cast", "reinterpret_cast", "const_cast", "dynamic_cast", "noexcept", "true", "false", "nullptr"}, name) {
		return ""
	}
	if len(t) > 0 && slices.Contains([]string{"+", "-", "/", "%", "|", "^", "?", ".", "="}, t[0]) {
		return ""
	}
	var symbol cppSymbol
	if !cppBuiltin.MatchString(name) {
		symbol = idx.find(doc, scope, name, global)
		if symbol.id == doc.id {
			symbol.id = ""
		}
		if symbol.id != "" {
			if old, exists := ref.Types[name]; exists && old != symbol.id {
				ref.Types[name] = ""
			} else {
				ref.Types[name] = symbol.id
			}
		}
	}
	if len(t) > 0 && t[0] == "<" {
		var args [][]string
		args, t = cppList(t[1:], ">")
		for i, arg := range args {
			if (i < len(symbol.params) && symbol.params[i].value) || name == "std::bitset" ||
				(i == 1 && (name == "std::array" || name == "std::span" || name == "std::integral_constant")) {
				continue
			}
			idx.readType(doc, scope, arg, bound, ref, depth+1)
		}
	}
	for len(t) > 0 && (t[0] == "*" || t[0] == "&" || t[0] == "const" || t[0] == "volatile") {
		t = t[1:]
	}
	for len(t) > 0 && t[0] == "(" {
		var args [][]string
		args, t = cppList(t[1:], ")")
		// A function pointer's first group contains the declarator.
		if len(t) > 0 && t[0] == "(" {
			continue
		}
		for _, arg := range args {
			idx.readType(doc, scope, arg, bound, ref, depth+1)
		}
	}
	return symbol.id
}
