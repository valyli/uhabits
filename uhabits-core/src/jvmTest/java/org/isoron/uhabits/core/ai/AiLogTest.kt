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
import org.isoron.platform.time.resetToday
import org.isoron.platform.time.setToday
import org.isoron.uhabits.core.commands.CreateHabitCommand
import org.isoron.uhabits.core.commands.CreateRepetitionCommand
import org.isoron.uhabits.core.models.Entry
import org.isoron.uhabits.core.models.Frequency
import org.isoron.uhabits.core.models.HabitType
import org.isoron.uhabits.core.models.memory.MemoryModelFactory
import org.isoron.uhabits.core.sync.Json
import org.isoron.uhabits.core.sync.asMap
import org.junit.After
import org.junit.Before
import org.junit.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AiLogTest {
    private val today = LocalDate(2026, 11, 28)

    @Before
    fun setUp() = setToday(today)

    @After
    fun tearDown() = resetToday()

    @Test
    fun requestBody() {
        val body = AiLog.requestBody(
            "跑了".padEnd(1200, '步'),
            (1..15).map { AiTurn(if (it % 2 == 1) "user" else "assistant", "t$it") },
            today
        )
        val m = Json.parse(body).asMap()!!
        assertEquals(1000, (m["text"] as String).length)
        assertEquals("2026-11-28", m["today"])
        val h = m["history"] as List<*>
        assertEquals(12, h.size)
        assertEquals(mapOf("role" to "user", "content" to "t15"), h.last())
    }

    @Test
    fun parseRecord() {
        val r = AiLog.parseResponse(
            """{"action":"record","message":"记今天：跑步 5 公里。","items":[
              {"habitKey":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","date":"2026-11-28","kind":"amount","amount":5.2,"notes":" 早上 "},
              {"habitKey":"new:0","date":"2026-11-27","kind":"yes","amount":0,"notes":""},
              {"habitKey":"new:3","date":"2026-11-27","kind":"yes","amount":0,"notes":""},
              {"habitKey":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","date":"2026-02-30","kind":"yes","amount":0,"notes":""},
              {"habitKey":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","date":"2026-11-28","kind":"maybe","amount":0,"notes":""},
              "junk"],
              "newHabits":[{"name":"陪家人","type":"yesno","unit":"","reason":"r"},{"name":"拉伸","type":"numeric","unit":"分钟","reason":""},{"name":"  ","type":"yesno","unit":"","reason":""}]}"""
        )
        assertEquals("record", r.action)
        assertEquals("记今天：跑步 5 公里。", r.message)
        assertEquals(2, r.items.size)
        assertEquals(AiItem("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", today, "amount", 5.2, "早上"), r.items[0])
        assertEquals(0, r.items[1].newIndex)
        assertNull(r.items[0].newIndex)
        assertEquals(2, r.newHabits.size)
        assertTrue(r.newHabits[1].isNumeric)
        assertEquals(listOf(1), r.unreferencedNewHabits)
        assertTrue(r.hasCard)
    }

    @Test
    fun parseAskNoneAndErrors() {
        val ask = AiLog.parseResponse("""{"action":"ask","message":"跑了多少公里？","items":[],"newHabits":[]}""")
        assertEquals("ask", ask.action)
        assertFalse(ask.hasCard)
        // record without usable items is "none"
        val none = AiLog.parseResponse("""{"action":"record","message":"x","items":[],"newHabits":[{"name":"拉伸","type":"yesno","unit":"","reason":""}]}""")
        assertEquals("none", none.action)
        assertTrue(none.hasCard)
        assertFailsWith<AiResponseException> { AiLog.parseResponse("<html>") }
        assertFailsWith<AiResponseException> { AiLog.parseResponse("[1]") }
    }

    @Test
    fun values() {
        fun item(kind: String, amount: Double = 0.0) = AiItem("k", today, kind, amount, "")
        assertEquals(Entry.YES_MANUAL, AiLog.entryValue(item("yes")))
        assertEquals(2, AiLog.entryValue(item("yes")))
        assertEquals(0, AiLog.entryValue(item("no")))
        assertEquals(3, AiLog.entryValue(item("skip")))
        assertEquals(5200, AiLog.entryValue(item("amount", 5.2)))
        assertEquals(1, AiLog.entryValue(item("amount", 0.0005)))
        assertEquals(30000, AiLog.entryValue(item("amount", 30.0)))
        assertEquals(0, AiLog.entryValue(item("amount", -2.0)))
    }

    @Test
    fun notesMerge() {
        assertEquals("早上跑步", AiLog.mergeNotes("", "早上跑步"))
        assertEquals("旧的", AiLog.mergeNotes("旧的", ""))
        assertEquals("旧的；新的", AiLog.mergeNotes("旧的", "新的"))
        assertEquals("旧的；新的", AiLog.mergeNotes("旧的；新的", "新的"))
        assertEquals("早上跑步5公里", AiLog.mergeNotes("早上跑步5公里", "跑步5公里"))
        assertEquals(5000, AiLog.mergeNotes("a".repeat(4990), "b".repeat(20)).length)
    }

    @Test
    fun labels() {
        assertEquals(AiDayLabel.Today, AiLog.dayLabel(today, today))
        assertEquals(AiDayLabel.Yesterday, AiLog.dayLabel(today.minus(1), today))
        assertEquals(AiDayLabel.DayBeforeYesterday, AiLog.dayLabel(today.minus(2), today))
        assertEquals(AiDayLabel.Date(11, 1), AiLog.dayLabel(LocalDate(2026, 11, 1), today))
        assertEquals("5", AiLog.formatAmount(5.0))
        assertEquals("5.2", AiLog.formatAmount(5.2))
        assertEquals("0.125", AiLog.formatAmount(0.125))
        assertEquals("1.333", AiLog.formatAmount(4.0 / 3))
        assertEquals("0", AiLog.formatAmount(0.0))
        assertEquals("1200", AiLog.formatAmount(1200.0))
    }

    @Test
    fun historySinceLastClosedCard() {
        val chat = AiChat()
        val rec = AiLog.parseResponse(
            """{"action":"record","message":"记今天：读书完成。","items":[{"habitKey":"h1","date":"2026-11-28","kind":"yes","amount":0,"notes":""}],"newHabits":[]}"""
        )
        val ask = AiLog.parseResponse("""{"action":"ask","message":"跑了多少公里？","items":[],"newHabits":[]}""")
        chat.messages.add(AiChatMessage(true, "看书了"))
        chat.messages.add(AiChatMessage(false, rec.message, rec))
        assertEquals(listOf(AiTurn("user", "看书了"), AiTurn("assistant", "记今天：读书完成。")), chat.historyForModel())

        chat.messages[1].cardState = AiChatMessage.CardState.RECORDED
        assertEquals(emptyList(), chat.historyForModel())

        chat.messages.add(AiChatMessage(true, "跑步了"))
        chat.messages.add(AiChatMessage(false, ask.message, ask))
        chat.messages.add(AiChatMessage(true, "5公里"))
        chat.messages.add(AiChatMessage(false, "网络不通", isError = true))
        assertEquals(
            listOf(AiTurn("user", "跑步了"), AiTurn("assistant", "跑了多少公里？")),
            chat.historyForModel()
        )

        repeat(10) {
            chat.messages.add(AiChatMessage(true, "u$it"))
            chat.messages.add(AiChatMessage(false, "a$it", ask.copy(message = "a$it")))
        }
        val h = chat.historyForModel()
        assertEquals(12, h.size)
        assertEquals(AiTurn("assistant", "a9"), h.last())

        chat.clear()
        assertEquals(emptyList(), chat.historyForModel())
    }

    @Test
    fun cancelledNewHabitSuggestionClosesContext() {
        val chat = AiChat()
        val none = AiLog.parseResponse("""{"action":"none","message":"好的","items":[],"newHabits":[{"name":"拉伸","type":"yesno","unit":"","reason":""}]}""")
        chat.messages.add(AiChatMessage(true, "拉伸了"))
        chat.messages.add(AiChatMessage(false, none.message, none))
        chat.messages[1].cardState = AiChatMessage.CardState.CANCELLED
        assertEquals(emptyList(), chat.historyForModel())
    }

    @Test
    fun applyWritesThroughCommands() {
        val factory = MemoryModelFactory()
        val list = factory.buildHabitList()
        val read = factory.buildHabit().apply { name = "AI读书" }
        val run = factory.buildHabit().apply {
            name = "AI跑步"
            type = HabitType.NUMERICAL
            unit = "公里"
        }
        list.add(read)
        list.add(run)
        read.originalEntries.add(Entry(today.minus(1), Entry.YES_MANUAL, "旧的"))

        val r = AiLog.parseResponse(
            """{"action":"record","message":"m","items":[
              {"habitKey":"${run.uuid}","date":"2026-11-28","kind":"amount","amount":5.2,"notes":"晨跑"},
              {"habitKey":"${read.uuid}","date":"2026-11-27","kind":"yes","amount":0,"notes":"读了一章"},
              {"habitKey":"new:0","date":"2026-11-28","kind":"amount","amount":1,"notes":""},
              {"habitKey":"ffffffffffffffffffffffffffffffff","date":"2026-11-28","kind":"yes","amount":0,"notes":""},
              {"habitKey":"${read.uuid}","date":"2026-11-26","kind":"skip","amount":0,"notes":""}],
              "newHabits":[{"name":"陪家人","type":"numeric","unit":"小时","reason":""},{"name":"拉伸","type":"yesno","unit":"","reason":""},{"name":"冥想","type":"yesno","unit":"","reason":""}]}"""
        )
        // Uncheck the last item; check suggestion 1 ("拉伸") but not 2 ("冥想")
        val applier = AiLogApplier(list, factory, r, r.items.take(4), listOf(1))
        val commands = generateSequence { applier.next()?.also { it.run() } }.toList()

        assertEquals(2, commands.count { it is CreateHabitCommand })
        assertEquals(3, commands.count { it is CreateRepetitionCommand })
        assertTrue(commands.indexOfFirst { it is CreateRepetitionCommand } > commands.indexOfLast { it is CreateHabitCommand })
        assertNull(applier.next())

        assertEquals(Entry(today, 5200, "晨跑"), run.originalEntries.get(today))
        assertEquals(Entry(today.minus(1), Entry.YES_MANUAL, "旧的；读了一章"), read.originalEntries.get(today.minus(1)))
        assertEquals(Entry.UNKNOWN, read.originalEntries.get(today.minus(2)).value)

        val family = list.firstOrNull { it.name == "陪家人" }!!
        assertEquals(HabitType.NUMERICAL, family.type)
        assertEquals(Frequency(1, 7), family.frequency)
        assertEquals(0.0, family.targetValue)
        assertEquals("小时", family.unit)
        assertEquals(1000, family.originalEntries.get(today).value)
        val stretch = list.firstOrNull { it.name == "拉伸" }!!
        assertEquals(HabitType.YES_NO, stretch.type)
        assertEquals(Frequency.DAILY, stretch.frequency)
        assertNull(list.firstOrNull { it.name == "冥想" })
        assertEquals(4, list.size())

        assertEquals(
            listOf(
                AiLogApplier.Applied.EntryWritten("AI跑步", "公里", r.items[0]),
                AiLogApplier.Applied.EntryWritten("AI读书", "", r.items[1]),
                AiLogApplier.Applied.EntryWritten("陪家人", "小时", r.items[2]),
                AiLogApplier.Applied.HabitCreated("拉伸")
            ),
            applier.applied
        )
    }
}
