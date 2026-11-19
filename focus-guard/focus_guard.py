"""Focus Guard: blocks the screen when the active window doesn't match your schedule,
until you give a reasonable answer for why you're doing it.

Run:  pythonw focus_guard.py      (no console window)
Edit: schedule.json               (reloaded automatically every check)
Optional: set ANTHROPIC_API_KEY so Claude judges whether your reason is genuine.
"""
import csv
import ctypes
import json
import os
import threading
import time
import tkinter as tk
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

import smart
from store import UsageBuffer

HERE = Path(__file__).parent
SCHEDULE_FILE = HERE / "schedule.json"
LOG_FILE = HERE / "focus_log.csv"
PAUSE_FILE = HERE / "pause.json"
CHECK_MS = 2000
BREAK_OPTIONS = [5, 10, 15, 20, 30]  # minutes
IDLE_AFTER = 120  # seconds without keyboard/mouse = not counted as focus
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
LAZY_ANSWERS = ["bas", "kuch nahi", "timepass", "bored", "mann kiya", "just", "nothing", "idk", "pata nahi"]

user32 = ctypes.windll.user32
kernel32 = ctypes.windll.kernel32
kernel32.OpenProcess.restype = wintypes.HANDLE
kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
kernel32.QueryFullProcessImageNameW.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD)]
user32.GetForegroundWindow.restype = wintypes.HWND
user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]


def foreground_window():
    hwnd = user32.GetForegroundWindow()
    if not hwnd:
        return None, "", "", 0
    n = user32.GetWindowTextLengthW(hwnd)
    buf = ctypes.create_unicode_buffer(n + 1)
    user32.GetWindowTextW(hwnd, buf, n + 1)
    pid = wintypes.DWORD()
    user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
    exe = ""
    h = kernel32.OpenProcess(0x1000, False, pid.value)  # PROCESS_QUERY_LIMITED_INFORMATION
    if h:
        size = wintypes.DWORD(520)
        pbuf = ctypes.create_unicode_buffer(520)
        if kernel32.QueryFullProcessImageNameW(h, 0, pbuf, ctypes.byref(size)):
            exe = os.path.basename(pbuf.value).lower()
        kernel32.CloseHandle(h)
    return hwnd, buf.value, exe, pid.value


class LASTINPUTINFO(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]


def idle_seconds():
    info = LASTINPUTINFO(ctypes.sizeof(LASTINPUTINFO), 0)
    user32.GetLastInputInfo(ctypes.byref(info))
    return (kernel32.GetTickCount() - info.dwTime) / 1000


def load_schedule():
    with open(SCHEDULE_FILE, encoding="utf-8") as f:
        return json.load(f)


def current_block(cfg, now):
    day, hhmm, today = DAYS[now.weekday()], now.strftime("%H:%M"), now.date().isoformat()
    # If today has its own plan (slots with today's date), it replaces the recurring slots.
    # After-midnight spill-overs ("carry") of yesterday's plan always apply but don't count as a plan.
    planned = any(b.get("date") == today and not b.get("carry") for b in cfg["blocks"])
    for b in cfg["blocks"]:
        if b.get("date") and b["date"] != today:
            continue
        if planned and not b.get("date"):
            continue
        if not planned and b.get("date") and not b.get("carry"):
            continue
        if day in b.get("days", DAYS) and b["start"] <= hhmm < b["end"]:
            return b
    return None


def log(task, window, reason, verdict):
    new = not LOG_FILE.exists()
    with open(LOG_FILE, "a", newline="", encoding="utf-8") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["time", "task", "window", "reason", "verdict"])
        w.writerow([datetime.now().isoformat(timespec="seconds"), task, window, reason, verdict])


def break_until():
    """Epoch when the current break ends (0 / past = no break)."""
    try:
        return json.loads(PAUSE_FILE.read_text()).get("until", 0)
    except (OSError, ValueError):
        return 0


