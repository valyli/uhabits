/*
 * Copyright (C) 2016-2025 Álinson Santos Xavier <git@axavier.org>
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
package org.isoron.uhabits.core.models

import org.isoron.platform.time.DayOfWeek
import org.isoron.platform.time.LocalDate
import org.isoron.platform.time.resetFirstWeekday
import org.isoron.platform.time.resetToday
import org.isoron.platform.time.setFirstWeekday
import org.isoron.platform.time.setToday
import org.isoron.uhabits.core.models.memory.MemoryModelFactory
import org.isoron.uhabits.core.ui.screens.habits.show.views.BarCardPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.FrequencyCardPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.HistoryCardPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.OverviewCardPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.ScoreCardPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.StreakCartPresenter
import org.isoron.uhabits.core.ui.screens.habits.show.views.TargetCardPresenter
import org.isoron.uhabits.core.ui.views.LightTheme
import java.io.File
import kotlin.random.Random
import kotlin.test.AfterTest
import kotlin.test.Test

/**
 * Dumps the results of Loop's algorithms (computed entries, scores, streaks and the data behind
 * every card of the habit screen) for a set of fixture habits into a JSON file. The web portal
 * (cloud/web) re-implements these algorithms in JavaScript, and its Node test
 * (cloud/tests/web/parity.test.js) checks that it produces exactly the same results.
 *
 * Output: uhabits-core/build/web-parity/fixtures.json (copy it to cloud/tests/web/fixtures/).
 */
class WebParityDumpTest {

    private val factory = MemoryModelFactory()
    private val theme = LightTheme()

    private data class Fixture(
        val name: String,
        val freqNum: Int,
        val freqDen: Int,
        val type: HabitType,
        val targetType: NumericalHabitType = NumericalHabitType.AT_LEAST,
        val targetValue: Double = 0.0,
        val entries: List<Entry>
    )

    @AfterTest
    fun tearDown() {
        resetToday()
        resetFirstWeekday()
    }

    @Test
    fun dumpParityFixtures() {
        val scenarios = listOf(
            Triple(LocalDate(2026, 11, 28), DayOfWeek.MONDAY, 2),
            Triple(LocalDate(2024, 2, 29), DayOfWeek.SUNDAY, 1),
            Triple(LocalDate(2025, 12, 31), DayOfWeek.SATURDAY, 7)
        )
        val out = StringBuilder()
        out.append("{\"scenarios\":[")
        scenarios.forEachIndexed { si, (today, firstWeekday, firstWeekdayInt) ->
            setToday(today)
            setFirstWeekday(firstWeekday)
            if (si > 0) out.append(",")
            out.append("{\"today\":\"${today.toCSVString()}\",\"firstWeekday\":$firstWeekdayInt,\"habits\":[")
            buildFixtures(today, si).forEachIndexed { hi, fx ->
                if (hi > 0) out.append(",")
                out.append(dumpHabit(fx, today, firstWeekday, firstWeekdayInt))
            }
            out.append("]}")
        }
        out.append("]}")
        val file = File("build/web-parity/fixtures.json")
        file.parentFile.mkdirs()
        file.writeText(out.toString())
        println("Wrote ${file.absolutePath}")
    }

