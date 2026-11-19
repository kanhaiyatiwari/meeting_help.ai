package com.kanha.focusguard

import android.app.AppOpsManager
import android.app.usage.UsageEvents
import android.app.usage.UsageStatsManager
import android.content.Context
import android.os.Build
import android.os.Process
import org.json.JSONObject
import java.time.LocalDate
import java.time.ZoneId

data class AppTime(val label: String, val minutes: Int, val distraction: Boolean)

/** Per-app foreground time since midnight, from Android's usage events. */
object UsageTracker {
    private const val RESUMED = 1          // UsageEvents.Event.ACTIVITY_RESUMED
    private const val PAUSED = 2           // UsageEvents.Event.ACTIVITY_PAUSED
    private const val SCREEN_OFF = 16      // UsageEvents.Event.SCREEN_NON_INTERACTIVE

    fun hasPermission(ctx: Context): Boolean {
        val ops = ctx.getSystemService(AppOpsManager::class.java)
        val mode = if (Build.VERSION.SDK_INT >= 29)
            ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        else @Suppress("DEPRECATION")
            ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /** package -> foreground milliseconds today */
    fun today(ctx: Context): Map<String, Long> {
        if (!hasPermission(ctx)) return emptyMap()
        val usm = ctx.getSystemService(UsageStatsManager::class.java)
        val start = LocalDate.now().atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli()
        val end = System.currentTimeMillis()
        val events = usm.queryEvents(start, end)
        val ev = UsageEvents.Event()
        val open = HashMap<String, Long>()
        val total = HashMap<String, Long>()
        fun close(pkg: String, at: Long) {
            open.remove(pkg)?.let { total[pkg] = (total[pkg] ?: 0) + (at - it).coerceAtLeast(0) }
        }
        while (events.hasNextEvent()) {
            events.getNextEvent(ev)
            when (ev.eventType) {
                RESUMED -> open.putIfAbsent(ev.packageName, ev.timeStamp)
                PAUSED -> close(ev.packageName, ev.timeStamp)
                SCREEN_OFF -> open.keys.toList().forEach { close(it, ev.timeStamp) }
            }
        }
        open.keys.toList().forEach { close(it, end) }
        total.keys.removeAll(ignoredPackages(ctx))
        return total
    }

    /** Home screen and system UI aren't real "usage". */
    private fun ignoredPackages(ctx: Context): Set<String> {
        val home = ctx.packageManager.resolveActivity(
            android.content.Intent(android.content.Intent.ACTION_MAIN).addCategory(android.content.Intent.CATEGORY_HOME), 0,
        )?.activityInfo?.packageName
        return setOfNotNull(home, "com.android.systemui", ctx.packageName)
    }

    /** Distraction keyword for an app: from the synced lists, or the built-in map before the first sync. */
    private fun keyword(cfg: Config?, pkg: String): String? =
        if (cfg != null) Rules.keywordForPackage(pkg, cfg.distractions + cfg.neverAllowed)
        else Rules.KEYWORD_PACKAGES.entries.firstOrNull { pkg in it.value }?.key

    /** Laptop usage-file format: seconds per category + "category:app" seconds. */
    fun usageJson(ctx: Context): JSONObject {
        val cfg = Store.config
        val apps = JSONObject()
        var distraction = 0.0
        var other = 0.0
        for ((pkg, ms) in today(ctx)) {
            if (pkg == ctx.packageName) continue
            val sec = ms / 1000.0
            val kw = keyword(cfg, pkg)
            if (kw != null) {
                apps.put("distraction:$kw", apps.optDouble("distraction:$kw", 0.0) + sec)
                distraction += sec
            } else other += sec
        }
        return JSONObject()
            .put("focus", 0).put("offtask", 0)
            .put("distraction", distraction).put("other", other)
            .put("apps", apps)
            .put("blocks", Store.counter("blocks")).put("resisted", Store.counter("resisted"))
    }

    /** Top apps today for the home screen. */
    fun topApps(ctx: Context, limit: Int = 6): List<AppTime> {
        val pm = ctx.packageManager
        val cfg = Store.config
        return today(ctx).filterKeys { it != ctx.packageName }.entries
            .sortedByDescending { it.value }
            .map { (pkg, ms) ->
                val label = runCatching {
                    @Suppress("DEPRECATION")
                    pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
                }.getOrElse { pkg.substringAfterLast('.') }
                AppTime(label, (ms / 60_000).toInt(), keyword(cfg, pkg) != null)
            }
            .filter { it.minutes >= 1 }
            .take(limit)
    }

    fun distractionMinutes(ctx: Context): Int {
        val cfg = Store.config
        return (today(ctx).filterKeys { keyword(cfg, it) != null }.values.sum() / 60_000).toInt()
    }
}
