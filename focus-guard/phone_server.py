"""LAN API for the Android app. Runs inside the guard process (always on), on PHONE_PORT.

Only /phone/* endpoints are exposed, and every request needs the pairing code (?token=...).
"""
import hmac
import json
import re
import secrets
import socket
import threading
import time
from datetime import date, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import assistant
import smart
import store

PHONE_PORT = 7779
TOKEN_FILE = store.DATA / "phone_token.txt"
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def pairing_code():
    try:
        code = TOKEN_FILE.read_text().strip()
        if code:
            return code
    except OSError:
        pass
    code = "".join(secrets.choice("ABCDEFGHJKLMNPQRSTUVWXYZ23456789") for _ in range(6))
    TOKEN_FILE.parent.mkdir(parents=True, exist_ok=True)
    TOKEN_FILE.write_text(code)
    return code


def lan_ip():
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))  # no packet is sent; just picks the LAN interface
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def clean_usage(u):
    """Accept only the known shape from the phone."""
    out = store.empty_usage()
    for k in store.CATEGORIES + ["blocks", "resisted"]:
        out[k] = max(0, float(u.get(k, 0)))
    out["apps"] = {str(a)[:60]: max(0, float(s)) for a, s in dict(u.get("apps", {})).items()
                   if ":" in str(a)}
    return out


def make_handler(load_schedule, break_until, start_break, current_block):
    class PhoneHandler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def reply(self, code, obj):
            data = json.dumps(obj, ensure_ascii=False).encode()
            self.send_response(code)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.end_headers()
            self.wfile.write(data)

        def authed(self):
            token = parse_qs(urlparse(self.path).query).get("token", [""])[0]
            if hmac.compare_digest(token.upper(), pairing_code()):
                return True
            self.reply(401, {"error": "Pairing code galat hai"})
            return False

        def do_GET(self):
            if urlparse(self.path).path != "/phone/sync":
                return self.reply(404, {"error": "not found"})
            if not self.authed():
                return
            cfg = load_schedule()
            g = store.load_goals()
            today = date.today().isoformat()
            self.reply(200, {
                "server_time": time.time(),
                "date": today,
                "blocks": cfg["blocks"],
                "distractions": cfg["distractions"],
                "never_allowed": cfg.get("never_allowed", []),
                "snooze_minutes": cfg["snooze_minutes"],
                "smart_mode": cfg.get("smart_mode", True),
                "hard_block": cfg.get("hard_block", ["shorts", "reels"]),
                "min_reason_chars": cfg["min_reason_chars"],
                "break_until": break_until(),
                "tasks": store.tasks_for(g, today),
                "goals": [{k: x[k] for k in ("id", "title", "emoji", "progress", "target", "unit") if k in x}
                          for x in store.goal_progress(g)],
            })

        def do_POST(self):
            path = urlparse(self.path).path
            if not path.startswith("/phone/"):
                return self.reply(404, {"error": "not found"})
            if not self.authed():
                return
            try:
                body = json.loads(self.rfile.read(min(int(self.headers.get("Content-Length", 0)), 200_000)) or b"{}")
            except ValueError:
                return self.reply(400, {"error": "bad json"})
            if path == "/phone/usage":
                if not DATE_RE.match(str(body.get("date", ""))):
                    return self.reply(400, {"error": "bad date"})
                store.save_usage(body["date"], "phone", clean_usage(body.get("usage", {})))
            elif path == "/phone/toggle":
                g = store.load_goals()
                today = date.today().isoformat()
                done = g["done"].setdefault(today, [])
                tid = str(body.get("id"))
                if not any(t["id"] == tid for t in g["tasks"]):
                    return self.reply(404, {"error": "task nahi mila"})
                done.remove(tid) if tid in done else done.append(tid)
                store.save_goals(g)
            elif path == "/phone/break":
                start_break(int(body.get("minutes", 10)))
            elif path == "/phone/assistant":
                msg = str(body.get("message", "")).strip()[:2000]
                if not msg:
                    return self.reply(400, {"error": "Kuch to bolo 🙂"})
                try:
                    out = assistant.chat(msg, current_block, start_break, source="phone")
                except RuntimeError as e:
                    return self.reply(502, {"error": str(e)})
                return self.reply(200, out)
            elif path == "/phone/classify":
                block = current_block(load_schedule(), datetime.now())
                if not block:
                    return self.reply(200, {"verdict": "neutral", "reason": "abhi koi slot nahi"})
                app = str(body.get("app", ""))[:60]
                v = smart.classify(block["task"], block.get("allow", []), app,
                                   str(body.get("title", ""))[:200], str(body.get("text", ""))[:1000])
                return self.reply(200, smart.browse_gate("phone:" + app, v))
            elif path == "/phone/judge_reason":
                block = current_block(load_schedule(), datetime.now())
                ok, msg = smart.judge_reason(block["task"] if block else "padhai", str(body.get("app", ""))[:60],
                                             str(body.get("reason", ""))[:500])
                return self.reply(200, {"ok": ok, "reply": msg})
            elif path == "/phone/assistant_undo":
                if not assistant.undo():
                    return self.reply(400, {"error": "Undo karne ko kuch nahi hai"})
            else:
                return self.reply(404, {"error": "not found"})
            self.reply(200, {"ok": True})

    return PhoneHandler


def start(load_schedule, break_until, start_break, current_block):
    """Starts the phone API in a daemon thread. Returns the server, or None if the port is taken."""
    pairing_code()
    try:
        server = ThreadingHTTPServer(("0.0.0.0", PHONE_PORT), make_handler(load_schedule, break_until, start_break, current_block))
    except OSError as e:
        print("phone server not started:", e)
        return None
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server