def start_break(minutes):
    minutes = max(1, min(int(minutes), max(BREAK_OPTIONS)))
    PAUSE_FILE.write_text(json.dumps({"until": time.time() + minutes * 60}))
    log("-", "-", "", f"BREAK {minutes} min")


def end_break():
    if break_until() > time.time():
        PAUSE_FILE.write_text(json.dumps({"until": 0}))
        log("-", "-", "", "break ended early")


def judge_reason(task, window, reason, min_chars):
    """Returns (accepted, message)."""
    r = reason.strip().lower()
    if len(r) < min(min_chars, 12) or any(r == a or r.startswith(a + " ") for a in LAZY_ANSWERS):
        return False, "Ye reason nahi hai, bahana hai. Thoda clearly batao."
    return smart.judge_reason(task, window, reason)  # same AI as the assistant (Groq / Gemini)


class Guard:
    def __init__(self):
        self.root = tk.Tk()
        self.root.withdraw()
        self.my_pid = os.getpid()
        self.off_since = None
        self.snoozed = {}       # key -> expiry timestamp
        self.overlay = None
        self.ai_page = None     # (app, title) the AI judged unrelated, for learning from accepted reasons
        self.usage = UsageBuffer("laptop")
        self.last_track = time.time()
        self.root.after(1000, self.tick)

    # ---------- monitoring ----------
    def tick(self):
        try:
            self.check()
        except Exception as e:
            print(f"[{datetime.now():%H:%M:%S}] check error: {e!r}")
        self.root.after(CHECK_MS, self.tick)

    def track(self, cfg, block, hwnd, pid, title, exe, hay):
        """Adds the time since the last check to today's usage (focus / distraction / offtask / other)."""
        now = time.time()
        elapsed, self.last_track = min(now - self.last_track, 10), now  # cap: sleep/hibernate gaps
        if not hwnd or pid == self.my_pid or self.overlay:
            return
        if block and break_until() <= now:
            v = smart.cached(block["task"], exe.removesuffix(".exe"), title)
            if v and v["verdict"] == "related":  # e.g. a Spring Boot video on YouTube counts as focus
                return self.usage.add("focus", (title.split(" - ")[-1] or exe)[:30], elapsed)
        bad = next((w for w in cfg.get("never_allowed", []) + cfg["distractions"] if w in hay), None)
        if bad:  # counted even when idle (watching reels/videos needs no input)
            return self.usage.add("distraction", bad.strip(), elapsed)
        if idle_seconds() > IDLE_AFTER:
            return
        app = exe.removesuffix(".exe") or title[:30]
        if not block or break_until() > now or exe in cfg["neutral_apps"]:
            return self.usage.add("other", app, elapsed)
        hit = next((a for a in block["allow"] if a.lower() in hay), None)
        if hit:
            self.usage.add("focus", hit.removesuffix(".exe"), elapsed)
        else:
            self.usage.add("offtask", app, elapsed)

    def check(self):
        cfg = load_schedule()
        block = current_block(cfg, datetime.now())
        hwnd, title, exe, pid = foreground_window()
        hay = f"{title} {exe}".lower()
        self.track(cfg, block, hwnd, pid, title, exe, hay)
        if self.overlay:
            return
        if not hwnd or pid == self.my_pid:
            self.off_since = None
            return
        # Blocked 24x7, no excuse accepted.
        banned = next((w for w in cfg.get("never_allowed", []) if w in hay), None)
        if banned:
            self.off_since = None
            self.show_overlay(cfg, block or {"task": "Kuch bhi productive", "start": "24x7", "end": "24x7"},
                              hwnd, title or exe, banned, allow_reason=False)
            return
        if break_until() > time.time():  # a break skips schedule checks, not never_allowed
            self.off_since = None
            return
        distraction = next((d for d in cfg["distractions"] if d in hay), None) if block else None
        # Distractions win over neutral apps (Store WhatsApp runs inside ApplicationFrameHost.exe).
        if not block or (not distraction and exe in cfg["neutral_apps"]):
            self.off_since = None
            return
        allowed = any(a.lower() in hay for a in block["allow"])
        if allowed and not distraction:
            self.off_since = None
            return
        key = distraction or exe or title
        ai_note = None
        self.ai_page = None
        hard = next((h for h in cfg.get("hard_block", ["shorts", "reels"]) if h in hay), None)
        if cfg.get("smart_mode", True) and not hard:
            # Ask the AI whether this window fits the slot (title text only, cached per page).
            app = exe.removesuffix(".exe")
            v = smart.cached(block["task"], app, title)
            if v is None:
                smart.classify_async(block["task"], block["allow"], app, title)
                self.off_since = None  # decide once the answer arrives (~1 s)
                return
            v = smart.browse_gate("laptop:" + app, v)  # home feed / search: allowed for a while
            if v["verdict"] in ("related", "neutral"):
                self.off_since = None
                return
            ai_note = v["reason"]
            if v["verdict"] == "unrelated":
                distraction, key = distraction or "ai", title  # snooze just this page after a good reason
                self.ai_page = (app, title)
        if self.snoozed.get(key, 0) > time.time():
            return
        grace = cfg["distraction_grace_seconds"] if distraction else cfg["grace_seconds"]
        self.off_since = self.off_since or time.time()
        if time.time() - self.off_since >= grace:
            self.off_since = None
            self.show_overlay(cfg, block, hwnd, title or exe, key, ai_note=ai_note)

    # ---------- blocking screen ----------
    def show_overlay(self, cfg, block, hwnd, window, key, allow_reason=True, ai_note=None):
        self.usage.count("blocks")
        ov = self.overlay = tk.Toplevel(self.root)
        ov.attributes("-fullscreen", True)
        ov.attributes("-topmost", True)
        ov.configure(bg="#111")
        ov.protocol("WM_DELETE_WINDOW", lambda: None)   # Alt+F4 does nothing
        ov.bind("<Alt-F4>", lambda e: "break")

        tk.Label(ov, text="RUKO. 🛑", fg="#ff5555", bg="#111", font=("Segoe UI", 48, "bold")).pack(pady=(80, 10))
        tk.Label(ov, text=f"Abhi tumhe karna hai:  {block['task']}", fg="white", bg="#111",
                 font=("Segoe UI", 24)).pack(pady=8)
        tk.Label(ov, text=f"Lekin tum ye khol ke baithe ho:  {window[:90]}", fg="#bbb", bg="#111",
                 font=("Segoe UI", 16)).pack(pady=4)
        if ai_note:
            tk.Label(ov, text=f"🤖 {ai_note}", fg="#ffb74d", bg="#111", font=("Segoe UI", 14)).pack(pady=2)
        tk.Label(ov, text=f"Schedule: {block['start']} – {block['end']}", fg="#888", bg="#111",
                 font=("Segoe UI", 13)).pack(pady=(0, 30))

        tk.Button(ov, text="✅  Sorry, wapas kaam pe jaata hoon", font=("Segoe UI", 18, "bold"),
                  bg="#2e7d32", fg="white", activebackground="#388e3c", padx=24, pady=10, relief="flat",
                  command=lambda: self.back_to_work(hwnd, block, window)).pack(pady=10)

        if not allow_reason:
            tk.Label(ov, text="Ye 24x7 blocked hai. Iske liye koi reason valid nahi hai.", fg="#ff8a80",
                     bg="#111", font=("Segoe UI", 15)).pack(pady=20)
            self.keep_on_top()
            return

        tk.Label(ov, text="…ya fir honestly batao ye kyun zaroori hai (bahane nahi chalenge):",
                 fg="#ddd", bg="#111", font=("Segoe UI", 14)).pack(pady=(30, 6))
        entry = tk.Text(ov, height=3, width=70, font=("Segoe UI", 14), bg="#222", fg="white", insertbackground="white")
        entry.pack()
        status = tk.Label(ov, text="", fg="#ffb74d", bg="#111", font=("Segoe UI", 14), wraplength=900)
        status.pack(pady=10)
        submit = tk.Button(ov, text="Reason submit karo", font=("Segoe UI", 14), bg="#444", fg="white",
                           relief="flat", padx=16, pady=6)
        submit.configure(command=lambda: self.submit_reason(cfg, block, window, key, entry, status, submit))
        submit.pack()
        entry.focus_set()
        self.add_break_buttons(ov)
        self.keep_on_top()

    def add_break_buttons(self, ov):
        box = tk.Frame(ov, bg="#111")
        box.pack(side="bottom", pady=40)
        tk.Label(box, text="☕ Thak gaye? Break lo:", fg="#aaa", bg="#111", font=("Segoe UI", 12)).pack(side="left", padx=8)

        def take(m):
            start_break(m)
            self.close_overlay()

        for m in BREAK_OPTIONS:
            tk.Button(box, text=f"{m} min", font=("Segoe UI", 12), bg="#263238", fg="white", relief="flat",
                      activebackground="#37474f", padx=12, command=lambda m=m: take(m)).pack(side="left", padx=4)

    def keep_on_top(self):
        if self.overlay:
            self.overlay.lift()
            self.overlay.attributes("-topmost", True)
            if self.root.focus_get() is None:
                self.overlay.focus_force()
            self.root.after(700, self.keep_on_top)

    def close_overlay(self):
        if self.overlay:
            self.overlay.destroy()
            self.overlay = None

    def back_to_work(self, hwnd, block, window):
        log(block["task"], window, "", "went back to work")
        self.usage.count("resisted")
        user32.ShowWindow(hwnd, 6)  # SW_MINIMIZE the distracting window
        self.close_overlay()

    def submit_reason(self, cfg, block, window, key, entry, status, submit):
        reason = entry.get("1.0", "end").strip()
        submit.configure(state="disabled")
        status.configure(text="Check ho raha hai…", fg="#ffb74d")

        def work():
            ok, msg = judge_reason(block["task"], window, reason, cfg["min_reason_chars"])
            self.root.after(0, lambda: done(ok, msg))

        def done(ok, msg):
            log(block["task"], window, reason, "accepted" if ok else "rejected")
            if not self.overlay:
                return
            if ok:
                self.snoozed[key] = time.time() + cfg["snooze_minutes"] * 60
                if self.ai_page:  # AI called this page unrelated but the reason convinced it: learn that
                    smart.remember(block["task"], *self.ai_page, "related", f"tumne bataya: {reason}")
                status.configure(text=f"{msg}\n{cfg['snooze_minutes']} min milte hain.", fg="#81c784")
                self.root.after(2500, self.close_overlay)
            else:
                status.configure(text=msg, fg="#ff5555")
                submit.configure(state="normal")

        threading.Thread(target=work, daemon=True).start()

    def run(self):
        self.root.mainloop()


if __name__ == "__main__":
    # Single instance: a second copy exits immediately.
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _mutex = k32.CreateMutexW(None, False, "Local\\FocusGuardSingleInstance")
    if ctypes.get_last_error() == 183:  # ERROR_ALREADY_EXISTS
        raise SystemExit
    (HERE / "guard.pid").write_text(str(os.getpid()))
    # pythonw has no console: send any error to a file instead of losing it.
    import sys
    import traceback
    err_log = open(HERE / "guard_errors.log", "a", encoding="utf-8", buffering=1)
    sys.stdout = sys.stderr = err_log
    import phone_server
    phone_server.start(load_schedule, break_until, start_break, current_block)
    guard = Guard()
    guard.root.report_callback_exception = lambda *exc: (
        err_log.write(f"\n[{datetime.now():%Y-%m-%d %H:%M:%S}]\n"), traceback.print_exception(*exc, file=err_log))
    guard.run()
