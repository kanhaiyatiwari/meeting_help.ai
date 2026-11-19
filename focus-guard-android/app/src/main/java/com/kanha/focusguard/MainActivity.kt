package com.kanha.focusguard

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.kanha.focusguard.ui.theme.FG
import com.kanha.focusguard.ui.theme.FocusGuardTheme
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.time.LocalTime
import java.time.format.DateTimeFormatter

class MainActivity : ComponentActivity() {
    /** Bumped on every resume and on a timer so the screen re-reads permissions / usage. */
    private val tick = mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Store.init(this)
        enableEdgeToEdge()
        setContent { FocusGuardTheme { Home(tick.intValue, ::refresh) } }
    }

    override fun onResume() {
        super.onResume()
        refresh()
        if (Store.host.isNotBlank()) Sync.syncAsync(this) { refresh() }
    }

    private fun refresh() { tick.intValue++ }
}

private fun blockerOn(ctx: android.content.Context): Boolean =
    Settings.Secure.getString(ctx.contentResolver, Settings.Secure.ENABLED_ACCESSIBILITY_SERVICES)
        ?.contains("${ctx.packageName}/") == true

private fun hm(min: Int) = if (min >= 60) "${min / 60}h ${min % 60}m" else "${min}m"
private fun ampm(t: String) = LocalTime.parse(t).format(DateTimeFormatter.ofPattern("h:mm a"))

