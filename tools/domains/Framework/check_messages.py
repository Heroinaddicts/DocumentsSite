"""Read-only check for Framework custom messages, admission and stable IDs.

Run from DocumentsSite: python -B tools/domains/Framework/check_messages.py
Use --inventory to print the scoped source inventory, not a full-domain -expect.
Public SDK entry points only. Detail services, generated bindings and unrelated
scene/object APIs are outside this change. No site index or build is required.
"""
import json
from pathlib import Path
import re
import sys

SITE = Path(__file__).resolve().parents[3]
SRC = Path("GameSprout/GameSproutFramework/Api/GameSproutFramework")
DOC = SITE / "Documents/GameSprout/Framework"
SDK = SITE.parent / "GameSprout" / SRC
# Targets are scoped by their declaring C++ type, never by document filenames.
SCOPE = {
    "Messages": {"": "MaxMessagePayloadBytes MaxMessageDispatchCount MaxMessageDispatchBytes "
                     "fOnServerMessageCallback fOnClientMessageCallback"},
    "Scripts": {
        "ServerScript": "fOnClientMessageCallback BindPlayerEvents UnbindPlayerEvents PlayerConnected "
                        "PlayerDisconnected PlayerReconnected RegistClientMessage UnregistClientMessage SendToClient Broadcast",
        "ClientScript": "fOnServerMessageCallback RegistServerMessage UnregistServerMessage SendToServer",
    },
    "Players": {
        "PlayerHandle": "operator==",
        "PlayerView": "Find",
        "ServerPlayers": "FindByPlayerId PlayerId",
        "ClientPlayers": "LocalPlayerId",
    },
    "Replication": {
        "PeerTicket": "operator==",
        "ReplicationSession": "BeginServer BeginClient Reset AddPeer IsCurrentPeer AdmitPeer CommitPeer RemovePeer "
                              "DrainPeers Build Ack HasPendingFrame BuildPlayerFrame ApplyPlayerFrame RosterReady "
                              "HasPlayerPages LocalPlayerId IsCustomFrame BuildCustomFrame CommitCustomFrame "
                              "ApplyCustomFrame DispatchMessages ApplyInputFrame ApplyRequestFrame BuildReplyFrame",
    },
    "ReplicationApi": {"": "ReplicationModuleVersion"},
}
TYPES = {"PeerTicket", "PlayerHandle", "ServerPlayers", "ClientPlayers", "PlayerView",
         "ServerScript", "ClientScript", "ReplicationSession"}
EVENTS = {"PlayerConnected", "PlayerDisconnected", "PlayerReconnected"}


def declarations():
    """Extract the header text and line numbers for the named declarations."""
    rows = {}
    for module, groups in SCOPE.items():
        source = SRC / (module + ".h")
        text = (SDK / source.name).read_text(encoding="utf-8-sig")
        if module == "Players" and re.search(r"\bMaxPlayers\b", text):
            raise ValueError("Recheck the SDK player limit contract")
        guard = re.search(r"^#if (!defined\(GAMESPROUT_SCHEMA_SCAN\).*)", text, re.M)
        condition = guard[1].strip() if guard else ""

        def add(name, kind, start, fragment):
            short = re.sub(r"\s+", " ", fragment.strip())
            item = rows.setdefault(name, dict(source=source.as_posix(), kind=kind,
                                              symbol="GameSproutFramework::" + name, signatures=[]))
            item["signatures"].append(dict(line=text.count("\n", 0, start) + 1,
                                           condition=condition, declaration=short))

        for owner, members in groups.items():
            region_start, region_end = 0, len(text)
            if owner in TYPES:
                heads = list(re.finditer(
                    rf"^(?:template<[^\n]*?>\s+)?(?:class|struct) {owner}\b[^\{{;]*(?:\{{|;)", text, re.M))
                if not heads:
                    raise ValueError(owner)
                for h in heads:
                    fragment = h[0].rstrip("{").rstrip()
                    add(owner, "type", h.start(), fragment)
                    if not h[0].endswith(";") and (len(heads) == 1 or "<void>" in fragment):
                        region_start = h.end()
                        region_end = text.index("\n};", region_start)
            names = members.split()
            if owner == "PlayerHandle":
                names.append("operator bool")
            for name in names:
                target = owner + "::" + name if owner else name
                if name.startswith("fOn"):
                    kind = "alias" if owner else "callback"
                    pattern = rf"^ *using {name}\s*=\s*[^;]+;"
                elif not owner:
                    kind = "constant"
                    pattern = rf"^inline constexpr [^;\n]+\s{name} = [^;]+;"
                else:
                    kind = "callback" if name in EVENTS else "method"
                    pattern = (rf"^    (?:\[\[nodiscard\]\] )?(?:virtual |static |explicit )?"
                               rf"(?:bool |void |std::uint64_t |PlayerHandle )?{re.escape(name)}\([^;{{}}]*?\)"
                               rf"(?: const)?(?: noexcept)?(?: = default)?\s*(?:;|\{{)")
                for m in re.compile(pattern, re.M).finditer(text, region_start, region_end):
                    fragment = m[0]
                    if fragment.endswith("{"):
                        fragment = fragment[:-1].strip() + ";"
                    add(target, kind, m.start(), fragment)
                if target not in rows:
                    raise ValueError(f"Missing SDK declaration: {target}")
    return rows


def parameters(signature):
    """Read simple parameters used by this SDK subset only, including callbacks."""
    d = signature["declaration"]
    if "(" not in d or "class " in d or "struct " in d:
        return []
    fields = d.split("(", 1)[1].rsplit(")", 1)[0]
    if not fields:
        return []
    items = []
    for part in fields.split(", "):
        raw, _, default = part.partition(" = ")
        typ, sep, name = raw.rpartition(" ")
        named = sep and not name.endswith("&")
        items.append((typ if named else raw, name if named else "", default or None))
    return items


def main():
    records = declarations()
    if sys.argv[1:] == ["--inventory"]:
        print(json.dumps([dict(project="GameSprout", language="C++", kind=r["kind"],
                               symbol=r["symbol"], source=r["source"],
                               signatures=[dict(condition=s["condition"], declaration=s["declaration"])
                                           for s in r["signatures"]]) for r in records.values()], indent=2))
        return
    if sys.argv[1:]:
        raise SystemExit("Expected no arguments or --inventory")
    pages = {}
    for path in DOC.rglob("*.json"):
        data = path.read_text(encoding="utf-8")
        if "MaxPlayers" in data:
            raise ValueError(f"Stale reference in {path}")
        api = json.loads(data).get("api", {}).get("C++")
        if api:
            pages[api["symbol"]] = api
    for name, record in records.items():
        api = pages[record["symbol"]]
        if api["kind"] != record["kind"] or api["source"] != record["source"]:
            raise ValueError(name + " origin")
        if api["header"] != "GameSproutFramework/" + Path(record["source"]).name:
            raise ValueError(name + " include")
        for expected, signature in zip(record["signatures"], api["signatures"], strict=True):
            if any(signature[key] != value for key, value in expected.items()):
                raise ValueError(name + " declaration")
            actual = [(p["type"], p["name"], p["defaultValue"]) for p in signature["parameters"]]
            if actual != parameters(expected):
                raise ValueError(name + " parameters")
    count = sum(len(r["signatures"]) for r in records.values())
    print(f"Scoped SDK check: {len(records)} C++ entries / {count} declarations in {len(SCOPE)} headers.")


if __name__ == "__main__":
    main()
