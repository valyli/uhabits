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

import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.res.ColorStateList
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.speech.RecognizerIntent
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.LayoutInflater
import android.view.Menu
import android.view.MenuItem
import android.view.View
import android.view.ViewGroup
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.isVisible
import com.google.android.material.button.MaterialButton
import com.google.android.material.checkbox.MaterialCheckBox
import org.isoron.platform.gui.toInt
import org.isoron.platform.time.LocalDate
import org.isoron.platform.time.computeToday
import org.isoron.uhabits.HabitsApplication
import org.isoron.uhabits.R
import org.isoron.uhabits.activities.AndroidThemeSwitcher
import org.isoron.uhabits.activities.habits.list.ListHabitsActivity
import org.isoron.uhabits.activities.settings.SettingsActivity
import org.isoron.uhabits.core.ai.AiChatMessage
import org.isoron.uhabits.core.ai.AiDayLabel
import org.isoron.uhabits.core.ai.AiItem
import org.isoron.uhabits.core.ai.AiLog
import org.isoron.uhabits.core.ai.AiLogApplier
import org.isoron.uhabits.core.ai.AiResult
import org.isoron.uhabits.core.models.PaletteColor
import org.isoron.uhabits.core.ui.views.Theme
import org.isoron.uhabits.databinding.AiLogActivityBinding
import org.isoron.uhabits.utils.StyledResources
import org.isoron.uhabits.utils.setupToolbar

/**
 * "AI 记录": say (or type) what you did; the cloud suggests entries (SYNC-PROTOCOL.md §6),
 * the user confirms them on a card, and they are written with Loop's normal commands.
 */
class AiLogActivity : AppCompatActivity(), AiChatSession.Listener {

    private lateinit var binding: AiLogActivityBinding
    private lateinit var themeSwitcher: AndroidThemeSwitcher
    private lateinit var loopTheme: Theme
    private lateinit var res: StyledResources
    private val session = AiChatSession
    private val component get() = HabitsApplication.component

