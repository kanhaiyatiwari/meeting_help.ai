"""AI assistant: turns "aaj mujhe ye sab karna hai..." into tasks, goals, slots and breaks.

Uses the same AI keys/providers as the meeting & interview apps: reads meeting_help.ai/.env at
call time (PROVIDER=groq, plus GEMINI/DEEPSEEK keys as fallbacks). Keys are never copied here.
"""
import json
import shutil
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

import store

HERE = Path(__file__).parent
ENV_FILE = HERE.parent / ".env"
CHAT_FILE = store.DATA / "assistant_chat.json"
UNDO_DIR = store.DATA / "undo"
SCHEDULE_FILE = HERE / "schedule.json"
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]

# Same OpenAI-compatible endpoints the meeting app uses (llm.js), plus Gemini's compat endpoint.
PROVIDERS = {
    "groq": ("https://api.groq.com/openai/v1/chat/completions", "GROQ_API_KEY", "openai/gpt-oss-120b"),
    "gemini": ("https://generativelanguage.googleapis.com/v1beta/openai/chat/completions", "GEMINI_API_KEY", "gemini-2.5-flash"),
    "deepseek": ("https://api.deepseek.com/chat/completions", "DEEPSEEK_API_KEY", "deepseek-chat"),
}

PRESETS = {
    "dsa": ["leetcode", "geeksforgeeks", "takeuforward", "neetcode", "codeforces", "idea64.exe", "code.exe"],
    "spring": ["spring", "baeldung", "idea64.exe", "postman", "localhost", "stackoverflow", "code.exe"],
    "office": ["outlook", "teams", "slack", "jira", "idea64.exe", "code.exe", "chrome.exe", "msedge.exe"],
    "custom": [],
}

SYSTEM = """You are the user's personal productivity assistant inside "Focus Guard" (a study/focus app).
The user is a CS student/working professional learning DSA and Spring Boot who gets distracted by reels.
They talk in Hinglish (Hindi in Latin script + English). Reply in short, warm, motivating Hinglish (1-3 lines).

You can change their plan by returning actions. Respond ONLY with a JSON object:
{"reply": "<short Hinglish reply>", "actions": [ ... ]}

Action types (use ids from CONTEXT; never invent ids):
- {"type":"add_task","title":"...","goal_id":"<goal id or null>","amount":<number added to goal when done, default 1>,"repeat":"daily"|null,"date":"YYYY-MM-DD"|null}
    repeat=null + date=null means only for today; "kal ..." => date = CONTEXT.tomorrow (but see LATE NIGHT RULE). Use repeat="daily" only if user says roz / daily / har din.
- {"type":"complete_task","id":"<task id>"}            # mark today's task done (or undone if already done)
- {"type":"delete_task","id":"<task id>"}
- {"type":"add_goal","title":"...","emoji":"🎯","target":<number>,"unit":"questions|videos|chapters|hours|...","deadline":"YYYY-MM-DD"|null}
- {"type":"goal_progress","id":"<goal id>","delta":<number>}   # user says they did extra work
- {"type":"add_slot","task":"...","start":"HH:MM","end":"HH:MM","kind":"dsa|spring|office|custom","date":"YYYY-MM-DD"|null,"days":["mon",...],"allow_extra":["site or app keyword", ...],"goal_id":"<goal id or null>"}
    Every add_slot automatically also creates a checklist task for it — don't send a separate add_task for the same thing.
    A slot = focused WORK/STUDY time block; during it distracting apps get blocked.
    One-off plan ("aaj ...", "kal ...", a date) => set date (aaj = CONTEXT.today, kal = CONTEXT.tomorrow).
    LATE NIGHT RULE: if CONTEXT.now is between 00:00 and 05:00, the user hasn't slept yet — "kal", "subah" and
    "aaj" all mean the coming morning = CONTEXT.today. Mention the date in your reply (e.g. "Sat 10 Oct ke liye").
    Recurring ("roz", "har weekday") => date=null and days=[...].
    Use 24h times. If a block crosses midnight (e.g. 22:30 to 00:30) just give start "22:30", end "00:30" — the app splits it.
    If a date has its own (dated) slots, the recurring slots do NOT apply that day — so a dated plan only needs to avoid
    other dated slots of the same date. Breaks / meals / ghoomna are NOT slots — don't create slots for them.
    kind decides allowed apps/sites (dsa: leetcode etc, spring: spring docs/IDE, office: work tools like jira/slack/IDE).
    Office/company work: kind="office" and put the company name in allow_extra (e.g. ["sunbase"]).
- {"type":"delete_slot","index":<slot index from CONTEXT>}
- To replace a plan ("pehle ye sab hatao"), delete the old slots/tasks first, then add the new ones.
- {"type":"break","minutes":5|10|15|20|30}

Rules:
- If the user lists things to do today, create tasks AND (if they give durations/times) slots.
- Link tasks to a matching goal via goal_id and set a sensible amount (e.g. "3 leetcode" -> amount 3 on the LeetCode goal).
- If no time is given for study, you may suggest slots starting from the next free half-hour after NOW, but keep it realistic
  (never plan study between 01:00 and 07:00 unless the user explicitly asks; if it's late night, plan for tomorrow and say so).
- If something is unclear or risky (deleting lots of things), ask in "reply" and return no actions.
- If the user just chats or asks for advice/motivation, reply with actions: [].
- Never create duplicate tasks/goals that already exist in CONTEXT.
"""


