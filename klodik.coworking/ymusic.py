"""Яндекс Музыка for the Коворкинг view, run inside feeder.py.

The view cannot reach this machine (it runs in the person's browser, in a sandbox), so the two talk through the app's
storage: the view appends commands to the user area (key "ym-cmds"), this module answers in the install area (key
"ym"): the account, the playlists, the source playing and a queue of the next tracks with direct links the view's
<audio> plays. The API is Yandex Music's own unofficial one (the one its apps use), with the person's OAuth token from
the safe in YM_TOKEN; it is never written anywhere.

The person's music is behind a PIN (YM_PIN, also from the safe), checked here, simply (the machine is shared with
a friend, not with strangers): the view sends {cmd: "unlock", pin, key} with a random key of its own; a right PIN
makes that key the session's, and every later command carries it. Commands without it are ignored. Five wrong PINs
block unlocking for 15 minutes; a session ends on "lock", after 12 hours unused, or on restart.
"""
import hmac
import hashlib
import json
import os
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

API = "https://api.music.yandex.net"
SIGN_SALT = "XGRlBW9FXlekgbPrRHuSiA"
QUEUE = 3
WAVE = "user:onyourwave"
TRIES = 5
BLOCK_S = 15 * 60
IDLE_S = 12 * 3600


class YandexMusic:
    def __init__(self, token, cmd_file, pin=""):
        self.token = token
        self.pin = pin
        self.session = None   # {"k": the session key, "last": when it was used}
        self.fails = 0
        self.blocked_until = 0
        self.cmd_file = cmd_file  # the user area of the app's storage, written by the runtime for the view
        self.lock = threading.Lock()
        self.state = {"ok": False, "error": None, "user": None, "playlists": [], "source": None, "seq": 0, "queue": []}
        self.uid = None
        self.handled = 0
        self.pool = []        # track ids of the source not queued yet (likes, a playlist)
        self.batch = None     # the wave's batch id, for its feedback
        self.last_wave = None
        self.started = False

    # ---------- HTTP ----------

    def call(self, method, path, query=None, form=None, body=None, raw_url=None):
        url = raw_url or API + path + ("?" + urllib.parse.urlencode(query) if query else "")
        data, headers = None, {"Authorization": "OAuth " + self.token, "Accept-Language": "ru",
                               "X-Yandex-Music-Client": "YandexMusicAndroid/24023621"}
        if form is not None:
            data = urllib.parse.urlencode(form).encode()
            headers["Content-Type"] = "application/x-www-form-urlencoded"
        elif body is not None:
            data = json.dumps(body).encode()
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(url, data=data, method=method, headers=headers)
        with urllib.request.urlopen(req, timeout=10) as r:
            raw = r.read()
        return raw if raw_url else json.loads(raw).get("result")

    # ---------- tracks ----------

    def link(self, track_id):
        infos = self.call("GET", "/tracks/%s/download-info" % track_id) or []
        mp3 = sorted([i for i in infos if i.get("codec") == "mp3"], key=lambda i: -i.get("bitrateInKbps", 0))
        if not mp3:
            return None
        xml = ET.fromstring(self.call("GET", "", raw_url=mp3[0]["downloadInfoUrl"]))
        host, path, ts, s = (xml.findtext(k) for k in ("host", "path", "ts", "s"))
        sign = hashlib.md5((SIGN_SALT + path[1:] + s).encode()).hexdigest()
        return "https://%s/get-mp3/%s/%s%s" % (host, sign, ts, path)

    @staticmethod
    def describe(t):
        cover = t.get("coverUri") or (t.get("albums") or [{}])[0].get("coverUri")
        return {
            "id": str(t.get("id")) + (":" + str(t["albums"][0]["id"]) if t.get("albums") else ""),
            "title": t.get("title") or "",
            "artist": ", ".join(a.get("name", "") for a in t.get("artists") or []),
            "cover": "https://" + cover.replace("%%", "100x100") if cover else None,
            "ms": t.get("durationMs") or 0,
        }

    def info(self, ids):
        if not ids:
            return []
        return self.call("POST", "/tracks", form={"track-ids": ",".join(ids)}) or []

    def queue_item(self, t):
        item = self.describe(t)
        item["url"] = self.link(item["id"].split(":")[0])
        return item if item["url"] else None

    # ---------- sources ----------

    def wave_tracks(self):
        q = {"settings2": "true"}
        if self.last_wave:
            q["queue"] = self.last_wave
        res = self.call("GET", "/rotor/station/%s/tracks" % WAVE, query=q) or {}
        self.batch = res.get("batchId") or self.batch
        out = [s["track"] for s in res.get("sequence", []) if s.get("track")]
        if out:
            self.last_wave = str(out[-1].get("id"))
        return out

    def feedback(self, kind, track=None, played=0):
        if self.state["source"] != "wave":
            return
        body = {"type": kind, "timestamp": time.strftime("%Y-%m-%dT%H:%M:%S.000Z", time.gmtime())}
        if kind == "radioStarted":
            body["from"] = "coworking"
        if track:
            body["trackId"] = track
        if kind in ("skip", "trackFinished"):
            body["totalPlayedSeconds"] = played
        try:
            self.call("POST", "/rotor/station/%s/feedback" % WAVE, query={"batch-id": self.batch} if self.batch else None,
                      body=body)
        except Exception:
            pass

    def start(self, source):
        self.pool, self.last_wave, self.batch = [], None, None
        if source == "likes":
            lib = self.call("GET", "/users/%s/likes/tracks" % self.uid) or {}
            self.pool = ["%s:%s" % (t["id"], t["albumId"]) if t.get("albumId") else str(t["id"])
                         for t in lib.get("library", {}).get("tracks", [])]
        elif source.startswith("playlist:"):
            pl = self.call("GET", "/users/%s/playlists/%s" % (self.uid, source.split(":", 1)[1])) or {}
            self.pool = [str(t.get("id")) for t in pl.get("tracks", [])]
        with self.lock:
            self.state["source"] = source
            self.state["queue"] = []
        if source == "wave":
            self.feedback("radioStarted")

    def refill(self):
        src = self.state["source"]
        while src and len(self.state["queue"]) < QUEUE:
            if src == "wave":
                fresh = self.wave_tracks()
            else:
                take, self.pool = self.pool[:QUEUE], self.pool[QUEUE:]
                fresh = self.info(take)
            if not fresh:
                return
            for t in fresh:
                if len(self.state["queue"]) >= QUEUE:
                    break
                try:
                    item = self.queue_item(t)
                except Exception:
                    item = None
                if item:
                    with self.lock:
                        self.state["queue"].append(item)

    # ---------- commands from the view ----------

    def commands(self):
        try:
            with open(self.cmd_file) as f:
                area = json.load(f)
        except (OSError, ValueError):
            return []
        cmds = area.get("ym-cmds")
        return [c for c in cmds if isinstance(c, dict) and c.get("seq", 0) > self.handled] if isinstance(cmds, list) else []

    def handle(self, c):
        kind = c.get("cmd")
        if kind == "source" and c.get("source"):
            self.start(c["source"])
        elif kind in ("played", "skip"):
            track = str(c.get("track") or "")
            with self.lock:
                self.state["queue"] = [q for q in self.state["queue"] if q["id"] != track]
            self.feedback("trackFinished" if kind == "played" else "skip", track, int(c.get("seconds") or 0))
        elif kind == "started":
            self.feedback("trackStarted", str(c.get("track") or ""))
        elif kind == "like" and c.get("track"):
            self.call("POST", "/users/%s/likes/tracks/add-multiple" % self.uid, form={"track-ids": c["track"]})
        elif kind == "stop":
            with self.lock:
                self.state["source"], self.state["queue"] = None, []
        elif kind == "lock":
            self.end_session()

    # ---------- the PIN and the session ----------

    def end_session(self):
        self.session = None
        with self.lock:
            self.state["source"], self.state["queue"] = None, []

    def unlock(self, c):
        if not self.pin or time.time() < self.blocked_until:
            return
        key = str(c.get("key") or "")
        if hmac.compare_digest(str(c.get("pin", "")).encode(), self.pin.encode()) and len(key) >= 16:
            self.end_session()
            self.session = {"k": key, "last": time.time()}
            self.fails = 0
        else:
            self.fails += 1
            if self.fails >= TRIES:
                self.blocked_until, self.fails = time.time() + BLOCK_S, 0

    def authorized(self, c):
        if not self.session or not hmac.compare_digest(str(c.get("key") or "").encode(), self.session["k"].encode()):
            return False
        self.session["last"] = time.time()
        return True

    def account(self):
        st = self.call("GET", "/account/status") or {}
        acc = st.get("account", {})
        self.uid = acc.get("uid")
        lists = self.call("GET", "/users/%s/playlists/list" % self.uid) or []
        with self.lock:
            self.state["user"] = acc.get("displayName") or acc.get("login")
            self.state["plus"] = bool(st.get("plus", {}).get("hasPlus"))
            self.state["playlists"] = [{"kind": p.get("kind"), "title": p.get("title")} for p in lists][:30]
            self.state["ok"] = True

    def tick(self):
        if not self.started:
            self.account()
            self.started = True
            # the commands already there when the feeder starts are history, not orders
            old = [c.get("seq", 0) for c in self.commands()]
            self.handled = max(old) if old else 0
        if self.session and time.time() - self.session["last"] > IDLE_S:
            self.end_session()
        for c in sorted(self.commands(), key=lambda c: c.get("seq", 0)):
            self.handled = max(self.handled, c.get("seq", 0))
            try:
                if c.get("cmd") == "unlock":
                    self.unlock(c)
                elif self.authorized(c):
                    self.handle(c)
                # a command without the session's key: ignored
            except Exception as e:
                with self.lock:
                    self.state["error"] = "команда: %s" % e
        with self.lock:
            self.state["seq"] = self.handled
        if self.session:
            self.refill()

    def run(self):
        while True:
            try:
                self.tick()
                with self.lock:
                    self.state["error"] = None if self.state["ok"] else self.state["error"]
            except Exception as e:
                with self.lock:
                    self.state["error"] = str(e)
            time.sleep(1)

    def snapshot(self):
        with self.lock:
            out = json.loads(json.dumps(self.state))
        out.update({"locked": self.session is None, "pin": bool(self.pin), "triesLeft": TRIES - self.fails,
                    "blockedUntil": int(self.blocked_until * 1000) if time.time() < self.blocked_until else 0,
                    # the view knows whether the session is its own: its key's first characters
                    "session": self.session["k"][:6] if self.session else None})
        if self.session is None:  # nothing of the account while locked
            out.update({"user": None, "playlists": [], "queue": [], "source": None})
        return out


def start(data_dir):
    # what the safe holds may be the access_token with the rest of the address after it (…&token_type=bearer&…)
    token = (os.environ.get("YM_TOKEN") or "").split("access_token=")[-1].split("&")[0].strip()
    if not token:
        return None
    cmd_file = os.path.join(data_dir, "apps", "storage", "klodik.coworking", "user", "area.json")
    pin = "".join(ch for ch in os.environ.get("YM_PIN", "") if ch.isdigit())
    ym = YandexMusic(token, cmd_file, pin)
    threading.Thread(target=ym.run, daemon=True).start()
    return ym
