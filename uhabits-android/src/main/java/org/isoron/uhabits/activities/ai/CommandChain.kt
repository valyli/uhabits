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

import android.os.Handler
import android.os.Looper
import org.isoron.uhabits.core.commands.Command
import org.isoron.uhabits.core.commands.CommandRunner

/**
 * Runs commands through [CommandRunner] strictly one after another: the next command is only
 * built (by [next]) after the previous one has finished and its listeners (screens, widgets,
 * reminders, cloud sync) were notified. [onDone] runs on the main thread.
 */
class CommandChain(
    private val runner: CommandRunner,
    private val next: () -> Command?,
    private val onDone: () -> Unit
) : CommandRunner.Listener {
    private val main = Handler(Looper.getMainLooper())
    private var current: Command? = null

    fun start() {
        runner.addListener(this)
        step()
    }

    private fun step() {
        val cmd = next()
        if (cmd == null) {
            runner.removeListener(this)
            onDone()
            return
        }
        current = cmd
        runner.run(cmd)
    }

    override fun onCommandFinished(command: Command) {
        if (command !== current) return
        current = null
        // Not from inside the listener loop: step() may add/remove listeners
        main.post { step() }
    }
}
