"""从 GPhysics.h 独立提取公开符号与重载。默认输出供站点 -expect 使用的 JSON。

在 DocumentsSite 下执行 python -B tools/domains/GPhysics/inventory.py --check
同时核对已保存的 expected.json、声明、行号、参数、返回值和字段。
"""
import argparse
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
SITE = HERE.parents[2]
SOURCE = "GameSprout/GPhysics/GPhysics.h"
sys.path.insert(0, str(SITE / "tools"))
import foundation as cpp  # 复用站点对 Clang 类型、参数和默认值的解析


def members(data, node):
    if node["kind"] == "EnumDecl":
        return list(cpp.enum_members(data, node))
    fields = []
    for child, access in cpp.items(node):
        if child["kind"] != "FieldDecl" or access != "public":
            continue
        # 同行声明的多个成员可能共享起始偏移，分别读取初始化表达式。
        value = cpp.segment(data, child["inner"][-1]) if child.get("hasInClassInitializer") else ""
        fields.append(dict(name=child["name"], type=cpp.type_text(child), value=value))
    return fields


def collect(data, parent, entries, scope="GPhysics::"):
    for node, access in cpp.items(parent):
        kind = node["kind"]
        if access != "public" or kind == "FieldDecl":
            continue
        if kind == "NamespaceDecl" and node["name"] == "Detail":
            continue
        symbol = scope + node["name"]
        start = cpp.loc(node["range"]["begin"])["offset"]
        line = data.count(b"\n", 0, cpp.loc(node["loc"])["offset"]) + 1
        params, returns, fields = [], [], []
        if kind in cpp.RECORDS or kind == "EnumDecl":
            if kind in cpp.RECORDS and not node.get("completeDefinition"):
                continue
            category = "enum" if kind == "EnumDecl" else "type"
            fields = members(data, node)
            raw = cpp.segment(data, node).replace("\r\n", "\n")
            # GPhysics.h 中所有类均将私有实现放在末尾。
            public, sep, _ = raw.partition("private:")
            if sep:
                public = public.rstrip() + "\n}"
            declaration = "\n".join(s.rstrip() for s in re.sub("//.*", "", public).splitlines()
                                    if s.strip()) + ";"
        elif kind in cpp.FUNCTIONS | cpp.SPECIAL:
            category = "function" if kind == "FunctionDecl" else "method"
            # 保留 = default、= delete 和 noexcept，当前公开头只含声明。
            if any(c["kind"] == "CompoundStmt" for c in node.get("inner", [])):
                raise ValueError(f"请核对新增内联定义 {symbol}")
            declaration = " ".join(data[start:data.index(b";", start)].decode().split()) + ";"
            params = list(cpp.function_parameters(data, node))
            if kind not in cpp.SPECIAL:
                returns.append(dict(name="", type=cpp.type_text(node).split("(", 1)[0].strip()))
        else:
            raise ValueError(f"请核对新增声明 {symbol} ({kind})")
        entry = entries.setdefault(symbol, dict(kind=category, members=fields, signatures=[]))
        entry["signatures"].append(dict(line=line, condition="", declaration=declaration,
                                        parameters=params, returns=returns))
        if kind in cpp.RECORDS:
            collect(data, node, entries, symbol + "::")


def extract(header, compiler):
    data = header.read_bytes()
    args = [compiler, "-std=c++20", "-fsyntax-only", "-x", "c++", "-Xclang", "-ast-dump=json",
            "-Xclang", "-ast-dump-filter=GPhysics", "-"]
    ast = json.loads(subprocess.check_output(args, cwd=header.parent, input=b'#include "GPhysics.h"\n'))
    if ast["kind"] != "NamespaceDecl" or ast["name"] != "GPhysics":
        raise ValueError("未定位到 GPhysics 公开命名空间")
    entries = {}
    collect(data, ast, entries)
    return entries


def inventory(entries):
    return [dict(project="GameSprout", language="C++", symbol=symbol, source=SOURCE, kind=entry["kind"],
                 signatures=[dict(condition=s["condition"], declaration=s["declaration"])
                             for s in entry["signatures"]])
            for symbol, entry in sorted(entries.items())]


def structure(entry):
    def select(row, *names):
        return {key: row[key] for key in names}

    return dict(kind=entry["kind"], members=[select(m, "name", "type", "value") for m in entry["members"]],
                signatures=[dict(select(s, "line", "condition", "declaration"),
                                 parameters=[select(p, "name", "type", "required", "defaultValue")
                                             for p in s["parameters"]],
                                 returns=[select(r, "name", "type") for r in s["returns"]])
                            for s in entry["signatures"]])


def check(entries):
    if json.loads((HERE / "expected.json").read_bytes()) != inventory(entries):
        raise ValueError("expected.json 与源码不一致，请重新提取并复核差异")
    missing = set(entries)
    for path in (SITE / "Documents/GameSprout/GPhysics").rglob("*.json"):
        if path.name == "_meta.json":
            continue
        page = json.loads(path.read_bytes())["api"]["C++"]
        symbol = page["symbol"]
        if symbol not in missing:
            raise ValueError(f"{path} 存在重复或多余符号 {symbol}")
        if (page["source"] != SOURCE or page["header"] != "GPhysics.h"
                or structure(page) != structure(entries[symbol])):
            raise ValueError(f"{path} 与公开声明不一致")
        missing.remove(symbol)
    if missing:
        raise ValueError(f"缺少 {sorted(missing)}")
    signatures = [s for row in entries.values() for s in row["signatures"]]
    print(f"{len(entries)} symbols, {len(signatures)} declarations, "
          f"{sum(len(s['parameters']) for s in signatures)} parameters, "
          f"{sum(len(row['members']) for row in entries.values())} members verified")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=SITE.parent / "GameSprout")
    parser.add_argument("--compiler", default="clang++")
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    entries = extract(args.repo.resolve() / SOURCE, args.compiler)
    if args.check:
        check(entries)
    else:
        sys.stdout.buffer.write((json.dumps(inventory(entries), ensure_ascii=False, indent=2) + "\n").encode())
