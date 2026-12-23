"""用 Clang 只读核对 Foundation 公开声明与 Documents 中的 API。"""
import argparse
from collections import defaultdict
from copy import deepcopy
from dataclasses import dataclass, field
from difflib import unified_diff
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import textwrap

SITE = Path(__file__).resolve().parents[1]
DOCUMENTS = SITE / "Documents" / "GameSprout" / "Foundation"
FUNCTIONS = {"FunctionDecl", "CXXMethodDecl", "CXXConversionDecl"}
SPECIAL = {"CXXConstructorDecl", "CXXDestructorDecl"}
RECORDS = {"CXXRecordDecl", "ClassTemplatePartialSpecializationDecl"}
TRIVIAL = {"FieldDecl", "VarDecl"}
KINDS = {"EnumDecl": "枚举", "TypeAliasDecl": "类型别名", "TypedefDecl": "类型别名",
         "VarDecl": "常量", "EnumConstantDecl": "常量"}
LOCAL_TCP = Path("LocalTcp/include/Foundation/LocalTcp.h")
API_KINDS = {"方法": "method", "函数": "function", "回调": "callback", "宏": "macro",
             "类型": "type", "枚举": "enum", "常量": "constant", "类型别名": "alias"}
EXTRA = {"MultiSys": ["FoundationAssert", "xmin", "xmax", "txmalloc", "txfree", "txnew", "txdel",
                      "tx_aligned_malloc", "tx_aligned_free", "IN", "OUT"],
         "FoundationExport": ["API", "CALL"],
         "FoundationApi": ["UsingFoundation"], "ITimerApi": ["START_TIMER", "STOP_TIMER"],
         "XLock": ["AUTO_LOCK"], "XEventPool": ["XEventPoolRegist"],
         "XPool": ["XPOOL_CREATE", "XPOOL_RELEASE"], "Geometry": ["Epsilon", "XPI"]}


@dataclass
class Entry:
    file: Path
    key: str
    kind: str
    source: str
    line: int
    parameters: list = field(default_factory=list)
    return_type: str = ""
    members: list = field(default_factory=list)
    condition: str = ""

    @property
    def group(self):
        if self.file == LOCAL_TCP:
            return ("LocalTcp",)
        if self.file.stem == "TcpSessionDispatch":
            return ("NetApi",)
        if self.file.parts[0] == "Utils":
            return ("Utils", self.file.stem)
        if len(self.file.parts) > 2:
            return (self.file.parts[1],)
        return ("FoundationApi" if self.file.stem == "FoundationExport" else self.file.stem.removeprefix("I"),)

    @property
    def inventory_key(self):
        return ("FoundationUtils::" if self.group[0] == "Utils" else "") + self.key


def loc(d):
    return d.get("expansionLoc", d)


def segment(data, node):
    begin = loc(node["range"]["begin"])["offset"]
    stop = loc(node["range"]["end"])
    last = stop["offset"] + stop["tokLen"]
    return data[begin:last].decode("utf-8", "replace").strip()


def signature(data, node, raw):
    block = next((c for c in node.get("inner", []) if c["kind"] == "CompoundStmt"), None)
    if block:
        pos = loc(block["range"]["begin"])["offset"]
        raw = data[loc(node["range"]["begin"])["offset"]:pos].decode("utf-8", "replace")
    if node["kind"] == "CXXConstructorDecl":
        raw = re.split(r"(?<=\))\s*:(?!:)|(?<=noexcept)\s*:(?!:)", raw, maxsplit=1)[0]
    return re.sub(r"\s+", " ", re.sub(r"//[^\n]*", "", raw)).strip().rstrip(";") + ";"


def items(node):
    access = "private" if node.get("tagUsed") == "class" else "public"
    for child in node.get("inner", []):
        if child["kind"] == "AccessSpecDecl":
            access = child["access"]
        elif access != "private" and not child.get("isImplicit"):
            yield child, access


def type_text(node):
    # qualType keeps SDK typedefs such as UInt64. desugaredQualType loses them.
    value = node["type"]["qualType"]
    value = re.sub(r"\s+([*&]+)", r"\1", value)
    return re.sub(r"([*&])const\b", r"\1 const", value)


def parameter(name, typename, default=None, pack=False):
    return dict(name=name, type=typename, direction="unknown", required=default is None and not pack,
                defaultValue=default, nullable=None, unit="", description="", constraints=[])


