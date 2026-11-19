"""Focus Guard timetable app: a tiny local server + a modern UI opened as an Edge app window.
Run:  pythonw app.py
"""
import ctypes
import json
import shutil
import subprocess
import sys
import time
import webbrowser
from datetime import datetime, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

import assistant
import phone_server
import store
from focus_guard import (BREAK_OPTIONS, DAYS, HERE, SCHEDULE_FILE, break_until, current_block, end_break,
                         load_schedule, start_break)

PORT = 7777
URL = f"http://127.0.0.1:{PORT}"
PID_FILE = HERE / "guard.pid"
PROGRESS_PATHS = {"/api/goal", "/api/goal_delete", "/api/goal_adjust", "/api/task", "/api/task_delete",
                  "/api/toggle", "/api/settings"}
def guard_pid():
    try:
        pid = int(PID_FILE.read_text())
    except (OSError, ValueError):
        return None
    k = ctypes.windll.kernel32
    h = k.OpenProcess(0x1000, False, pid)
    if not h:
        return None
    code = ctypes.c_ulong()
    k.GetExitCodeProcess(h, ctypes.byref(code))
    k.CloseHandle(h)
    return pid if code.value == 259 else None  # STILL_ACTIVE


def save(cfg):
    cfg["blocks"].sort(key=lambda b: b["start"])
    SCHEDULE_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")


def start_guard():
    if not guard_pid():
        exe = sys.executable.replace("python.exe", "pythonw.exe")
        # Fully detach so the guard keeps running even if this app (or whatever launched it) is closed.
        detached = 0x00000008 | 0x00000200  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        try:
            subprocess.Popen([exe, str(HERE / "focus_guard.py")], cwd=HERE,
                             creationflags=detached | 0x01000000)  # CREATE_BREAKAWAY_FROM_JOB
        except OSError:  # the parent job doesn't allow breakaway
            subprocess.Popen([exe, str(HERE / "focus_guard.py")], cwd=HERE, creationflags=detached)
        time.sleep(1)


def state():
    cfg = load_schedule()
    now = datetime.now()
    b = current_block(cfg, now)
    g = store.load_goals()
    today = now.date().isoformat()
    return {"cfg": cfg, "guard": bool(guard_pid()), "today": DAYS[now.weekday()],
            "active": cfg["blocks"].index(b) if b else None,
            "break_left_sec": max(0, round(break_until() - time.time())), "break_options": BREAK_OPTIONS,
            "goals": store.goal_progress(g), "tasks": store.tasks_for(g, today),
            "daily_focus_target_h": g["daily_focus_target_h"], "day": store.day_stats(g, today),
            "phone": phone_info(today)}


def phone_info(today):
    f = store.usage_path(today, "phone")
    return {"ip": phone_server.lan_ip(), "port": phone_server.PHONE_PORT, "code": phone_server.pairing_code(),
            "last_sync_min": round((time.time() - f.stat().st_mtime) / 60) if f.exists() else None}


def upsert(items, item):
    """Insert or replace by id; returns the saved item."""
    item = {**item, "id": item.get("id") or store.new_id()}
    for i, x in enumerate(items):
        if x["id"] == item["id"]:
            items[i] = {**x, **item}
            return items[i]
    items.append(item)
    return item


