/*
 * Copyright (C) 2016-2026 Álinson Santos Xavier <git@axavier.org>
 *
 * This file is part of Loop Habit Tracker.
 *
 * Loop Habit Tracker is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by the
 * Free Software Foundation, either version 3 of the License, or (at your
 * option) any later version.
 *
 * Loop Habit Tracker is distributed in the hope that it will be useful, but
 * WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY
 * or FITNESS FOR A PARTICULAR PURPOSE. See the GNU General Public License for
 * more details.
 *
 * You should have received a copy of the GNU General Public License along
 * with this program. If not, see <http://www.gnu.org/licenses/>.
 */
package org.isoron.uhabits.core.ai

import org.isoron.platform.time.LocalDate
import org.isoron.uhabits.core.models.Entry
import org.isoron.uhabits.core.sync.Json
import org.isoron.uhabits.core.sync.asDouble
import org.isoron.uhabits.core.sync.asMap
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.roundToLong

/*
 * "AI 记录" (cloud/SYNC-PROTOCOL.md §6): the user says what they did, the server asks a model
 * to map it onto their habits and returns *suggestions*; the app shows them for confirmation
 * and writes the confirmed ones through the normal command path.
 *
 * Everything here is plain logic (no Android), so that it can be unit tested.
 */

/** One suggested entry. [habitKey] is a habit uuid or `new:<index into newHabits>`. */
data class AiItem(
    val habitKey: String,
    val date: LocalDate,
    val kind: String,
    val amount: Double,
    val notes: String
) {
    /** Index into [AiResult.newHabits] when this item is for a habit that does not exist yet. */
    val newIndex: Int?
        get() = NEW_KEY.matchEntire(habitKey)?.groupValues?.get(1)?.toIntOrNull()

    companion object {
        private val NEW_KEY = Regex("^new:(\\d{1,4})$")
    }
}

data class AiNewHabit(
    val name: String,
    val type: String,
    val unit: String,
    val reason: String
) {
    val isNumeric: Boolean get() = type == "numeric"
}

data class AiResult(
    val action: String,
    val message: String,
    val items: List<AiItem>,
    val newHabits: List<AiNewHabit>
) {
    /** Indices of new-habit suggestions that no item refers to (shown unchecked). */
    val unreferencedNewHabits: List<Int>
        get() {
            val used = items.mapNotNull { it.newIndex }.toSet()
            return newHabits.indices.filter { it !in used }
        }

    /** Whether a confirmation card should be shown under the message. */
    val hasCard: Boolean
        get() = if (action == ACTION_RECORD) items.isNotEmpty() else newHabits.isNotEmpty()

    companion object {
        const val ACTION_RECORD = "record"
        const val ACTION_ASK = "ask"
        const val ACTION_NONE = "none"
    }
}

/** A turn sent to the server as context: user's own words or the assistant's `message`. */
data class AiTurn(val role: String, val content: String)

/** How a date is shown on the card. */
sealed class AiDayLabel {
    object Today : AiDayLabel()
    object Yesterday : AiDayLabel()
    object DayBeforeYesterday : AiDayLabel()
    data class Date(val month: Int, val day: Int) : AiDayLabel()
}

class AiResponseException(message: String) : Exception(message)

object AiLog {
    const val MAX_TEXT = 1000
    const val MAX_HISTORY = 12
    private const val MAX_NOTES = 5000
    private const val MAX_NAME = 200
    private const val MAX_UNIT = 50