def function_parameters(data, node):
    for arg in node.get("inner", []):
        if arg["kind"] == "ParmVarDecl":
            default = None
            if "init" in arg:
                default = segment(data, arg).split("=", 1)[1].strip()
            yield parameter(arg.get("name", ""), type_text(arg), default, arg.get("isParameterPack", False))
    if node.get("variadic"):
        yield parameter("", "...", pack=True)


def argument_text(text):
    # Clang discards argument names in function aliases. Recover just these
    # names from the header, keeping nested templates and signatures intact.
    start = depth = 0
    for i, char in enumerate(text):
        if char in "<([{":
            depth += 1
        elif char in ">)]}":
            depth -= 1
        elif char == "," and depth == 0:
            yield text[start:i].strip()
            start = i + 1
    if text.strip():
        yield text[start:].strip()


def function_proto(node):
    if node["kind"] == "FunctionProtoType":
        return node
    for child in node.get("inner", []):
        result = function_proto(child)
        if result:
            return result
    return None


def callback_parameters(proto, source):
    # Both std::function<R(...)> and using/typedef R (*name)(...) carry
    # a FunctionProtoType with the result followed by one type per argument.
    if "std::function" in source:
        args = source.split("(", 1)[1].rsplit(")", 1)[0]
    else:
        args = re.split(r"\)\s*\(", source, maxsplit=1)[1].rsplit(")", 1)[0]
    types = proto["inner"][1:]
    for raw, arg in zip(argument_text(args), types, strict=True):
        typename = type_text(arg)
        raw = re.sub(r"^(IN|OUT)\s+", "", raw)
        # Some standard-library headers import ::uint*_t into namespace std.
        if typename.startswith("::") and raw.startswith("std" + typename):
            typename = "std" + typename
        candidate = re.search(r"([a-zA-Z_]\w*)$", raw)
        name = ""
        if candidate and re.sub(r"\s+", "", raw[:candidate.start()]) == re.sub(r"\s+", "", typename):
            name = candidate[1]
        yield parameter(name, typename, pack=arg["kind"] == "PackExpansionType")


def record_members(data, node):
    for child, _ in items(node):
        if child["kind"] not in TRIVIAL or not child.get("name"):
            continue
        value = ""
        if child.get("hasInClassInitializer") or "init" in child:
            raw = segment(data, child)
            if "=" in raw:
                value = raw.split("=", 1)[1].strip()
            elif "{" in raw:
                value = raw[raw.index("{"):]
        yield dict(name=child["name"], type=type_text(child), value=value, description="")


def enum_members(data, node):
    next_number = 0
    for member in node.get("inner", []):
        if member["kind"] != "EnumConstantDecl":
            continue
        raw = segment(data, member)
        if "=" in raw:
            value = raw.split("=", 1)[1].strip()
            evaluated = next((c["value"] for c in member.get("inner", []) if "value" in c), value)
            next_number = int(evaluated, 0)
        else:
            value = str(next_number)
        yield dict(name=member["name"], type=type_text(member), value=value, description="")
        next_number += 1


def build_conditions(data):
    # Exclude include guards. Keep the actual branch expressions for each
    # declaration instead of guessing configuration from parameter names.
    stack = []
    for number, line in enumerate(data.decode("utf-8-sig").splitlines(), 1):
        directive = re.match(r"\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b(.*)", line)
        if directive:
            op, expr = directive.groups()
            expr = expr.split("//", 1)[0].strip()
            if op in ("if", "ifdef", "ifndef"):
                if op != "if":
                    expr = ("!" if op == "ifndef" else "") + f"defined({expr})"
                stack.append(("", "") if op == "ifndef" and number == 1 else (expr, expr))
            elif op == "endif":
                stack.pop()
            else:
                previous = stack[-1][0]
                other = f"!({previous})"
                stack[-1] = (previous, other) if op == "else" else (
                    f"({previous}) || ({expr})", f"{other} && ({expr})")
        if stack and stack[-1][1]:
            yield number, " && ".join(active for _, active in stack if active)


