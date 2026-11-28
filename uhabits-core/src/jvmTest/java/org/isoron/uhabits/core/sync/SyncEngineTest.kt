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
import org.isoron.platform.time.resetToday
import org.isoron.platform.time.setToday
import org.isoron.uhabits.core.models.Entry
import org.isoron.uhabits.core.models.Frequency
import org.isoron.uhabits.core.models.Habit
import org.isoron.uhabits.core.models.HabitList
import org.isoron.uhabits.core.models.HabitType
import org.isoron.uhabits.core.models.PaletteColor
import org.isoron.uhabits.core.models.Reminder
import org.isoron.uhabits.core.models.WeekdayList
import org.isoron.uhabits.core.models.memory.MemoryModelFactory
import org.junit.After
import org.junit.Before
import org.junit.Test
import java.io.IOException
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class SyncEngineTest {
    private val today = LocalDate(2026, 11, 28)
    private lateinit var factory: MemoryModelFactory
    private lateinit var habits: HabitList
    private lateinit var server: FakeSyncServer
    private lateinit var store: MemorySyncStateStore
    private var now = 1_764_300_000_000L
    private var nextUuid = 0

    @Before
    fun setUp() {
        setToday(today)
        factory = MemoryModelFactory()
        habits = factory.buildHabitList()
        server = FakeSyncServer()
        store = MemorySyncStateStore()
    }

    @After
    fun tearDown() {
        resetToday()
    }

    private fun engine(s: SyncTransport = server, batch: Int = 500) = SyncEngine(
        habitList = habits,
        modelFactory = factory,
        transport = s,
        store = store,
        clientName = "android:test",
        clock = { now },
        batchSize = batch
    )

    private fun uuid(): String = (++nextUuid).toString(16).padStart(32, 'a')

    private fun localHabit(name: String, uuid: String = uuid(), numerical: Boolean = false): Habit {
        val h = factory.buildHabit()
        h.position = habits.size() // as SQLiteHabitList does
        h.name = name
        h.uuid = uuid
        h.color = PaletteColor(3)
        if (numerical) {
            h.type = HabitType.NUMERICAL
            h.unit = "km"
            h.targetValue = 5.0
        }
        habits.add(h)
        h.recompute()
        return h
    }

    private fun check(h: Habit, date: LocalDate, value: Int, notes: String = "") {
        h.originalEntries.add(Entry(date, value, notes))
        h.recompute()
    }

    private fun habitData(name: String, position: Int = 0, type: Int = 0) = linkedMapOf<String, Any?>(
        "name" to name, "question" to "", "description" to "", "category" to "", "color" to 8,
        "freqNum" to 1L, "freqDen" to 1L, "type" to type.toLong(), "targetType" to 0L,
        "targetValue" to 0.0, "unit" to "", "archived" to false, "position" to position.toLong(),
        "reminder" to null
    )

    private fun entryData(value: Long, notes: String = "") = linkedMapOf<String, Any?>("value" to value, "notes" to notes)

    private fun d(day: Int) = LocalDate(2026, 11, day)

    private fun lastChanges() = (server.requests.last()["changes"] as List<*>).map { it.asMap()!! }

    private fun allSentChanges() = server.uploadedChanges()

    // ------------------------------------------------------------------

    @Test
    fun firstPairing_serverWinsForSameKey_localOnlyRecordsAreUploadedWithUpdatedAt1() {
        val shared = localHabit("Local name")
        check(shared, d(27), Entry.YES_MANUAL)
        check(shared, d(26), Entry.YES_MANUAL)
        val localOnly = localHabit("Read")
        check(localOnly, d(28), Entry.YES_MANUAL, "a book")

        server.put("habit", shared.uuid!!, 500, false, habitData("Server name"))
        server.put("entry", "${shared.uuid}/2026-11-27", 500, false, entryData(3)) // SKIP on server

        val report = engine().sync()

        assertEquals("Server name", shared.name)
        assertEquals(Entry.SKIP, shared.originalEntries.get(d(27)).value)
        assertEquals(Entry.YES_MANUAL, shared.originalEntries.get(d(26)).value)
        assertTrue(report.localChanged)

        // server still has its versions; local-only records went up with updatedAt = 1
        assertEquals("Server name", server.get("habit", shared.uuid!!)!!.data.asMap()!!["name"])
        assertEquals(3L, server.get("entry", "${shared.uuid}/2026-11-27")!!.data.asMap()!!["value"])
        val read = server.get("habit", localOnly.uuid!!)!!
        assertEquals(1L, read.updatedAt)
        assertEquals("Read", read.data.asMap()!!["name"])
        val e = server.get("entry", "${localOnly.uuid}/2026-11-28")!!
        assertEquals(1L, e.updatedAt)
        assertEquals(entryData(2, "a book"), e.data)
        assertEquals(1L, server.get("entry", "${shared.uuid}/2026-11-26")!!.updatedAt)

        // nothing left to send
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun localEditsAfterFirstSyncUseCurrentTimeAndAreSentOnce() {
        val h = localHabit("Run")
        engine().sync()
        now += 60_000
        check(h, d(28), Entry.YES_MANUAL)
        engine().sync()
        val rec = server.get("entry", "${h.uuid}/2026-11-28")!!
        assertEquals(now, rec.updatedAt)
        assertEquals(entryData(2), rec.data)

        now += 60_000
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun remoteHabitAndEntriesAreCreatedLocallyAndNotSentBack() {
        val u = uuid()
        val data = habitData("Portal habit", type = 1)
        data["unit"] = "km"
        data["targetValue"] = 5.0
        data["freqNum"] = 3L
        data["freqDen"] = 7L
        data["reminder"] = linkedMapOf("hour" to 7L, "minute" to 30L, "days" to 127L)
        server.put("habit", u, 1000, false, data)
        server.put("entry", "$u/2026-11-27", 1000, false, entryData(5200, "fast"))
        server.put("entry", "$u/2026-11-26", 1000, false, entryData(1000))

        val report = engine().sync()
        assertTrue(report.localChanged)
        val h = habits.getByUUID(u)!!
        assertEquals("Portal habit", h.name)
        assertEquals(HabitType.NUMERICAL, h.type)
        assertEquals(Frequency(3, 7), h.frequency)
        assertEquals(5.0, h.targetValue)
        assertEquals(Reminder(7, 30, WeekdayList(127)), h.reminder)
        assertEquals(5200, h.originalEntries.get(d(27)).value)
        assertEquals("fast", h.originalEntries.get(d(27)).notes)
        assertEquals(1000, h.originalEntries.get(d(26)).value)
        // computed data was refreshed
        assertEquals(5200, h.computedEntries.get(d(27)).value)

        assertTrue(allSentChanges().isEmpty())
        engine().sync()
        assertTrue(allSentChanges().isEmpty())
    }

    @Test
    fun remoteEditsOfExistingRecordsAreApplied() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        engine().sync()
        server.put("habit", h.uuid!!, now + 10, false, habitData("Run 5k"))
        server.put("entry", "${h.uuid}/2026-11-28", now + 10, true, null)
        server.put("entry", "${h.uuid}/2026-11-25", now + 10, false, entryData(2))
        engine().sync()
        assertEquals("Run 5k", h.name)
        assertEquals(Entry.UNKNOWN, h.originalEntries.get(d(28)).value)
        assertEquals(Entry.YES_MANUAL, h.originalEntries.get(d(25)).value)
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun lww_remoteNewerWins() {
        val h = localHabit("Run")
        engine().sync()
        now = 2_000_000_000_000L
        check(h, d(28), Entry.YES_MANUAL)
        engine().recordLocalChanges() // local edit recorded at `now`, not synced yet
        // portal edits the same day a bit later
        server.put("entry", "${h.uuid}/2026-11-28", now + 5_000, false, entryData(3))
        now += 10_000
        engine().sync()
        assertEquals(Entry.SKIP, h.originalEntries.get(d(28)).value)
        assertEquals(3L, server.get("entry", "${h.uuid}/2026-11-28")!!.data.asMap()!!["value"])
    }

    @Test
    fun lww_localNewerWins() {
        val h = localHabit("Run")
        engine().sync()
        server.put("entry", "${h.uuid}/2026-11-28", now + 1_000, false, entryData(3))
        now += 5_000
        check(h, d(28), Entry.YES_MANUAL)
        engine().sync() // detects local edit at now (> server's), uploads it
        assertEquals(Entry.YES_MANUAL, h.originalEntries.get(d(28)).value)
        val rec = server.get("entry", "${h.uuid}/2026-11-28")!!
        assertEquals(2L, rec.data.asMap()!!["value"])
        assertEquals(now, rec.updatedAt)
    }

    @Test
    fun lww_serverRejectsOlderUpload_andClientAdoptsServerVersion() {
        val h = localHabit("Run")
        engine().sync()
        // local edit detected at t1 while offline
        now += 1_000
        val t1 = now
        check(h, d(28), Entry.YES_MANUAL)
        server.offline = true
        assertFailsWith<IOException> { engine().sync() }
        server.offline = false
        // portal writes the same record later than t1, but after our download step.
        // Simulate by a transport that injects the portal write right before the upload.
        val racing = SyncTransport { body ->
            if ((Json.parse(body).asMap()!!["changes"] as List<*>).isNotEmpty()) {
                server.put("entry", "${h.uuid}/2026-11-28", t1 + 500, false, entryData(0))
            }
            server.post(body)
        }
        now += 10_000
        engine(racing).sync()
        assertEquals(Entry.NO, h.originalEntries.get(d(28)).value)
        assertEquals(t1 + 500, server.get("entry", "${h.uuid}/2026-11-28")!!.updatedAt)
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun offlineEditsAreKeptAndUploadedWithTheirOriginalTime() {
        val h = localHabit("Run")
        engine().sync()
        server.offline = true
        now += 1_000
        val editTime = now
        check(h, d(28), Entry.YES_MANUAL)
        assertFailsWith<IOException> { engine().sync() }
        now += 1_000
        assertFailsWith<IOException> { engine().sync() }
        // state survives a restart of the app (new engine, state re-read from store)
        server.offline = false
        now += 3_600_000
        engine().sync()
        val rec = server.get("entry", "${h.uuid}/2026-11-28")!!
        assertEquals(editTime, rec.updatedAt)
        assertEquals(entryData(2), rec.data)
    }

    @Test
    fun offlineEditLosesAgainstLaterPortalEdit() {
        val h = localHabit("Run")
        engine().sync()
        server.offline = true
        now += 1_000
        check(h, d(28), Entry.YES_MANUAL)
        assertFailsWith<IOException> { engine().sync() }
        server.offline = false
        server.put("entry", "${h.uuid}/2026-11-28", now + 30_000, false, entryData(3))
        now += 3_600_000
        engine().sync()
        assertEquals(Entry.SKIP, h.originalEntries.get(d(28)).value)
    }

    @Test
    fun downloadFollowsPagination() {
        val paged = FakeSyncServer(page = 3)
        server = paged
        val u = uuid()
        paged.put("habit", u, 100, false, habitData("Paged"))
        for (day in 1..20) paged.put("entry", "$u/2026-11-${day.toString().padStart(2, '0')}", 100, false, entryData(2))
        engine().sync()
        val h = habits.getByUUID(u)!!
        for (day in 1..20) assertEquals(Entry.YES_MANUAL, h.originalEntries.get(d(day)).value)
        assertTrue(paged.requests.count { it["continue"] == true } >= 6)
        assertTrue(paged.uploadedChanges().isEmpty())
    }

    @Test
    fun uploadsAreBatched() {
        val h = localHabit("Many", numerical = true)
        var date = LocalDate(2023, 1, 1)
        repeat(1200) {
            h.originalEntries.add(Entry(date, 1000 + it))
            date = date.plus(1)
        }
        h.recompute()
        engine().sync()
        val uploads = server.requests.map { (it["changes"] as List<*>).size }.filter { it > 0 }
        assertTrue(uploads.all { it <= 500 }, "batches: $uploads")
        assertEquals(1201, uploads.sum())
        assertEquals(1201, server.items.size)
        // habit goes before its entries
        assertEquals("habit", allSentChanges().first()["kind"])
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun remoteHabitDeletionRemovesItLocally() {
        val h = localHabit("Old")
        check(h, d(28), Entry.YES_MANUAL)
        val keep = localHabit("Keep")
        engine().sync()
        server.put("habit", h.uuid!!, now + 10, true, null)
        now += 1_000
        val report = engine().sync()
        assertTrue(report.localChanged)
        assertNull(habits.getByUUID(h.uuid))
        assertNotNull(habits.getByUUID(keep.uuid))
        assertEquals(0, keep.position)
        // no entry tombstones, nothing re-sent
        assertTrue(lastChanges().isEmpty())
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun localHabitDeletionSendsOnlyTheHabitTombstone() {
        val h = localHabit("Old")
        check(h, d(28), Entry.YES_MANUAL)
        check(h, d(27), Entry.YES_MANUAL)
        engine().sync()
        habits.remove(h)
        now += 1_000
        engine().sync()
        val sent = lastChanges()
        assertEquals(1, sent.size)
        assertEquals("habit", sent[0]["kind"])
        assertEquals(true, sent[0]["deleted"])
        assertTrue(server.get("habit", h.uuid!!)!!.deleted)
    }

    @Test
    fun clearedEntryBecomesTombstone() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        engine().sync()
        now += 1_000
        check(h, d(28), Entry.UNKNOWN)
        engine().sync()
        val rec = server.get("entry", "${h.uuid}/2026-11-28")!!
        assertTrue(rec.deleted)
        assertEquals(now, rec.updatedAt)
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun numericalValuesAreSentRaw() {
        val h = localHabit("Run", numerical = true)
        check(h, d(28), 5200)
        engine().sync()
        assertEquals(entryData(5200), server.get("entry", "${h.uuid}/2026-11-28")!!.data)
        val data = server.get("habit", h.uuid!!)!!.data.asMap()!!
        assertEquals(1L, data["type"])
        assertEquals(5.0, data["targetValue"])
        assertEquals("km", data["unit"])
        assertEquals(3L, data["color"])
    }

    @Test
    fun recordRefusedByServerIsSkippedAndDoesNotBlockOthers() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        check(h, d(27), Entry.YES_MANUAL)
        server.badKeys.add("${h.uuid}/2026-11-27")
        val report = engine().sync()
        assertEquals(1, report.skipped)
        assertNotNull(server.get("entry", "${h.uuid}/2026-11-28"))
        assertNotNull(server.get("habit", h.uuid!!))
        assertNull(server.get("entry", "${h.uuid}/2026-11-27"))
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun remotePositionsAreNormalizedWithoutReuploadingOtherHabits() {
        val a = localHabit("A")
        val b = localHabit("B")
        engine().sync()
        val u = uuid()
        server.put("habit", u, now + 10, false, habitData("New", position = 0))
        now += 1_000
        engine().sync()
        val n = habits.getByUUID(u)!!
        assertEquals(listOf(0, 1, 2), listOf(a, b, n).map { it.position }.sorted())
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun habitResurrectedRemotelyGetsItsEntriesBack() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        val uuid = h.uuid!!
        engine().sync()
        // deleted here, but edited on the portal later: the portal's version wins
        habits.remove(h)
        server.put("habit", uuid, now + 50_000, false, habitData("Run (edited)"))
        now += 1_000
        engine().sync()
        engine().sync()
        val back = habits.getByUUID(uuid)!!
        assertEquals("Run (edited)", back.name)
        assertEquals(Entry.YES_MANUAL, back.originalEntries.get(d(28)).value)
    }

    @Test
    fun unknownEntryWithNotesKeepsNotes() {
        val h = localHabit("Run")
        check(h, d(28), Entry.UNKNOWN, "felt sick")
        engine().sync()
        val rec = server.get("entry", "${h.uuid}/2026-11-28")!!
        assertFalse(rec.deleted)
        assertEquals(entryData(-1, "felt sick"), rec.data)
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun remoteUnknownWithNotesKeepsNotesLocally() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        engine().sync()
        // portal clears the day but keeps a note
        server.put("entry", "${h.uuid}/2026-11-28", now + 10, false, entryData(-1, "rest day"))
        now += 1_000
        engine().sync()
        assertEquals(Entry(d(28), Entry.UNKNOWN, "rest day"), h.originalEntries.get(d(28)))
        engine().sync()
        assertTrue(lastChanges().isEmpty())
        // and back to a plain tombstone
        server.put("entry", "${h.uuid}/2026-11-28", now + 10, true, null)
        now += 1_000
        engine().sync()
        assertEquals(Entry(d(28), Entry.UNKNOWN, ""), h.originalEntries.get(d(28)))
        engine().sync()
        assertTrue(lastChanges().isEmpty())
    }

    @Test
    fun stateSurvivesSerialization() {
        val h = localHabit("Run \"quoted\" 跑步")
        check(h, d(28), Entry.YES_MANUAL, "line1\nline2")
        engine().sync()
        val restored = SyncState.fromJson(store.json!!)
        assertEquals(restored.toJson(), store.json)
        assertTrue(restored.seq > 0)
        assertTrue(restored.pending.isEmpty())
        assertEquals(2, restored.synced.size)
    }

    @Test
    fun syncFailureDoesNotTouchLocalData() {
        val h = localHabit("Run")
        check(h, d(28), Entry.YES_MANUAL)
        server.offline = true
        assertFailsWith<IOException> { engine().sync() }
        assertEquals(Entry.YES_MANUAL, h.originalEntries.get(d(28)).value)
        assertEquals("Run", h.name)
        assertFalse(store.load().pending.isEmpty())
    }

    @Test
    fun recordingLocalChangesDoesNotWaitForTheNetwork() {
        val h = localHabit("Run")
        engine().sync()
        val inRequest = java.util.concurrent.CountDownLatch(1)
        val release = java.util.concurrent.CountDownLatch(1)
        val slow = SyncTransport { body ->
            inRequest.countDown()
            release.await()
            server.post(body)
        }
        val eng = engine(slow)
        val t = Thread { eng.sync() }
        t.start()
        assertTrue(inRequest.await(5, java.util.concurrent.TimeUnit.SECONDS))
        now += 1_000
        val editTime = now
        check(h, d(28), Entry.YES_MANUAL)
        val started = System.nanoTime()
        eng.recordLocalChanges()
        assertTrue(System.nanoTime() - started < 2_000_000_000L, "recordLocalChanges blocked")
        now += 60_000 // the slow request takes a minute
        release.countDown()
        t.join(10_000)
        eng.sync()
        assertEquals(editTime, server.get("entry", "${h.uuid}/2026-11-28")!!.updatedAt)
    }

    @Test
    fun firstPairingWithPositionClashDoesNotUploadTwice() {
        val local = localHabit("Local") // position 0
        server.put("habit", "0123456789abcdef0123456789abcdef", 1, false, habitData("Server", position = 0))
        engine().sync()
        assertEquals(1, server.get("habit", local.uuid!!)!!.updatedAt)
        engine().sync()
        assertTrue(lastChanges().isEmpty())
        assertEquals(listOf(0, 1), habits.map { it.position }.sorted())
    }
}
