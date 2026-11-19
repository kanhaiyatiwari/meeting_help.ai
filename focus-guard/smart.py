"""Smart mode: asks the AI whether what's on screen (window title / visible text — never images)
is related to the current study slot. Answers are cached so the same page isn't asked twice.

Verdicts:
  related    -> allow (and count as focus)
  neutral    -> allow (new tab, file explorer, settings, music without video, ...)
  unclear    -> can't tell from the text (e.g. a chat app's title) -> ask the user for a reason
  unrelated  -> block
"""
import hashlib
import json
import threading
import time

import assistant
import store

CACHE_FILE = store.DATA / "smart_cache.json"
TTL = 6 * 3600  # seconds a verdict stays valid
NEUTRAL_TITLES = ("new tab", "new incognito tab", "start page", "downloads", "settings", "history")
MESSAGING = ("whatsapp", "telegram", "discord", "messenger", "signal")

PROMPT = """You are a focus coach deciding if what a student has open matches their current study slot.
Current slot task: {task}
Allowed hints for this slot: {allow}
Their goals: {goals}

They opened: app="{app}", window/page title="{title}"
{text_block}
Answer two separate questions.

1) "screen" — what KIND of screen is this (ignore the topic here):
   "feed"    = an app's home/feed with many different recommended items (YouTube home, Instagram home feed, X timeline)
   "search"  = typing a search, or a list of search results
   "list"    = a chat list, inbox, channel page, playlist — nothing opened yet
   "content" = ONE specific thing is open: a video playing (title + views/Subscribe/Comments), an article, a course page,
               docs, an open chat conversation, an AI chat, code
   "short"   = a Shorts/Reels/TikTok-style vertical short video player (hashtags, Remix, swipe feed of single clips)
   "utility" = new tab, settings, file manager, calculator, system dialog
   Navigation labels that are always visible (Home, Shorts, Reels, Subscriptions, You, Library, Search, Explore,
   Chats, Status, Calls, Profile) do NOT decide the kind — the word "Shorts" in a bottom bar is not a Short playing.

2) "about_slot" — is the open thing (or the search query) about the slot's topic or the same learning area
   (docs, tutorials, courses, Q&A, notes, interview prep for the same tech stack — e.g. Java/backend prep during a
   Spring slot — chat messages asking for/sharing notes, doubts, code on the topic)?
   "yes" / "no" (entertainment, movies, memes, gossip, hangout plans, shopping, games, adult, a DIFFERENT topic such
   as startup ideas during a Spring slot) / "unknown" (no readable content, e.g. an open chat with no message text).
   Examples for a "Spring Boot study" slot: "NPCI Java Prep Course" -> yes (Java backend interview prep);
   "Java interview questions" -> yes; "Hibernate / JPA tutorial" -> yes; "System design basics" -> yes;
   "Startup ideas for India" -> no; "IPL highlights" -> no; "React tutorial" -> no (different stack).
   Courses / prep material for the same tech stack or the same job goal count as "yes".

Reply ONLY JSON: {{"screen":"feed|search|list|content|short|utility","about_slot":"yes|no|unknown","reason":"<max 12 words, Hinglish>"}}"""


SHORT_MARKERS = ("remix", "original audio", "#shorts", "use this sound", "use template")


def _verdict(screen, about, text=""):
    """Turns the AI's two answers into a decision (the rule lives in code, not in the model)."""
    if any(m in text.lower() for m in SHORT_MARKERS):  # Shorts / Reels player buttons
        screen = "short"
    if screen == "utility":
        return "neutral"
    if about == "yes":
        return "related"
    if screen in ("feed", "search", "list"):
        return "browsing"  # still looking for something: allowed for a while (see browse_gate)
    if about == "no":
        return "unrelated"
    return "unclear"

BROWSE_LIMIT = 90   # seconds of feed / search browsing allowed before asking for a reason
BROWSE_GAP = 120    # a pause longer than this starts the browse timer over
_browse = {}        # who -> (started, last_seen)


def browse_gate(who, v):
    """Turns a 'browsing' verdict into 'neutral' while the user is still looking for something, and into
    'unclear' (=> ask for a reason) after BROWSE_LIMIT seconds of feed scrolling. Other verdicts reset the timer."""
    now = time.time()
    if v.get("verdict") != "browsing":
        _browse.pop(who, None)
        return v
    started, last = _browse.get(who, (now, now))
    if now - last > BROWSE_GAP:
        started = now
    _browse[who] = (started, now)
    if now - started > BROWSE_LIMIT:
        return {"verdict": "unclear", "reason": "Kaafi der se feed scroll ho raha hai — kya dhoondh rahe ho?"}
    return {"verdict": "neutral", "reason": f"Dhoondh rahe ho — {int(BROWSE_LIMIT - (now - started))}s hai kuch kholne ke liye"}

