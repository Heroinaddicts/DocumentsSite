"""独立从当前 Runtime SDK 和公开头提取站点 -expect 清单。

python -B tools/domains/Runtime/inventory.py --check
python -B tools/domains/Runtime/inventory.py --engine ../GameSprout --write

默认以 UTF-8 向标准输出写清单。--check 只读核对已保存的清单、源码位置、
声明、字段及索引收录的 C++ 参数和返回类型。--write 只更新本目录的 expected.json。
"""
import argparse
import json
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
SITE = HERE.parents[2]
API = "GameSprout/GameSproutRuntime/Api/"
NS = "GameSproutRuntime::"
DYNAMIC = "!defined(GAMESPROUT_RUNTIME_STATIC_LINK)"
MSVC = "defined(_WIN32) && defined(_MSC_VER) && " + DYNAMIC
STANDARD = "defined(__cpp_lib_source_location)"
LOCATION = NS + "RuntimeSourceLocation"
SERIALIZE = "GAMESPROUT_SERIALIZE_FIELD"
VISIBILITY = "GAMESPROUT_RUNTIME_PUBLIC_TYPE"
EXPECTED = HERE / "expected.json"


class SDK:
    def __init__(self, engine, compiler):
        self.engine = engine
        sys.path.insert(0, str(engine / "GameSprout/Tools/Developer"))
        import api_contracts
        import sdk_index
        index = sdk_index.generate(clang=compiler)
        api_contracts.bind(index)
        rows = [r for r in index["symbols"] if r["path"].startswith(API)
                and "Internal" not in Path(r["path"]).parts]
        self.bound = sum("parameters" in r for r in rows)
        self.group = defaultdict(list)
        self.children = defaultdict(list)
        self.members = defaultdict(list)
        for row in sorted(rows + list(self.supplement()), key=self.order):
            q = row["qualified"]
            owner = q.rpartition("::")[0]
            if row["kind"] in ("field", "enumerator"):
                self.members[owner].append(row)
            else:
                self.group[q].append(row)
            if owner:
                self.children[owner].append(row)
        if self.members.keys() - self.group.keys():
            raise ValueError("存在未归属的字段或枚举项")

    @lru_cache(None)
    def lines(self, file):
        return (self.engine / file).read_text(encoding="utf-8-sig").splitlines()

    def order(self, r):
        line = self.lines(r["path"])[r["line"] - 1]
        if r["name"] not in line:
            raise ValueError(f'{r["path"]}:{r["line"]} 未找到 {r["name"]}')
        return r["path"], r["line"], line.index(r["name"]), r["signature"]

    def first(self, file, pattern, start=0):
        return next(i for i, line in enumerate(self.lines(file)) if i >= start and pattern in line)

    def supplement(self):
        # SDK 的命名空间过滤不含全局装载辅助、非当前编译条件以及类模板。
        # 这里直接读取这些声明，避免从站点文档反向构造预期清单。
        def add(name, kind, line, signature, condition="", **meta):
            return dict(qualified=name, name=name.split("::")[-1], path=file, line=line+1,
                        kind=kind, signature=signature, condition=condition, **meta)

        def function(i):
            body = " ".join(s.strip() for s in src[i:i+6])
            return body.split(" {", 1)[0].strip().replace("( ", "(")

        file = API + "RuntimeTypeVisibility.h"
        src = self.lines(file)
        variants = [i for i, s in enumerate(src) if s.startswith("#define " + VISIBILITY)]
        tests = ("defined(__clang__)", "!defined(__clang__) && defined(__GNUC__)",
                 "!defined(__clang__) && !defined(__GNUC__)")
        if [src[i-1] for i in variants] != ["#if defined(__clang__)", "#elif defined(__GNUC__)", "#else"]:
            raise ValueError("需要复核公共类型可见性宏的条件分支")
        for i, test in zip(variants, tests, strict=True):
            yield add(VISIBILITY, "macro", i, src[i], test)

        file = API + "RuntimeStateSync.h"
        src = self.lines(file)
        for name in ("PoseBuffer", "FixedStepClock"):
            q = NS + "StateSync::" + name
            i = self.first(file, "class " + name)
            yield add(q, "class", i, "class " + name)
            for j in range(self.first(file, "public:", i)+1, self.first(file, "private:", i)):
                line = src[j].strip()
                if line.startswith("static constexpr double StepSeconds"):
                    yield add(q+"::StepSeconds", "constant", j, line.rstrip(";"))
                if m := re.match(r"^[\w:]+ (\w+)\(.*\).*noexcept \{", line):
                    yield add(q+"::"+m[1], "method", j, function(j))

        file = API + "GameSproutRuntimeExport.h"
        src = self.lines(file)
        i = self.first(file, "* Export(")
        yield add("Export", "function", i, function(i), DYNAMIC)
        i = self.first(file, "GetGameSproutRuntimeMsvcAbi()")
        sig = (src[i-1].strip() + " " + src[i].strip()).removeprefix('extern "C" ')
        yield add("GetGameSproutRuntimeMsvcAbi", "function", i, sig.rstrip(";"), MSVC)
        i = self.first(file, "constexpr unsigned RuntimeMsvcAbi")
        j = self.first(file, "        ;", i)
        yield add(NS+"RuntimeMsvcAbi", "constant", i, "\n".join(s.strip() for s in src[i:j+1]), MSVC)
        i = self.first(file, "#define CreateGameSproutRuntimeFunctionName")
        yield add("CreateGameSproutRuntimeFunctionName", "macro", i, src[i])

        file = API + "GameSproutRuntimeApi.h"
        src = self.lines(file)
        i = self.first(file, "* const _GameObject;")
        yield add(NS+"IComponent::_GameObject", "field", i, src[i].strip().rstrip(";"),
                  type="IGameObject *const")
        i = self.first(file, "void DispatchScriptLifecycle(")
        yield add(NS+"IScript::DispatchScriptLifecycle", "callback", i, function(i))

        file = API + "RuntimeLogApi.h"
        src = self.lines(file)
        i = self.first(file, "struct RuntimeSourceLocation")
        for name in ("current", "file_name", "line"):
            j = self.first(file, name+"(", i)
            yield add(LOCATION+"::"+name, "method", j, function(j), "!"+STANDARD)

    def declaration(self, r):
        kind, name, q = r["kind"], r["name"], r["qualified"]
        sig = r["signature"]
        if kind == "macro":
            return sig if sig.startswith("#") else "#define " + sig
        if q in ("CreateGameSproutRuntime", "GetGameSproutRuntimeAbiVersion", "GetGameSproutRuntimeMsvcAbi"):
            sig = 'extern "C" ' + sig
        if kind not in ("class", "struct", "enum"):
            return sig.rstrip(";")+";"
        src = self.lines(r["path"])
        i = r["line"] - 1
        text = " ".join(src[i:i+5])
        pattern = rf"\b{kind}(?:\s+class)?\s+(?:{VISIBILITY}\s+)?{name}\b[^;{{]*"
        head = " ".join(re.search(pattern, text)[0].split())
        if src[i-1].strip().startswith("template<"):
            head = src[i-1].strip()+"\n"+head
        if kind == "enum":
            return head+" {\n    "+",\n    ".join(c["signature"] for c in self.members[q])+"\n};"
        body = []
        access = "private" if kind == "class" else "public"
        if kind == "class" and re.match("^I[A-Z]", name):
            for line in src[i:i+10]:
                if "~"+name+"()" in line and "virtual" in line:
                    body.extend(["public:", "    "+line.split("{")[0].strip().rstrip(";")+";"])
                    access = "public"
                    break
        if name == "IScript":
            body.append("    using IComponent::IComponent;")
        for c in self.children[q]:
            if c["kind"] == "enumerator":
                continue
            scope = "protected" if c["kind"] == "callback" else "public"
            if access != scope:
                body.append(scope+":")
                access = scope
            body.append("    "+self.declaration(c).replace("\n", "\n    "))
        return head+(" {\n"+"\n".join(body)+"\n};" if body else ";")

    def variants(self, q):
        group = self.group[q]
        multi = len({r["path"] for r in group}) > 1
        for r in group:
            cond = r.get("condition", "")
            if q in ("GetGameSproutRuntimeAbiVersion", NS+"RuntimeLoadError"):
                cond = DYNAMIC
            if multi:
                cond = r["path"].removeprefix(API)
            if q == LOCATION:
                cond = STANDARD
            elif q == SERIALIZE:
                cond = "defined(__clang__)"
            yield r["line"], dict(condition=cond, declaration=self.declaration(r))
        if q == LOCATION:
            i = self.first(r["path"], "struct RuntimeSourceLocation")
            body = "\n".join("    "+self.declaration(c) for c in self.children[q])
            yield i+1, dict(condition="!"+STANDARD, declaration="struct RuntimeSourceLocation {\n"+body+"\n};")
        if q == SERIALIZE:
            i = self.first(r["path"], "#define "+SERIALIZE, r["line"])
            yield i+1, dict(condition="!defined(__clang__)", declaration=self.declaration(r))

    def inventory(self):
        for q, group in self.group.items():
            r = group[0]
            kind = {"class":"type", "struct":"type", "constructor":"method"}.get(r["kind"], r["kind"])
            yield dict(project="GameSprout", language="C++", symbol=q, kind=kind,
                       source=r["path"], signatures=[s for _,s in self.variants(q)])


    @staticmethod
    def arguments(r):
        args = r["signature"].split(r["name"]+"(", 1)[1]
        start = depth = 0
        for i, token in enumerate(args):
            if not depth and token in ",)":
                if arg := args[start:i].strip():
                    yield arg.partition("=")[2].strip() or None
                if token == ")":
                    return
                start = i+1
            elif token in "({[<":
                depth += 1
            elif token in ")}]>":
                depth -= 1
        raise ValueError(r["signature"])

    @staticmethod
    def returns(r):
        if r["kind"] == "constructor":
            return []
        left = r["signature"].split(r["name"]+"(", 1)[0]
        left = re.sub(r"^template<.*?>\s+(?:requires .*?>\s+(?=void ))?", "", left)
        return [re.sub(r"\b(?:inline|virtual|constexpr|static|GAMESPROUT_RUNTIME_API|GAMESPROUT_RUNTIME_CALL)\b", "", left).strip()]

    @staticmethod
    def member(r):
        sig = r["signature"]
        value = sig.partition("=")[2].strip()
        if r["kind"] == "enumerator":
            return r["name"], "", value or str(r["value"])
        if not value and "{" in sig:
            value = sig[sig.index("{"):]
        return r["name"], r["type"], value

    def verify(self, expected):
        docs = {}
        for path in (SITE / "Documents/GameSprout/Runtime").rglob("*.json"):
            if path.name == "_meta.json":
                continue
            v = json.loads(path.read_text(encoding="utf-8"))["api"]["C++"]
            q = v["symbol"]
            if q in docs:
                raise ValueError(f"重复符号 {q}")
            docs[q] = v
        if missing := docs.keys() ^ self.group.keys():
            raise ValueError(f"源码与站点符号差异 {sorted(missing)}")
        for item in expected:
            q = item["symbol"]
            v = docs[q]
            group = self.group[q]
            for key in ("kind", "source"):
                if v[key] != item[key]:
                    raise ValueError(f"{q} 的 {key} 不符")
            if v["header"] != item["source"].removeprefix(API):
                raise ValueError(f"{q} 的头文件不符")
            for i, (sig, (line, declaration)) in enumerate(zip(v["signatures"], self.variants(q), strict=True)):
                if sig["line"] != line or any(sig[k] != x for k,x in declaration.items()):
                    raise ValueError(f"{q} 第 {i+1} 项签名或行号不符")
                if i >= len(group) or "parameters" not in group[i]:
                    continue
                r = group[i]
                actual = [(p["name"], p["type"], p["defaultValue"], p["required"]) for p in sig["parameters"]]
                params = [(p["name"], p["type"], default, default is None)
                          for p,default in zip(r["parameters"], self.arguments(r), strict=True)]
                if params != actual or self.returns(r) != [x["type"] for x in sig["returns"]]:
                    raise ValueError(f"{q} 第 {i+1} 项参数或返回类型不符")
            members = [(m["name"], m["type"], m["value"]) for m in v["members"]]
            if members != [self.member(f) for f in self.members[q]]:
                raise ValueError(f"{q} 的成员名、类型或取值不符")
        print(f"Runtime 核对通过，共 {len(docs)} 个符号、{sum(len(v['signatures']) for v in docs.values())} 条声明、"
              f"{sum(map(len,self.members.values()))} 个成员，另核对 SDK 索引中 {self.bound} 条调用签名的参数和返回类型。")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", type=Path, default=SITE.parent / "GameSprout")
    parser.add_argument("--clang", default="clang++")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true")
    mode.add_argument("--write", action="store_true")
    args = parser.parse_args()
    sdk = SDK(args.engine.resolve(), args.clang)
    rows = list(sdk.inventory())
    if args.check:
        if json.loads(EXPECTED.read_text(encoding="utf-8")) != rows:
            raise ValueError("expected.json 与 SDK 不一致，请先核对源码变化")
        sdk.verify(rows)
    else:
        payload = (json.dumps(rows, ensure_ascii=False, indent=2)+"\n").encode("utf-8")
        if args.write:
            EXPECTED.write_bytes(payload)
        else:
            sys.stdout.buffer.write(payload)


if __name__ == "__main__":
    main()
