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
package org.isoron.uhabits.core.sync

import org.isoron.platform.time.LocalDate
import org.isoron.uhabits.core.models.Entry
import org.isoron.uhabits.core.models.Frequency
import org.isoron.uhabits.core.models.Habit
import org.isoron.uhabits.core.models.HabitType
import org.isoron.uhabits.core.models.NumericalHabitType
import org.isoron.uhabits.core.models.PaletteColor
import org.isoron.uhabits.core.models.Reminder
import org.isoron.uhabits.core.models.WeekdayList

/**
 * The content of one record (habit or entry), in canonical form. Two states are equal iff
 * they represent the same user data. A missing record is represented by [ABSENT].
 */
data class RecordState(val deleted: Boolean, val data: String?) {
    companion object {
        val ABSENT = RecordState(true, null)
    }
}

/** One record as sent to / received from the server (see cloud/SYNC-PROTOCOL.md). */
data class SyncRecord(
    val kind: String,
    val key: String,
    val updatedAt: Long,
    val state: RecordState
) {
    val id: String get() = recordId(kind, key)

    fun toJson(): Map<String, Any?> = linkedMapOf(
        "kind" to kind,
        "key" to key,
        "updatedAt" to updatedAt,
        "deleted" to state.deleted,
        "data" to state.data?.let { Json.parse(it) }
    )

    companion object {
        const val HABIT = "habit"
        const val ENTRY = "entry"

        fun recordId(kind: String, key: String) = if (kind == HABIT) "h:$key" else "e:$key"

        /** Parses a record received from the server. Returns null if it is malformed. */
        fun fromJson(obj: Map<String, Any?>): SyncRecord? {
            val kind = obj["kind"] as? String ?: return null
            val key = obj["key"] as? String ?: return null
            val updatedAt = obj["updatedAt"].asLong() ?: return null
            val deleted = obj["deleted"] as? Boolean ?: false
            val data = obj["data"].asMap()
            val state = when (kind) {
                HABIT -> {
                    if (!SyncCodec.isValidHabitKey(key)) return null
                    if (deleted) RecordState.ABSENT else SyncCodec.habitStateFromData(data ?: return null)
                }
                ENTRY -> {
                    SyncCodec.parseEntryKey(key) ?: return null
                    SyncCodec.entryStateFromData(deleted, data) ?: return null
                }
                else -> return null
            }
            return SyncRecord(kind, key, updatedAt, state)
        }
    }
}

/**
 * Conversion between Loop models and protocol records. Values are clamped to the limits
 * accepted by the server, so that a local record can never make a whole upload fail.
 */
object SyncCodec {
    const val MAX_NAME = 200
    const val MAX_QUESTION = 500
    const val MAX_DESCRIPTION = 5000
    const val MAX_CATEGORY = 100
    const val MAX_UNIT = 50
    const val MAX_NOTES = 5000
    private const val MAX_PALETTE_INDEX = 19
    private const val MAX_VALUE = 1_000_000_000_000L
    private const val MAX_POSITION = 1_000_000_000

    private val HABIT_KEY = Regex("^[0-9a-fA-F-]{8,64}$")
    private val ENTRY_KEY = Regex("^([0-9a-fA-F-]{8,64})/(\\d{4})-(\\d{2})-(\\d{2})$")

    fun isValidHabitKey(key: String) = HABIT_KEY.matches(key)

    /** Returns (habit uuid, date) for an entry key, or null if malformed. */
    fun parseEntryKey(key: String): Pair<String, LocalDate>? {
        val m = ENTRY_KEY.matchEntire(key) ?: return null
        val (uuid, y, mo, d) = m.destructured
        val year = y.toInt()
        val month = mo.toInt()
        val day = d.toInt()
        if (year < 1900 || month !in 1..12 || day !in 1..31) return null
        val date = LocalDate(year, month, day)
        if (date.year != year || date.month != month || date.day != day) return null
        return Pair(uuid, date)
    }

    fun entryKey(uuid: String, date: LocalDate) = "$uuid/${date.toCSVString()}"

    private fun clip(s: String, max: Int) = if (s.length <= max) s else s.substring(0, max)

    // ------------------------------------------------------------------ habits

    fun habitState(habit: Habit): RecordState {
        val reminder = habit.reminder?.let {
            linkedMapOf<String, Any?>(
                "hour" to it.hour.coerceIn(0, 23),
                "minute" to it.minute.coerceIn(0, 59),
                "days" to (it.days.toInteger() and 127)
            )
        }
        return habitState(
            name = habit.name,
            question = habit.question,
            description = habit.description,
            category = habit.category,
            color = habit.color.paletteIndex,
            freqNum = habit.frequency.numerator,
            freqDen = habit.frequency.denominator,
            type = habit.type.value,
            targetType = habit.targetType.value,
            targetValue = habit.targetValue,
            unit = habit.unit,
            archived = habit.isArchived,
            position = habit.position,
            reminder = reminder
        )
    }

    private fun habitState(
        name: String,
        question: String,
        description: String,
        category: String,
        color: Int,
        freqNum: Int,
        freqDen: Int,
        type: Int,
        targetType: Int,
        targetValue: Double,
        unit: String,
        archived: Boolean,
        position: Int,
        reminder: Map<String, Any?>?
    ): RecordState {
        val tv = if (targetValue.isNaN() || targetValue.isInfinite()) 0.0 else targetValue.coerceIn(-1e12, 1e12)
        val data = linkedMapOf<String, Any?>(
            "name" to clip(name, MAX_NAME),
            "question" to clip(question, MAX_QUESTION),
            "description" to clip(description, MAX_DESCRIPTION),
            "category" to clip(category, MAX_CATEGORY),
            "color" to color.coerceIn(0, MAX_PALETTE_INDEX),
            "freqNum" to freqNum.coerceIn(1, 1000),
            "freqDen" to freqDen.coerceIn(1, 1000),
            "type" to type.coerceIn(0, 1),
            "targetType" to targetType.coerceIn(0, 1),
            "targetValue" to tv,
            "unit" to clip(unit, MAX_UNIT),
            "archived" to archived,
            "position" to position.coerceIn(-MAX_POSITION, MAX_POSITION),
            "reminder" to reminder
        )
        return RecordState(false, Json.write(data))
    }

