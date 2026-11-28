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
package org.isoron.uhabits.sync

import org.isoron.uhabits.core.sync.Json
import org.isoron.uhabits.core.sync.SyncHttpException
import org.isoron.uhabits.core.sync.SyncTransport
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

/** `POST <apiUrl>/device/sync` with the device token. */
class HttpSyncTransport(
    private val apiUrl: String,
    private val token: String
) : SyncTransport {
    override fun post(body: String): String = postJson(apiUrl, "/device/sync", token, body)

    companion object {
        /**
         * POSTs a JSON body with `Authorization: Bearer <device token>` and returns the response
         * body. Non-200 answers throw [SyncHttpException] carrying the server's `{"error": ...}`.
         */
        fun postJson(
            apiUrl: String,
            path: String,
            token: String,
            body: String,
            // API Gateway answers within 30 s or gives up
            readTimeoutMs: Int = 35_000
        ): String {
            val url = URL(apiUrl.trimEnd('/') + path)
            val conn = url.openConnection() as HttpURLConnection
            try {
                conn.requestMethod = "POST"
                conn.connectTimeout = 15_000
                conn.readTimeout = readTimeoutMs
                conn.doOutput = true
                conn.useCaches = false
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                conn.setRequestProperty("Accept", "application/json")
                conn.setRequestProperty("Authorization", "Bearer $token")
                val bytes = body.toByteArray(Charsets.UTF_8)
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
                val status = conn.responseCode
                if (status == 200) {
                    return conn.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
                }
                val errBody = try {
                    conn.errorStream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
                } catch (e: IOException) {
                    ""
                }
                val msg = try {
                    (Json.parse(errBody) as? Map<*, *>)?.get("error") as? String
                } catch (e: Exception) {
                    null
                }
                throw SyncHttpException(status, msg ?: "HTTP $status")
            } finally {
                conn.disconnect()
            }
        }
    }
}
