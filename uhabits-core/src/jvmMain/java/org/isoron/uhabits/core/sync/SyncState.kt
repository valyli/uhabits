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

import java.io.File

/** A record version: when it was last changed and what it contains. */
data class Versioned(val updatedAt: Long, val state: RecordState)

/**
 * Everything the client remembers between sync rounds.
 *
 * - [synced]: per record id ("h:<uuid>" / "e:<uuid>/<date>"), the last version both sides
 *   agreed on (local content after applying it, server's updatedAt).
 * - [pending]: local changes not yet acknowledged by the server, with the time the change
 *   was first detected.
 */
class SyncState {
    var seq: Long = 0
    var initialScanDone: Boolean = false
    var fullResync: Boolean = false
    val synced: HashMap<String, Versioned> = HashMap()
    val pending: HashMap<String, Versioned> = HashMap()

    fun toJson(): String {
        val obj = linkedMapOf<String, Any?>(
            "version" to 1,
            "seq" to seq,
            "initialScanDone" to initialScanDone,
            "fullResync" to fullResync,
            "synced" to encode(synced),
            "pending" to encode(pending)
        )
        return Json.write(obj)
    }

    private fun encode(m: Map<String, Versioned>): Map<String, Any?> {
        val out = LinkedHashMap<String, Any?>()
        for (k in m.keys.sorted()) {
            val v = m[k]!!
            out[k] = listOf(v.updatedAt, v.state.deleted, v.state.data)
        }
        return out
    }

    companion object {
        fun fromJson(text: String): SyncState {
            val obj = Json.parse(text).asMap() ?: throw Json.ParseException("not an object")
            val s = SyncState()
            s.seq = obj["seq"].asLong() ?: 0
            s.initialScanDone = obj["initialScanDone"] as? Boolean ?: false
            s.fullResync = obj["fullResync"] as? Boolean ?: false
            decode(obj["synced"], s.synced)
            decode(obj["pending"], s.pending)
            return s
        }

        private fun decode(src: Any?, dst: HashMap<String, Versioned>) {
            val m = src.asMap() ?: return
            for ((k, v) in m) {
                val l = v as? List<*> ?: continue
                if (l.size < 3) continue
                val ua = l[0].asLong() ?: continue
                val deleted = l[1] as? Boolean ?: continue
                dst[k] = Versioned(ua, RecordState(deleted, l[2] as? String))
            }
        }
    }
}

interface SyncStateStore {
    fun load(): SyncState
    fun save(state: SyncState)
    fun clear()
}

class MemorySyncStateStore : SyncStateStore {
    var json: String? = null
    override fun load(): SyncState = json?.let { SyncState.fromJson(it) } ?: SyncState()
    override fun save(state: SyncState) {
        json = state.toJson()
    }
    override fun clear() {
        json = null
    }
}

/** Stores the state as JSON in a file, replacing it atomically. */
class FileSyncStateStore(private val file: File) : SyncStateStore {
    override fun load(): SyncState {
        if (!file.exists()) return SyncState()
        return SyncState.fromJson(file.readText(Charsets.UTF_8))
    }

    override fun save(state: SyncState) {
        file.parentFile?.mkdirs()
        val tmp = File(file.path + ".tmp")
        tmp.writeText(state.toJson(), Charsets.UTF_8)
        if (!tmp.renameTo(file)) {
            file.delete()
            if (!tmp.renameTo(file)) throw java.io.IOException("could not write ${file.path}")
        }
    }

    override fun clear() {
        file.delete()
        File(file.path + ".tmp").delete()
    }
}
