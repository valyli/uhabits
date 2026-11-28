// Popups: CheckmarkDialog / NumberDialog (Loop's entry editors), confirm, prompt, habit type.
import * as core from './core.js';
import { app, setEntry } from './state.js';
import { h, icon, colorOf, fmtDate, weekdayShort, fmtPlain } from './util.js';

function openDialog(build, { onClose } = {}) {
  const dlg = h('dialog', { class: 'dlg' });
  const close = (result) => { if (dlg.open) dlg.close(result ?? ''); };
  dlg.append(...[].concat(build(close)));
  dlg.addEventListener('close', () => { onClose?.(dlg.returnValue); dlg.remove(); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close('backdrop'); });
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

const title = (m, date) => h('div', { class: 'dlg-title' },
  h('span', { class: 'dot', style: { background: colorOf(m.color) } }),
  h('span', { class: 'dlg-name', text: m.name || '（未命名）' }),
  h('span', { class: 'dlg-date', text: `${fmtDate(date)} ${weekdayShort(date)}` }));

/** CheckmarkDialog: pick a value; notes saved with it. Closing with changed notes keeps the value. */
export function checkmarkPopup(m, date) {
  const e = m.computedEntries.get(date);
  const color = colorOf(m.color);
  let saved = false;
  let notes;
  openDialog((close) => {
    notes = h('textarea', { class: 'notes', rows: 3, placeholder: '备注（选填）', 'aria-label': '备注' });
    notes.value = e.notes;
    const pick = (v) => { saved = true; setEntry(m.uuid, date, v, notes.value); close('saved'); };
    const btn = (v, ic, label, on) => {
      const b = h('button', { type: 'button', class: `val-btn${e.value === v || (v === core.YES_MANUAL && e.value === core.YES_AUTO) ? ' current' : ''}`, onclick: () => pick(v) },
        icon(ic, 'icon big'), h('span', { text: label }));
      b.querySelector('svg').style.fill = on ? color : '#9E9E9E';
      return b;
    };
    return [
      title(m, date),
      h('div', { class: 'val-row' },
        btn(core.YES_MANUAL, 'check', '完成了', true),
        btn(core.NO, 'times', '未完成', false),
        app.prefs.skipEnabled ? btn(core.SKIP, 'skip', '跳过', true) : null,
        app.prefs.questionMarks ? btn(core.UNKNOWN, 'question', '无数据', false) : null),
      notes,
      h('div', { class: 'dlg-actions' },
        h('button', { type: 'button', class: 'btn', text: '关闭', onclick: () => close('cancel') })),
    ];
  }, {
    onClose: () => {
      if (!saved && notes.value.trim() !== e.notes) {
        // Keep whatever is stored for this day (YES_AUTO days are stored as UNKNOWN + notes, like the app).
        const orig = m.originalEntries.get(date).value;
        setEntry(m.uuid, date, orig, notes.value);
      }
    },
  });
}

/** NumberDialog for numeric habits. */
export function numberPopup(m, date) {
  const e = m.computedEntries.get(date);
  const old = e.value / 1000;
  let saved = false;
  let input;
  let notes;
  openDialog((close) => {
    input = h('input', { type: 'text', inputmode: 'decimal', class: 'num-input', 'aria-label': '数值', autocomplete: 'off' });
    input.value = e.value >= 0 ? fmtPlain(old) : '';
    notes = h('textarea', { class: 'notes', rows: 3, placeholder: '备注（选填）', 'aria-label': '备注' });
    notes.value = e.notes;
    const save = () => {
      const raw = input.value.trim().replace(',', '.');
      let v;
      if (raw === '') v = core.UNKNOWN;
      else {
        const n = Number(raw);
        if (!Number.isFinite(n) || n < 0 || n > 1e9) { input.classList.add('invalid'); input.focus(); return; }
        v = Math.round(n * 1000);
      }
      saved = true;
      setEntry(m.uuid, date, v, notes.value);
      close('saved');
    };
    input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });
    setTimeout(() => { input.focus(); input.select(); }, 30);
    const step = (d) => {
      const n = Number((input.value || '0').replace(',', '.')) || 0;
      input.value = fmtPlain(Math.max(0, n + d));
    };
    return [
      title(m, date),
      h('div', { class: 'num-row' },
        h('button', { type: 'button', class: 'btn round', 'aria-label': '减少（-1）', text: '−', onclick: () => step(-1) }),
        input,
        h('span', { class: 'num-unit', text: m.unit || '' }),
        h('button', { type: 'button', class: 'btn round', 'aria-label': '增加（+1）', text: '+', onclick: () => step(1) })),
      notes,
      h('div', { class: 'dlg-actions' },
        app.prefs.skipEnabled ? h('button', { type: 'button', class: 'btn', text: '跳过', onclick: () => { input.value = fmtPlain(core.SKIP / 1000); save(); } }) : null,
        h('button', { type: 'button', class: 'btn', text: '清除', onclick: () => { input.value = ''; save(); } }),
        h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'btn', text: '取消', onclick: () => close('cancel') }),
        h('button', { type: 'button', class: 'btn primary', text: '保存', onclick: save })),
    ];
  }, {
    onClose: () => {
      if (!saved && notes.value.trim() !== e.notes) setEntry(m.uuid, date, m.originalEntries.get(date).value, notes.value);
    },
  });
}

