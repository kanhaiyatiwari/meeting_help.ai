package com.kanha.focusguard

import android.content.Context
import android.os.Handler
import android.os.Looper
import org.json.JSONObject
import java.io.IOException
import java.net.ConnectException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder
import java.time.LocalDate
import java.util.concurrent.Executors

/** Talks to the laptop guard's phone API (same Wi-Fi). Everything runs on one background thread. */
object Sync {
    private const val DEFAULT_PORT = 7779
    private val exec = Executors.newSingleThreadExecutor()
    private val main = Handler(Looper.getMainLooper())

    /** Pull schedule/tasks, push today's phone usage. `done` gets null on success or a readable error. */
    fun syncAsync(ctx: Context, done: ((String?) -> Unit)? = null) = exec.execute {
        val err = runCatching { sync(ctx.applicationContext) }.exceptionOrNull()?.let(::friendly)
        if (done != null) main.post { done(err) }
    }

    fun postAsync(path: String, body: JSONObject, done: ((String?) -> Unit)? = null) = exec.execute {
        val err = runCatching { request(path, body.toString()) }.exceptionOrNull()?.let(::friendly)
        if (done != null) main.post { done(err) }
    }

    /** POST and hand back the parsed JSON response (or a readable error). */
    fun askAsync(path: String, body: JSONObject, done: (JSONObject?, String?) -> Unit) = exec.execute {
        val res = runCatching { JSONObject(request(path, body.toString())) }
        main.post { done(res.getOrNull(), res.exceptionOrNull()?.let(::friendly)) }
    }

    private fun sync(ctx: Context) {
        Store.saveConfig(JSONObject(request("/phone/sync", null)))
        val usage = UsageTracker.usageJson(ctx)
        request("/phone/usage", JSONObject().put("date", LocalDate.now().toString()).put("usage", usage).toString())
        Store.lastSync = System.currentTimeMillis()
    }

    private fun request(path: String, body: String?): String {
        if (Store.host.isBlank() || Store.code.isBlank()) throw IllegalStateException("not paired")
        val host = if (':' in Store.host) Store.host else "${Store.host}:$DEFAULT_PORT"
        val conn = URL("http://$host$path?token=${URLEncoder.encode(Store.code, "UTF-8")}").openConnection() as HttpURLConnection
        conn.connectTimeout = 4000
        conn.readTimeout = if (path.contains("assistant")) 60_000 else 6000  // AI replies can take a while
        try {
            if (body != null) {
                conn.requestMethod = "POST"
                conn.doOutput = true
                conn.setRequestProperty("Content-Type", "application/json")
                conn.outputStream.use { it.write(body.toByteArray()) }
            }
            val code = conn.responseCode
            val text = (if (code in 200..299) conn.inputStream else conn.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            if (code !in 200..299) throw IOException(runCatching { JSONObject(text).getString("error") }.getOrDefault("HTTP $code"))
            return text
        } finally {
            conn.disconnect()
        }
    }

    private fun friendly(e: Throwable): String = when (e) {
        is IllegalStateException -> "Pehle laptop se connect karo"
        is ConnectException, is SocketTimeoutException ->
            "Laptop nahi mila — same Wi-Fi pe ho? Laptop pe guard ON hai?"
        else -> e.message ?: "Sync fail hua"
    }
}
