"""只读比较发布提交、发布工作区、开发提交和开发工作区。见 docs/validation/release-baseline.md。"""

import argparse
from collections import Counter
from dataclasses import replace
import hashlib
import io
from pathlib import Path
import subprocess
import sys


LINKS = ("Foundation", "GRHI")
EXTENSIONS = (".h", ".hpp", ".hh", ".hxx", ".inl", ".ipp", ".inc", ".ixx", ".h.in", ".hpp.in")
ROOTS = {
    "Foundation/FoundationApi/": "Foundation",
    "Foundation/LocalTcp/include/": "Foundation",
    "GRHI/GRHIApi/": "GRHI",
    "GameSproutFramework/Api/": "Framework",
    "GameSproutRuntime/Api/": "Runtime",
    "GameSproutPlayer/Api/": "Host",
    "GameSproutEditor/Api/": "Editor",
    "Module/Interface/": "Module",
    "View/Interface/": "View",
}


def domain(path):
    if path == "GPhysics/GPhysics.h":
        return "GPhysics"
    if path.startswith("Foundation/Utils/") and path.count("/") == 2 and path.endswith(".hpp"):
        if not path.endswith(("/SafeString-Posix.hpp", "/SafeString-Windows.hpp")):
            return "Foundation"
    if not path.startswith("GameSproutRuntime/Api/Internal/"):
        for prefix, name in ROOTS.items():
            if path.startswith(prefix):
                return name
    return "other"


def git(root, *args, data=None):
    return subprocess.run(
        ["git", "--no-optional-locks", "--no-lazy-fetch", "--no-replace-objects",
         "-C", str(root), *args], input=data, stdout=subprocess.PIPE, check=True
    ).stdout


def names(root, prefix):
    raw = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", prefix or ".")
    for item in raw.split(b"\0"):
        path = item.decode()
        if path.lower().endswith(EXTENSIONS):
            yield path


def workspace(root, prefix):
    if Path(git(root, "rev-parse", "--show-toplevel").decode().strip()).resolve() != root:
        raise ValueError(f"未定位独立仓库 {root}")
    result = {}
    for path in names(root, prefix):
        file = root / path
        if file.is_symlink() or not file.resolve().is_relative_to(root):
            raise ValueError(f"头文件路径异常 {file}")
        if file.is_file():  # 已跟踪但在工作区删除的文件不计入
            result[path.removeprefix(prefix)] = file.read_bytes().replace(b"\r\n", b"\n")
    return result


def committed(root, tree, links):
    files = {}
    for item in git(root, "ls-tree", "-rz", tree).split(b"\0"):
        if not item:
            continue
        meta, raw = item.split(b"\t", 1)
        mode, _, oid = meta.split()
        path = raw.decode()
        if mode == b"160000":
            links[path] = oid.decode()
        elif path.lower().endswith(EXTENSIONS):
            if mode not in (b"100644", b"100755"):
                raise ValueError(f"非常规头文件 {path}")
            files[path] = oid
    stream = io.BytesIO(git(root, "cat-file", "--batch", data=b"".join(x + b"\n" for x in files.values())))
    result = {}
    for path, oid in files.items():
        found, kind, size = stream.readline().split()
        body = stream.read(int(size))
        if found != oid or kind != b"blob" or len(body) != int(size) or stream.read(1) != b"\n":
            raise ValueError(f"无法读取 {path}")
        result[path] = body.replace(b"\r\n", b"\n")
    return result