@Composable
private fun Home(tick: Int, refresh: () -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var showPair by remember { mutableStateOf(false) }
    var showBreak by remember { mutableStateOf(false) }
    var syncing by remember { mutableStateOf(false) }

    LaunchedEffect(Unit) { while (true) { delay(15_000); refresh() } }

    // re-read everything whenever tick changes
    val cfg = remember(tick) { Store.config }
    val blocker = remember(tick) { blockerOn(ctx) }
    val usage = remember(tick) { UsageTracker.hasPermission(ctx) }
    val apps = remember(tick) { UsageTracker.topApps(ctx) }
    val distMin = remember(tick) { UsageTracker.distractionMinutes(ctx) }
    val paired = remember(tick) { Store.host.isNotBlank() }

    fun syncNow() {
        syncing = true
        Sync.syncAsync(ctx) { err ->
            syncing = false
            Toast.makeText(ctx, err ?: "Synced ✅", Toast.LENGTH_SHORT).show()
            refresh()
        }
    }

    Column(
        Modifier.fillMaxSize().background(FG.bg).safeDrawingPadding()
            .verticalScroll(rememberScrollState()).padding(horizontal = 18.dp, vertical = 12.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        // header
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Focus", color = FG.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text(".", color = FG.green, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Text("Guard", color = FG.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.weight(1f))
            Pill(if (blocker) "🛡 Protection ON" else "⚠️ Protection OFF", if (blocker) FG.green else FG.red)
        }

        // setup steps
        if (!blocker || !usage || !paired) {
            Card {
                Text("Setup (ek baar)", color = FG.text, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Spacer(Modifier.height(4.dp))
                SetupRow("1. Blocking chalu karo", "Accessibility → Focus Guard → ON", blocker) {
                    ctx.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS))
                }
                SetupRow("2. Screen time dekhne do", "Usage access → Focus Guard → Allow", usage) {
                    ctx.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS))
                }
                SetupRow("3. Laptop se connect karo", "Laptop app → Plan → 📱 Phone connect", paired) { showPair = true }
            }
        }

        if (paired) AssistantCard(refresh)

        // hero
        val breakLeft = ((Store.breakEndsAt() - System.currentTimeMillis()) / 60_000).toInt()
        val slot = cfg?.let { Rules.currentSlot(it) }
        Card(accent = when {
            breakLeft >= 0 && Store.onBreak() -> FG.office
            slot != null -> FG.dsa
            else -> FG.muted
        }) {
            when {
                Store.onBreak() -> {
                    Label("☕ BREAK TIME")
                    Text("${breakLeft + 1} min baaki", color = FG.text, fontSize = 28.sp, fontWeight = FontWeight.Bold)
                    TextButton(onClick = { Store.endBreak(); refresh() }) { Text("Break khatam karo", color = FG.office) }
                }
                slot != null -> {
                    Label(if (blocker) "🔒 ABHI KA FOCUS" else "⚠️ ABHI KA FOCUS — protection OFF")
                    Text(slot.task, color = FG.text, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                    Text("${ampm(slot.start)} – ${ampm(slot.end)}", color = FG.muted)
                }
                cfg == null -> {
                    Label("👋 WELCOME")
                    Text("Laptop se connect karo", color = FG.text, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                    Text("Timetable, tasks aur goals laptop se aayenge.", color = FG.muted)
                }
                else -> {
                    Label("☕ FREE TIME")
                    Text("Abhi koi slot nahi", color = FG.text, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                    val next = Rules.nextSlot(cfg)
                    Text(next?.let { "Agla: ${it.task} · ${ampm(it.start)}" } ?: "Aaj ke saare slots ho gaye 🎉", color = FG.muted)
                }
            }
        }

        // tiles
        val tasks = cfg?.tasks.orEmpty()
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Tile("📵 Distraction", "${distMin}m", if (distMin < 15) "Reels-free day 🔥" else "Kam karo 😬", Modifier.weight(1f))
            Tile("💪 Bache", "${Store.counter("resisted")}/${Store.counter("blocks")}", "block pe wapas", Modifier.weight(1f))
            Tile("✅ Tasks", "${tasks.count { it.done }}/${tasks.size}", "aaj", Modifier.weight(1f))
        }

        // tasks
        if (tasks.isNotEmpty()) {
            SectionTitle("Aaj ke tasks")
            tasks.forEach { t ->
                Row(
                    Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(FG.card)
                        .border(1.dp, FG.line, RoundedCornerShape(14.dp))
                        .clickable {
                            Store.toggleTaskLocal(t.id)
                            refresh()
                            Sync.postAsync("/phone/toggle", JSONObject().put("id", t.id)) { err ->
                                if (err != null) Toast.makeText(ctx, "Laptop pe sync nahi hua: $err", Toast.LENGTH_SHORT).show()
                            }
                        }
                        .padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        Modifier.size(24.dp).clip(RoundedCornerShape(7.dp))
                            .background(if (t.done) FG.green else Color.Transparent)
                            .border(2.dp, if (t.done) FG.green else Color(0xFF4A5063), RoundedCornerShape(7.dp)),
                        contentAlignment = Alignment.Center,
                    ) { if (t.done) Text("✓", color = FG.bg, fontWeight = FontWeight.Bold) }
                    Spacer(Modifier.width(12.dp))
                    Text(
                        t.title + if (t.daily) "  🔁" else "",
                        color = if (t.done) FG.muted else FG.text, fontWeight = FontWeight.SemiBold,
                        textDecoration = if (t.done) TextDecoration.LineThrough else null,
                    )
                }
            }
        }

        // goals
        if (!cfg?.goals.isNullOrEmpty()) {
            SectionTitle("Goals")
            cfg!!.goals.forEach { g ->
                Card {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(g.emoji, fontSize = 22.sp)
                        Spacer(Modifier.width(10.dp))
                        Text(g.title, color = FG.text, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f),
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text("${g.progress.toInt()}/${g.target.toInt()} ${g.unit}", color = FG.muted, fontSize = 13.sp)
                    }
                    Spacer(Modifier.height(8.dp))
                    LinearProgressIndicator(
                        progress = { (g.progress / g.target).toFloat().coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(8.dp).clip(CircleShape),
                        color = FG.dsa, trackColor = FG.card2, drawStopIndicator = {},
                    )
                }
            }
        }

        // where did the phone time go
        if (apps.isNotEmpty()) {
            SectionTitle("Aaj phone time kahan gaya")
            Card {
                val max = apps.maxOf { it.minutes }.coerceAtLeast(1)
                apps.forEach { a ->
                    Row(Modifier.padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text(a.label, color = FG.text, fontSize = 14.sp, modifier = Modifier.width(110.dp),
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Box(Modifier.weight(1f).height(8.dp).clip(CircleShape).background(FG.card2)) {
                            Box(Modifier.fillMaxWidth(a.minutes / max.toFloat()).height(8.dp).clip(CircleShape)
                                .background(if (a.distraction) FG.dist else FG.muted))
                        }
                        Text(hm(a.minutes), color = FG.muted, fontSize = 13.sp, modifier = Modifier.width(64.dp).padding(start = 8.dp))
                    }
                }
            }
        }

        // actions
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = { showBreak = true }, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) {
                Text(if (Store.onBreak()) "☕ Break chal raha" else "☕ Break lo", color = FG.office)
            }
            OutlinedButton(onClick = ::syncNow, enabled = paired && !syncing, modifier = Modifier.weight(1f), shape = RoundedCornerShape(12.dp)) {
                Text(if (syncing) "Syncing…" else "🔄 Sync now", color = FG.text)
            }
        }
        val last = Store.lastSync
        Text(
            if (last == 0L) "Abhi tak sync nahi hua" else "Last sync: ${(System.currentTimeMillis() - last) / 60_000} min pehle · laptop ${Store.host}",
            color = FG.muted, fontSize = 12.sp, modifier = Modifier.clickable { showPair = true },
        )
        Spacer(Modifier.height(20.dp))
    }

    if (showPair) PairDialog(onDismiss = { showPair = false }, onSaved = { showPair = false; syncNow() })
    if (showBreak) BreakDialog(onDismiss = { showBreak = false }) { m ->
        Store.startBreak(m)
        Sync.postAsync("/phone/break", JSONObject().put("minutes", m))
        showBreak = false
        refresh()
    }
}