def _env():
    out = {}
    try:
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                out[k.strip()] = v.strip().strip('"').strip("'")
    except OSError:
        pass
    return out


def _providers():
    env = _env()
    first = env.get("PROVIDER", "groq").lower()
    order = [first] + [p for p in PROVIDERS if p != first]
    for name in order:
        if name in PROVIDERS and env.get(PROVIDERS[name][1]):
            url, key_name, model = PROVIDERS[name]
            yield name, url, env[key_name], (env.get("MODEL") if name == first and env.get("MODEL") else model)


def _call_llm(messages):
    errors = []
    for name, url, key, model in _providers():
        payload = {"model": model, "messages": messages, "temperature": 0.3, "max_tokens": 4000,
                   "response_format": {"type": "json_object"}}
        if name in ("groq", "gemini"):
            payload["reasoning_effort"] = "low"  # keep "thinking" short so the JSON isn't cut off
        req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={
            "Content-Type": "application/json", "Authorization": f"Bearer {key}",
            "User-Agent": "FocusGuard/1.0"})  # Groq's Cloudflare rejects Python's default UA (error 1010)
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                text = json.loads(r.read())["choices"][0]["message"]["content"]
            return json.loads(text[text.find("{"): text.rfind("}") + 1])
        except (urllib.error.URLError, OSError, ValueError, KeyError, IndexError) as e:
            detail = e.read().decode()[:200] if isinstance(e, urllib.error.HTTPError) else str(e)[:200]
            errors.append(f"{name}: {detail}")
    raise RuntimeError("AI se baat nahi ho payi — " + (" | ".join(errors) or "koi API key nahi mili (.env)"))


# ---------------- context ----------------
def _load_schedule():
    return json.loads(SCHEDULE_FILE.read_text(encoding="utf-8"))


def _slots_for_context(cfg, today):
    out = []
    for i, b in enumerate(cfg["blocks"]):
        if b.get("date") and b["date"] < today:
            continue  # old one-off slots
        out.append({"index": i, "task": b["task"], "start": b["start"], "end": b["end"],
                    "days": b.get("days", DAYS), "date": b.get("date")})
    return out


def _context():
    now = datetime.now()
    today = now.date().isoformat()
    tomorrow = now.date() + timedelta(days=1)
    g = store.load_goals()
    return {
        "now": now.strftime("%A %Y-%m-%d %H:%M"),
        "today": today,
        "today_weekday": DAYS[now.weekday()],
        "tomorrow": tomorrow.isoformat(),
        "tomorrow_weekday": DAYS[tomorrow.weekday()],
        "goals": [{k: x.get(k) for k in ("id", "title", "target", "progress", "unit", "deadline", "per_day_needed")}
                  for x in store.goal_progress(g)],
        "today_tasks": [{k: t.get(k) for k in ("id", "title", "done", "repeat", "goal_id", "amount")}
                        for t in store.tasks_for(g, today)],
        "upcoming_tasks": [{k: t.get(k) for k in ("id", "title", "date", "goal_id", "amount")}
                           for t in g["tasks"] if t.get("date") and t["date"] > today],
        "slots": _slots_for_context(_load_schedule(), today),
        "daily_focus_target_h": g["daily_focus_target_h"],
    }


