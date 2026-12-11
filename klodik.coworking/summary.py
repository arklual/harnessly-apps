"""Short summaries of what each chat is about, for the Коворкинг's board, run inside feeder.py.

The cheapest model there is does it: Claude Haiku through this machine's own `claude` CLI (its subscription, no key of
its own), with no tools, no hooks of a project, no session kept. It reads an excerpt of the chat's transcript (the
person's first asks and the latest exchange, never tool output) and answers in two or three sentences: what the chat is
for, what is done, where it stands. A summary is made again only when a turn of the chat ended since the last one (a
working chat: at most every 10 minutes), one at a time, and kept in ~/.cache/coworking-sum/cache.json.

COWORKING_SUMMARY=off turns it off; COWORKING_SUMMARY_MODEL picks another model of the CLI (default haiku).
"""
import json
import os
import shutil
import subprocess
import threading
import time

CACHE_DIR = os.path.expanduser("~/.cache/coworking-sum")
CACHE = os.path.join(CACHE_DIR, "cache.json")
MODEL = os.environ.get("COWORKING_SUMMARY_MODEL") or "haiku"
BUSY_EVERY = 10 * 60      # a working chat: a fresh summary at most this often
GAP = 3                   # seconds between two calls
EXCERPT = 14000           # characters of the chat the model reads
FIRST = 2                 # the person's first asks, kept for the chat's goal

PROMPT = (
    "Ниже — фрагмент переписки человека с ИИ-агентом-программистом (сначала первые просьбы человека, потом последние "
    "сообщения). Напиши по-русски 2–3 коротких предложения, всего не больше 300 символов: зачем этот чат (цель), что уже "
    "сделано и на чём сейчас остановились или чего ждут. Без вступлений, без markdown, без списков, без кавычек вокруг "
    "ответа.\n\n"
)


def _noise(text):
    t = text.lstrip()
    return (not t or t.startswith("<") or t.startswith("# AGENTS.md") or t.startswith("Caveat:")
            or "<system-reminder>" in t[:200] or t.startswith("[Request interrupted"))


def _texts(content):
    if isinstance(content, str):
        return [content]
    out = []
    for c in content or []:
        if isinstance(c, dict) and c.get("type") in ("text", "input_text", "output_text") and isinstance(c.get("text"), str):
            out.append(c["text"])
    return out


def messages(path):
    """(role, text) of a Claude Code or Codex transcript, the words only."""
    out = []
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            for line in f:
                try:
                    d = json.loads(line)
                except ValueError:
                    continue
                if d.get("type") in ("user", "assistant") and isinstance(d.get("message"), dict):  # Claude Code
                    if d.get("isMeta") or d.get("isSidechain"):
                        continue
                    role, content = d["type"], d["message"].get("content")
                elif d.get("type") == "response_item" and (d.get("payload") or {}).get("type") == "message":  # Codex
                    p = d["payload"]
                    role, content = p.get("role"), p.get("content")
                    if role not in ("user", "assistant"):
                        continue
                else:
                    continue
                for t in _texts(content):
                    if not _noise(t):
                        out.append((role, t.strip()))
    except OSError:
        return []
    return out


def excerpt(msgs):
    def fmt(m, cut):
        who = "Человек" if m[0] == "user" else "Агент"
        t = m[1] if len(m[1]) <= cut else m[1][:cut] + "…"
        return "%s: %s" % (who, t)

    first = [m for m in msgs if m[0] == "user"][:FIRST]
    head = [fmt(m, 1200) for m in first]
    tail, size = [], sum(len(h) for h in head)
    for m in reversed(msgs):
        if m in first and len(tail) < 2:
            continue
        line = fmt(m, 900)
        if size + len(line) > EXCERPT:
            break
        tail.append(line)
        size += len(line)
    return "\n\n".join(head + ["…"] + list(reversed(tail)))


class Summaries:
    def __init__(self):
        self.lock = threading.Lock()
        self.cache = {}
        self.want = {}        # id -> (path, key, busy)
        self.cli = shutil.which("claude") or os.path.expanduser("~/.local/bin/claude")
        try:
            with open(CACHE) as f:
                self.cache = json.load(f)
        except (OSError, ValueError):
            self.cache = {}

    def ask(self, cid, path, key, busy):
        """The feeder's wish: chat cid at turn key; made in the background when it is due."""
        if path:
            with self.lock:
                self.want[cid] = (path, key, busy)

    def get(self, cid):
        with self.lock:
            c = self.cache.get(cid)
            return (c.get("text"), c.get("made")) if c else (None, None)

    def due(self, cid, key, busy):
        c = self.cache.get(cid)
        if not c:
            return True
        if c.get("key") == key:
            return False
        return not busy or time.time() - c.get("made", 0) / 1000 > BUSY_EVERY

    def make(self, path):
        msgs = messages(path)
        if not msgs:
            return None
        env = dict(os.environ)
        for k in ("YM_TOKEN", "YM_PIN"):  # the feeder's secrets stay with it
            env.pop(k, None)
        r = subprocess.run(
            [self.cli, "-p", "--model", MODEL, "--no-session-persistence", "--tools", ""],
            input=PROMPT + excerpt(msgs), capture_output=True, text=True, timeout=120, cwd=CACHE_DIR, env=env)
        text = " ".join((r.stdout or "").split())
        if r.returncode != 0 or not text:
            raise RuntimeError((r.stderr or r.stdout or "no answer").strip()[:200])
        return text[:420]

    def run(self):
        while True:
            job = None
            with self.lock:
                for cid, (path, key, busy) in self.want.items():
                    if self.due(cid, key, busy):
                        job = (cid, path, key)
                        break
            if not job:
                time.sleep(2)
                continue
            cid, path, key = job
            try:
                text = self.make(path)
            except Exception as e:  # noqa: BLE001 — a failed summary waits for the next turn, it never stops the feeder
                text = None
                print("summary %s: %s" % (cid, e))
            with self.lock:
                old = self.cache.get(cid) or {}
                self.cache[cid] = {"key": key, "made": int(time.time() * 1000), "text": text or old.get("text")}
                try:
                    os.makedirs(CACHE_DIR, exist_ok=True)
                    tmp = CACHE + ".tmp"
                    with open(tmp, "w") as f:
                        json.dump(self.cache, f, ensure_ascii=False)
                    os.replace(tmp, CACHE)
                except OSError:
                    pass
            time.sleep(GAP)


def start():
    if (os.environ.get("COWORKING_SUMMARY") or "").lower() == "off":
        return None
    os.makedirs(CACHE_DIR, exist_ok=True)
    s = Summaries()
    threading.Thread(target=s.run, daemon=True).start()
    return s
