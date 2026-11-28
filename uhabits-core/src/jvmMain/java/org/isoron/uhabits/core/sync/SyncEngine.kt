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

import org.isoron.uhabits.core.models.Habit
import org.isoron.uhabits.core.models.HabitList
import org.isoron.uhabits.core.models.ModelFactory
import org.isoron.uhabits.core.sync.SyncRecord.Companion.ENTRY
import org.isoron.uhabits.core.sync.SyncRecord.Companion.HABIT
import org.isoron.uhabits.core.sync.SyncRecord.Companion.recordId

/** Result of one sync round. */
data class SyncReport(
    /** Local records accepted by the server. */
    var uploaded: Int = 0,
    /** Remote records that changed local data. */
    var applied: Int = 0,
    /** True if the local habits/entries were modified (UI must be refreshed). */
    var localChanged: Boolean = false,
    /** Local records the server refused as malformed (they will not be retried). */
    var skipped: Int = 0,
    /** Remote records that could not be applied locally (they will be retried). */
    var failed: Int = 0
)

/**
 * Two-way sync of habits and their original entries with the Loop cloud API
 * (cloud/SYNC-PROTOCOL.md).
 *
 * One round: detect local changes by comparing local data with the last synced snapshot
 * (each change is stamped with the time it was first detected; on the very first round after
 * pairing, with 1, so that data already on the server wins) -> download everything after the
 * last `seq` -> apply it with last-writer-wins -> upload pending changes in batches.
 *
 * State is saved after each step, so a network failure at any point loses nothing: pending
 * local changes stay pending, and `seq` only advances after the corresponding records were
 * applied.
 *
 * @param transaction wraps blocks that modify local data (on Android: a database
 *        transaction holding the habit list lock).
 */
