package com.kanha.focusguard

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kanha.focusguard.ui.theme.FG
import com.kanha.focusguard.ui.theme.FocusGuardTheme
import org.json.JSONObject

/** Full-screen "RUKO" screen shown over a distracting app. */
class BlockActivity : ComponentActivity() {
    companion object {
        @Volatile
        var showing = false
        val BREAKS = listOf(5, 10, 15, 20, 30)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        enableEdgeToEdge()
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() = backToWork()
        })
        render()
    }

    override fun onNewIntent(intent: android.content.Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        render()
    }

    override fun onResume() { super.onResume(); showing = true }
    override fun onPause() { super.onPause(); showing = false }

    private fun backToWork() {
        Store.bump("resisted")
        GuardService.goHome()
        finish()
    }

    private fun render() {
        val task = intent.getStringExtra("task") ?: ""
        val time = intent.getStringExtra("time") ?: ""
        val key = intent.getStringExtra("key") ?: ""
        val label = intent.getStringExtra("label") ?: key
        val noReason = intent.getBooleanExtra("noReason", false)
        val cfg = Store.config
        setContent {
            FocusGuardTheme {
                var reason by remember { mutableStateOf("") }
                var msg by remember { mutableStateOf<Pair<String, Boolean>?>(null) }
                Column(
                    Modifier.fillMaxSize().background(FG.bg).safeDrawingPadding()
                        .verticalScroll(rememberScrollState()).padding(24.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Spacer(Modifier.height(40.dp))
                    Text("RUKO. 🛑", color = FG.red, fontSize = 44.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(16.dp))
                    Text("Abhi tumhe karna hai", color = FG.muted, fontSize = 14.sp)
                    Text(task, color = FG.text, fontSize = 24.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center)
                    Text(time, color = FG.muted, fontSize = 13.sp)
                    Spacer(Modifier.height(12.dp))
                    Text("Lekin tum khol rahe the: $label", color = FG.muted, fontSize = 15.sp)
                    Spacer(Modifier.height(28.dp))
                    Button(
                        onClick = ::backToWork,
                        colors = ButtonDefaults.buttonColors(containerColor = FG.green, contentColor = FG.bg),
                        shape = RoundedCornerShape(14.dp),
                        modifier = Modifier.fillMaxWidth().height(56.dp),
                    ) { Text("✅  Sorry, wapas kaam pe", fontSize = 17.sp, fontWeight = FontWeight.Bold) }

                    if (noReason) {
                        Spacer(Modifier.height(24.dp))
                        Text("Ye 24x7 blocked hai. Iske liye koi reason valid nahi.", color = FG.red, textAlign = TextAlign.Center)
                        return@Column
                    }

                    Spacer(Modifier.height(28.dp))
                    Text("…ya honestly batao ye kyun zaroori hai:", color = FG.text, fontSize = 15.sp)
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = reason, onValueChange = { reason = it }, minLines = 2,
                        modifier = Modifier.fillMaxWidth(), placeholder = { Text("Bahane nahi chalenge…") },
                    )
                    Spacer(Modifier.height(8.dp))
                    var checking by remember { mutableStateOf(false) }
                    OutlinedButton(enabled = !checking, onClick = {
                        val minutes = cfg?.snoozeMinutes ?: 10
                        fun accept(text: String) {
                            Store.snooze(key, minutes)
                            msg = "$text — $minutes min milte hain." to true
                            window.decorView.postDelayed({ finish() }, 1500)
                        }
                        val lazy = Rules.checkReason(reason, 12)
                        if (lazy != null) { msg = lazy to false; return@OutlinedButton }
                        checking = true
                        msg = "🤖 Check ho raha hai…" to true
                        // The laptop AI judges the reason; offline we fall back to the plain length rule.
                        Sync.askAsync("/phone/judge_reason", JSONObject().put("app", label).put("reason", reason)) { res, _ ->
                            checking = false
                            when {
                                res == null -> Rules.checkReason(reason, cfg?.minReasonChars ?: 25)
                                    ?.let { msg = it to false } ?: accept("Theek hai")
                                res.optBoolean("ok") -> accept(res.optString("reply", "Theek hai"))
                                else -> msg = res.optString("reply", "Ye reason valid nahi hai") to false
                            }
                        }
                    }, shape = RoundedCornerShape(12.dp)) { Text("Reason submit karo", color = FG.text) }
                    msg?.let { (text, ok) ->
                        Spacer(Modifier.height(8.dp))
                        Text(text, color = if (ok) FG.green else FG.red, textAlign = TextAlign.Center)
                    }

                    Spacer(Modifier.height(36.dp))
                    Text("☕ Thak gaye? Break lo", color = FG.muted, fontSize = 14.sp)
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        BREAKS.forEach { m ->
                            OutlinedButton(
                                onClick = {
                                    Store.startBreak(m)
                                    Sync.postAsync("/phone/break", JSONObject().put("minutes", m))
                                    finish()
                                },
                                shape = RoundedCornerShape(10.dp),
                                contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp),
                            ) { Text("${m}m", color = FG.office) }
                        }
                    }
                }
            }
        }
    }
}