/** "Bolo kya karna hai" — voice/text to the laptop AI, which creates tasks/goals/slots. */
@Composable
private fun AssistantCard(refresh: () -> Unit) {
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var input by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var reply by remember { mutableStateOf<String?>(null) }
    var done by remember { mutableStateOf(listOf<String>()) }

    fun afterChange() = Sync.syncAsync(ctx) { refresh() }

    fun send(text: String) {
        if (text.isBlank() || busy) return
        busy = true
        reply = null
        Sync.askAsync("/phone/assistant", JSONObject().put("message", text.trim())) { res, err ->
            busy = false
            if (err != null || res == null) {
                Toast.makeText(ctx, err ?: "AI fail hua", Toast.LENGTH_LONG).show()
                input = text
            } else {
                input = ""
                reply = res.optString("reply")
                val arr = res.optJSONArray("done")
                done = List(arr?.length() ?: 0) { arr!!.getString(it) }
                if (done.isNotEmpty()) afterChange()
            }
        }
    }

    val voice = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult(),
    ) { r ->
        r.data?.getStringArrayListExtra(android.speech.RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let { send(it) }
    }

    Card(accent = FG.dsa) {
        Label("🤖 AI ASSISTANT")
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = input, onValueChange = { input = it }, modifier = Modifier.weight(1f),
                placeholder = { Text("Bolo ya likho aaj kya karna hai…", fontSize = 14.sp) }, maxLines = 4,
                enabled = !busy,
            )
            Spacer(Modifier.width(8.dp))
            Box(
                Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(if (busy) FG.card2 else FG.dsa)
                    .clickable(enabled = !busy) {
                        if (input.isNotBlank()) send(input)
                        else runCatching {
                            voice.launch(
                                Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
                                    .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE_MODEL,
                                        android.speech.RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                                    .putExtra(android.speech.RecognizerIntent.EXTRA_LANGUAGE, "en-IN")
                                    .putExtra(android.speech.RecognizerIntent.EXTRA_PROMPT, "Bolo aaj kya karna hai…"),
                            )
                        }.onFailure { Toast.makeText(ctx, "Voice typing nahi mila — type karo", Toast.LENGTH_SHORT).show() }
                    },
                contentAlignment = Alignment.Center,
            ) { Text(if (busy) "…" else if (input.isNotBlank()) "➤" else "🎤", fontSize = 20.sp, color = FG.bg) }
        }
        if (busy) Text("Soch raha hoon… 🤔", color = FG.muted, fontSize = 13.sp, modifier = Modifier.padding(top = 8.dp))
        reply?.let { r ->
            Spacer(Modifier.height(10.dp))
            Text(r, color = FG.text, fontSize = 14.sp)
            done.forEach { d ->
                Text(d, color = FG.muted, fontSize = 13.sp,
                    modifier = Modifier.padding(top = 4.dp).clip(RoundedCornerShape(8.dp)).background(FG.card2)
                        .padding(horizontal = 8.dp, vertical = 3.dp))
            }
            if (done.isNotEmpty()) TextButton(onClick = {
                Sync.askAsync("/phone/assistant_undo", JSONObject()) { _, err ->
                    Toast.makeText(ctx, err ?: "Undo ho gaya ↩️", Toast.LENGTH_SHORT).show()
                    if (err == null) { done = emptyList(); reply = null; afterChange() }
                }
            }) { Text("↩️ Undo", color = FG.muted) }
        }
    }
}