    private fun buildFixtures(today: LocalDate, seed: Int): List<Fixture> {
        val rnd = Random(1234 + seed)
        fun boolEntries(days: Int, pYes: Double, pNo: Double, pSkip: Double, start: Int = 0): List<Entry> {
            val list = mutableListOf<Entry>()
            for (i in start until start + days) {
                val r = rnd.nextDouble()
                val v = when {
                    r < pYes -> Entry.YES_MANUAL
                    r < pYes + pNo -> Entry.NO
                    r < pYes + pNo + pSkip -> Entry.SKIP
                    else -> continue
                }
                val notes = if (rnd.nextDouble() < 0.05) "note $i" else ""
                list.add(Entry(today.minus(i), v, notes))
            }
            return list
        }
        fun numEntries(days: Int, pPresent: Double, maxValue: Int, pSkip: Double, start: Int = 0): List<Entry> {
            val list = mutableListOf<Entry>()
            for (i in start until start + days) {
                val r = rnd.nextDouble()
                if (r < pSkip) {
                    list.add(Entry(today.minus(i), Entry.SKIP))
                } else if (r < pSkip + pPresent) {
                    val notes = if (rnd.nextDouble() < 0.05) "n$i" else ""
                    list.add(Entry(today.minus(i), rnd.nextInt(0, maxValue + 1) * 250, notes))
                }
            }
            return list
        }
        val yesNo = HabitType.YES_NO
        val num = HabitType.NUMERICAL
        return listOf(
            Fixture("empty-bool", 1, 1, yesNo, entries = emptyList()),
            Fixture("empty-num-at-most", 1, 1, num, NumericalHabitType.AT_MOST, 3.0, emptyList()),
            Fixture("empty-num-at-least", 1, 7, num, NumericalHabitType.AT_LEAST, 3.0, emptyList()),
            Fixture("single-yes-today", 1, 1, yesNo, entries = listOf(Entry(today, Entry.YES_MANUAL))),
            Fixture("daily-bool", 1, 1, yesNo, entries = boolEntries(400, 0.6, 0.2, 0.05)),
            Fixture("daily-bool-sparse", 1, 1, yesNo, entries = boolEntries(120, 0.3, 0.05, 0.0, start = 20)),
            Fixture("3-per-week", 3, 7, yesNo, entries = boolEntries(300, 0.45, 0.1, 0.05)),
            Fixture("weekly", 1, 7, yesNo, entries = boolEntries(200, 0.15, 0.05, 0.02)),
            Fixture("2-per-month", 2, 30, yesNo, entries = boolEntries(500, 0.08, 0.02, 0.01)),
            Fixture("every-3-days", 1, 3, yesNo, entries = boolEntries(150, 0.3, 0.05, 0.03)),
            Fixture("5-per-14", 5, 14, yesNo, entries = boolEntries(250, 0.35, 0.05, 0.03)),
            Fixture(
                "bool-unknown-with-notes", 2, 7, yesNo,
                entries = boolEntries(60, 0.4, 0.1, 0.05, start = 3) + listOf(
                    Entry(today.minus(1), Entry.UNKNOWN, "just a note"),
                    Entry(today.minus(70), Entry.UNKNOWN, "old note"),
                    Entry(today.minus(2), Entry.UNKNOWN, "")
                )
            ),
            Fixture("future-entry", 1, 1, yesNo, entries = listOf(Entry(today.plus(3), Entry.YES_MANUAL)) + boolEntries(30, 0.5, 0.1, 0.0)),
            Fixture("num-daily-at-least", 1, 1, num, NumericalHabitType.AT_LEAST, 5.0, numEntries(300, 0.7, 40, 0.03)),
            Fixture("num-daily-at-least-zero-target", 1, 1, num, NumericalHabitType.AT_LEAST, 0.0, numEntries(40, 0.5, 10, 0.0)),
            Fixture("num-weekly-at-least", 1, 7, num, NumericalHabitType.AT_LEAST, 20.0, numEntries(200, 0.4, 40, 0.05)),
            Fixture("num-monthly-at-least", 1, 30, num, NumericalHabitType.AT_LEAST, 50.0, numEntries(400, 0.3, 40, 0.05, start = 5)),
            Fixture("num-daily-at-most", 1, 1, num, NumericalHabitType.AT_MOST, 2.0, numEntries(200, 0.6, 16, 0.05)),
            Fixture("num-weekly-at-most", 1, 7, num, NumericalHabitType.AT_MOST, 10.0, numEntries(150, 0.5, 12, 0.02)),
            Fixture("num-at-most-zero-target", 1, 1, num, NumericalHabitType.AT_MOST, 0.0, numEntries(60, 0.3, 4, 0.0)),
            Fixture(
                "num-unknown-with-notes", 1, 1, num, NumericalHabitType.AT_LEAST, 1.5,
                numEntries(30, 0.6, 12, 0.05, start = 2) + listOf(Entry(today.minus(45), Entry.UNKNOWN, "remember"))
            )
        )
    }