def handle_progress(path, body):
    """Goal/task endpoints. Returns an error string, or None on success."""
    g = store.load_goals()
    today = datetime.now().date().isoformat()
    if path == "/api/goal":
        goal = body["goal"]
        if not goal.get("title") or not goal.get("target", 0) > 0:
            return "Goal ka naam aur target (number) do."
        upsert(g["goals"], goal)
    elif path == "/api/goal_delete":
        g["goals"] = [x for x in g["goals"] if x["id"] != body["id"]]
        for t in g["tasks"]:
            if t.get("goal_id") == body["id"]:
                t["goal_id"] = None
    elif path == "/api/goal_adjust":
        for x in g["goals"]:
            if x["id"] == body["id"]:
                x["manual"] = x.get("manual", 0) + body["delta"]
    elif path == "/api/task":
        task = body["task"]
        if not task.get("title"):
            return "Task ka naam do."
        if task.get("repeat") != "daily":
            task["date"] = task.get("date") or today
        upsert(g["tasks"], task)
    elif path == "/api/task_delete":
        g["tasks"] = [t for t in g["tasks"] if t["id"] != body["id"]]
    elif path == "/api/toggle":
        done = g["done"].setdefault(today, [])
        done.remove(body["id"]) if body["id"] in done else done.append(body["id"])
    elif path == "/api/settings":
        g["daily_focus_target_h"] = max(0.5, min(16, float(body["daily_focus_target_h"])))
    else:
        return "not found"
    store.save_goals(g)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def reply(self, code=200, obj=None, body=None, ctype="application/json"):
        data = body if body is not None else json.dumps(obj if obj is not None else state()).encode()
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/":
            return self.reply(body=(HERE / "ui.html").read_bytes(), ctype="text/html; charset=utf-8")
        if self.path == "/favicon.ico":
            return self.reply(body=(HERE / "focus_guard.ico").read_bytes(), ctype="image/x-icon")
        if self.path == "/api/state":
            return self.reply()
        if self.path == "/api/assistant":
            return self.reply(obj={"history": assistant.history()[-30:]})
        if self.path.startswith("/api/stats"):
            days = int(parse_qs(urlparse(self.path).query).get("days", ["14"])[0])
            return self.reply(obj=store.stats(store.load_goals(), max(1, min(days, 90))))
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
        if self.path == "/api/assistant":
            msg = str(body.get("message", "")).strip()[:2000]
            if not msg:
                return self.reply(400, {"error": "Kuch to bolo 🙂"})
            try:
                out = assistant.chat(msg, current_block, start_break, source="laptop")
            except RuntimeError as e:
                return self.reply(502, {"error": str(e)})
            return self.reply(obj={**out, "history": assistant.history()[-30:]})
        if self.path == "/api/assistant_undo":
            if not assistant.undo():
                return self.reply(400, {"error": "Undo karne ko kuch nahi hai"})
            return self.reply(obj={"history": assistant.history()[-30:]})
        if self.path in PROGRESS_PATHS:
            err = handle_progress(self.path, body)
            return self.reply(400, {"error": err}) if err else self.reply()
        cfg = load_schedule()
        active = current_block(cfg, datetime.now())
        locked = bool(guard_pid() and active)

        if self.path == "/api/blocks":
            if locked and active not in body["blocks"]:
                return self.reply(409, {"error": "Ye slot abhi chal raha hai — beech me edit/delete nahi hoga 😄"})
            cfg["blocks"] = body["blocks"]
            save(cfg)
        elif self.path == "/api/lists":
            cfg["distractions"] = body["distractions"]
            cfg["never_allowed"] = body["never_allowed"]
            cfg["smart_mode"] = bool(body.get("smart_mode", True))
            save(cfg)
        elif self.path == "/api/guard":
            if body["on"]:
                start_guard()
            elif locked:
                return self.reply(409, {"error": "Slot chal raha hai. Slot khatam hone ke baad hi guard band hoga."})
            elif pid := guard_pid():
                subprocess.run(["taskkill", "/PID", str(pid), "/F"], capture_output=True)
        elif self.path == "/api/break":
            if body.get("minutes"):
                start_break(body["minutes"])
            else:
                end_break()
        elif self.path == "/api/test":
            now = datetime.now()
            start, end = now.strftime("%H:%M"), (now + timedelta(minutes=10)).strftime("%H:%M")
            if end < start:
                return self.reply(400, {"error": "Midnight ke paas test nahi ho sakta."})
            if active and active["task"].startswith("TEST"):
                return self.reply(400, {"error": "Test slot pehle se chal raha hai 🙂"})
            cfg["blocks"].append({"days": DAYS, "start": start, "end": end, "task": "TEST: DSA practice",
                                  "kind": "dsa", "allow": ["leetcode", "focus guard"]})
            save(cfg)
            start_guard()
        else:
            return self.reply(404, {"error": "not found"})
        self.reply()


def open_window():
    edge = shutil.which("msedge") or r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
    if Path(edge).exists():
        subprocess.Popen([edge, f"--app={URL}", "--window-size=880,820"])
    else:
        webbrowser.open(URL)


if __name__ == "__main__":
    # The server stays up after the window closes (it's tiny); the desktop icon just reopens the window.
    # (It used to exit when the UI stopped polling, but Edge throttles background windows, which
    # made it shut down while the window was still open.)
    try:
        server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    except OSError:  # already running
        open_window()
        sys.exit()
    open_window()
    server.serve_forever()
