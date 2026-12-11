#!/usr/bin/env python3
"""Feeder of the Коворкинг view.

The view runs in a sandbox and cannot reach the runtime's API, so this script does: every few seconds it lists the chats
of the machine whose agent is on, with their state and writes the snapshot to <dir>/.coworking/agents.json, which the view reads.

    python3 feeder.py --dir ~/project            # the folder of the chat where the view is open (repeatable)
    python3 feeder.py --dir ~/project --once     # one snapshot, to check

The CLI token is read from the runtime's data folder and only sent to 127.0.0.1; it is never printed or written.
"""
import argparse
from collections import OrderedDict
import json
import os
import sys
import time
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # ymusic.py beside it, also under python3 -I
import ymusic  # noqa: E402
import summary  # noqa: E402

DATA = os.environ.get("HARNESSLY_DATA_DIR") or os.path.expanduser("~/.harnessly")
DISK_IO_VERSION = 1



def first_text(v, keys=("question", "text", "prompt", "title", "message", "tool", "toolName", "name"), depth=0):
    """The first words found in a question or a permission record, whatever its shape."""
    if depth > 4:
        return None
    if isinstance(v, str):
        return v.strip() or None
    if isinstance(v, dict):
        for k in keys:
            t = v.get(k)
            if isinstance(t, str) and t.strip():
                return t.strip()
        for t in v.values():
            r = first_text(t, keys, depth + 1)
            if r:
                return r
    if isinstance(v, list):
        for t in v:
            r = first_text(t, keys, depth + 1)
            if r:
                return r
    return None


def asking(rec, cv):
    """What a waiting agent waits for, in a few words: its question, or the tool it asks to use."""
    try:
        q = first_text(rec.get("questions"))
        if q:
            return ("вопрос", q[:200])
        p = first_text(rec.get("permissions"))
        if p:
            return ("разрешение", p[:200])
        g = first_text(cv.get("gate"))
        return ("ждёт", (g or "")[:200])
    except Exception:
        return None

def read(name):
    with open(os.path.join(DATA, name)) as f:
        return f.read().strip()


class Runtime:
    def __init__(self):
        self.base = "http://127.0.0.1:" + read("port")
        self.token = read("cli-token")

    def get(self, path, **query):
        url = self.base + path + ("?" + urllib.parse.urlencode(query) if query else "")
        req = urllib.request.Request(url, headers={"x-cli-token": self.token})
        with urllib.request.urlopen(req, timeout=5) as r:
            return json.load(r)


# "idle" and "ready" are both an agent at its prompt: alive, waiting for a message
LIVE = {"working": "busy", "starting": "busy", "waiting-question": "needs", "waiting-permission": "needs", "ready": "idle",
        "idle": "idle"}


class JSONCache:
    """Cache unchanged records; inode/ctime also detect atomic replacements."""

    def __init__(self, limit=512):
        self.limit = limit
        self.entries = OrderedDict()

    @staticmethod
    def signature(stat):
        return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns)

    def load(self, path):
        try:
            before = self.signature(os.stat(path))
            saved = self.entries.get(path)
            if saved is not None and saved[0] == before:
                self.entries.move_to_end(path)
                return saved[1]
            with open(path) as f:
                data = json.load(f)
            after = self.signature(os.stat(path))
            if before == after:
                self.entries[path] = (after, data)
                self.entries.move_to_end(path)
                while len(self.entries) > self.limit:
                    self.entries.popitem(last=False)
            else:
                self.entries.pop(path, None)
            return data
        except (OSError, ValueError):
            self.entries.pop(path, None)
            return None


_RECORDS = JSONCache()


def load(path):
    return _RECORDS.load(path)


