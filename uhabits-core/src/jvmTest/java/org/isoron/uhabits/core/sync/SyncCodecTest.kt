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
import org.isoron.uhabits.core.models.memory.MemoryModelFactory
import org.junit.Test
import java.io.File
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SyncCodecTest {
    @Test
    fun jsonRoundTrip() {
        val text = """{"a":[1,-2,3.5,1.0E-3,true,false,null],"s":"q\"\\\n\té中😀","o":{}}"""
        val v = Json.parse(text).asMap()!!
        assertEquals(listOf(1L, -2L, 3.5, 0.001, true, false, null), v["a"])
        assertEquals("q\"\\\n\té中😀", v["s"])
        assertEquals(v, Json.parse(Json.write(v)))
        assertEquals("{\"x\":\"a\\u2028b c\"}", Json.write(mapOf("x" to "a\u2028b c")))
    }

    @Test
    fun habitStateIsStableBetweenLocalAndRemote() {
        val f = MemoryModelFactory()
        val h = f.buildHabit()
        h.name = "跑步"
        h.targetValue = 5.0
        val local = SyncCodec.habitState(h)
        val remote = SyncCodec.habitStateFromData(Json.parse(local.data!!).asMap()!!)
        assertEquals(local, remote)
        // server returns targetValue as float, color as int; ints for targetValue also accepted
        val d = Json.parse(local.data!!).asMap()!!.toMutableMap()
        d["targetValue"] = 5L
        assertEquals(local, SyncCodec.habitStateFromData(d))
    }

    @Test
    fun entryKeys() {
        assertEquals(
            Pair("0123456789abcdef0123456789abcdef", LocalDate(2026, 2, 28)),
            SyncCodec.parseEntryKey("0123456789abcdef0123456789abcdef/2026-02-28")
        )
        assertNull(SyncCodec.parseEntryKey("0123456789abcdef0123456789abcdef/2026-02-30"))
        assertNull(SyncCodec.parseEntryKey("xyz/2026-02-01"))
        assertEquals("abcdefabcdef/2026-01-05", SyncCodec.entryKey("abcdefabcdef", LocalDate(2026, 1, 5)))
    }

    @Test
    fun entryStates() {
        val date = LocalDate(2026, 11, 28)
        assertEquals(RecordState.ABSENT, SyncCodec.entryState(Entry(date, Entry.UNKNOWN)))
        val yes = SyncCodec.entryState(Entry(date, Entry.YES_MANUAL, "n"))
        assertEquals(RecordState(false, """{"value":2,"notes":"n"}"""), yes)
        assertEquals(yes, SyncCodec.entryStateFromData(false, mapOf("value" to 2L, "notes" to "n")))
        assertEquals(RecordState.ABSENT, SyncCodec.entryStateFromData(true, null))
        assertEquals(RecordState.ABSENT, SyncCodec.entryStateFromData(false, mapOf("value" to -1L)))
        val unknownWithNotes = RecordState(false, """{"value":-1,"notes":"x"}""")
        assertEquals(unknownWithNotes, SyncCodec.entryState(Entry(date, Entry.UNKNOWN, "x")))
        assertEquals(unknownWithNotes, SyncCodec.entryStateFromData(false, mapOf("value" to -1L, "notes" to "x")))
        assertEquals(Entry(date, Entry.UNKNOWN, "x"), SyncCodec.entryFromState(date, unknownWithNotes))
        assertEquals(RecordState.ABSENT, SyncCodec.entryStateFromData(true, mapOf("value" to 2L, "notes" to "x")))
        assertEquals(Entry(date, 5200, ""), SyncCodec.entryFromState(date, RecordState(false, """{"value":5200,"notes":""}""")))
        assertEquals(Entry(date, Entry.UNKNOWN, ""), SyncCodec.entryFromState(date, RecordState.ABSENT))
    }

    @Test
    fun pairingLink() {
        val token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcd"
        val link = PairingLink.parse(
            "  loophabits://pair?api=https%3A%2F%2Flkeux5d4v4.execute-api.ap-northeast-1.amazonaws.com&token=$token \n"
        )
        assertNotNull(link)
        assertEquals("https://lkeux5d4v4.execute-api.ap-northeast-1.amazonaws.com", link.apiUrl)
        assertEquals(token, link.token)
        assertEquals("lkeux5d4v4.execute-api.ap-northeast-1.amazonaws.com", link.host)
        assertNull(PairingLink.parse("loophabits://pair?api=http%3A%2F%2Fevil.example&token=$token"))
        assertNull(PairingLink.parse("loophabits://pair?api=https%3A%2F%2Fa.example&token=short"))
        assertNull(PairingLink.parse("https://example.com/?api=x&token=$token"))
        assertNull(PairingLink.parse(null))
        assertNull(PairingLink.parse("not a link"))
    }

    @Test
    fun fileStoreIsAtomicAndRoundTrips() {
        val dir = File(System.getProperty("java.io.tmpdir"), "loop-sync-test-${System.nanoTime()}")
        val store = FileSyncStateStore(File(dir, "state.json"))
        assertEquals(0L, store.load().seq)
        val s = SyncState()
        s.seq = 1764300000000123
        s.initialScanDone = true
        s.synced["h:abc"] = Versioned(5, RecordState(false, "{\"name\":\"x\"}"))
        s.pending["e:abc/2026-11-28"] = Versioned(7, RecordState.ABSENT)
        store.save(s)
        val r = store.load()
        assertEquals(s.seq, r.seq)
        assertTrue(r.initialScanDone)
        assertEquals(s.synced, r.synced)
        assertEquals(s.pending, r.pending)
        store.clear()
        assertEquals(0L, store.load().seq)
        dir.deleteRecursively()
    }
}