    private val speechLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val text = result.data
                ?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)
                ?.firstOrNull()
                ?.trim()
            if (result.resultCode == RESULT_OK && !text.isNullOrEmpty()) {
                val input = binding.input
                val before = input.text.toString().trimEnd()
                input.setText(if (before.isEmpty()) text else "$before $text")
                input.setSelection(input.text.length)
                input.requestFocus()
            }
        }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        themeSwitcher = AndroidThemeSwitcher(this, component.preferences)
        themeSwitcher.apply()
        loopTheme = themeSwitcher.currentTheme
        res = StyledResources(this)

        binding = AiLogActivityBinding.inflate(LayoutInflater.from(this))
        binding.root.setupToolbar(
            toolbar = binding.toolbar,
            title = getString(R.string.ai_log),
            color = TOOLBAR_COLOR,
            theme = loopTheme
        )
        ViewCompat.setOnApplyWindowInsetsListener(binding.root) { view, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            view.setPadding(
                maxOf(bars.left, cutout.left),
                0,
                maxOf(bars.right, cutout.right),
                maxOf(bars.bottom, ime.bottom)
            )
            insets
        }
        setContentView(binding.root)

        binding.send.setOnClickListener { submit() }
        binding.send.backgroundTintList = buttonTint()
        binding.send.setTextColor(onAccentColor())
        binding.openSettings.backgroundTintList = buttonTint()
        binding.openSettings.setTextColor(onAccentColor())
        binding.openSettings.setOnClickListener {
            startActivity(Intent(this, SettingsActivity::class.java))
        }
        binding.mic.isVisible = hasSpeechRecognizer()
        // Keep the newest message visible when the keyboard opens
        binding.scroll.addOnLayoutChangeListener { _, _, _, _, bottom, _, _, _, oldBottom ->
            if (bottom < oldBottom) binding.scroll.post { binding.scroll.scrollTo(0, binding.messages.height) }
        }
        binding.mic.setOnClickListener { startSpeech() }
    }

    override fun onResume() {
        super.onResume()
        session.listener = this
        // Make sure the server knows about habits created on this phone (and vice versa)
        HabitsApplication.cloudSync?.onAppResumed()
        render()
    }

    override fun onPause() {
        session.listener = null
        super.onPause()
    }

    override fun onAiChatChanged() = render()

    override fun onCreateOptionsMenu(menu: Menu): Boolean {
        menu.add(Menu.NONE, MENU_CLEAR, Menu.NONE, R.string.ai_clear)
            .setShowAsAction(MenuItem.SHOW_AS_ACTION_ALWAYS or MenuItem.SHOW_AS_ACTION_WITH_TEXT)
        return true
    }

    override fun onPrepareOptionsMenu(menu: Menu): Boolean {
        menu.findItem(MENU_CLEAR)?.isVisible = isPaired() && session.chat.messages.isNotEmpty()
        return true
    }

    override fun onOptionsItemSelected(item: MenuItem): Boolean = when (item.itemId) {
        MENU_CLEAR -> {
            session.clear()
            true
        }
        android.R.id.home -> {
            if (isTaskRoot) {
                startActivity(Intent(this, ListHabitsActivity::class.java))
            }
            finish()
            true
        }
        else -> super.onOptionsItemSelected(item)
    }

    private fun isPaired() = HabitsApplication.cloudSync?.isPaired == true

    private fun today(): LocalDate = computeToday(component.preferences.midnightDelayHours, 0)

    private fun submit() {
        val sync = HabitsApplication.cloudSync ?: return
        val text = binding.input.text.toString().trim()
        if (text.isEmpty() || session.isBusy) return
        binding.input.setText("")
        session.send(this, sync, text.take(AiLog.MAX_TEXT), today())
    }

    // ------------------------------------------------------------------ speech

    private fun speechIntent() = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE, SPEECH_LANGUAGE)
        putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, SPEECH_LANGUAGE)
        putExtra(RecognizerIntent.EXTRA_PROMPT, getString(R.string.ai_mic_prompt))
        putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
    }

    private fun hasSpeechRecognizer(): Boolean = try {
        packageManager.queryIntentActivities(speechIntent(), 0).isNotEmpty()
    } catch (e: Exception) {
        false
    }

    private fun startSpeech() {
        try {
            speechLauncher.launch(speechIntent())
        } catch (e: ActivityNotFoundException) {
            binding.mic.isVisible = false
        }
    }

    // ------------------------------------------------------------------ rendering

    private fun render() {
        val paired = isPaired()
        binding.notPaired.isVisible = !paired
        binding.scroll.isVisible = paired
        binding.inputBar.isVisible = paired
        invalidateOptionsMenu()
        if (!paired) return

        binding.send.isEnabled = !session.isBusy
        val list = binding.messages
        list.removeAllViews()
        val messages = session.chat.messages
        if (messages.isEmpty() && !session.isBusy) list.addView(emptyView())
        val today = today()
        for (m in messages) {
            list.addView(bubble(m))
            val r = m.result
            if (!m.isUser && r != null && r.hasCard) cardView(m, r, today)?.let { list.addView(it) }
        }
        if (session.isBusy) list.addView(thinkingView())
        binding.scroll.post { binding.scroll.scrollTo(0, list.height) }
    }

    private fun emptyView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(dp(12), dp(24), dp(12), dp(12))
        addView(text(getString(R.string.ai_empty), 16f, res.getColor(R.attr.contrast100)))
        addView(
            text(getString(R.string.ai_empty_tip), 14f, res.getColor(R.attr.contrast60)).apply {
                setPadding(0, dp(12), 0, 0)
            }
        )
    }

    private fun thinkingView(): View = LinearLayout(this).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = rounded(res.getColor(R.attr.cardBgColor))
        setPadding(dp(14), dp(10), dp(14), dp(10))
        addView(ProgressBar(context).apply { isIndeterminate = true }, LinearLayout.LayoutParams(dp(20), dp(20)))
        addView(
            text(getString(R.string.ai_thinking), 15f, res.getColor(R.attr.contrast80)).apply {
                setPadding(dp(10), 0, 0, 0)
            }
        )
        layoutParams = bubbleParams(user = false)
    }

    private fun bubble(m: AiChatMessage): View {
        val (bg, fg) = when {
            m.isUser -> accentColor() to onAccentColor()
            m.isError -> if (themeSwitcher.isNightMode) {
                Color.parseColor("#4E1F1F") to Color.parseColor("#FF8A80")
            } else {
                Color.parseColor("#FDECEA") to Color.parseColor("#C62828")
            }
            else -> res.getColor(R.attr.cardBgColor) to res.getColor(R.attr.contrast100)
        }
        val body = m.result?.message?.takeIf { it.isNotEmpty() } ?: m.text.ifEmpty { "…" }
        return text(body, 16f, fg).apply {
            background = rounded(bg)
            setPadding(dp(14), dp(10), dp(14), dp(10))
            setTextIsSelectable(true)
            layoutParams = bubbleParams(m.isUser)
        }
    }

    private fun bubbleParams(user: Boolean) = LinearLayout.LayoutParams(
        ViewGroup.LayoutParams.WRAP_CONTENT,
        ViewGroup.LayoutParams.WRAP_CONTENT
    ).apply {
        gravity = if (user) Gravity.END else Gravity.START
        topMargin = dp(6)
        bottomMargin = dp(2)
        if (user) leftMargin = dp(48) else rightMargin = dp(48)
    }

    private class Row(val check: CheckBox, val item: AiItem?, val newIndex: Int?)

    /** The confirmation card under a `record` answer (or new-habit suggestions). */
    private fun cardView(m: AiChatMessage, r: AiResult, today: LocalDate): View? {
        val card = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = rounded(res.getColor(R.attr.contrast0), stroke = res.getColor(R.attr.contrast20))
            setPadding(dp(14), dp(12), dp(14), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(6)
                bottomMargin = dp(4)
                rightMargin = dp(24)
            }
        }
        val titleColor = res.getColor(R.attr.contrast100)
        when (m.cardState) {
            AiChatMessage.CardState.RECORDED -> {
                card.addView(text(getString(R.string.ai_card_done), 16f, titleColor, bold = true))
                for (line in m.doneLines) {
                    card.addView(
                        text("• $line", 15f, res.getColor(R.attr.contrast80)).apply { setPadding(0, dp(4), 0, 0) }
                    )
                }
                card.setPadding(dp(14), dp(12), dp(14), dp(12))
                return card
            }
            AiChatMessage.CardState.CANCELLED -> {
                card.addView(text(getString(R.string.ai_card_cancelled), 16f, res.getColor(R.attr.contrast60), bold = true))
                card.setPadding(dp(14), dp(12), dp(14), dp(12))
                return card
            }
            AiChatMessage.CardState.OPEN -> {}
        }

        card.addView(text(getString(R.string.ai_card_title), 16f, titleColor, bold = true))
        val rows = mutableListOf<Row>()
        val habits = component.habitList
        for (item in r.items) {
            val idx = item.newIndex
            val name: String
            val unit: String
            val color: PaletteColor
            if (idx != null) {
                val nh = r.newHabits[idx]
                name = getString(R.string.ai_new_habit_item, nh.name)
                unit = nh.unit
                color = NEW_HABIT_COLOR
            } else {
                val habit = habits.getByUUID(item.habitKey) ?: continue
                name = habit.name
                unit = habit.unit
                color = habit.color
            }
            val sub = "${dayText(item, today)} · ${valueText(item, unit)}"
            val check = MaterialCheckBox(this).apply {
                isChecked = true
                contentDescription = getString(R.string.ai_item_check)
            }
            rows.add(Row(check, item, null))
            card.addView(itemRow(check, loopTheme.color(color).toInt(), name, sub, item.notes))
        }
        for (idx in r.unreferencedNewHabits) {
            val nh = r.newHabits[idx]
            val label = if (nh.isNumeric && nh.unit.isNotEmpty()) {
                getString(R.string.ai_suggest_new_habit_unit, nh.name, nh.unit)
            } else {
                getString(R.string.ai_suggest_new_habit, nh.name)
            }
            val check = MaterialCheckBox(this).apply { isChecked = false }
            rows.add(Row(check, null, idx))
            card.addView(itemRow(check, null, label, null, nh.reason))
        }
        if (rows.isEmpty()) return null

        val buttons = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.END or Gravity.CENTER_VERTICAL
            setPadding(0, dp(6), 0, 0)
        }
        val cancel = MaterialButton(this, null, androidx.appcompat.R.attr.borderlessButtonStyle).apply {
            text = getString(R.string.ai_card_cancel)
            setTextColor(res.getColor(R.attr.contrast80))
            setOnClickListener {
                m.cardState = AiChatMessage.CardState.CANCELLED
                render()
            }
        }
        val ok = MaterialButton(this).apply {
            text = getString(R.string.ai_card_record)
            setTextColor(onAccentColor())
            backgroundTintList = buttonTint()
            setOnClickListener {
                if (m.cardState != AiChatMessage.CardState.OPEN) return@setOnClickListener
                val items = rows.filter { it.check.isChecked }.mapNotNull { it.item }
                val newOnes = rows.filter { it.check.isChecked }.mapNotNull { it.newIndex }
                confirm(m, r, items, newOnes, today)
            }
        }
        buttons.addView(cancel)
        buttons.addView(ok, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = dp(8) })
        card.addView(buttons)
        return card
    }

    private fun itemRow(check: CheckBox, color: Int?, name: String, sub: String?, notes: String?): View {
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(48)
            setPadding(0, dp(4), 0, dp(4))
            isClickable = true
            background = res.getDrawable(android.R.attr.selectableItemBackground)
            setOnClickListener { check.toggle() }
        }
        row.addView(check)
        if (color != null) {
            row.addView(
                View(this).apply {
                    background = GradientDrawable().apply {
                        shape = GradientDrawable.OVAL
                        setColor(color)
                    }
                },
                LinearLayout.LayoutParams(dp(12), dp(12)).apply {
                    leftMargin = dp(2)
                    rightMargin = dp(10)
                }
            )
        } else {
            row.addView(View(this), LinearLayout.LayoutParams(dp(8), dp(12)))
        }
        val texts = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        texts.addView(text(name, 16f, res.getColor(R.attr.contrast100), bold = color != null))
        if (sub != null) texts.addView(text(sub, 14f, res.getColor(R.attr.contrast80)))
        if (!notes.isNullOrEmpty()) {
            texts.addView(
                text(notes, 13f, res.getColor(R.attr.contrast60)).apply {
                    maxLines = 3
                    ellipsize = TextUtils.TruncateAt.END
                }
            )
        }
        row.addView(texts, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
        return row
    }

    /** Writes the checked rows through Loop's commands, one after another. */
    private fun confirm(m: AiChatMessage, r: AiResult, items: List<AiItem>, newOnes: List<Int>, today: LocalDate) {
        if (items.isEmpty() && newOnes.isEmpty()) {
            m.cardState = AiChatMessage.CardState.CANCELLED
            render()
            return
        }
        m.cardState = AiChatMessage.CardState.RECORDED
        m.doneLines = emptyList()
        render()
        val applier = AiLogApplier(component.habitList, component.modelFactory, r, items, newOnes)
        // Labels are computed now: the chain may finish after this screen was recreated
        val labels = items.associateWith { "${dayText(it, today)} ${valueText(it, unitOf(it, r))}" }
        val createdText = newOnes.associateWith { getString(R.string.ai_created_habit, r.newHabits[it].name) }
        CommandChain(component.commandRunner, applier::next) {
            m.doneLines = applier.applied.mapNotNull { a ->
                when (a) {
                    is AiLogApplier.Applied.EntryWritten -> labels[a.item]?.let { "${a.habitName} $it" }
                    is AiLogApplier.Applied.HabitCreated ->
                        r.newHabits.indexOfFirst { it.name == a.name }.let { createdText[it] }
                }
            }
            if (m.doneLines.isEmpty()) m.cardState = AiChatMessage.CardState.CANCELLED
            session.changed()
        }.start()
    }

    private fun unitOf(item: AiItem, r: AiResult): String =
        item.newIndex?.let { r.newHabits[it].unit } ?: component.habitList.getByUUID(item.habitKey)?.unit ?: ""

    private fun dayText(item: AiItem, today: LocalDate): String = when (val d = AiLog.dayLabel(item.date, today)) {
        AiDayLabel.Today -> getString(R.string.ai_today)
        AiDayLabel.Yesterday -> getString(R.string.ai_yesterday)
        AiDayLabel.DayBeforeYesterday -> getString(R.string.ai_day_before_yesterday)
        is AiDayLabel.Date -> getString(R.string.ai_date, d.month, d.day)
    }

    private fun valueText(item: AiItem, unit: String): String = when (item.kind) {
        "yes" -> getString(R.string.ai_value_yes)
        "no" -> getString(R.string.ai_value_no)
        "skip" -> getString(R.string.ai_value_skip)
        else -> AiLog.formatAmount(item.amount) + if (unit.isNotEmpty()) " $unit" else ""
    }

    // ------------------------------------------------------------------ helpers

    private fun accentColor(): Int = loopTheme.color(TOOLBAR_COLOR).toInt()

    /** Text on the accent color: the dark themes use a light accent, so dark text there. */
    private fun onAccentColor(): Int =
        if (ColorUtils.calculateLuminance(accentColor()) > 0.4) Color.parseColor("#1A1A1A") else Color.WHITE

    private fun buttonTint() = ColorStateList(
        arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()),
        intArrayOf(ColorUtils.setAlphaComponent(accentColor(), 0x66), accentColor())
    )

    private fun text(s: String, sizeSp: Float, color: Int, bold: Boolean = false) = TextView(this).apply {
        text = s
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(color)
        setLineSpacing(0f, 1.15f)
        if (bold) setTypeface(typeface, Typeface.BOLD)
    }

    private fun rounded(fill: Int, stroke: Int? = null) = GradientDrawable().apply {
        cornerRadius = dp(16).toFloat()
        setColor(fill)
        if (stroke != null) setStroke(dp(1), stroke)
    }

    private fun dp(v: Int): Int = (v * resources.displayMetrics.density + 0.5f).toInt()

    companion object {
        private const val MENU_CLEAR = 1
        private const val SPEECH_LANGUAGE = "zh-CN"
        private val TOOLBAR_COLOR = PaletteColor(11)
        private val NEW_HABIT_COLOR = PaletteColor(8)
    }
}
