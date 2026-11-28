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

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import org.isoron.uhabits.HabitsApplication
import org.isoron.uhabits.R
import org.isoron.uhabits.activities.habits.list.ListHabitsActivity
import org.isoron.uhabits.core.sync.PairingLink

/** Handles `loophabits://pair?api=...&token=...`: asks for confirmation, then pairs. */
class CloudPairActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = PairingLink.parse(intent?.dataString)
        val sync = HabitsApplication.cloudSync
        if (link == null || sync == null) {
            Toast.makeText(this, R.string.cloud_invalid_link, Toast.LENGTH_LONG).show()
            finish()
            return
        }
        confirmPairing(this, sync, link, onCancel = { finish() }) {
            startActivity(
                Intent(this, ListHabitsActivity::class.java)
                    .addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            )
            finish()
        }
    }

    companion object {
        /** Shows the confirmation dialog; on confirm saves the connection and starts the first sync. */
        fun confirmPairing(
            context: Context,
            sync: CloudSync,
            link: PairingLink,
            onCancel: () -> Unit = {},
            onPaired: () -> Unit = {}
        ) {
            var message = context.getString(R.string.cloud_pair_message, link.host)
            val current = sync.host
            if (sync.isPaired && current != null) {
                message += "\n\n" + context.getString(R.string.cloud_pair_replace, current)
            }
            val appContext = context.applicationContext
            AlertDialog.Builder(context)
                .setTitle(R.string.cloud_pair_title)
                .setMessage(message)
                .setPositiveButton(R.string.cloud_connect) { _, _ ->
                    sync.pair(link) { ok ->
                        val text = if (ok) {
                            appContext.getString(R.string.cloud_sync_done)
                        } else {
                            appContext.getString(R.string.cloud_sync_failed, sync.lastError ?: "")
                        }
                        Toast.makeText(appContext, text, Toast.LENGTH_LONG).show()
                    }
                    Toast.makeText(appContext, R.string.cloud_connected_toast, Toast.LENGTH_SHORT).show()
                    onPaired()
                }
                .setNegativeButton(android.R.string.cancel) { _, _ -> onCancel() }
                .setOnCancelListener { onCancel() }
                .show()
        }
    }
}