_lock = threading.Lock()
_cache = None
_pending = set()


def _load():
    global _cache
    if _cache is None:
        try:
            _cache = json.loads(CACHE_FILE.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            _cache = {}
    return _cache


def _key(task, app, title, text):
    raw = f"{task}|{app}|{title.strip().lower()[:200]}|{text.strip().lower()[:400]}"
    return hashlib.sha1(raw.encode()).hexdigest()[:16]


def quick_verdict(title):
    """Decisions that don't need the AI."""
    t = title.strip().lower()
    if not t or any(t.startswith(n) for n in NEUTRAL_TITLES):
        return {"verdict": "neutral", "reason": "khaali / utility page"}
    if any(m in t for m in MESSAGING):  # a chat's title says nothing about the conversation
        return {"verdict": "unclear", "reason": "Chat kis baare me hai? Batao"}
    return None


def cached(task, app, title, text=""):
    """Verdict dict if known (or decidable without AI), else None."""
    q = quick_verdict(title) if not text else None
    if q:
        return q
    with _lock:
        hit = _load().get(_key(task, app, title, text))
    if hit and time.time() - hit["ts"] < TTL:
        return hit
    return None


def classify(task, allow, app, title, text=""):
    """Blocking call (~1 s with Groq). Returns {"verdict", "reason"}; 'unclear' if the AI is unreachable."""
    hit = cached(task, app, title, text)
    if hit:
        return hit
    goals = ", ".join(g["title"] for g in store.load_goals()["goals"][:6]) or "-"
    text_block = f'Visible text on screen (truncated): "{text[:700]}"' if text else ""
    msgs = [{"role": "user", "content": PROMPT.format(task=task, allow=", ".join(allow[:12]) or "-", goals=goals,
                                                      app=app, title=title[:200], text_block=text_block)}]
    try:
        out = assistant._call_llm(msgs)
        verdict = _verdict(out.get("screen"), out.get("about_slot"), text)
        result = {"verdict": verdict, "reason": str(out.get("reason", ""))[:90], "ts": time.time()}
    except RuntimeError:
        return {"verdict": "unclear", "reason": "AI se check nahi ho paya"}  # not cached: retry next time
    with _lock:
        cache = _load()
        cache[_key(task, app, title, text)] = result
        if len(cache) > 2000:  # keep the file small: drop the oldest half
            for k in sorted(cache, key=lambda k: cache[k]["ts"])[:1000]:
                del cache[k]
        store._write(CACHE_FILE, cache)
    return result


def remember(task, app, title, verdict, reason, text=""):
    """Store a decision without asking the AI (e.g. the user's accepted reason teaches that this page is related)."""
    with _lock:
        cache = _load()
        cache[_key(task, app, title, text)] = {"verdict": verdict, "reason": reason[:90], "ts": time.time()}
        store._write(CACHE_FILE, cache)


def classify_async(task, allow, app, title, text=""):
    """Starts a background classification once per page; the guard picks the result up from the cache."""
    k = _key(task, app, title, text)
    with _lock:
        if k in _pending:
            return
        _pending.add(k)

    def run():
        try:
            classify(task, allow, app, title, text)
        finally:
            with _lock:
                _pending.discard(k)

    threading.Thread(target=run, daemon=True).start()


def judge_reason(task, window, reason):
    """AI check of a typed reason. Returns (accepted, message)."""
    msgs = [{"role": "user", "content": (
        "You are a strict but fair study accountability coach.\n"
        f"Current study slot: {task}\nThey want to use: {window}\nTheir reason: {reason}\n\n"
        "Accept only if the reason is genuinely related to the slot's topic or a real necessity "
        "(urgent family/office message, payment, health). Rationalised procrastination (movies, memes, "
        "'just checking', startup ideas during a Spring slot, another topic) is NOT ok.\n"
        'Reply ONLY JSON: {"ok": true|false, "reply": "<one short Hinglish line>"}')}]
    try:
        out = assistant._call_llm(msgs)
        return bool(out.get("ok")), str(out.get("reply", ""))[:150]
    except RuntimeError:
        return True, "(AI check nahi ho paya — reason accept kar liya.)"
