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

import java.io.IOException

/**
 * In-memory port of `do_sync` from cloud/lambda/api.py (same LWW, seq, overlap, paging and
 * rejected semantics), used as the server in unit tests.
 */
class FakeSyncServer(private val page: Int = 1000, private val overlap: Long = 10) : SyncTransport {
    data class Item(
        val kind: String,
        val key: String,
        val updatedAt: Long,
        val deleted: Boolean,
        val data: Any?,
        val seq: Long
    )

    val items = LinkedHashMap<String, Item>()
    val requests = ArrayList<Map<String, Any?>>()
    var offline = false

    /** Records with these keys make the whole request fail with 400. */
    val badKeys = HashSet<String>()
    private var lastSeq = 1000L

    private fun nextSeq() = ++lastSeq

    fun put(kind: String, key: String, updatedAt: Long, deleted: Boolean, data: Map<String, Any?>?) {
        items["$kind#$key"] = Item(kind, key, updatedAt, deleted, data, nextSeq())
    }

    fun get(kind: String, key: String): Item? = items["$kind#$key"]

    /** Changes uploaded in all requests so far. */
    fun uploadedChanges(): List<Map<String, Any?>> =
        requests.flatMap { (it["changes"] as List<*>).map { c -> c.asMap()!! } }

    override fun post(body: String): String {
        if (offline) throw IOException("network is unreachable")
        val req = Json.parse(body).asMap()!!
        requests.add(req)
        val changes = (req["changes"] as List<*>).map { it.asMap()!! }
        if (changes.size > 500) throw SyncHttpException(400, "changes 最多 500 条")
        val since = req["since"].asLong()!!
        for (c in changes) {
            val key = c["key"] as String
            if (key in badKeys) throw SyncHttpException(400, "bad record")
            val ua = c["updatedAt"].asLong()!!
            if (ua <= 0) throw SyncHttpException(400, "updatedAt 不对")
        }
        val latest = LinkedHashMap<String, Map<String, Any?>>()
        for (c in changes) {
            val id = "${c["kind"]}#${c["key"]}"
            val prev = latest[id]
            if (prev == null || c["updatedAt"].asLong()!! >= prev["updatedAt"].asLong()!!) latest[id] = c
        }
        val rejected = ArrayList<Item>()
        val accepted = ArrayList<Item>()
        for ((id, r) in latest) {
            val ua = r["updatedAt"].asLong()!!
            val deleted = r["deleted"] as Boolean
            val cur = items[id]
            if (cur != null && cur.updatedAt >= ua) {
                if (cur.updatedAt > ua || cur.data != r["data"] || cur.deleted != deleted) rejected.add(cur)
                continue
            }
            val item = Item(r["kind"] as String, r["key"] as String, ua, deleted, r["data"], nextSeq())
            items[id] = item
            accepted.add(item)
        }
        val lo = if (req["continue"] == true) since else maxOf(0, since - overlap)
        val matching = items.values.filter { it.seq > lo }.sortedBy { it.seq }
        val pageItems = matching.take(page)
        val more = matching.size > page
        val byId = LinkedHashMap<String, Item>()
        for (i in pageItems) byId["${i.kind}#${i.key}"] = i
        for (a in accepted) {
            val id = "${a.kind}#${a.key}"
            val prev = byId[id]
            if (prev == null || prev.seq < a.seq) byId[id] = a
        }
        val out = byId.values.sortedBy { it.seq }
        val seq = (listOf(since) + out.map { it.seq }).max()
        return Json.write(
            linkedMapOf(
                "seq" to seq,
                "changes" to out.map { toJson(it) },
                "more" to more,
                "rejected" to rejected.map { toJson(it) }
            )
        )
    }

    private fun toJson(i: Item) = linkedMapOf(
        "kind" to i.kind,
        "key" to i.key,
        "updatedAt" to i.updatedAt,
        "deleted" to i.deleted,
        "data" to i.data,
        "seq" to i.seq
    )
}