def snapshot(root, revision, development):
    root = root.resolve(strict=True)
    sha = git(root, "rev-parse", "--verify", "--end-of-options", revision + "^{commit}").decode().strip()
    print(root, sha)
    links = {}
    tree = committed(root, sha + ":GameSprout", links)
    if set(links) != (set(LINKS) if development else set()):
        raise ValueError(f"非预期 gitlink {links}")
    work = workspace(root, "GameSprout/")
    for name, oid in links.items():
        sub = root / "GameSprout" / name
        print(name, "gitlink", oid, "HEAD", git(sub, "rev-parse", "HEAD").decode().strip())
        nested = {}
        headers = committed(sub, oid, nested)
        if nested:
            raise ValueError(f"未展开嵌套 gitlink {nested}")
        tree.update((name + "/" + k, v) for k, v in headers.items())
        work.update((name + "/" + k, v) for k, v in workspace(sub, "").items())
    return tree, work


def summary(label, files):
    counts = Counter(map(domain, files))
    digest = hashlib.sha256()
    for path in sorted(files):
        if domain(path) != "other":
            digest.update(path.encode() + b"\0" + files[path] + b"\0")
    print(label, "全部", len(files), "接口头", len(files) - counts["other"], digest.hexdigest())
    print(" ", " ".join(f"{k}={v}" for k, v in sorted(counts.items())))
    # 与开发仓 Tools/Developer/sdk_index.py 的 sdk_hash 顺序一致，含 Runtime/Internal。
    sdk = hashlib.sha256()
    for root in ("GameSproutRuntime/Api/", "GameSproutPlayer/Api/"):
        for path in sorted(files):
            if path.startswith(root) and path.endswith(".h"):
                sdk.update(b"GameSprout/" + path.encode() + b"\0" + files[path] + b"\0")
    print("  Runtime + Host SDK", sdk.hexdigest())


def compare(label, old, new, show_all):
    delta = [(p, "+" if p not in old else "-" if p not in new else "~")
             for p in sorted(old.keys() | new.keys()) if old.get(p) != new.get(p)]
    print(label, "全部", len(delta), "接口头", sum(domain(p) != "other" for p, _ in delta))
    for path, op in delta:
        if show_all or domain(path) != "other":
            print(" ", op, domain(path), path)


def foundation_declarations(release, dev, compiler):
    # 使用站点自身的分组和重载规则，不从录入的 JSON 反推预期结果。
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
    from foundation import extract

    inventories = []
    for root in (release, dev):
        rows = extract(root.resolve() / "GameSprout/Foundation", compiler)
        if not rows:
            raise ValueError(f"{root} 未提取到 Foundation 声明")
        print(root, "Foundation 符号组", len(rows), "声明", sum(map(len, rows.values())))
        inventories.append({k: [replace(e, line=0) for e in batch] for k, batch in rows.items()})
    a, b = inventories
    changes = [k for k in sorted(a.keys() | b.keys()) if a.get(k) != b.get(k)]
    print("两工作区 Foundation 声明差异（忽略行号）", len(changes))
    for group, symbol in changes:
        print(" ", "/".join(group), symbol)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", type=Path, required=True)
    parser.add_argument("--dev", type=Path, required=True)
    parser.add_argument("--release-rev", default="HEAD")
    parser.add_argument("--dev-rev", default="HEAD")
    parser.add_argument("--all", action="store_true", help="同时列出接口目录以外的差异")
    parser.add_argument("--clang", help="另用指定的 clang++ 对比两工作区 Foundation 声明")
    args = parser.parse_args()
    rc, rw = snapshot(args.release, args.release_rev, False)
    dc, dw = snapshot(args.dev, args.dev_rev, True)
    for label, files in (("发布提交", rc), ("发布工作区", rw), ("开发提交", dc), ("开发工作区", dw)):
        summary(label, files)
    for label, old, new in (("发布提交 → 开发工作区", rc, dw), ("发布工作区 → 开发工作区", rw, dw),
                            ("发布提交 → 发布工作区", rc, rw), ("开发提交 → 开发工作区", dc, dw)):
        compare(label, old, new, args.all)
    if args.clang:
        foundation_declarations(args.release, args.dev, args.clang)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.CalledProcessError) as exc:
        sys.exit(f"比对未完成，{exc}")
