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
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.WorkManager
import org.isoron.uhabits.R
import org.isoron.uhabits.core.commands.Command
import org.isoron.uhabits.core.commands.CommandRunner
import org.isoron.uhabits.core.models.HabitList
import org.isoron.uhabits.core.models.ModelFactory
import org.isoron.uhabits.core.sync.FileSyncStateStore
import org.isoron.uhabits.core.sync.PairingLink
import org.isoron.uhabits.core.sync.SyncEngine
import org.isoron.uhabits.core.sync.SyncHttpException
import org.isoron.uhabits.database.AndroidDatabase
import java.io.File
import java.io.IOException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Marker passed to [CommandRunner.notifyListeners] after remote changes were applied, so
 * that screens, widgets and reminders refresh exactly as after a local command.
 */
object RemoteChangesCommand : Command {
    override fun run() {}
}

/**
 * Cloud sync on Android: pairing configuration, triggers (app start/resume, after commands,
 * periodic work) and status. All sync work runs on one background thread; nothing here
 * throws, and nothing happens at all while the device is not paired.
 */
class CloudSync(
    private val context: Context,
    private val habitList: HabitList,
    private val modelFactory: ModelFactory,
    private val commandRunner: CommandRunner,
    private val db: AndroidDatabase
) : CommandRunner.Listener {

    fun interface StatusListener {
        fun onSyncStatusChanged()
    }

    private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private val store = FileSyncStateStore(File(context.noBackupFilesDir, STATE_FILE))

    /** Runs sync rounds (network). */
    private val executor = Executors.newSingleThreadExecutor { r -> Thread(r, "cloud-sync") }

    /** Records local edits; separate so that it never waits behind a slow request. */
    private val localExecutor = Executors.newSingleThreadExecutor { r -> Thread(r, "cloud-sync-local") }
    private val main = Handler(Looper.getMainLooper())
    private val listeners = CopyOnWriteArrayList<StatusListener>()

    /** Guarded by `this`. */
    private var engine: SyncEngine? = null

    @Volatile
    var isRunning = false
        private set

    @Volatile
    var pendingCount = 0
        private set

    @Volatile
    private var lastAttemptAt = 0L

    private val debounced = Runnable { requestSync() }

    val apiUrl: String? get() = prefs.getString(KEY_API, null)
    private val token: String? get() = prefs.getString(KEY_TOKEN, null)
    val isPaired: Boolean get() = apiUrl != null && token != null
    val lastSuccessAt: Long get() = prefs.getLong(KEY_LAST_SUCCESS, 0)
    val lastError: String? get() = prefs.getString(KEY_LAST_ERROR, null)
    val host: String? get() = apiUrl?.let { PairingLink(it, "").host }

    fun start() {
        commandRunner.addListener(this)
        registerNetworkCallback()
        if (!isPaired) return
        schedulePeriodic()
        requestSync()
    }

    /** When the network comes back, upload what is waiting (instead of waiting for the next period). */
    private fun registerNetworkCallback() {
        try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            cm.registerDefaultNetworkCallback(object : ConnectivityManager.NetworkCallback() {
                override fun onAvailable(network: Network) {
                    main.post {
                        if (isPaired && (pendingCount > 0 || lastError != null)) onAppResumed(5_000)
                    }
                }
            })
        } catch (e: Throwable) {
            Log.w(TAG, "could not register network callback", e)
        }
    }

    fun addListener(l: StatusListener) = listeners.add(l)
    fun removeListener(l: StatusListener) = listeners.remove(l)

    private fun notifyStatus() {
        main.post { for (l in listeners) l.onSyncStatusChanged() }
    }

    override fun onCommandFinished(command: Command) {
        if (command === RemoteChangesCommand || !isPaired) return
        // Stamp the edit now (no network), upload a few seconds later
        localExecutor.execute {
            try {
                engine()?.let {
                    it.recordLocalChanges()
                    pendingCount = it.pendingCount()
                }
            } catch (e: Throwable) {
                Log.w(TAG, "could not record local changes", e)
            }
        }
        main.removeCallbacks(debounced)
        main.postDelayed(debounced, DEBOUNCE_MS)
    }

    /** Called when the main screen is shown. Skipped if a sync just happened. */
    fun onAppResumed(minIntervalMs: Long = RESUME_MIN_INTERVAL_MS) {
        if (!isPaired || isRunning) return
        if (System.currentTimeMillis() - lastAttemptAt < minIntervalMs) return
        requestSync()
    }

    /** Starts a sync in the background. [onDone] runs on the main thread. */
    fun requestSync(onDone: ((Boolean) -> Unit)? = null) {
        if (!isPaired) {
            onDone?.let { main.post { it(false) } }
            return
        }
        lastAttemptAt = System.currentTimeMillis()
        executor.execute {
            val ok = runSync()
            onDone?.let { main.post { it(ok) } }
        }
    }

    /** Runs a sync and waits for it (used by the periodic worker). */
    fun syncBlocking(): Boolean {
        if (!isPaired) return true
        lastAttemptAt = System.currentTimeMillis()
        return try {
            executor.submit<Boolean> { runSync() }.get(10, TimeUnit.MINUTES)
        } catch (e: Throwable) {
            Log.w(TAG, "sync did not finish", e)
            false
        }
    }

    @Synchronized
    private fun engine(): SyncEngine? {
        engine?.let { return it }
        val api = apiUrl ?: return null
        val tok = token ?: return null
        val e = SyncEngine(
            habitList = habitList,
            modelFactory = modelFactory,
            transport = HttpSyncTransport(api, tok),
            store = store,
            clientName = "android:" + (Build.MODEL ?: "phone").take(40),
            transaction = { block -> synchronized(habitList) { db.inTransaction(block) } },
            log = { Log.i(TAG, it) }
        )
        engine = e
        return e
    }

    private fun runSync(): Boolean {
        val eng = try {
            engine()
        } catch (e: Throwable) {
            Log.e(TAG, "could not start sync", e)
            null
        } ?: return false
        isRunning = true
        notifyStatus()
        try {
            val report = eng.sync()
            Log.i(TAG, "sync ok: $report")
            prefs.edit()
                .putLong(KEY_LAST_SUCCESS, System.currentTimeMillis())
                .remove(KEY_LAST_ERROR)
                .apply()
            if (report.failed > 0) {
                prefs.edit().putString(KEY_LAST_ERROR, context.getString(R.string.cloud_error_apply, report.failed)).apply()
            }
            if (report.localChanged) {
                main.post { commandRunner.notifyListeners(RemoteChangesCommand) }
            }
            return true
        } catch (e: Throwable) {
            Log.w(TAG, "sync failed", e)
            // Remote changes may have been applied before the failure
            if (eng.lastReport?.localChanged == true) {
                main.post { commandRunner.notifyListeners(RemoteChangesCommand) }
            }
            if (isPaired) prefs.edit().putString(KEY_LAST_ERROR, describe(e)).apply()
            return false
        } finally {
            try {
                pendingCount = eng.pendingCount()
            } catch (e: Throwable) {
                // ignore
            }
            isRunning = false
            notifyStatus()
        }
    }

    private fun describe(e: Throwable): String = when (e) {
        is SyncHttpException -> if (e.status == 401 || e.status == 400) {
            e.message ?: context.getString(R.string.cloud_error_http, e.status)
        } else {
            context.getString(R.string.cloud_error_http, e.status)
        }
        is IOException -> context.getString(R.string.cloud_error_network)
        else -> e.toString()
    }

    /**
     * `POST /device/ai/log` (SYNC-PROTOCOL.md §6) with this device's connection. Blocking:
     * call it off the main thread. The model may take up to ~25 s.
     */
    @Throws(IOException::class)
    fun postAiLog(body: String): String {
        val api = apiUrl
        val tok = token
        if (api == null || tok == null) throw SyncHttpException(401, context.getString(R.string.ai_not_paired))
        return HttpSyncTransport.postJson(api, "/device/ai/log", tok, body, readTimeoutMs = AI_READ_TIMEOUT_MS)
    }

    /** Short user-facing text for a failed request. */
    fun describeError(e: Throwable): String = when (e) {
        is SyncHttpException -> e.message?.takeIf { it != "HTTP ${e.status}" }
            ?: context.getString(R.string.cloud_error_http, e.status)
        is java.net.SocketTimeoutException -> context.getString(R.string.ai_error_timeout)
        is IOException -> context.getString(R.string.cloud_error_network)
        else -> e.toString()
    }

    /** Forgets the engine and its state (it will not write the state file again). */
    @Synchronized
    private fun resetEngine(newPrefs: (android.content.SharedPreferences.Editor) -> Unit) {
        engine?.close()
        engine = null
        try {
            store.clear()
        } catch (e: Throwable) {
            Log.w(TAG, "could not clear state", e)
        }
        pendingCount = 0
        val edit = prefs.edit().clear()
        newPrefs(edit)
        edit.commit()
    }

    /** Saves a new connection (replacing any previous one) and syncs right away. */
    fun pair(link: PairingLink, onDone: ((Boolean) -> Unit)? = null) {
        executor.execute {
            resetEngine { it.putString(KEY_API, link.apiUrl).putString(KEY_TOKEN, link.token) }
            notifyStatus()
        }
        schedulePeriodic()
        executor.execute {
            lastAttemptAt = System.currentTimeMillis()
            val ok = runSync()
            onDone?.let { main.post { it(ok) } }
        }
    }

    /** Forgets the connection. Local data is not touched. */
    fun disconnect() {
        main.removeCallbacks(debounced)
        cancelPeriodic()
        executor.execute {
            resetEngine { }
            notifyStatus()
        }
    }

    private fun schedulePeriodic() {
        try {
            val request = PeriodicWorkRequest.Builder(CloudSyncWorker::class.java, 15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
        } catch (e: Throwable) {
            Log.w(TAG, "could not schedule periodic sync", e)
        }
    }

    private fun cancelPeriodic() {
        try {
            WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
        } catch (e: Throwable) {
            Log.w(TAG, "could not cancel periodic sync", e)
        }
    }

    companion object {
        private const val TAG = "CloudSync"
        private const val PREFS = "cloud_sync"
        private const val STATE_FILE = "cloud-sync-state.json"
        private const val KEY_API = "apiUrl"
        private const val KEY_TOKEN = "token"
        private const val KEY_LAST_SUCCESS = "lastSuccessAt"
        private const val KEY_LAST_ERROR = "lastError"
        private const val WORK_NAME = "cloud-sync"
        private const val DEBOUNCE_MS = 5_000L
        private const val RESUME_MIN_INTERVAL_MS = 30_000L
        private const val AI_READ_TIMEOUT_MS = 45_000
    }
}
