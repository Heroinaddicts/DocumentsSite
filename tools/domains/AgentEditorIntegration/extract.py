"""从 GameSprout 仓库的四个编辑器公开头文件提取站点 -expect 清单。

在 DocumentsSite 下运行 python -B tools/domains/AgentEditorIntegration/extract.py
默认只核对同目录的 expected.json，传 --inventory 时将最新清单输出到 stdout。
只处理本域现有的简单接口声明。遇到未识别结构即失败，避免静默漏记。
"""
import argparse
import json
from pathlib import Path
import re
import sys

HEADERS = (
    "GameSprout/Module/Interface/IDeveloperBridge.h",
    "GameSprout/Module/Interface/IAgentLocal.h",
    "GameSprout/View/Interface/IAgentWindowUI.h",
    "GameSprout/Module/Interface/IAgentContextCreator.h",
)


def extract(root):
    rows = {}

    def add(symbol, kind, text):
        row = rows.setdefault((source, symbol), {
            "project": "GameSprout", "language": "C++", "symbol": symbol,
            "source": source, "kind": kind, "signatures": [],
        })
        row["signatures"].append({"condition": "", "declaration": text})

    for source in HEADERS:
        lines = (root / source).read_text(encoding="utf-8-sig").splitlines()
        owner = None
        for i, line in enumerate(lines):
            text = line.strip()
            if not text or text.startswith("//"):
                continue
            if owner is None:
                if re.fullmatch(r"#(?:pragma once|include .+|(?:ifndef|define) __\w+__|endif.*)|class \w+;", text):
                    continue
                match = re.fullmatch(r"(enum class|class) (\w+)(?: : [^{]+)? \{", text)
                if match:
                    tag, owner = match.groups()
                    kind = "enum" if tag == "enum class" else "type"
                    start = i
                    public = False
                    continue
            elif text == "};":
                add(owner, kind, "\n".join(lines[start:i + 1]))
                owner = None
                continue
            elif kind == "enum":
                if re.fullmatch(r"\w+\s*=\s*\d+,?", text):
                    continue
            elif text == "public:":
                public = True
                continue
            elif public:
                # 依照站点约定，析构函数保留在所属类型中，普通方法按完整符号合并。
                if re.fullmatch(rf"(?:virtual )?~{owner}\(\)(?: override)? (?:\{{\}}|= default;)", text):
                    continue
                method = re.fullmatch(r"virtual [\w :*&]+[ *&](\w+)\([^()]*\)(?: const)? = 0;", text)
                if method:
                    add(f"{owner}::{method[1]}", "method", text)
                    continue
            raise ValueError(f"{source}:{i + 1} 需人工核对新声明 {text}")
        if owner is not None:
            raise ValueError(f"{source} 中的 {owner} 缺少结束标记")
    return [rows[key] for key in sorted(rows)]


if __name__ == "__main__":
    here = Path(__file__).resolve().parent
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("root", type=Path, nargs="?", default=here.parents[3] / "GameSprout")
    args.add_argument("--inventory", action="store_true")
    options = args.parse_args()
    current = extract(options.root)
    if options.inventory:
        sys.stdout.buffer.write((json.dumps(current, ensure_ascii=False, indent=2) + "\n").encode())
    elif current != json.loads((here / "expected.json").read_text(encoding="utf-8")):
        sys.exit("源码清单已变化，请核对 --inventory 输出并同步文档和 expected.json")
    else:
        print(f"{len(HEADERS)} 个公开头文件，{len(current)} 个符号与源码清单一致")