def collect(path, data, parent, scope=""):
    for node, _ in items(parent):
        kind = node["kind"]
        name = node.get("name", "")
        if kind == "NamespaceDecl":
            if name and name != "Detail":
                yield from collect(path, data, node, scope + name + "::")
            continue
        if kind == "EnumDecl" and not name:
            yield from collect(path, data, node, scope)
            continue
        if not name or kind in SPECIAL or kind == "FieldDecl":
            continue
        prefix = ""
        if kind in {"ClassTemplateDecl", "FunctionTemplateDecl"}:
            template = node
            node = next((c for c in template["inner"] if c["kind"] in RECORDS | FUNCTIONS), None)
            if not node:
                continue
            kind = node["kind"]
            prefix = re.match(r"template\s*<[^{};]+?>", segment(data, template))
            prefix = prefix[0] + "\n" if prefix else ""
        if kind not in RECORDS | FUNCTIONS | KINDS.keys():
            continue
        line = data.count(b"\n", 0, loc(node["loc"])["offset"]) + 1
        parameters, members, return_type = [], [], ""
        raw = segment(data, node).replace("\r\n", "\n")
        if kind in {"TypeAliasDecl", "TypedefDecl"}:
            begin = loc(node["range"]["begin"])["offset"]
            raw = data[begin:data.index(b";", begin)].decode("utf-8")
        if kind in RECORDS:
            if not node.get("completeDefinition"):
                continue
            if kind == "ClassTemplatePartialSpecializationDecl":
                name = re.search(r"class\s+(.+?)\s+final", raw)[1]
                prefix = ""
            title = re.sub(r"\s+", " ", raw.split("{", 1)[0].strip())
            body = []
            previous = "private" if node["tagUsed"] == "class" else "public"
            for child, visibility in items(node):
                ck = child["kind"]
                if ck in TRIVIAL | SPECIAL:
                    snippet = signature(data, child, segment(data, child))
                    if previous != visibility:
                        body.append(visibility + ":")
                        previous = visibility
                    body.append("    " + snippet)
            raw = title
            if body:
                raw += " {\n" + "\n".join(body) + "\n};"
            members = list(record_members(data, node))
            tag = "类型"
            yield from collect(path, data, node, scope + name + "::")
        elif kind in FUNCTIONS:
            # A namespace may contain the definition of a class member. Its
            # declaration belongs to the record, where access and overloads
            # are already collected. Do not emit a namespace-level method.
            if (parent.get("kind") == "NamespaceDecl" and kind in {"CXXMethodDecl", "CXXConversionDecl"}
                    and node.get("parentDeclContextId") and node.get("previousDecl")):
                continue
            if node.get("explicitlyDeleted"):
                continue
            raw = signature(data, node, raw)
            if path.name == "FoundationExport.h" and name in ("CreateFoundation", "ReleaseFoundation"):
                raw = 'extern "C" ' + raw
            parameters = list(function_parameters(data, node))
            return_type = type_text(node).split("(", 1)[0].strip()
            tag = "函数" if kind == "FunctionDecl" else "方法"
        else:
            if kind == "EnumDecl":
                members = list(enum_members(data, node))
                lines = raw.splitlines()
                raw = lines[0] + ("\n" + textwrap.dedent("\n".join(lines[1:])) if len(lines) > 1 else "") + ";"
            else:
                raw = signature(data, node, raw)
            tag = KINDS[kind]
            if kind in {"TypeAliasDecl", "TypedefDecl"} and (proto := function_proto(node)):
                tag = "回调"
                parameters = list(callback_parameters(proto, raw))
                return_type = type_text(proto["inner"][0])
        yield Entry(path, scope + name, tag, prefix + raw, line, parameters, return_type, members)


