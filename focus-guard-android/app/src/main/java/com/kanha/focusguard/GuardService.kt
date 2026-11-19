package com.kanha.focusguard

import android.accessibilityservice.AccessibilityService
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import org.json.JSONObject

/**
 * Watches which app / browser page is in front. During a schedule slot, distraction apps get the
 * block screen; never-allowed ones are blocked 24x7. Also syncs with the laptop every 5 minutes.
 *
 * Smart mode: for distraction apps and browsers, the visible on-screen TEXT (never images) is sent
 * to the laptop's AI, which decides if it fits the current slot — so a Spring video on YouTube or
 * "bhai spring notes bhej" on WhatsApp is fine, but reels / movies / off-topic chats get blocked.
 */
class GuardService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: GuardService? = null

        private val CALL_APPS = setOf(
            "com.android.incallui", "com.google.android.dialer", "com.android.phone", "com.android.server.telecom",
        )
        private const val SMART_RECHECK_MS = 8_000L      // re-read the screen at most this often per app
        private const val DECISION_TTL_MS = 5 * 60_000L  // reuse a verdict for the same screen text
        private const val UNCLEAR_GRACE_MS = 20_000L     // time to open the relevant chat before asking for a reason

        fun goHome() {
            instance?.performGlobalAction(GLOBAL_ACTION_HOME)
        }
    }

    private val handler = Handler(Looper.getMainLooper())
    private val overlay by lazy { BlockOverlay(this) }
    private var lastUrlCheck = 0L
    private var lastBlockAt = 0L
    private var currentPkg = ""

    private val lastSmartCheck = HashMap<String, Long>()          // pkg -> uptime
    private val pending = HashMap<String, String>()               // pkg -> screen signature being classified
    private val decided = HashMap<String, Pair<String, Long>>()   // signature -> (verdict, uptime)
    private val reasons = HashMap<String, String>()               // signature -> AI reason
    private val unclearSince = HashMap<String, Long>()            // pkg -> uptime it first looked unclear

    private val syncLoop = object : Runnable {
        override fun run() {
            Sync.syncAsync(this@GuardService)
            handler.postDelayed(this, 5 * 60_000L)
        }
    }

    override fun onServiceConnected() {
        Store.init(this)
        instance = this
        handler.post(syncLoop)
    }

    override fun onDestroy() {
        overlay.hide()
        instance = null
        handler.removeCallbacksAndMessages(null)
        super.onDestroy()
    }

    override fun onInterrupt() {}

    private fun isSmartApp(pkg: String) =
        pkg in Rules.BROWSERS || Rules.KEYWORD_PACKAGES.values.any { pkg in it }

    override fun onAccessibilityEvent(e: AccessibilityEvent) {
        val pkg = e.packageName?.toString() ?: return
        if (overlay.showing && pkg in CALL_APPS) return overlay.hide()  // never cover an incoming call
        if (pkg == packageName || BlockActivity.showing || overlay.showing) return
        val stateChange = e.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED
        if (stateChange && pkg != currentPkg) {
            unclearSince.remove(currentPkg)  // left the app: its unclear timer starts over next time
            currentPkg = pkg
        }
        val smart = Store.config?.smartMode == true && isSmartApp(pkg)

        var url: String? = null
        val urlBarId = Rules.BROWSERS[pkg]
        if (urlBarId != null) {
            val now = SystemClock.uptimeMillis()
            if (!stateChange && now - lastUrlCheck < 1200) return
            lastUrlCheck = now
            val root = rootInActiveWindow ?: return
            url = root.findAccessibilityNodeInfosByViewId(urlBarId).firstOrNull()?.text?.toString()
        } else if (!stateChange && !smart) {
            return
        }
        evaluate(pkg, url, stateChange)
    }

    private fun evaluate(pkg: String, url: String?, stateChange: Boolean) {
        val cfg = Store.config ?: return
        val banned = Rules.keywordForPackage(pkg, cfg.neverAllowed)
            ?: url?.let { Rules.keywordInUrl(it, cfg.neverAllowed) }
        if (banned != null) return block(null, banned, noReason = true)
        if (Store.onBreak()) return
        val slot = Rules.currentSlot(cfg) ?: return
        val key = Rules.keywordForPackage(pkg, cfg.distractions)
            ?: url?.let { Rules.keywordInUrl(it, cfg.distractions) }
        if (cfg.smartMode && isSmartApp(pkg)) {
            if (Store.isSnoozed(key ?: pkg)) return
            return smartCheck(pkg, url, slot, key, stateChange)
        }
        if (key == null || Store.isSnoozed(key)) return
        block(slot, key, noReason = false)
    }

    /** Reads the visible text and lets the laptop AI judge it against the slot. */
    private fun smartCheck(pkg: String, url: String?, slot: Slot, key: String?, stateChange: Boolean) {
        val now = SystemClock.uptimeMillis()
        if (!stateChange && now - (lastSmartCheck[pkg] ?: 0) < SMART_RECHECK_MS) return
        lastSmartCheck[pkg] = now
        val text = (url?.let { "URL: $it | " } ?: "") + screenText()
        if (text.length < 4) return
        val sig = pkg + "|" + text.take(300)
        val label = appLabel(pkg)
        val snoozeKey = key ?: pkg

        decided[sig]?.let { (verdict, at) ->
            if (now - at < DECISION_TTL_MS) {
                act(pkg, verdict, slot, snoozeKey, reasons[sig], label)
                return
            }
        }
        if (pending[pkg] == sig) return
        pending[pkg] = sig
        Sync.askAsync("/phone/classify", JSONObject().put("app", label).put("title", "").put("text", text)) { res, err ->
            pending.remove(pkg)
            if (res == null) {
                // Laptop unreachable: fall back to the plain keyword rule.
                if (err != null && key != null && currentPkg == pkg && !Store.isSnoozed(key)) block(slot, key, false)
                return@askAsync
            }
            val verdict = res.optString("verdict")
            decided[sig] = verdict to SystemClock.uptimeMillis()
            reasons[sig] = res.optString("reason")
            if (decided.size > 300) decided.keys.take(150).forEach { decided.remove(it); reasons.remove(it) }
            if (currentPkg == pkg && !Store.isSnoozed(snoozeKey)) act(pkg, verdict, slot, snoozeKey, reasons[sig], label)
        }
    }

    /** unrelated -> block now; unclear (e.g. just the chat list) -> block only if it stays unclear for 20 s. */
    private fun act(pkg: String, verdict: String, slot: Slot, key: String, note: String?, label: String) {
        val now = SystemClock.uptimeMillis()
        when (verdict) {
            "unrelated" -> block(slot, key, false, note, label)
            "unclear" -> {
                val since = unclearSince.getOrPut(pkg) { now }
                if (now - since > UNCLEAR_GRACE_MS) block(slot, key, false, note, label)
                // look again once the grace is over, even if the screen didn't change
                else handler.postDelayed({ if (currentPkg == pkg) evaluate(pkg, null, stateChange = true) }, UNCLEAR_GRACE_MS + 500)
            }
            else -> unclearSince.remove(pkg)  // related / neutral
        }
    }

    /** Visible text of the active window (text + content descriptions), capped. No screenshots. */
    private fun screenText(): String {
        val root = rootInActiveWindow ?: return ""
        val sb = StringBuilder()
        val queue = ArrayDeque<AccessibilityNodeInfo>().apply { add(root) }
        var seen = 0
        while (queue.isNotEmpty() && sb.length < 900 && seen < 400) {
            val node = queue.removeFirst()
            seen++
            val t = (node.text ?: node.contentDescription)?.toString()?.trim()
            if (!t.isNullOrEmpty() && t.length > 1) sb.append(t.take(120)).append(" | ")
            for (i in 0 until node.childCount) node.getChild(i)?.let(queue::add)
        }
        return sb.toString()
    }

    private fun appLabel(pkg: String): String = runCatching {
        @Suppress("DEPRECATION")
        packageManager.getApplicationLabel(packageManager.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg.substringAfterLast('.'))

    private fun block(slot: Slot?, key: String, noReason: Boolean, aiNote: String? = null, label: String? = null) {
        val now = SystemClock.uptimeMillis()
        if (now - lastBlockAt < 1500) return  // one block screen per burst of events
        lastBlockAt = now
        Store.bump("blocks")
        // Kick the distracting app out, then cover the screen with the block overlay.
        performGlobalAction(GLOBAL_ACTION_HOME)
        overlay.show(
            task = slot?.task ?: "Kuch bhi productive",
            time = slot?.let { "${it.start} – ${it.end}" } ?: "24x7",
            key = key,
            noReason = noReason,
            aiNote = aiNote,
            label = label ?: key,
        )
    }
}
