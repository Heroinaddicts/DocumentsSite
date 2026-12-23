"""Extract the public GPlayer API or Foundation networking inventory for -audit -expect."""
import argparse
import json
from pathlib import Path
import re
import sys

SITE = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(SITE / "tools"))
import foundation


def inventory(cpp):
    return dict(project="GameSprout", language="C++", kind=cpp["kind"], symbol=cpp["symbol"],
                source=cpp["source"], signatures=[dict(condition=s["condition"], declaration=s["declaration"])
                                                 for s in cpp["signatures"]])


def player(repo):
    """The host SDK exposes table callbacks and commented optional C exports."""
    entries = {}
    for header in sorted((repo / "GameSprout/GPlayer/Api").rglob("*.h")):
        namespace = owner = ""
        source = header.relative_to(repo).as_posix()
        for number, line in enumerate(header.read_text(encoding="utf-8").splitlines(), 1):
            value = line.partition("//")[0].strip()
            condition = ""
            if line.startswith('// extern "C"'):
                value = line.removeprefix("// ")
                name = re.search(r'\*\s+(\w+)\(', value)[1]
                kind, condition = "function", "GameLogic 选择实现项目自定义宿主入口"
            elif not value or value.startswith(("#include", "#pragma", "#if", "#else", "#endif")):
                continue
            elif value.startswith("namespace "):
                namespace = value.split()[1] + "::"
                continue
            elif line == "};":
                owner = ""
                continue
            elif line.startswith("}"):
                namespace = ""
                continue
            elif value.startswith("#define "):
                name, kind = value.split()[1], "macro"
                if "__declspec" in value:
                    condition = "defined(_WIN32)"
                elif "__attribute__" in value:
                    condition = "!defined(_WIN32)"
            elif value.startswith(("struct ", "class ")):
                owner = value.split(":")[0].split("{")[0].split()[-1]
                name, kind = namespace + owner, "type"
                value = value.partition("{")[0].strip()
            elif value.startswith("enum class "):
                name, kind = namespace + value.split()[2], "enum"
            elif value.startswith("using "):
                name, kind = namespace + value.split()[1], "callback"
            elif "constexpr " in value:
                member = value.partition("=")[0].strip().split()[-1].removesuffix("[]")
                name, kind = namespace + (owner + "::" if owner else "") + member, "constant"
            elif owner and (cb := re.search(r"\(\*(\w+)\)\(", value)):
                name, kind = namespace + owner + "::" + cb[1], "callback"
            elif owner and value.startswith(("static ", "virtual ")):
                member = value.partition("(")[0].split()[-1]
                name, kind = namespace + owner + "::" + member, "method"
                value = value.partition("{")[0].strip().rstrip(";") + ";"
            elif owner and (value.endswith(";") or value in ("public:", "}")):
                continue  # fields and the inline Find method body
            else:
                raise ValueError(f"Unrecognized declaration at {source}:{number}: {value}")
            entry = entries.setdefault(name, dict(symbol=name, kind=kind, source=source, signatures=[]))
            entry["signatures"].append(dict(condition=condition, declaration=value, line=number))
    return entries


def net_api(repo, compiler):
    entries = foundation.extract(repo / "GameSprout/Foundation", compiler)
    return {key: batch for (group, key), batch in entries.items() if group == ("NetApi",)}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("domain", choices=["Player", "NetApi"])
    parser.add_argument("--repo", type=Path, default=SITE.parent / "GameSprout")
    parser.add_argument("--compiler", default="clang++")
    args = parser.parse_args()
    root = args.repo.resolve(strict=True)
    if args.domain == "Player":
        apis = player(root).values()
    else:
        apis = (foundation.structural(b) for b in net_api(root, args.compiler).values())
    print(json.dumps([inventory(api) for api in apis], indent=2))
