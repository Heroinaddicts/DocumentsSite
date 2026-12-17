"""只读核对 GameSproutAgent 的公开头和 gamesprout MCP 注册点。

在 DocumentsSite 下运行 python -B tools/domains/AgentTools/extract.py。
--inventory 将从开发仓独立提取的清单输出到标准输出。
脚本不加载引擎、不导入 MCP 包，也不读取站点接口页面。
"""
import argparse
import ast
import json
from pathlib import Path
import re
import sys


HERE = Path(__file__).resolve().parent
SERVER = "GameSprout/Tools/Developer/mcp_server.py"
PROJECT = "GameSprout/Tools/Developer/project_access.py"
METHODS = {
    "list_resources": "resources/list", "read_resource": "resources/read",
    "list_tools": "tools/list", "call_tool": "tools/call",
}


def public_cpp(path):
    """仅保留两个应用类的公开表面及 Qt 信号，保留构造与析构声明。"""
    text = path.read_text(encoding="utf-8-sig")
    classes = list(re.finditer(r"^class (\w+)(?: final)? : public \w+ \{.*?^\};", text, re.M | re.S))
    if len(classes) != 1 or classes[0][1] != path.stem:
        raise ValueError(f"需复核类声明 {path}")
    name = classes[0][1]
    exposed, section, pending = [], None, []
    for line in classes[0][0].splitlines()[:-1]:
        label = line.strip()
        if re.fullmatch(r"(public|protected|private|signals)(?: slots)?:", label):
            if pending or "slots" in label:
                raise ValueError(f"需复核分区 {path} {label}")
            section = label
        if section in {"protected:", "private:"}:
            continue
        exposed.append(line)
        if section is None or not label or label.endswith(":") or label.startswith("//"):
            continue
        pending.append(line)
        if label.endswith(";"):
            statement = "\n".join(pending).strip()
            pending.clear()
            member = re.fullmatch(r"(?:explicit |void )?(~?\w+)\(.*\)(?: override)?;", statement, re.S)
            if not member or statement.count(";") != 1:
                raise ValueError(f"需复核成员 {path} {statement}")
            kind = "callback" if section == "signals:" else "method"
            yield name + "::" + member[1], kind, statement
    if pending:
        raise ValueError(f"不完整的公开声明 {path} {pending}")
    yield name, "type", "\n".join(exposed).rstrip() + "\n};"


def registrations(root):
    """从 Server 名称、装饰器、tool 字面量与 for 循环的注册表取名。"""
    server = ast.parse((root / SERVER).read_text(encoding="utf-8-sig"))
    project = ast.parse((root / PROJECT).read_text(encoding="utf-8-sig"))
    calls = [n for n in ast.walk(server) if isinstance(n, ast.Call)
             and isinstance(n.func, ast.Name) and n.func.id == "Server"]
    if len(calls) != 1:
        raise ValueError("需复核 MCP 服务器创建点")
    service = ast.literal_eval(calls[0].args[0])
    for source, tree in ((SERVER, server), (PROJECT, project)):
        lookup = {child: node for node in ast.walk(tree) for child in ast.iter_child_nodes(node)}
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            fn = node.func
            if isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name) and fn.value.id == "server":
                if isinstance(lookup[node], ast.AsyncFunctionDef) and node in lookup[node].decorator_list:
                    yield source, service + "." + METHODS[fn.attr]
            if not isinstance(fn, ast.Name) or fn.id != "tool":
                continue
            arg = node.args[0]
            if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                yield source, service + "." + arg.value
                continue
            parent = lookup[node]
            while parent in lookup and not isinstance(parent, ast.For):
                parent = lookup[parent]
            if not (isinstance(parent, ast.For) and isinstance(parent.target, ast.Tuple)
                    and isinstance(arg, ast.Name) and parent.target.elts[0].id == arg.id):
                raise ValueError(f"需复核动态工具注册 {source}:{node.lineno}")
            for key, _ in ast.literal_eval(parent.iter):
                yield source, service + "." + key


def inventory(root):
    rows = {}

    def add(language, source, symbol, kind, declaration=None):
        key = (language, source, symbol)
        if key in rows and (language == "RPC" or rows[key]["kind"] != kind):
            raise ValueError(f"重复注册或类别冲突 {symbol}")
        row = rows.setdefault(key, dict(project="GameSprout", language=language, symbol=symbol,
                                        source=source, kind=kind, signatures=[]))
        if declaration is not None:
            row["signatures"].append(dict(condition="", declaration=declaration))

    for source, symbol in registrations(root):
        add("RPC", source, symbol, "request")
    for path in sorted((root / "GameSprout/GameSproutAgent").glob("*.h")):
        for symbol, kind, decl in public_cpp(path):
            add("C++", path.relative_to(root).as_posix(), symbol, kind, decl)
    return [rows[k] for k in sorted(rows)]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path, nargs="?", default=HERE.parents[3] / "GameSprout")
    parser.add_argument("--inventory", action="store_true")
    args = parser.parse_args()
    current = inventory(args.root)
    if args.inventory:
        sys.stdout.buffer.write((json.dumps(current, indent=2, ensure_ascii=False) + "\n").encode("utf-8"))
    elif current != json.loads((HERE / "expected.json").read_text(encoding="utf-8")):
        sys.exit("源码清单有变化，请复核 --inventory 的输出与域内接口。")
    else:
        print(f"{len(current)} 个接口与当前源码清单一致。")
