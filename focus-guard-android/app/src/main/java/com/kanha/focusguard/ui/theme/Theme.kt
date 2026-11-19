package com.kanha.focusguard.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

/** Same palette as the laptop Focus Guard app. */
object FG {
    val bg = Color(0xFF0D0F14)
    val card = Color(0xFF161922)
    val card2 = Color(0xFF1D212C)
    val line = Color(0xFF262B38)
    val text = Color(0xFFECEEF4)
    val muted = Color(0xFF8B92A5)
    val green = Color(0xFF22C55E)
    val red = Color(0xFFF43F5E)
    val dsa = Color(0xFF818CF8)
    val office = Color(0xFFFBBF24)
    val focus = Color(0xFF3987E5)
    val dist = Color(0xFFE66767)
}

private val Scheme = darkColorScheme(
    primary = FG.dsa,
    onPrimary = FG.bg,
    background = FG.bg,
    onBackground = FG.text,
    surface = FG.card,
    onSurface = FG.text,
    surfaceVariant = FG.card2,
    onSurfaceVariant = FG.muted,
    outline = FG.line,
    error = FG.red,
)

@Composable
fun FocusGuardTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = Scheme, typography = Typography, content = content)
}
