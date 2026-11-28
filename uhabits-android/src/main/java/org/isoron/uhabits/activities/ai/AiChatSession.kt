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
package org.isoron.uhabits.activities.ai

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import org.isoron.platform.time.LocalDate
import org.isoron.uhabits.R
import org.isoron.uhabits.core.ai.AiChat
import org.isoron.uhabits.core.ai.AiChatMessage
import org.isoron.uhabits.core.ai.AiLog
import org.isoron.uhabits.core.ai.AiResponseException
import org.isoron.uhabits.sync.CloudSync
import java.util.concurrent.Executors

/**
 * The AI chat of this app session. Lives as long as the process, so the conversation survives
 * rotation and leaving the screen, and a slow answer is not lost if the screen is closed.
 * Only touched from the main thread (the request itself runs on a background thread).
 */
object AiChatSession {
    fun interface Listener {
        fun onAiChatChanged()
    }

    val chat = AiChat()

    var isBusy = false
        private set

    var listener: Listener? = null

    /** Bumped by [clear] so that an answer to a cleared conversation is dropped. */
    private var generation = 0
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "ai-log") }
    private val main = Handler(Looper.getMainLooper())

    /** Tells the screen (if one is showing) to redraw. */
    fun changed() {
        listener?.onAiChatChanged()
    }

    fun send(context: Context, sync: CloudSync, text: String, today: LocalDate) {
        if (isBusy) return
        val appContext = context.applicationContext
        val body = AiLog.requestBody(text, chat.historyForModel(), today)
        chat.messages.add(AiChatMessage(isUser = true, text = text))
        isBusy = true
        val gen = generation
        changed()
        executor.execute {
            val reply = try {
                val result = AiLog.parseResponse(sync.postAiLog(body))
                AiChatMessage(isUser = false, text = result.message, result = result)
            } catch (e: AiResponseException) {
                Log.w(TAG, "bad AI response", e)
                AiChatMessage(isUser = false, text = appContext.getString(R.string.ai_error_response), isError = true)
            } catch (e: Throwable) {
                Log.w(TAG, "AI request failed", e)
                AiChatMessage(isUser = false, text = sync.describeError(e), isError = true)
            }
            main.post {
                if (gen != generation) return@post
                chat.messages.add(reply)
                isBusy = false
                changed()
            }
        }
    }

    fun clear() {
        generation++
        chat.clear()
        isBusy = false
        changed()
    }

    private const val TAG = "AiChatSession"
}