# ---------------- chat history ----------------
def history():
    try:
        return json.loads(CHAT_FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []


def _save_history(h):
    store._write(CHAT_FILE, h[-40:])


# ---------------- undo ----------------
def _snapshot():
    UNDO_DIR.mkdir(parents=True, exist_ok=True)
    for f in (store.GOALS_FILE, SCHEDULE_FILE):
        if f.exists():
            shutil.copy2(f, UNDO_DIR / f.name)


def undo():
    restored = False
    for f in (store.GOALS_FILE, SCHEDULE_FILE):
        snap = UNDO_DIR / f.name
        if snap.exists():
            shutil.copy2(snap, f)
            snap.unlink()
            restored = True
    if restored:
        h = history()
        h.append({"role": "assistant", "content": "↩️ Pichla change undo kar diya.", "done": [], "ts": datetime.now().isoformat()})
        _save_history(h)
    return restored


# ---------------- applying actions ----------------
def _overlaps(blocks, new, today_wd):
    """A dated slot only competes with slots of the same date (a day's own plan replaces the
    recurring slots for that day); a recurring slot only competes with recurring slots."""
    new_days = set(new["days"])
    for b in blocks:
        if b is None:  # deleted earlier in this same batch
            continue
        if bool(b.get("date")) != bool(new.get("date")):
            continue
        if new.get("date") and b["date"] != new["date"]:
            continue
        if new_days & set(b.get("days", DAYS)) and b["start"] < new["end"] and new["start"] < b["end"]:
            return b
    return None


def _iso(s):
    """'YYYY-MM-DD' if valid and not in the past, else None."""
    try:
        d = date.fromisoformat(str(s))
    except (TypeError, ValueError):
        return None
    return d.isoformat() if d >= date.today() else None


def _day_label(iso):
    d = date.fromisoformat(iso)
    delta = (d - date.today()).days
    return "aaj" if delta == 0 else "kal" if delta == 1 else d.strftime("%a %d %b")


def _add_slot_task(g, title, start, end, slot_date, today, goal_id=None):
    """Checklist item for a planned slot, e.g. "Spring Boot study (09:00–12:00)". Recurring slots get a daily task."""
    label = f"{title} ({start}–{end})"
    if any(t["title"] == label and (t.get("date") == slot_date or (not slot_date and t.get("repeat") == "daily"))
           for t in g["tasks"]):
        return
    task = {"id": store.new_id(), "title": label, "goal_id": goal_id, "amount": 1, "slot": True}
    if slot_date:
        task["date"] = slot_date
    else:
        task["repeat"] = "daily"
    g["tasks"].append(task)


def _valid_time(t):
    try:
        datetime.strptime(t, "%H:%M")
        return len(t) == 5
    except (TypeError, ValueError):
        return False


def apply(actions, current_block=None, break_fn=None):
    """Applies AI actions. Returns a list of human-readable results (✅ done / ⚠️ skipped)."""
    g = store.load_goals()
    cfg = _load_schedule()
    today = date.today().isoformat()
    today_wd = DAYS[date.today().weekday()]
    goal_ids = {x["id"] for x in g["goals"]}
    task_by_id = {t["id"]: t for t in g["tasks"]}
    active = current_block(cfg, datetime.now()) if current_block else None
    done = []

    for a in actions if isinstance(actions, list) else []:
        t = a.get("type")
        try:
            if t == "add_task":
                title = str(a.get("title", "")).strip()[:120]
                if not title:
                    continue
                gid = a.get("goal_id") if a.get("goal_id") in goal_ids else None
                task = {"id": store.new_id(), "title": title, "goal_id": gid,
                        "amount": max(0, float(a.get("amount", 1) or 0)), "repeat": "daily" if a.get("repeat") == "daily" else None}
                if task["amount"].is_integer():
                    task["amount"] = int(task["amount"])
                if not task["repeat"]:
                    task["date"] = _iso(a.get("date")) or today
                g["tasks"].append(task)
                task_by_id[task["id"]] = task
                when = " (roz)" if task["repeat"] else ("" if task["date"] == today else f" ({_day_label(task['date'])})")
                done.append(f"✅ Task: {title}{when}")
            elif t == "complete_task" and a.get("id") in task_by_id:
                lst = g["done"].setdefault(today, [])
                tid = a["id"]
                lst.remove(tid) if tid in lst else lst.append(tid)
                done.append(f"{'☑️' if tid in lst else '⬜'} {task_by_id[tid]['title']}")
            elif t == "delete_task" and a.get("id") in task_by_id:
                g["tasks"] = [x for x in g["tasks"] if x["id"] != a["id"]]
                done.append(f"🗑 Task hataya: {task_by_id[a['id']]['title']}")
            elif t == "add_goal":
                title = str(a.get("title", "")).strip()[:120]
                target = float(a.get("target", 0) or 0)
                if not title or target <= 0:
                    continue
                deadline = a.get("deadline")
                try:
                    deadline = date.fromisoformat(deadline).isoformat() if deadline else None
                except ValueError:
                    deadline = None
                goal = {"id": store.new_id(), "title": title, "emoji": str(a.get("emoji") or "🎯")[:2],
                        "target": int(target) if target.is_integer() else target,
                        "unit": str(a.get("unit") or "")[:30], "deadline": deadline}
                g["goals"].append(goal)
                goal_ids.add(goal["id"])
                done.append(f"🎯 Goal: {title} ({goal['target']} {goal['unit']})")
            elif t == "goal_progress" and a.get("id") in goal_ids:
                for x in g["goals"]:
                    if x["id"] == a["id"]:
                        x["manual"] = x.get("manual", 0) + float(a.get("delta", 0))
                        done.append(f"📈 {x['title']}: +{a.get('delta')}")
            elif t == "add_slot":
                start, end = a.get("start"), a.get("end")
                if not (_valid_time(start) and _valid_time(end) and start != end):
                    done.append(f"⚠️ Slot skip (time galat): {a.get('task')}")
                    continue
                kind = a.get("kind") if a.get("kind") in PRESETS else "custom"
                allow = list(PRESETS[kind]) + [str(x).lower()[:40] for x in a.get("allow_extra") or [] if str(x).strip()]
                title = str(a.get("task", "Focus"))[:80]
                slot_date = _iso(a.get("date")) or (today if a.get("today_only") else None)
                days = [d for d in a.get("days") or [] if d in DAYS] or DAYS
                # A slot can't cross midnight in the schedule, so 22:30–00:30 becomes 22:30–23:59 + 00:00–00:30 next day.
                parts = [(start, end)] if start < end else [(start, "23:59"), ("00:00", end)]
                for n, (s, e) in enumerate(parts):
                    if s >= e:
                        continue
                    if slot_date:
                        d = date.fromisoformat(slot_date) + timedelta(days=n)
                        slot = {"days": [DAYS[d.weekday()]], "date": d.isoformat()}
                        if n:
                            slot["carry"] = True  # after-midnight spill: doesn't make that day "planned"
                    else:
                        slot = {"days": days if n == 0 else [DAYS[(DAYS.index(x) + 1) % 7] for x in days]}
                    slot.update({"start": s, "end": e, "task": title, "kind": kind, "allow": allow})
                    clash = _overlaps(cfg["blocks"], slot, today_wd)
                    if clash:
                        done.append(f"⚠️ Slot skip — \"{clash['task']}\" ({clash['start']}–{clash['end']}) se clash")
                        continue
                    cfg["blocks"].append(slot)
                    when = _day_label(slot["date"]) if slot.get("date") else ("roz" if len(slot["days"]) == 7 else ", ".join(slot["days"]))
                    done.append(f"📅 Slot: {title} {s}–{e} ({when})")
                    if n == 0:  # the plan item also goes on that day's checklist
                        _add_slot_task(g, title, start, end, slot_date, today, a.get("goal_id") if a.get("goal_id") in goal_ids else None)
            elif t == "delete_slot":
                i = int(a.get("index", -1))
                if 0 <= i < len(cfg["blocks"]):
                    b = cfg["blocks"][i]
                    if active and b == active:
                        done.append(f"⚠️ \"{b['task']}\" abhi chal raha hai — beech me delete nahi hoga")
                        continue
                    cfg["blocks"][i] = None
                    done.append(f"🗑 Slot hataya: {b['task']} {b['start']}–{b['end']}")
            elif t == "break" and break_fn:
                m = int(a.get("minutes", 10))
                break_fn(m)
                done.append(f"☕ {m} min break shuru")
        except (TypeError, ValueError) as e:
            done.append(f"⚠️ {t} skip ({e})")

    cfg["blocks"] = sorted([b for b in cfg["blocks"] if b], key=lambda b: b["start"])
    store.save_goals(g)
    SCHEDULE_FILE.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
    return done


def chat(message, current_block=None, break_fn=None, source="laptop"):
    """One assistant turn. Returns {"reply", "done"}. Raises RuntimeError on AI failure."""
    h = history()
    msgs = [{"role": "system", "content": SYSTEM},
            {"role": "system", "content": "CONTEXT:\n" + json.dumps(_context(), ensure_ascii=False)}]
    for m in h[-10:]:
        msgs.append({"role": m["role"], "content": m["content"] if m["role"] == "user"
                     else json.dumps({"reply": m["content"], "done": m.get("done", [])}, ensure_ascii=False)})
    msgs.append({"role": "user", "content": message})

    out = _call_llm(msgs)
    actions = out.get("actions") or []
    done = []
    if actions:
        _snapshot()
        done = apply(actions, current_block, break_fn)
    reply = str(out.get("reply") or "Ho gaya 👍")
    if any(d.startswith("⚠️") for d in done):
        reply += "\n(Kuch cheezen skip hui — neeche dekho ⚠️)"
    now = datetime.now().isoformat(timespec="seconds")
    h += [{"role": "user", "content": message, "ts": now, "source": source},
          {"role": "assistant", "content": reply, "done": done, "ts": now, "undo": bool(done)}]
    _save_history(h)
    return {"reply": reply, "done": done}
