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

import java.net.URI
import java.net.URLDecoder

/** A parsed `loophabits://pair?api=<url>&token=<token>` link. */
data class PairingLink(val apiUrl: String, val token: String) {
    val host: String get() = try {
        URI(apiUrl).host ?: apiUrl
    } catch (e: Exception) {
        apiUrl
    }

    companion object {
        private val TOKEN = Regex("^[A-Za-z0-9_\\-.~]{20,200}$")

        /** Returns null if [text] is not a valid pairing link. Surrounding whitespace is ignored. */
        fun parse(text: String?): PairingLink? {
            val s = text?.trim() ?: return null
            val uri = try {
                URI(s)
            } catch (e: Exception) {
                return null
            }
            if (!"loophabits".equals(uri.scheme, ignoreCase = true)) return null
            if (!"pair".equals(uri.host ?: uri.authority, ignoreCase = true)) return null
            val query = uri.rawQuery ?: return null
            val params = HashMap<String, String>()
            for (part in query.split('&')) {
                val i = part.indexOf('=')
                if (i <= 0) continue
                val k = URLDecoder.decode(part.substring(0, i), "UTF-8")
                val v = URLDecoder.decode(part.substring(i + 1), "UTF-8")
                params[k] = v
            }
            val api = params["api"]?.trim()?.trimEnd('/') ?: return null
            val token = params["token"]?.trim() ?: return null
            if (!TOKEN.matches(token)) return null
            val apiUri = try {
                URI(api)
            } catch (e: Exception) {
                return null
            }
            if (!"https".equals(apiUri.scheme, ignoreCase = true) || apiUri.host.isNullOrEmpty()) return null
            return PairingLink(api, token)
        }
    }
}
