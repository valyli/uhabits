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

import org.isoron.uhabits.core.commands.Command
import org.isoron.uhabits.core.commands.CreateHabitCommand
import org.isoron.uhabits.core.commands.CreateRepetitionCommand
import org.isoron.uhabits.core.models.Frequency
import org.isoron.uhabits.core.models.Habit
import org.isoron.uhabits.core.models.HabitList
import org.isoron.uhabits.core.models.HabitType
import org.isoron.uhabits.core.models.ModelFactory
import org.isoron.uhabits.core.models.NumericalHabitType
import org.isoron.uhabits.core.models.PaletteColor

/**
 * Turns the confirmed part of an [AiResult] into Loop's own commands: [CreateHabitCommand]
 * for new habits, then one [CreateRepetitionCommand] per checked item — the same commands
 * the habit editor and a manual check-in use, so screens, widgets, reminders and cloud sync
 * react exactly as after a manual edit.
 *
 * Commands are produced one at a time by [next]; the caller must run each command (and wait
 * for it to finish) before asking for the next one, because entries for a new habit need the
 * habit to exist in [habitList].
 */
class AiLogApplier(
    private val habitList: HabitList,
    private val modelFactory: ModelFactory,
    private val result: AiResult,
    checkedItems: List<AiItem>,
    checkedNewHabits: List<Int>
) {
    /** What was written, for the "已记录" card. */
    sealed class Applied {
        data class EntryWritten(val habitName: String, val unit: String, val item: AiItem) : Applied()
        data class HabitCreated(val name: String) : Applied()
    }

    val applied = mutableListOf<Applied>()

    private val createdUuids = mutableMapOf<Int, String>()
    private val newToCreate: List<Int> =
        (checkedNewHabits + checkedItems.mapNotNull { it.newIndex })
            .filter { it in result.newHabits.indices }
            .distinct()
            .sorted()
    private val explicitNew = checkedNewHabits.toSet()
    private var newPos = 0
    private val items = checkedItems.toList()
    private var itemPos = 0

    /** The next command to run, or null when everything has been produced. */
    fun next(): Command? {
        if (newPos < newToCreate.size) return createHabit(newToCreate[newPos++])
        while (itemPos < items.size) {
            val cmd = entryCommand(items[itemPos++])
            if (cmd != null) return cmd
        }
        if (!finished) {
            finished = true
            // Habits created only as a suggestion (no entry written for them)
            for (idx in newToCreate) {
                val hasEntry = applied.any { it is Applied.EntryWritten && it.item.newIndex == idx }
                if (idx in explicitNew && !hasEntry) applied.add(Applied.HabitCreated(result.newHabits[idx].name))
            }
        }
        return null
    }

    private var finished = false

    private fun createHabit(idx: Int): Command {
        val nh = result.newHabits[idx]
        val model = buildNewHabit(modelFactory, nh, PaletteColor((habitList.size() * 3 + 2) % 20))
        createdUuids[idx] = model.uuid!!
        return CreateHabitCommand(modelFactory, habitList, model)
    }

    private fun entryCommand(item: AiItem): Command? {
        val uuid = item.newIndex?.let { createdUuids[it] } ?: item.habitKey
        val habit = habitList.getByUUID(uuid) ?: return null
        val old = habit.originalEntries.get(item.date)
        val notes = AiLog.mergeNotes(old.notes, item.notes)
        applied.add(Applied.EntryWritten(habit.name, habit.unit, item))
        return CreateRepetitionCommand(habitList, habit, item.date, AiLog.entryValue(item), notes)
    }

    companion object {
        /** New habit defaults (§6): yes/no daily; numeric every 7 days, target 0, suggested unit. */
        fun buildNewHabit(modelFactory: ModelFactory, nh: AiNewHabit, color: PaletteColor): Habit {
            val habit = modelFactory.buildHabit()
            habit.name = AiLog.clipName(nh.name)
            habit.color = color
            if (nh.isNumeric) {
                habit.type = HabitType.NUMERICAL
                habit.frequency = Frequency(1, 7)
                habit.targetType = NumericalHabitType.AT_LEAST
                habit.targetValue = 0.0
                habit.unit = AiLog.clipUnit(nh.unit)
            } else {
                habit.type = HabitType.YES_NO
                habit.frequency = Frequency.DAILY
            }
            return habit
        }
    }
}