    private val ISO_DATE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})$")

    fun requestBody(text: String, history: List<AiTurn>, today: LocalDate): String =
        Json.write(
            linkedMapOf(
                "text" to text.take(MAX_TEXT),
                "history" to history.takeLast(MAX_HISTORY).map {
                    linkedMapOf("role" to it.role, "content" to it.content.take(MAX_TEXT))
                },
                "today" to today.toCSVString()
            )
        )

    fun parseDate(s: String?): LocalDate? {
        val m = ISO_DATE.matchEntire(s ?: return null) ?: return null
        val (y, mo, d) = m.destructured
        val year = y.toInt()
        val month = mo.toInt()
        val day = d.toInt()
        if (year < 1900 || month !in 1..12 || day !in 1..31) return null
        val date = LocalDate(year, month, day)
        if (date.year != year || date.month != month || date.day != day) return null
        return date
    }

    /** Parses the server's answer; malformed items are dropped, a malformed body throws. */
    fun parseResponse(body: String): AiResult {
        val obj = try {
            Json.parse(body).asMap()
        } catch (e: Json.ParseException) {
            null
        } ?: throw AiResponseException("invalid response")
        val action = (obj["action"] as? String)
            ?.takeIf { it == AiResult.ACTION_RECORD || it == AiResult.ACTION_ASK || it == AiResult.ACTION_NONE }
            ?: AiResult.ACTION_NONE
        val message = (obj["message"] as? String)?.trim() ?: ""
        val newHabits = (obj["newHabits"] as? List<*>).orEmpty().mapNotNull { raw ->
            val m = raw.asMap() ?: return@mapNotNull null
            val name = (m["name"] as? String)?.trim().orEmpty()
            if (name.isEmpty()) return@mapNotNull null
            AiNewHabit(
                name = name,
                type = if (m["type"] == "numeric") "numeric" else "yesno",
                unit = (m["unit"] as? String)?.trim().orEmpty(),
                reason = (m["reason"] as? String)?.trim().orEmpty()
            )
        }
        val items = (obj["items"] as? List<*>).orEmpty().mapNotNull { raw ->
            val m = raw.asMap() ?: return@mapNotNull null
            val key = m["habitKey"] as? String ?: return@mapNotNull null
            val date = parseDate(m["date"] as? String) ?: return@mapNotNull null
            val kind = (m["kind"] as? String)?.takeIf { it in KINDS } ?: return@mapNotNull null
            val amount = m["amount"].asDouble() ?: 0.0
            if (amount.isNaN() || amount.isInfinite()) return@mapNotNull null
            val item = AiItem(key, date, kind, amount, (m["notes"] as? String)?.trim().orEmpty())
            val idx = item.newIndex
            if (key.startsWith("new:") && (idx == null || idx >= newHabits.size)) return@mapNotNull null
            item
        }
        val effectiveAction = if (action == AiResult.ACTION_RECORD && items.isEmpty()) AiResult.ACTION_NONE else action
        return AiResult(effectiveAction, message, items, newHabits)
    }

    private val KINDS = setOf("yes", "no", "skip", "amount")

    /** `Entry.value` for an item: yes→YES_MANUAL, no→NO, skip→SKIP, amount→round(amount×1000). */
    fun entryValue(item: AiItem): Int = when (item.kind) {
        "yes" -> Entry.YES_MANUAL
        "no" -> Entry.NO
        "skip" -> Entry.SKIP
        else -> (item.amount * 1000).roundToLong().coerceIn(0L, Int.MAX_VALUE.toLong()).toInt()
    }

    /**
     * Notes merge (§6): existing notes are kept; new notes are appended with "；" unless
     * the existing notes already contain them.
     */
    fun mergeNotes(old: String, new: String): String {
        val o = old.trim()
        val n = new.trim()
        val merged = when {
            n.isEmpty() -> old
            o.isEmpty() -> n
            o.contains(n) -> old
            else -> "$o；$n"
        }
        return merged.take(MAX_NOTES)
    }

    fun dayLabel(date: LocalDate, today: LocalDate): AiDayLabel = when (today.daysSince2000 - date.daysSince2000) {
        0 -> AiDayLabel.Today
        1 -> AiDayLabel.Yesterday
        2 -> AiDayLabel.DayBeforeYesterday
        else -> AiDayLabel.Date(date.month, date.day)
    }

    /** "5", "5.2", "0.125" (at most 3 decimals, like Loop's number inputs). */
    fun formatAmount(amount: Double): String =
        BigDecimal(amount).setScale(3, RoundingMode.HALF_UP).stripTrailingZeros().let {
            if (it.signum() == 0) "0" else it.toPlainString()
        }

    fun clipName(name: String) = name.trim().take(MAX_NAME)
    fun clipUnit(unit: String) = unit.trim().take(MAX_UNIT)
}