/** What a tap / long press on a day does, like CheckmarkButtonView / HistoryCardPresenter. */
export function dayAction(m, date, isLong) {
  if (m.isNumerical) return numberPopup(m, date);
  if (app.prefs.shortToggle !== isLong) {
    const e = m.computedEntries.get(date);
    const next = core.nextToggleValue(e.value, app.prefs.skipEnabled, app.prefs.questionMarks);
    setEntry(m.uuid, date, next, e.notes);
    return next;
  }
  return checkmarkPopup(m, date);
}

export function confirmDialog(text, okText = '确定', danger = false) {
  return new Promise((resolve) => {
    openDialog((close) => [
      h('p', { class: 'dlg-text', text }),
      h('div', { class: 'dlg-actions' },
        h('span', { class: 'grow' }),
        h('button', { type: 'button', class: 'btn', text: '取消', onclick: () => close('no') }),
        h('button', { type: 'button', class: `btn ${danger ? 'danger' : 'primary'}`, text: okText, onclick: () => close('yes') })),
    ], { onClose: (r) => resolve(r === 'yes') });
  });
}

export function promptDialog(text, value = '') {
  return new Promise((resolve) => {
    let input;
    let ok = false;
    openDialog((close) => {
      input = h('input', { type: 'text', class: 'text-input', maxlength: 100 });
      input.value = value;
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { ok = true; close('ok'); } });
      setTimeout(() => input.focus(), 30);
      return [
        h('p', { class: 'dlg-text', text }), input,
        h('div', { class: 'dlg-actions' },
          h('span', { class: 'grow' }),
          h('button', { type: 'button', class: 'btn', text: '取消', onclick: () => close('no') }),
          h('button', { type: 'button', class: 'btn primary', text: '确定', onclick: () => { ok = true; close('ok'); } })),
      ];
    }, { onClose: () => resolve(ok ? input.value : null) });
  });
}

/** HabitTypeDialog. */
export function habitTypeDialog() {
  return new Promise((resolve) => {
    let picked = null;
    openDialog((close) => {
      const opt = (type, name, example) => h('button', {
        type: 'button', class: 'type-opt', onclick: () => { picked = type; close('ok'); },
      }, h('strong', { text: name }), h('span', { text: example }));
      return [
        h('div', { class: 'dlg-title', text: '新建习惯' }),
        opt(0, '完成与否', '例如：你今天早起了吗？你锻炼了吗？你下棋了吗？'),
        opt(1, '可量化的', '例如：今天你跑了几公里？你读了几页书？'),
      ];
    }, { onClose: () => resolve(picked) });
  });
}
