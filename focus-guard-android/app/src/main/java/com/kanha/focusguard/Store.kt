package com.kanha.focusguard

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

data class Slot(
    val days: List<String>, val start: String, val end: String, val task: String, val allow: List<String>,
    val date: String? = null, // set = one-off slot for that date only
    val carry: Boolean = false, // after-midnight part of the previous day's slot
)
data class Task(val id: String, val title: String, val done: Boolean, val daily: Boolean)
data class Goal(val title: String, val emoji: String, val progress: Double, val target: Double, val unit: String)

data class Config(
    val slots: List<Slot>,
    val distractions: List<String>,
    val neverAllowed: List<String>,
    val snoozeMinutes: Int,
    val minReasonChars: Int,
    val tasks: List<Task>,
    val goals: List<Goal>,
    val laptopBreakEndsAt: Long, // phone clock, ms
    val smartMode: Boolean,      // let the laptop AI judge on-screen text instead of plain keywords
)

/** Everything the phone remembers, in SharedPreferences. Works offline from the last sync. */
object Store {
    private lateinit var p: SharedPreferences

    @Volatile
    var config: Config? = null
        private set

    fun init(ctx: Context) {
        if (::p.isInitialized) return
        p = ctx.applicationContext.getSharedPreferences("focusguard", Context.MODE_PRIVATE)
        config = p.getString("config", null)?.let { runCatching { parse(JSONObject(it)) }.getOrNull() }
    }

    var host: String
        get() = p.getString("host", "")!!
        set(v) = p.edit().putString("host", v.trim()).apply()

    var code: String
        get() = p.getString("code", "")!!
        set(v) = p.edit().putString("code", v.trim().uppercase()).apply()

    var lastSync: Long
        get() = p.getLong("lastSync", 0)
        set(v) = p.edit().putLong("lastSync", v).apply()

    fun saveConfig(json: JSONObject) {
        // Convert the laptop's break end (its clock) into phone time using the server's "now".
        val offsetMs = System.currentTimeMillis() - (json.optDouble("server_time", 0.0) * 1000).toLong()
        json.put("laptop_break_ends_at", (json.optDouble("break_until", 0.0) * 1000).toLong() + offsetMs)
        p.edit().putString("config", json.toString()).apply()
        config = parse(json)
    }

    fun toggleTaskLocal(id: String) {
        val json = JSONObject(p.getString("config", null) ?: return)
        val tasks = json.getJSONArray("tasks")
        for (i in 0 until tasks.length()) {
            val t = tasks.getJSONObject(i)
            if (t.getString("id") == id) t.put("done", !t.optBoolean("done"))
        }
        p.edit().putString("config", json.toString()).apply()
        config = parse(json)
    }

    // ---- break ----
    fun startBreak(minutes: Int) =
        p.edit().putLong("breakUntil", System.currentTimeMillis() + minutes * 60_000L).apply()

    fun endBreak() = p.edit().putLong("breakUntil", 0).apply()

    fun breakEndsAt(): Long = maxOf(p.getLong("breakUntil", 0), config?.laptopBreakEndsAt ?: 0)
    fun onBreak() = breakEndsAt() > System.currentTimeMillis()

    // ---- snooze after an accepted reason ----
    fun snooze(key: String, minutes: Int) =
        p.edit().putLong("snooze_$key", System.currentTimeMillis() + minutes * 60_000L).apply()

    fun isSnoozed(key: String) = p.getLong("snooze_$key", 0) > System.currentTimeMillis()

    // ---- daily counters (blocks / resisted) ----
    fun counter(name: String) = p.getInt("c_${LocalDate.now()}_$name", 0)
    fun bump(name: String) = p.edit().putInt("c_${LocalDate.now()}_$name", counter(name) + 1).apply()

    private fun strings(a: JSONArray?) = List(a?.length() ?: 0) { a!!.getString(it) }

    private fun parse(j: JSONObject): Config {
        val slots = j.optJSONArray("blocks") ?: JSONArray()
        val tasks = j.optJSONArray("tasks") ?: JSONArray()
        val goals = j.optJSONArray("goals") ?: JSONArray()
        return Config(
            slots = List(slots.length()) {
                val s = slots.getJSONObject(it)
                Slot(strings(s.optJSONArray("days")), s.getString("start"), s.getString("end"),
                    s.getString("task"), strings(s.optJSONArray("allow")),
                    s.optString("date").ifBlank { null }, s.optBoolean("carry"))
            },
            distractions = strings(j.optJSONArray("distractions")),
            neverAllowed = strings(j.optJSONArray("never_allowed")),
            snoozeMinutes = j.optInt("snooze_minutes", 10),
            minReasonChars = j.optInt("min_reason_chars", 25),
            tasks = List(tasks.length()) {
                val t = tasks.getJSONObject(it)
                Task(t.getString("id"), t.getString("title"), t.optBoolean("done"), t.optString("repeat") == "daily")
            },
            goals = List(goals.length()) {
                val g = goals.getJSONObject(it)
                Goal(g.getString("title"), g.optString("emoji", "🎯"), g.optDouble("progress", 0.0),
                    g.optDouble("target", 1.0), g.optString("unit", ""))
            },
            laptopBreakEndsAt = j.optLong("laptop_break_ends_at", 0),
            smartMode = j.optBoolean("smart_mode", true),
        )
    }
}