class SyncEngine(
    private val habitList: HabitList,
    private val modelFactory: ModelFactory,
    private val transport: SyncTransport,
    private val store: SyncStateStore,
    private val clientName: String,
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val transaction: (() -> Unit) -> Unit = { it() },
    private val batchSize: Int = MAX_BATCH,
    private val log: (String) -> Unit = {}
) {
    private class Local(val habits: Map<String, Habit>, val states: Map<String, RecordState>)

    private class Response(val seq: Long, val changes: List<SyncRecord>, val more: Boolean, val rejected: List<SyncRecord>)

    private class Round(val state: SyncState, val report: SyncReport) {
        /** Set when some remote record could not be applied: do not move the cursor past it. */
        var freezeSeq = false
    }

    /** Serializes sync rounds. Network calls are made holding only this lock. */
    private val roundLock = Any()

    /** Guards the sync state and local data while they are compared or modified (never held during network calls). */
    private val stateLock = Any()

    private var cached: SyncState? = null

    @Volatile
    private var closed = false

    private fun loadState(): SyncState = cached ?: store.load().also { cached = it }

    private fun save(state: SyncState) {
        if (!closed) store.save(state)
    }

    /** Stops this engine from touching its state again (used when the device is unpaired or re-paired). */
    fun close() {
        synchronized(stateLock) { closed = true }
    }

    /**
     * Records local changes as pending, stamped with the current time, without any network
     * access. Call it right after each local edit so that LWW uses the time of the edit
     * rather than the time of the next sync. Never waits for a sync round in progress.
     */
    fun recordLocalChanges() {
        synchronized(stateLock) {
            if (closed) return
            val state = loadState()
            scan(state)
            save(state)
        }
    }

    /** Number of local changes waiting to be uploaded. */
    fun pendingCount(): Int = synchronized(stateLock) { loadState().pending.size }

    /** Report of the last round, also if it failed half way (e.g. local data already changed). */
    @Volatile
    var lastReport: SyncReport? = null
        private set

    fun sync(): SyncReport {
        synchronized(roundLock) {
            val report = SyncReport()
            lastReport = report
            if (closed) return report
            val round = synchronized(stateLock) { Round(loadState(), report) }
            val state = round.state
            try {
                val since = synchronized(stateLock) {
                    scan(state)
                    save(state)
                    if (state.fullResync) 0 else state.seq
                }

                // 1. download
                val (records, seq) = pull(since)
                synchronized(stateLock) {
                    state.fullResync = false
                    applyRemote(round, records)
                    if (!round.freezeSeq) state.seq = maxOf(state.seq, seq)
                    save(state)
                }

                // 2. upload
                var repull = false
                val ids = synchronized(stateLock) {
                    state.pending.keys.sortedWith(compareBy<String>({ if (it.startsWith("h:")) 0 else 1 }, { it }))
                }
                for (chunk in ids.chunked(batchSize)) {
                    if (uploadBatch(round, chunk)) repull = true
                }

                // 3. the server had more changes than fit in an upload response
                if (repull) {
                    val (more, seq2) = pull(synchronized(stateLock) { state.seq })
                    synchronized(stateLock) {
                        applyRemote(round, more)
                        if (!round.freezeSeq) state.seq = maxOf(state.seq, seq2)
                        save(state)
                    }
                }
            } finally {
                synchronized(stateLock) {
                    try {
                        save(state)
                    } catch (e: Exception) {
                        log("could not save sync state: $e")
                    }
                }
            }
            return report
        }
    }

    // ------------------------------------------------------------------ local side

    private fun readLocal(): Local {
        val habits = LinkedHashMap<String, Habit>()
        val states = HashMap<String, RecordState>()
        for (h in habitList.toList()) {
            val uuid = h.uuid ?: continue
            if (!SyncCodec.isValidHabitKey(uuid) || habits.containsKey(uuid)) continue
            habits[uuid] = h
            states[recordId(HABIT, uuid)] = SyncCodec.habitState(h)
            for (e in h.originalEntries.getKnown()) {
                val st = SyncCodec.entryState(e)
                if (st == RecordState.ABSENT) continue
                states[recordId(ENTRY, SyncCodec.entryKey(uuid, e.date))] = st
            }
        }
        return Local(habits, states)
    }

    /** Records every local difference from the last synced version as a pending change. */
    private fun scan(state: SyncState) {
        val local = readLocal()
        val ts = if (state.initialScanDone) clock() else INITIAL_UPDATED_AT
        val ids = HashSet<String>(local.states.keys)
        ids.addAll(state.synced.keys)
        ids.addAll(state.pending.keys)
        for (id in ids) {
            if (id.startsWith("e:")) {
                val uuid = id.substring(2, id.indexOf('/').let { if (it < 0) id.length else it })
                if (!local.habits.containsKey(uuid)) {
                    // Habit is gone: only the habit's tombstone is sent
                    state.synced.remove(id)
                    state.pending.remove(id)
                    continue
                }
            }
            val cur = local.states[id] ?: RecordState.ABSENT
            val base = state.pending[id]?.state ?: state.synced[id]?.state ?: RecordState.ABSENT
            if (cur != base) state.pending[id] = Versioned(ts, cur)
        }
        state.initialScanDone = true
    }

    // ------------------------------------------------------------------ network

    private fun request(since: Long, changes: List<SyncRecord>, cont: Boolean): Response {
        val body = linkedMapOf<String, Any?>(
            "since" to since,
            "changes" to changes.map { it.toJson() },
            "client" to clientName
        )
        if (cont) body["continue"] = true
        val text = transport.post(Json.write(body))
        val obj = try {
            Json.parse(text).asMap()
        } catch (e: Json.ParseException) {
            null
        } ?: throw java.io.IOException("invalid response from server")
        val seq = obj["seq"].asLong() ?: throw java.io.IOException("invalid response from server")
        return Response(
            seq = seq,
            changes = parseRecords(obj["changes"]),
            more = obj["more"] as? Boolean ?: false,
            rejected = parseRecords(obj["rejected"])
        )
    }

    private fun parseRecords(v: Any?): List<SyncRecord> {
        val list = v as? List<*> ?: return emptyList()
        val out = ArrayList<SyncRecord>(list.size)
        for (item in list) {
            val r = item.asMap()?.let { SyncRecord.fromJson(it) }
            if (r == null) {
                log("ignoring malformed record: $item")
                continue
            }
            out.add(r)
        }
        return out
    }

    /** Downloads every change after [since], following `more`. */
    private fun pull(since: Long): Pair<List<SyncRecord>, Long> {
        val all = ArrayList<SyncRecord>()
        var cursor = since
        var cont = false
        while (true) {
            val r = request(cursor, emptyList(), cont)
            all.addAll(r.changes)
            cursor = maxOf(cursor, r.seq)
            if (!r.more) break
            cont = true
        }
        return Pair(all, cursor)
    }

    /** Uploads the pending records with the given ids. Returns true if a re-pull is needed. */
    private fun uploadBatch(round: Round, ids: List<String>): Boolean {
        val state = round.state
        val (records, since) = synchronized(stateLock) {
            Pair(ids.mapNotNull { id -> state.pending[id]?.let { toRecord(id, it) } }, state.seq)
        }
        if (records.isEmpty()) return false
        val resp = try {
            request(since, records, false)
        } catch (e: SyncHttpException) {
            if (e.status != 400) throw e
            if (records.size == 1) {
                // The server refuses this record; do not retry it forever
                val id = records[0].id
                log("server refused record $id: ${e.message}")
                synchronized(stateLock) {
                    state.pending.remove(id)?.let { state.synced[id] = it }
                    round.report.skipped++
                    save(state)
                }
                return false
            }
            val half = ids.size / 2
            val a = uploadBatch(round, ids.subList(0, half))
            val b = uploadBatch(round, ids.subList(half, ids.size))
            return a || b
        }
        synchronized(stateLock) {
            val rejected = resp.rejected.map { it.id }.toHashSet()
            for (rec in records) {
                if (rec.id in rejected) continue
                val sent = Versioned(rec.updatedAt, rec.state)
                state.synced[rec.id] = sent
                // If the record was edited again meanwhile, the newer version stays pending
                if (state.pending[rec.id] == sent) state.pending.remove(rec.id)
                round.report.uploaded++
            }
            applyRemote(round, resp.rejected + resp.changes)
            if (!resp.more && !round.freezeSeq) state.seq = maxOf(state.seq, resp.seq)
            save(state)
        }
        return resp.more
    }

    private fun toRecord(id: String, v: Versioned): SyncRecord {
        val kind = if (id.startsWith("h:")) HABIT else ENTRY
        return SyncRecord(kind, id.substring(2), v.updatedAt, v.state)
    }

    // ------------------------------------------------------------------ applying remote changes

    private fun applyRemote(round: Round, records: List<SyncRecord>) {
        if (records.isEmpty()) return
        transaction {
            // Pick up local edits made since the last scan, so they take part in LWW
            scan(round.state)
            applyLocked(round, records)
        }
    }

    private fun localUpdatedAt(state: SyncState, id: String): Long =
        state.pending[id]?.updatedAt ?: state.synced[id]?.updatedAt ?: 0L

    private fun applyLocked(round: Round, records: List<SyncRecord>) {
        val state = round.state
        val report = round.report
        // Identity set: Habit is a data class whose hashCode changes when it is edited
        val affected: MutableSet<Habit> = java.util.Collections.newSetFromMap(java.util.IdentityHashMap())
        var habitsChanged = false

        val habits = records.filter { it.kind == HABIT }
        val entries = records.filter { it.kind == ENTRY }

        for (r in habits) {
            val id = r.id
            if (r.updatedAt < localUpdatedAt(state, id)) continue
            try {
                val existing = habitList.getByUUID(r.key)
                if (r.state.deleted) {
                    if (existing != null) {
                        affected.remove(existing)
                        habitList.remove(existing)
                        habitsChanged = true
                        report.applied++
                    }
                    val prefix = "e:${r.key}/"
                    state.synced.keys.removeAll { it.startsWith(prefix) }
                    state.pending.keys.removeAll { it.startsWith(prefix) }
                    state.pending.remove(id)
                    state.synced[id] = Versioned(r.updatedAt, RecordState.ABSENT)
                } else {
                    val habit: Habit
                    if (existing == null) {
                        if (state.synced.containsKey(id) || state.pending.containsKey(id)) {
                            // A habit we deleted comes back: its entries must be fetched again
                            state.fullResync = true
                        }
                        habit = modelFactory.buildHabit()
                        habit.uuid = r.key
                        SyncCodec.applyHabitState(r.state, habit)
                        val position = habit.position
                        habitList.add(habit)
                        habit.position = position
                        affected.add(habit)
                        habitsChanged = true
                        report.applied++
                    } else {
                        habit = existing
                        if (SyncCodec.habitState(habit) != r.state) {
                            SyncCodec.applyHabitState(r.state, habit)
                            habitList.update(habit)
                            habit.observable.notifyListeners()
                            affected.add(habit)
                            habitsChanged = true
                            report.applied++
                        }
                    }
                    state.pending.remove(id)
                    state.synced[id] = Versioned(r.updatedAt, SyncCodec.habitState(habit))
                }
            } catch (e: Exception) {
                log("could not apply $id: $e")
                report.failed++
                round.freezeSeq = true
            }
        }

        for (r in entries) {
            val id = r.id
            val (uuid, date) = SyncCodec.parseEntryKey(r.key) ?: continue
            val habit = habitList.getByUUID(uuid) ?: continue // habit deleted or unknown
            if (r.updatedAt < localUpdatedAt(state, id)) continue
            try {
                val desired = SyncCodec.entryFromState(date, r.state)
                val current = habit.originalEntries.get(date)
                if (current.value != desired.value || current.notes != desired.notes) {
                    habit.originalEntries.add(desired)
                    affected.add(habit)
                    report.applied++
                }
                state.pending.remove(id)
                state.synced[id] = Versioned(r.updatedAt, SyncCodec.entryState(habit.originalEntries.get(date)))
            } catch (e: Exception) {
                log("could not apply $id: $e")
                report.failed++
                round.freezeSeq = true
            }
        }

        if (habitsChanged) normalizePositions(state)
        if (habitsChanged || affected.isNotEmpty()) {
            for (h in affected) {
                if (habitList.indexOf(h) >= 0) h.recompute()
            }
            habitList.resort()
            report.localChanged = true
        }
    }

    /**
     * Makes positions 0..n-1 again (Loop requires it), keeping the relative order. Habits whose
     * position changes only because of this are not reported as local changes.
     */
    private fun normalizePositions(state: SyncState) {
        val habits = habitList.toList().sortedWith(compareBy<Habit>({ it.position }, { it.uuid ?: "" }))
        val before = habits.map { SyncCodec.habitState(it) }
        var changed = false
        habits.forEachIndexed { i, h ->
            if (h.position != i) changed = true
            h.position = i
        }
        habitList.update(habits)
        if (!changed) return
        habits.forEachIndexed { i, h ->
            val uuid = h.uuid ?: return@forEachIndexed
            val id = recordId(HABIT, uuid)
            val after = SyncCodec.habitState(h)
            if (after == before[i]) return@forEachIndexed
            val pend = state.pending[id]
            if (pend != null) {
                // Not yet uploaded: upload it with the normalized position
                if (pend.state == before[i]) state.pending[id] = pend.copy(state = after)
                return@forEachIndexed
            }
            val syn = state.synced[id] ?: return@forEachIndexed
            if (syn.state == before[i]) state.synced[id] = syn.copy(state = after)
        }
    }

    companion object {
        const val MAX_BATCH = 500

        /** updatedAt given to local records that existed before the first sync. */
        const val INITIAL_UPDATED_AT = 1L
    }
}
