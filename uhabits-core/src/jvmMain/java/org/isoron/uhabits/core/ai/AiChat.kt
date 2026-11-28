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

/** One bubble in the AI chat. */
class AiChatMessage(
    val isUser: Boolean,
    val text: String,
    val result: AiResult? = null,
    val isError: Boolean = false
) {
    enum class CardState { OPEN, RECORDED, CANCELLED }

    var cardState: CardState = CardState.OPEN

    /** Lines shown on a recorded card ("跑步 今天 5 公里"). */
    var doneLines: List<String> = emptyList()

    /** A confirmed or cancelled card ends the context sent to the model. */
    val isClosed: Boolean get() = cardState != CardState.OPEN && result?.hasCard == true
}

/** The conversation of one session (kept in memory while the app process lives). */
class AiChat {
    val messages = mutableListOf<AiChatMessage>()

    fun clear() = messages.clear()

    /**
     * Context for the next request (§6): the turns since the last confirmed/cancelled card,
     * user text and assistant `message`, at most [AiLog.MAX_HISTORY]. Failed requests (the
     * user's text and the red error bubble) are left out: the model never saw them.
     */
    fun historyForModel(): List<AiTurn> {
        var start = 0
        messages.forEachIndexed { i, m -> if (m.isClosed) start = i + 1 }
        val turns = mutableListOf<AiTurn>()
        val recent = messages.subList(start, messages.size)
        for ((i, m) in recent.withIndex()) {
            if (m.isError) continue
            if (m.isUser && recent.getOrNull(i + 1)?.isError == true) continue
            if (m.isUser) {
                turns.add(AiTurn("user", m.text))
            } else {
                turns.add(AiTurn("assistant", m.result?.message ?: m.text))
            }
        }
        return turns.takeLast(AiLog.MAX_HISTORY)
    }
}