@Composable
private fun PairDialog(onDismiss: () -> Unit, onSaved: () -> Unit) {
    var host by remember { mutableStateOf(Store.host) }
    var code by remember { mutableStateOf(Store.code) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = FG.card,
        title = { Text("📱 Laptop se connect karo", color = FG.text) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Laptop app → Plan tab → 📱 Phone connect. Wahan dikhe address aur code yahan daalo. Dono same Wi-Fi pe hone chahiye.",
                    color = FG.muted, fontSize = 13.sp)
                OutlinedTextField(host, { host = it }, label = { Text("Laptop address") }, placeholder = { Text("192.168.1.5:7779") },
                    singleLine = true, keyboardOptions = KeyboardOptions(keyboardType = androidx.compose.ui.text.input.KeyboardType.Uri))
                OutlinedTextField(code, { code = it }, label = { Text("Pairing code") }, singleLine = true,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters))
            }
        },
        confirmButton = {
            Button(onClick = { Store.host = host; Store.code = code; onSaved() }, enabled = host.isNotBlank() && code.length >= 4) {
                Text("Connect")
            }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = FG.muted) } },
    )
}

@Composable
private fun BreakDialog(onDismiss: () -> Unit, onPick: (Int) -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = FG.card,
        title = { Text("☕ Kitna break chahiye?", color = FG.text) },
        text = {
            Column {
                Text("Break me phone aur laptop dono pe blocking ruk jayegi (porn block chalu rahega).", color = FG.muted, fontSize = 13.sp)
                Spacer(Modifier.height(14.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    BlockActivity.BREAKS.forEach { m ->
                        Box(
                            Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).background(FG.card2)
                                .border(1.dp, FG.line, RoundedCornerShape(12.dp)).clickable { onPick(m) }
                                .padding(vertical = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) { Text("${m}m", color = FG.text, fontWeight = FontWeight.Bold) }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel", color = FG.muted) } },
    )
}

@Composable
private fun Card(accent: Color? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(FG.card)
            .border(1.dp, accent?.copy(alpha = .5f) ?: FG.line, RoundedCornerShape(18.dp))
            .padding(18.dp),
        content = content,
    )
}

@Composable
private fun Label(text: String) =
    Text(text, color = FG.muted, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.sp)

@Composable
private fun SectionTitle(text: String) =
    Text(text, color = FG.text, fontSize = 17.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 8.dp))

@Composable
private fun Pill(text: String, color: Color) =
    Text(
        text, color = color, fontSize = 12.sp, fontWeight = FontWeight.SemiBold,
        modifier = Modifier.clip(CircleShape).background(color.copy(alpha = .12f)).padding(horizontal = 10.dp, vertical = 5.dp),
    )

@Composable
private fun Tile(k: String, v: String, d: String, modifier: Modifier) {
    Column(
        modifier.clip(RoundedCornerShape(14.dp)).background(FG.card).border(1.dp, FG.line, RoundedCornerShape(14.dp)).padding(12.dp),
    ) {
        Text(k, color = FG.muted, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
        Text(v, color = FG.text, fontSize = 22.sp, fontWeight = FontWeight.Bold)
        Text(d, color = FG.muted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

@Composable
private fun SetupRow(title: String, sub: String, done: Boolean, onClick: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(enabled = !done, onClick = onClick).padding(vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = if (done) FG.muted else FG.text, fontWeight = FontWeight.SemiBold,
                textDecoration = if (done) TextDecoration.LineThrough else null)
            Text(sub, color = FG.muted, fontSize = 12.sp)
        }
        if (done) Text("✅") else Button(
            onClick = onClick, shape = RoundedCornerShape(10.dp),
            colors = ButtonDefaults.buttonColors(containerColor = FG.text, contentColor = FG.bg),
        ) { Text("Kholo") }
    }
}
