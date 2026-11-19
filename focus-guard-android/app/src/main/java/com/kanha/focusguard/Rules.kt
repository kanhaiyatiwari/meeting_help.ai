package com.kanha.focusguard

import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

/** Maps the laptop's keyword lists (youtube, instagram, ...) onto Android apps and browser URLs. */
object Rules {
    private val DAYS = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")

    val KEYWORD_PACKAGES = mapOf(
        "youtube" to listOf("com.google.android.youtube", "app.revanced.android.youtube"),
        "instagram" to listOf("com.instagram.android", "com.instagram.lite"),
        "facebook" to listOf("com.facebook.katana", "com.facebook.lite"),
        "whatsapp" to listOf("com.whatsapp", "com.whatsapp.w4b"),
        "telegram" to listOf("org.telegram.messenger", "org.telegram.messenger.web"),
        "snapchat" to listOf("com.snapchat.android"),
        "reddit" to listOf("com.reddit.frontpage"),
        "twitter" to listOf("com.twitter.android"),
        "netflix" to listOf("com.netflix.mediaclient"),
        "hotstar" to listOf("in.startv.hotstar"),
        "primevideo" to listOf("com.amazon.avod.thirdpartyclient"),
        "cricbuzz" to listOf("com.cricbuzz.android"),
        "reels" to listOf("in.mohalla.video", "com.eterno.shortvideos"), // Moj, Josh
    )

    /** Browser package -> view id of its address bar. */
    val BROWSERS = mapOf(
        "com.android.chrome" to "com.android.chrome:id/url_bar",
        "com.brave.browser" to "com.brave.browser:id/url_bar",
        "com.microsoft.emmx" to "com.microsoft.emmx:id/url_bar",
        "com.sec.android.app.sbrowser" to "com.sec.android.app.sbrowser:id/location_bar_edit_text",
        "org.mozilla.firefox" to "org.mozilla.firefox:id/mozac_browser_toolbar_url_view",
    )

    fun keywordForPackage(pkg: String, keywords: List<String>): String? =
        keywords.firstOrNull { KEYWORD_PACKAGES[it.trim()]?.contains(pkg) == true }?.trim()

    fun keywordInUrl(url: String, keywords: List<String>): String? =
        keywords.map { it.trim() }.firstOrNull { it.length >= 3 && ' ' !in it && url.contains(it, ignoreCase = true) }

    /** Same rule as the laptop: a day with its own dated plan replaces that day's recurring slots. */
    private fun slotsFor(cfg: Config, now: LocalDateTime): List<Slot> {
        val today = now.toLocalDate().toString()
        val dated = cfg.slots.filter { it.date == today }
        // after-midnight spill-overs ("carry") always apply but don't replace the day's routine
        if (dated.any { !it.carry }) return dated
        return dated + cfg.slots.filter { it.date == null && DAYS[now.dayOfWeek.value - 1] in it.days }
    }

    fun currentSlot(cfg: Config, now: LocalDateTime = LocalDateTime.now()): Slot? {
        val hhmm = now.format(DateTimeFormatter.ofPattern("HH:mm"))
        return slotsFor(cfg, now).firstOrNull { it.start <= hhmm && hhmm < it.end }
    }

    fun nextSlot(cfg: Config, now: LocalDateTime = LocalDateTime.now()): Slot? {
        val hhmm = now.format(DateTimeFormatter.ofPattern("HH:mm"))
        return slotsFor(cfg, now).filter { it.start > hhmm }.minByOrNull { it.start }
    }

    private val LAZY = listOf("bas", "kuch nahi", "timepass", "bored", "mann kiya", "just", "nothing", "idk", "pata nahi")

    /** Same rule as the laptop: long enough and not an obvious lazy answer. Returns an error or null. */
    fun checkReason(reason: String, minChars: Int): String? {
        val r = reason.trim().lowercase()
        if (r.length < minChars || LAZY.any { r == it || r.startsWith("$it ") })
            return "Ye reason nahi hai, bahana hai. Thoda clearly batao (kam se kam $minChars characters)."
        return null
    }
}