def parse(root, compiler):
    headers = sorted((root / "FoundationApi").rglob("*.h")) + sorted((root / "Utils").glob("*.hpp"))
    # LocalTcp is a separate static target with its own public include root.
    if (root / LOCAL_TCP).is_file():
        headers.append(root / LOCAL_TCP)
    files = [f.relative_to(root) for f in headers if f.name not in
             {"SafeString-Posix.hpp", "SafeString-Windows.hpp"}]
    sources = {path: (root / path).read_bytes() for path in files}
    conditions = {path: dict(build_conditions(data)) for path, data in sources.items()}
    includes = ["#include <" + h + ">" for h in ("cmath", "limits", "algorithm", "atomic", "mutex",
                                                "list", "unordered_map", "set")]
    includes += ['#include "' + path.as_posix() + '"' for path in files]
    command = [compiler, "-std=c++20", "-DNOMINMAX", "-IUtils", "-IFoundationApi", "-x", "c++",
               "-fsyntax-only", "-Wno-everything", "-Xclang", "-ast-dump=json",
               "-Xclang", "-ast-dump-filter=Foundation", "-"]
    if sys.platform == "win32":
        command.insert(1, "-DWIN32")
    for debug in (False, True):
        args = [command[0], "-D_DEBUG", *command[1:]] if debug else command
        result = subprocess.run(args, input="\n".join(includes).encode(), cwd=root, stdout=subprocess.PIPE, check=True)
        text = result.stdout.decode()
        decoder, i = json.JSONDecoder(), 0
        while i < len(text):
            node, i = decoder.raw_decode(text, i)
            while i < len(text) and text[i].isspace():
                i += 1
            path = Path(node.get("loc", {}).get("file", ""))
            if path.is_absolute():
                if not path.is_relative_to(root):
                    continue
                path = path.relative_to(root)
            if path not in sources:
                continue
            if node["kind"] == "NamespaceDecl":
                batch = collect(path, sources[path], node)
            elif node.get("name") in {"CreateFoundation", "ReleaseFoundation"}:
                batch = collect(path, sources[path], {"inner": [node]})
            elif path.name == "Vector2.h" and node["kind"] == "CXXMethodDecl":
                batch = collect(path, sources[path], {"inner": [node]}, "std::hash<Foundation::Vector2Int>::")
            else:
                continue
            for entry in batch:
                entry.condition = conditions[path].get(entry.line, "")
                yield entry
    for path, data in sources.items():
        for i, line in enumerate(data.decode("utf-8", "replace").splitlines(), 1):
            macro = re.match(r"#define\s+(\w+)(?:\(([^)]*)\))?", line)
            if macro and macro[1] in EXTRA.get(path.stem, []):
                params = [parameter(name, "macro", pack=name == "...")
                          for name in argument_text(macro[2] or "")]
                yield Entry(path, macro[1], "宏", re.sub(r"#define\s+", "#define ", line.strip()), i,
                            params, condition=conditions[path].get(i, ""))
            if path.stem == "MultiSys" and (alias := re.match(r"using (U?Int\d+) =", line)):
                yield Entry(path, alias[1], "类型别名", line, i)
            # Global string append overloads fall outside Clang's namespace filter.
            if path.stem == "SafeString" and line.startswith("static std::string& operator<<"):
                args = line.split("(", 1)[1].split(")", 1)[0]
                params = [parameter(name, typename) for arg in argument_text(args)
                          for typename, name in [arg.rsplit(" ", 1)]]
                yield Entry(path, "operator<<", "函数", line.split("{")[0].strip() + ";", i,
                            params, "std::string&")


def extract(root, compiler):
    entries = defaultdict(list)
    for entry in parse(root, compiler):
        batch = entries[entry.group, entry.key]
        if not any(other.source == entry.source for other in batch):
            batch.append(entry)
    return entries


def unique(pairs):
    obj = {}
    for k, v in pairs:
        if k in obj:
            raise ValueError(f"JSON 键重复 {k}")
        obj[k] = v
    return obj


def structural(batch):
    """Return the SDK structure with blank author-supplied fields."""
    row = batch[0]
    scope = "FoundationUtils" if row.group[0] == "Utils" else "Foundation"
    global_name = row.kind == "宏" or row.file.stem == "MultiSys" or row.key in (
        "CreateFoundation", "ReleaseFoundation", "operator<<") or row.key.startswith("std::")
    symbol = row.key if global_name else scope + "::" + row.key
    signatures = []
    for entry in batch:
        returns = []
        if entry.return_type:
            returns.append(dict(name="", type=entry.return_type, description=""))
        signatures.append(dict(line=entry.line, condition=entry.condition, declaration=entry.source,
                               parameters=deepcopy(entry.parameters), returns=returns))
    header = row.file.relative_to("LocalTcp/include") if row.file == LOCAL_TCP else Path(*row.file.parts[1:])
    return dict(kind=API_KINDS[row.kind], symbol=symbol, header=header.as_posix(),
                source=row.file.as_posix(), signatures=signatures, members=deepcopy(row.members),
                errors=[], threading="", lifetime="", usage="", example="")