    /** Canonical state of a habit record received from the server. */
    fun habitStateFromData(d: Map<String, Any?>): RecordState {
        val r = d["reminder"].asMap()
        val reminder = r?.let {
            val hour = it["hour"].asLong()
            val minute = it["minute"].asLong()
            val days = it["days"].asLong()
            if (hour == null || minute == null || days == null) {
                null
            } else {
                linkedMapOf<String, Any?>(
                    "hour" to hour.toInt().coerceIn(0, 23),
                    "minute" to minute.toInt().coerceIn(0, 59),
                    "days" to (days.toInt() and 127)
                )
            }
        }
        val freqNum = (d["freqNum"].asLong() ?: 1).toInt().coerceIn(1, 1000)
        val freqDen = (d["freqDen"].asLong() ?: 1).toInt().coerceIn(1, 1000)
        // Loop normalizes frequency x/x to 1/1
        val freq = Frequency(freqNum, freqDen)
        return habitState(
            name = d["name"] as? String ?: "",
            question = d["question"] as? String ?: "",
            description = d["description"] as? String ?: "",
            category = d["category"] as? String ?: "",
            color = (d["color"].asLong() ?: 8).toInt(),
            freqNum = freq.numerator,
            freqDen = freq.denominator,
            type = (d["type"].asLong() ?: 0).toInt(),
            targetType = (d["targetType"].asLong() ?: 0).toInt(),
            targetValue = d["targetValue"].asDouble() ?: 0.0,
            unit = d["unit"] as? String ?: "",
            archived = d["archived"] as? Boolean ?: false,
            position = (d["position"].asLong() ?: 0).coerceIn(-MAX_POSITION.toLong(), MAX_POSITION.toLong()).toInt(),
            reminder = reminder
        )
    }

    /** Copies the fields of a (non-deleted) habit state into a Loop habit. Does not touch uuid/id. */
    fun applyHabitState(state: RecordState, habit: Habit) {
        val d = Json.parse(state.data!!).asMap()!!
        habit.name = d["name"] as String
        habit.question = d["question"] as String
        habit.description = d["description"] as String
        habit.category = d["category"] as String
        habit.color = PaletteColor(d["color"].asLong()!!.toInt())
        habit.frequency = Frequency(d["freqNum"].asLong()!!.toInt(), d["freqDen"].asLong()!!.toInt())
        habit.type = HabitType.fromInt(d["type"].asLong()!!.toInt())
        habit.targetType = NumericalHabitType.fromInt(d["targetType"].asLong()!!.toInt())
        habit.targetValue = d["targetValue"].asDouble()!!
        habit.unit = d["unit"] as String
        habit.isArchived = d["archived"] as Boolean
        habit.position = d["position"].asLong()!!.toInt()
        val r = d["reminder"].asMap()
        habit.reminder = r?.let {
            Reminder(it["hour"].asLong()!!.toInt(), it["minute"].asLong()!!.toInt(), WeekdayList(it["days"].asLong()!!.toInt()))
        }
    }

    // ------------------------------------------------------------------ entries

    /**
     * Canonical state of a local entry. Entries with value UNKNOWN are tombstones; if they
     * still carry notes, the notes are kept in the tombstone's data so that other Loop
     * devices do not lose them (the protocol allows data on deleted records).
     */
    fun entryState(entry: Entry): RecordState {
        val notes = clip(entry.notes, MAX_NOTES)
        if (entry.value == Entry.UNKNOWN) {
            if (notes.isEmpty()) return RecordState.ABSENT
            return RecordState(true, entryData(Entry.UNKNOWN.toLong(), notes))
        }
        val value = entry.value.toLong().coerceIn(0, MAX_VALUE)
        return RecordState(false, entryData(value, notes))
    }

    fun entryStateFromData(deleted: Boolean, d: Map<String, Any?>?): RecordState? {
        val notes = clip(d?.get("notes") as? String ?: "", MAX_NOTES)
        if (deleted) {
            if (notes.isEmpty()) return RecordState.ABSENT
            return RecordState(true, entryData(Entry.UNKNOWN.toLong(), notes))
        }
        val value = d?.get("value").asLong() ?: return null
        if (value == Entry.UNKNOWN.toLong()) {
            // Live record with value UNKNOWN: same thing as a tombstone for Loop
            if (notes.isEmpty()) return RecordState.ABSENT
            return RecordState(true, entryData(value, notes))
        }
        if (value < 0 || value > Int.MAX_VALUE) return null
        return RecordState(false, entryData(value, notes))
    }

    /** The Loop entry corresponding to a state (ABSENT -> UNKNOWN without notes). */
    fun entryFromState(date: LocalDate, state: RecordState): Entry {
        if (state.data == null) return Entry(date, Entry.UNKNOWN, "")
        val d = Json.parse(state.data).asMap()!!
        val notes = d["notes"] as? String ?: ""
        if (state.deleted) return Entry(date, Entry.UNKNOWN, notes)
        return Entry(date, d["value"].asLong()!!.toInt(), notes)
    }

    private fun entryData(value: Long, notes: String) =
        Json.write(linkedMapOf<String, Any?>("value" to value, "notes" to notes))
}