    private fun dumpHabit(fx: Fixture, today: LocalDate, firstWeekday: DayOfWeek, firstWeekdayInt: Int): String {
        val habit = factory.buildHabit()
        habit.name = fx.name
        habit.frequency = Frequency(fx.freqNum, fx.freqDen)
        habit.type = fx.type
        habit.targetType = fx.targetType
        habit.targetValue = fx.targetValue
        for (e in fx.entries) habit.originalEntries.add(e)
        habit.recompute()

        val sb = StringBuilder()
        sb.append("{\"name\":${q(fx.name)},\"freqNum\":${fx.freqNum},\"freqDen\":${fx.freqDen},")
        sb.append("\"type\":${fx.type.value},\"targetType\":${fx.targetType.value},\"targetValue\":${fx.targetValue},")
        sb.append("\"original\":[")
        sb.append(fx.entries.joinToString(",") { "[${q(it.date.toCSVString())},${it.value},${q(it.notes)}]" })
        sb.append("],\"computed\":[")
        sb.append(
            habit.computedEntries.getKnown().joinToString(",") {
                "[${q(it.date.toCSVString())},${it.value},${q(it.notes)},${it.completed}]"
            }
        )
        sb.append("],")

        val oldest = habit.computedEntries.getKnown().lastOrNull()?.date ?: today
        sb.append("\"scores\":[")
        sb.append(habit.scores.getByInterval(oldest, today.plus(30)).joinToString(",") { d(it.value) })
        sb.append("],")

        sb.append("\"streaks\":[")
        sb.append(habit.streaks.getBest(10).joinToString(",") { "[${q(it.start.toCSVString())},${q(it.end.toCSVString())}]" })
        sb.append("],")

        val ov = OverviewCardPresenter.buildState(habit, theme)
        sb.append("\"overview\":{\"scoreToday\":${d(ov.scoreToday.toDouble())},\"scoreMonthDiff\":${d(ov.scoreMonthDiff.toDouble())},")
        sb.append("\"scoreYearDiff\":${d(ov.scoreYearDiff.toDouble())},\"totalCount\":${ov.totalCount}},")

        val tc = TargetCardPresenter.buildState(habit, firstWeekdayInt, theme)
        sb.append("\"target\":{\"values\":[${tc.values.joinToString(",") { d(it) }}],")
        sb.append("\"targets\":[${tc.targets.joinToString(",") { d(it) }}],\"intervals\":[${tc.intervals.joinToString(",")}]},")

        sb.append("\"scoreCard\":[")
        sb.append(
            (0 until ScoreCardPresenter.BUCKET_SIZES.size).joinToString(",") { pos ->
                val st = ScoreCardPresenter.buildState(habit, firstWeekdayInt, pos, theme)
                "[" + st.scores.joinToString(",") { "[${q(it.date.toCSVString())},${d(it.value)}]" } + "]"
            }
        )
        sb.append("],")

        sb.append("\"barCard\":[")
        val positions = if (habit.isNumerical) BarCardPresenter.numericalBucketSizes.indices else BarCardPresenter.boolBucketSizes.indices
        sb.append(
            positions.joinToString(",") { pos ->
                val st = BarCardPresenter.buildState(habit, firstWeekdayInt, pos, pos, theme)
                "[" + st.entries.joinToString(",") { "[${q(it.date.toCSVString())},${it.value}]" } + "]"
            }
        )
        sb.append("],")

        val hc = HistoryCardPresenter.buildState(habit, firstWeekday, theme)
        sb.append("\"history\":{\"series\":[${hc.series.joinToString(",") { q(it.name) }}],")
        sb.append("\"notes\":[${hc.notesIndicators.joinToString(",")}]},")

        val fc = FrequencyCardPresenter.buildState(habit, firstWeekday, theme)
        sb.append("\"frequency\":{")
        sb.append(
            fc.frequency.entries.sortedBy { it.key }.joinToString(",") { (k, v) ->
                "${q(k.toCSVString())}:[${v.joinToString(",")}]"
            }
        )
        sb.append("}}")
        return sb.toString()
    }

    private fun q(s: String): String {
        val b = StringBuilder("\"")
        for (c in s) {
            when (c) {
                '"' -> b.append("\\\"")
                '\\' -> b.append("\\\\")
                '\n' -> b.append("\\n")
                else -> b.append(c)
            }
        }
        return b.append('"').toString()
    }

    private fun d(v: Double): String = if (v.isNaN() || v.isInfinite()) "null" else v.toString()
}
