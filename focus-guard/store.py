"""Data store for the progress system: goals, tasks and per-device daily usage.

data/goals.json                 goals + tasks + which tasks were done on which day
data/usage/<date>.<device>.json seconds per category / app for that device and day
"""
import json
import os
import time
import uuid
from datetime import date, timedelta
from pathlib import Path

DATA = Path(__file__).parent / "data"
USAGE_DIR = DATA / "usage"
GOALS_FILE = DATA / "goals.json"
CATEGORIES = ["focus", "distraction", "offtask", "other"]
DEVICES = ["laptop", "phone"]
REELS_FREE_LIMIT_MIN = 15  # a day counts as "reels-free" under this much distraction


def _read(path, default):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def _write(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)


def new_id():
    return uuid.uuid4().hex[:8]


# ---------------- usage ----------------
def empty_usage():
    return {**{c: 0 for c in CATEGORIES}, "apps": {}, "blocks": 0, "resisted": 0}


def usage_path(day, device):
    return USAGE_DIR / f"{day}.{device}.json"


def load_usage(day, device):
    return {**empty_usage(), **_read(usage_path(day, device), {})}


def save_usage(day, device, u):
    _write(usage_path(day, device), u)


class UsageBuffer:
    """Accumulates usage in memory and flushes to disk every `every` seconds (used by the guard)."""

    def __init__(self, device="laptop", every=30):
        self.device, self.every = device, every
        self.day = date.today().isoformat()
        self.u = load_usage(self.day, device)
        self.last_flush = time.time()

    def _roll(self):
        today = date.today().isoformat()
        if today != self.day:
            self.flush()
            self.day, self.u = today, load_usage(today, self.device)

    def add(self, category, app, seconds):
        self._roll()
        self.u[category] = self.u.get(category, 0) + seconds
        if category in ("distraction", "offtask", "focus"):
            key = f"{category}:{app}"
            self.u["apps"][key] = self.u["apps"].get(key, 0) + seconds
        if time.time() - self.last_flush > self.every:
            self.flush()

    def count(self, field):
        self._roll()
        self.u[field] = self.u.get(field, 0) + 1
        self.flush()

    def flush(self):
        save_usage(self.day, self.device, self.u)
        self.last_flush = time.time()


# ---------------- goals & tasks ----------------
def load_goals():
    g = _read(GOALS_FILE, {})
    return {"goals": g.get("goals", []), "tasks": g.get("tasks", []), "done": g.get("done", {}),
            "daily_focus_target_h": g.get("daily_focus_target_h", 4)}


def save_goals(g):
    _write(GOALS_FILE, g)


def tasks_for(g, day):
    """Tasks shown on `day`: daily repeating ones + ones scheduled for that date."""
    done = set(g["done"].get(day, []))
    return [{**t, "done": t["id"] in done} for t in g["tasks"]
            if t.get("repeat") == "daily" or t.get("date") == day]


def goal_progress(g):
    """progress = manual adjustments + sum of amounts of completed linked tasks (all days)."""
    by_id = {t["id"]: t for t in g["tasks"]}
    earned = {}
    for ids in g["done"].values():
        for tid in ids:
            t = by_id.get(tid)
            if t and t.get("goal_id"):
                earned[t["goal_id"]] = earned.get(t["goal_id"], 0) + t.get("amount", 1)
    today = date.today()
    out = []
    for goal in g["goals"]:
        progress = goal.get("manual", 0) + earned.get(goal["id"], 0)
        left = max(0, goal["target"] - progress)
        days_left = None
        if goal.get("deadline"):
            days_left = (date.fromisoformat(goal["deadline"]) - today).days
        pace = round(left / days_left, 1) if days_left and days_left > 0 else None
        out.append({**goal, "progress": progress, "left": left, "days_left": days_left, "per_day_needed": pace})
    return out


# ---------------- stats ----------------
def day_stats(g, day):
    devices = {d: load_usage(day, d) for d in DEVICES}
    tasks = tasks_for(g, day)
    apps = {}  # "category:app" -> seconds; phone apps get a " 📱" suffix
    for d, u in devices.items():
        for a, s in u["apps"].items():
            key = f"{a} 📱" if d == "phone" else a
            apps[key] = apps.get(key, 0) + s
    m = lambda cat: round(sum(u.get(cat, 0) for u in devices.values()) / 60)
    return {
        "date": day,
        "tracked": any(usage_path(day, d).exists() for d in DEVICES),
        "focus_min": m("focus"),
        "distraction_min": m("distraction"),
        "offtask_min": m("offtask"),
        "phone_distraction_min": round(devices["phone"].get("distraction", 0) / 60),
        "blocks": sum(u.get("blocks", 0) for u in devices.values()),
        "resisted": sum(u.get("resisted", 0) for u in devices.values()),
        "tasks_done": sum(t["done"] for t in tasks),
        "tasks_total": len(tasks),
        "top_apps": sorted(([*a.split(":", 1), round(s / 60)] for a, s in apps.items() if s >= 60),
                           key=lambda x: -x[2])[:8],  # [category, app, minutes]
    }


def stats(g, days=14):
    today = date.today()
    series = [day_stats(g, (today - timedelta(days=i)).isoformat()) for i in range(days - 1, -1, -1)]
    # reels-free streak: consecutive days ending today (today counts only if still under the limit)
    streak = 0
    for s in reversed(series):
        if not s["tracked"] or s["distraction_min"] >= REELS_FREE_LIMIT_MIN:
            break
        streak += 1
    return {"series": series, "reels_free_streak": streak, "reels_free_limit_min": REELS_FREE_LIMIT_MIN}