def snapshot(rt):
    """The chats of this machine whose agent is on. The live state comes from the runtime (/api/cli/peers); the details
    the runtime has no CLI route for (project, provider, an open question, an unread answer) from its records in
    <data>/v2: read only, and a record the runtime is writing at that moment is skipped until the next snapshot."""
    live = {}
    for c in rt.get("/api/cli/peers", remote="0").get("chats", []):
        live[c.get("conversationId")] = c

    projects = {p["id"]: p.get("name") or os.path.basename(p.get("path", "")) for p in (load(os.path.join(DATA, "v2", "projects.json")) or [])
                if isinstance(p, dict) and p.get("id")}

    agents, asleep, sleepers = [], 0, []
    folder = os.path.join(DATA, "v2", "convs")
    for name in sorted(os.listdir(folder)) if os.path.isdir(folder) else []:
        rec = load(os.path.join(folder, name))
        if not rec or rec.get("deletedAt") or not isinstance(rec.get("conv"), dict):
            continue
        cv = rec["conv"]
        peer = live.get(cv.get("id"))
        k = (cv.get("state") or {}).get("k")
        kind = LIVE.get(k)
        if peer and peer.get("state") == "busy" and kind not in ("busy", "needs"):
            kind = "busy"
        if peer and peer.get("state") == "gone":
            kind = None
        if kind is None:
            asleep += 1
            pid = cv.get("projectId")
            sleepers.append({  # for an empty desk's «посадить сюда чат»
                "id": cv.get("id"), "title": (peer or {}).get("title") or cv.get("title") or "Без названия",
                "project": pid, "provider": cv.get("provider") or "agent",
                "workspace": projects.get(pid) or os.path.basename(cv.get("cwd") or "") or "Без проекта",
                "at": cv.get("lastPromptAt") or cv.get("lastActivityAt") or cv.get("createdAt") or 0,
            })
            continue
        if cv.get("gate") or rec.get("questions") or rec.get("permissions"):
            kind = "needs"
        turn = cv.get("lastTurn") or {}
        if kind == "idle" and (turn.get("endedAt") or 0) > (cv.get("seenAt") or 0):
            kind = "review"
        pid = cv.get("projectId")
        agents.append({
            "id": cv.get("id"),
            "workspaceId": pid or cv.get("cwd") or "-",
            "workspace": projects.get(pid) or os.path.basename(cv.get("cwd") or "") or "Без проекта",
            "name": (peer or {}).get("title") or cv.get("title") or "Без названия",
            "provider": cv.get("provider") or "agent",
            "state": kind,
            "since": (cv.get("state") or {}).get("since"),
            "lastActivityAt": cv.get("lastActivityAt"),
            # for the board: what the agent said last, how long and how busy its turn was, what it asks
            "snippet": (turn.get("snippet") or "")[:280],
            "turn": {"status": turn.get("status"), "startedAt": turn.get("startedAt"), "endedAt": turn.get("endedAt"),
                     "tools": turn.get("toolCount") or 0},
            "model": ((cv.get("model") or {}).get("id") if isinstance(cv.get("model"), dict) else None),
            "ask": asking(rec, cv) if kind == "needs" else None,
            # for the summary (summary.py), taken off before the snapshot is written
            "_t": rec.get("transcriptPath"),
            "_k": "%s:%s" % (turn.get("id"), turn.get("endedAt")),
        })
    agents.sort(key=lambda a: -(a.get("lastActivityAt") or 0))
    sleepers.sort(key=lambda c: -c["at"])
    return {"updatedAt": int(time.time() * 1000), "agents": agents, "asleep": asleep, "sleepers": sleepers[:400],
            "projects": [{"id": k, "name": v} for k, v in sorted(projects.items(), key=lambda kv: kv[1].lower())]}


def write(dirs, data, ym=None, *, ym_state=None):
    body = json.dumps(data, ensure_ascii=False, indent=1)
    # The app's own storage (scope install, key "snapshot"): the view reads it on its own page too, where there is no
    # chat and so no workspace files. The runtime keeps an area as one JSON object of keys in this file.
    area = os.path.join(DATA, "apps", "storage", "klodik.coworking", "install")
    os.makedirs(area, exist_ok=True)
    tmp = os.path.join(area, ".area.json.tmp")
    with open(tmp, "w") as f:
        area_data = {"snapshot": data}
        if ym is not None:
            area_data["ym"] = ym.snapshot() if ym_state is None else ym_state
        json.dump(area_data, f, ensure_ascii=False)
    os.replace(tmp, os.path.join(area, "area.json"))
    for d in dirs:
        folder = os.path.join(d, ".coworking")
        os.makedirs(folder, exist_ok=True)
        tmp = os.path.join(folder, ".agents.json.tmp")
        with open(tmp, "w") as f:
            f.write(body)
        os.replace(tmp, os.path.join(folder, "agents.json"))


class SnapshotWriter:
    """Publish changes on the next poll; keep a heartbeat below the UI's 15s limit."""

    def __init__(self, heartbeat=5.0, clock=time.monotonic):
        self.heartbeat = heartbeat
        self.clock = clock
        self.last_body = None
        self.last_write = None

    def publish(self, dirs, data, ym=None, *, force=False):
        music = ym.snapshot() if ym is not None else None
        meaningful = {"snapshot": {k: v for k, v in data.items() if k != "updatedAt"}}
        if ym is not None:
            meaningful["ym"] = music
        body = json.dumps(meaningful, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
        now = self.clock()
        if (not force and body == self.last_body and self.last_write is not None
                and now - self.last_write < self.heartbeat):
            return False
        write(dirs, data, ym, ym_state=music)
        self.last_body = body
        self.last_write = now
        return True


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--dir", action="append", help="also write .coworking/agents.json into this workspace folder (repeatable; the view reads the app storage first)")
    ap.add_argument("--every", type=float, default=2.0, help="seconds between snapshots")
    ap.add_argument("--once", action="store_true")
    args = ap.parse_args()
    dirs = [os.path.abspath(os.path.expanduser(d)) for d in (args.dir or [])]

    writer = SnapshotWriter()
    rt = Runtime()
    ym = ymusic.start(DATA)  # Яндекс Музыка when YM_TOKEN is set (harnessly secret run)
    sums = None if args.once else summary.start()  # what each chat is about, by the cheapest model
    while True:
        try:
            data = snapshot(rt)
            for a in data["agents"]:
                path, key = a.pop("_t", None), a.pop("_k", None)
                if sums:
                    sums.ask(a["id"], path, key, a["state"] == "busy")
                    a["summary"], a["summaryAt"] = sums.get(a["id"])
            writer.publish(dirs, data, ym, force=args.once)
            if args.once:
                by = {}
                for a in data["agents"]:
                    by[a["state"]] = by.get(a["state"], 0) + 1
                print("%d on %s, %d asleep -> %s" % (len(data["agents"]), by, data["asleep"], ", ".join(dirs)))
                return
        except Exception as e:
            print("feeder: %s" % e, file=sys.stderr)
            if args.once:
                sys.exit(1)
        time.sleep(1 if ym else args.every)


if __name__ == "__main__":
    main()
