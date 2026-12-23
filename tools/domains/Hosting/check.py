"""Audit Hosting from the SDK header, registered Go RPCs and pinned DebugHost header.

Run from DocumentsSite: python -B tools/domains/Hosting/check.py
Use --inventory to emit only the independent source list for the combined audit.
"""

import argparse
import json
from pathlib import Path
import re
import subprocess
import tempfile


def row(source, symbol, kind, declaration=None, condition=""):
    signatures = [] if declaration is None else [dict(condition=condition, declaration=declaration)]
    return dict(project="GameSprout", language="RPC" if declaration is None else "C++",
                source=source, symbol=symbol, kind=kind, signatures=signatures)


def sdk(repo):
    source = "HostingSDK/Cpp/SDKExport.h"
    text = (repo / source).read_text(encoding="utf-8")
    for match in re.finditer(r"^#define (\w+) .+$", text, re.M):
        yield row(source, match[1], "macro", match[0])
    for match in re.finditer(r"^typedef (struct|enum) (\w+) \{.*?^\} \2;", text, re.M | re.S):
        kind = "type" if match[1] == "struct" else "enum"
        yield row(source, match[2], kind, match[0])
        for member in re.finditer(r"^    (.*?\(__cdecl \*(\w+)\)[^;]*;|HostingRequest (\w+);)$",
                                  match[0], re.M):
            yield row(source, match[2] + "::" + (member[2] or member[3]), "method", member[1])
    for match in re.finditer(r"^typedef struct (\w+) \1;", text, re.M):
        yield row(source, match[1], "type", match[0])
    for match in re.finditer(r"^typedef .*?\(__cdecl \*(\w+)\)[^;]*;", text, re.M):
        kind = "callback" if match[1] == "HostingCallback" else "alias"
        yield row(source, match[1], kind, match[0])
    for match in re.finditer(r"^.+ __cdecl (\w+)\([^;]*;", text, re.M):
        yield row(source, match[1], "function", match[0])


def services(repo):
    for path in sorted((repo / "HostingServices").glob("*/*.go")):
        if path.name.endswith("_test.go"):
            continue
        text = path.read_text(encoding="utf-8")
        catalog = re.search(r'rpc\.NewCatalog\("(\w+)"\)', text)
        for action, name in re.findall(r'rpc\.(Register|Publish)\([^,]+,\s*"(\w+)"', text):
            if not catalog:
                raise ValueError(f"Check service for {path} and {name}")
            yield row(path.relative_to(repo).as_posix(), catalog[1] + "." + name,
                      "request" if action == "Register" else "subscribe")


def debug_host(repo, engine):
    bundle = engine / "GameSprout/Tools/HostingBundle"
    script = (bundle / "bundle_sources.py").read_text(encoding="utf-8")
    revision = re.search(r'^HOSTING = "([a-f0-9]{40}):Backup"$', script, re.M)[1]
    path = "Backup/sdk/cpp/include/GameSproutHosting/DebugHost.hpp"
    patch = (bundle / "debug_players.patch").read_text(encoding="utf-8")
    if "DebugHost.hpp" in patch or "debug_players.patch" not in script:
        raise ValueError("Recheck DebugHost extraction and patched declarations")
    header = subprocess.check_output(["git", "-C", repo, "show", revision + ":" + path]).decode()
    namespace = re.search(r"namespace ([\w:]+) \{", header)[1]
    for match in re.finditer(r"^inline constexpr \S+ (\w+).*$", header, re.M):
        yield row(f"GameSproutHosting@{revision}/{path}", namespace + "::" + match[1],
                  "constant", match[0], "远程 Windows 调试包，应用 GameSprout/Tools/HostingBundle/debug_players.patch")


def check_counts(root):
    bounds = {"requiredPlayers": ("1", ""), "maxPlayers": ("0", "1073741824"), "players": ("0", "")}
    for path in sorted(root.glob("*/*.json")):
        rpc = json.loads(path.read_bytes()).get("api", {}).get("RPC")
        if rpc is None:
            continue
        for key in ("request", "response", "event"):
            expected = set()
            if key == "request" and rpc["method"] in ("Allocate", "CancelAllocation", "Start"):
                expected.add("requiredPlayers")
                if rpc["method"] == "Start":
                    expected.add("maxPlayers")
            if key == "response" and rpc["method"] in ("Resolve", "QueryBuild"):
                expected.add("profiles[].maxPlayers" if rpc["method"] == "QueryBuild" else "maxPlayers")
            if rpc["service"] in ("HostingCenter", "HostingMonitor") and key == (
                    "event" if rpc["kind"] == "subscribe" else "response"):
                expected.update(("players", "maxPlayers"))
            sample = json.loads(rpc["example" + key.title()] or "{}")
            for field in rpc[key]:
                name = field["name"].split(".")[-1]
                if name not in bounds:
                    continue
                if (field["name"] not in expected or field["type"] != "int" or
                        not field["required"] or field["defaultValue"] is not None or
                        (field["min"], field["max"]) != bounds[name]):
                    raise ValueError(f"{path}: invalid {key} field {name}")
                expected.remove(field["name"])
                if name == "maxPlayers" and not sample.get("profiles", [sample]):
                    raise ValueError(f"{path}: missing profile example")
                for obj in sample.get("profiles", [sample]):
                    if type(obj.get(name)) is not int or obj[name] < int(field["min"]):
                        raise ValueError(f"{path}: invalid {key} example for {name}")
                    if name == "maxPlayers" and obj[name] != 0:
                        raise ValueError(f"{path}: expected explicit zero in {key}")
            if expected:
                raise ValueError(f"{path}: missing {key} fields {expected}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=Path("../GameSproutHosting"))
    parser.add_argument("--engine", type=Path, default=Path("../GameSprout"))
    parser.add_argument("--inventory", action="store_true")
    args = parser.parse_args()
    rows = [*sdk(args.source), *services(args.source), *debug_host(args.source, args.engine)]
    inventory = json.dumps(rows, indent=2)
    if args.inventory:
        print(inventory)
    else:
        check_counts(Path("Documents/GameSprout/Hosting"))
        with tempfile.TemporaryDirectory(prefix="hosting-audit-") as folder:
            expected = Path(folder) / "expected.json"
            expected.write_text(inventory, encoding="utf-8")
            subprocess.run(["go", "run", ".", "-audit", "GameSprout/Hosting", "-expect", expected], check=True)