def sdk_shape(api):
    """Select only SDK-owned fields, preserving overload and parameter order."""
    def fields(item, keys):
        return {key: item[key] for key in keys}

    def records(item, key):
        if not isinstance(item[key], list):
            raise TypeError(f"{key} 必须为数组")
        return item[key]

    shape = fields(api, ("kind", "symbol", "header", "source"))
    shape["members"] = [fields(m, ("name", "type", "value")) for m in records(api, "members")]
    shape["signatures"] = []
    for signature in records(api, "signatures"):
        part = fields(signature, ("line", "condition", "declaration"))
        part["parameters"] = [fields(p, ("name", "type", "required", "defaultValue"))
                              for p in records(signature, "parameters")]
        part["returns"] = [fields(r, ("name", "type")) for r in records(signature, "returns")]
        shape["signatures"].append(part)
    return json.dumps(shape, ensure_ascii=False, indent=2)


def sdk_id(row):
    # The ID follows the SDK symbol, independent of its editable title or location.
    parts = ("Foundation", *row.group, row.key)
    return "fd-" + hashlib.sha256("\0".join(parts).encode()).hexdigest()[:20]


def check(entries, directory):
    if not directory.is_dir():
        raise ValueError(f"找不到 Foundation 文档目录 {directory}")
    expected = {sdk_id(batch[0]): batch for batch in entries.values()}
    files = {}
    errors = 0
    custom = 0
    for file in sorted(directory.rglob("*.json")):
        if file.name == "_meta.json":
            continue
        try:
            page = json.loads(file.read_text(encoding="utf-8-sig"), object_pairs_hook=unique)
            if not isinstance(page, dict) or not isinstance(page.get("id"), str) or not page["id"].strip():
                raise ValueError("API 缺少有效的字符串 id")
            identity = page["id"]
            if identity in files:
                raise ValueError(f"API 标识 {identity} 与 {files[identity]} 重复")
        except (OSError, ValueError) as exc:
            print(f"{file} · {exc}", file=sys.stderr)
            errors += 1
            continue
        files[identity] = file
        batch = expected.get(identity)
        if batch is None:
            custom += 1
            continue
        versions = page.get("api")
        cpp = versions.get("C++") if isinstance(versions, dict) else None
        row = batch[0]
        origin = f"{row.file.as_posix()}:{row.line}"
        try:
            wanted = sdk_shape(structural(batch))
            actual = sdk_shape(cpp)
        except (TypeError, KeyError) as exc:
            print(f"{file} · C++ 结构缺失或格式错误 {exc} · {row.inventory_key} ({identity}) · {origin}",
                  file=sys.stderr)
            errors += 1
            continue
        if actual != wanted:
            print(f"{file} · C++ 结构与 SDK 不一致 · {row.inventory_key} ({identity}) · {origin}",
                  file=sys.stderr)
            for line in unified_diff(actual.splitlines(), wanted.splitlines(),
                                     fromfile=file.as_posix(), tofile=origin, lineterm=""):
                print(line, file=sys.stderr)
            errors += 1

    for identity, batch in expected.items():
        if identity not in files:
            row = batch[0]
            print(f"缺少 API · {row.inventory_key} ({identity}) · {row.file.as_posix()}:{row.line}",
                  file=sys.stderr)
            errors += 1
    print(f"Foundation SDK 共 {len(expected)} 个 API、{sum(map(len, entries.values()))} 条声明，"
          f"另有 {custom} 个非清单条目，发现 {errors} 个问题。")
    return 1 if errors else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, help="含 FoundationApi 和 Utils 的 Foundation SDK 根目录")
    parser.add_argument("--compiler", default="clang++", help="Clang C++ 编译器路径")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--inventory", action="store_true", help="仅打印 SDK 公开声明清单")
    modes.add_argument("--check", action="store_true", help="按稳定 ID 核对 C++ 签名、参数、返回值和成员（默认）")
    args = parser.parse_args()
    try:
        root = args.root.resolve(strict=True)
        for name in ("FoundationApi", "Utils"):
            if not (root / name).is_dir():
                raise ValueError(f"缺少 SDK 目录 {root / name}")
        entries = extract(root, args.compiler)
        if not entries:
            raise ValueError(f"未能从 {root} 提取 SDK 公开声明")
        if args.inventory:
            for batch in entries.values():
                row = batch[0]
                print("/".join(row.group), row.kind, row.inventory_key, len(batch), row.source.splitlines()[0])
            return 0
        return check(entries, DOCUMENTS)
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        print(f"Foundation SDK 核对失败 · {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
