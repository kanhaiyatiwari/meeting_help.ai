package com.kanha.focusguard

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import org.json.JSONObject

/**
 * The "RUKO" block screen, drawn as an accessibility overlay window. Unlike starting an Activity
 * from the background, this can't be stopped by OEM restrictions (Xiaomi etc.) and needs no extra
 * permission. Typing a reason needs the keyboard, so that one option opens BlockActivity.
 */
class BlockOverlay(private val svc: AccessibilityService) {
    private val wm = svc.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    private var view: View? = null
    val showing get() = view != null

    private val bg = 0xFF0D0F14.toInt()
    private val text = 0xFFECEEF4.toInt()
    private val muted = 0xFF8B92A5.toInt()
    private val red = 0xFFF43F5E.toInt()
    private val green = 0xFF22C55E.toInt()
    private val card2 = 0xFF1D212C.toInt()
    private val yellow = 0xFFFBBF24.toInt()

    private fun dp(v: Int) = (v * svc.resources.displayMetrics.density).toInt()

    fun show(task: String, time: String, key: String, noReason: Boolean, aiNote: String? = null, label: String = key) {
        hide()
        val root = object : FrameLayout(svc) {
            override fun dispatchKeyEvent(e: KeyEvent): Boolean {
                if (e.keyCode == KeyEvent.KEYCODE_BACK) {
                    if (e.action == KeyEvent.ACTION_UP) backToWork()
                    return true
                }
                return super.dispatchKeyEvent(e)
            }
        }.apply { setBackgroundColor(bg) }

        val col = LinearLayout(svc).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setPadding(dp(24), dp(72), dp(24), dp(40))
        }
        root.addView(ScrollView(svc).apply { isFillViewport = true; addView(col) })

        fun label(s: String, sp: Float, color: Int, bold: Boolean = false, top: Int = 0) =
            col.addView(TextView(svc).apply {
                this.text = s; textSize = sp; setTextColor(color); gravity = Gravity.CENTER
                if (bold) typeface = Typeface.DEFAULT_BOLD
            }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = dp(top) })

        fun pill(fill: Int, stroke: Int? = null) = GradientDrawable().apply {
            cornerRadius = dp(14).toFloat(); setColor(fill); stroke?.let { setStroke(dp(1), it) }
        }

        fun button(s: String, fill: Int, fg: Int, top: Int, stroke: Int? = null, onClick: () -> Unit) =
            Button(svc).apply {
                this.text = s; setTextColor(fg); isAllCaps = false; textSize = 16f
                background = pill(fill, stroke); setOnClickListener { onClick() }
            }.also { col.addView(it, LinearLayout.LayoutParams(-1, dp(54)).apply { topMargin = dp(top) }) }

        label("RUKO. 🛑", 42f, red, bold = true)
        label("Abhi tumhe karna hai", 14f, muted, top = 18)
        label(task, 24f, text, bold = true)
        label(time, 13f, muted)
        label("Lekin tum khol rahe the: $label", 15f, muted, top = 12)
        if (!aiNote.isNullOrBlank()) label("🤖 $aiNote", 14f, yellow, top = 6)

        button("✅  Sorry, wapas kaam pe", green, bg, top = 30) { backToWork() }

        if (noReason) {
            label("Ye 24x7 blocked hai. Iske liye koi reason valid nahi.", 15f, red, top = 24)
        } else {
            button("✍️  Zaroori hai — reason likhta hoon", card2, text, top = 14, stroke = 0xFF262B38.toInt()) {
                hide()
                svc.startActivity(Intent(svc, BlockActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    .putExtra("task", task).putExtra("time", time).putExtra("key", key).putExtra("label", label))
            }
            label("☕ Thak gaye? Break lo", 14f, muted, top = 34)
            val row = LinearLayout(svc).apply { orientation = LinearLayout.HORIZONTAL }
            col.addView(row, LinearLayout.LayoutParams(-1, dp(48)).apply { topMargin = dp(8) })
            BlockActivity.BREAKS.forEach { m ->
                row.addView(Button(svc).apply {
                    this.text = "${m}m"; setTextColor(yellow); isAllCaps = false
                    background = pill(card2, 0xFF262B38.toInt())
                    setOnClickListener {
                        Store.startBreak(m)
                        Sync.postAsync("/phone/break", JSONObject().put("minutes", m))
                        hide()
                    }
                }, LinearLayout.LayoutParams(0, -1, 1f).apply { marginStart = dp(3); marginEnd = dp(3) })
            }
        }

        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.OPAQUE,
        )
        runCatching { wm.addView(root, lp); view = root }
    }

    private fun backToWork() {
        Store.bump("resisted")
        svc.performGlobalAction(AccessibilityService.GLOBAL_ACTION_HOME)
        hide()
    }

    fun hide() {
        view?.let { runCatching { wm.removeView(it) } }
        view = null
    }
}
