// EditHabitActivity: create / edit a habit with every protocol field.
import { app, model, saveHabit, categories, HABIT_DEFAULTS } from './state.js';
import { h, PALETTE, colorOf, WEEKDAY_BITS, fmtPlain } from './util.js';

const FREQ_KINDS = [
  ['day', '每天'],
  ['xdays', '每 X 天'],
  ['week', '每周 X 次'],
  ['month', '每月 X 次'],
  ['xy', '每 Y 天 X 次'],
];

/** FrequencyPickerDialog.populateViews */
function freqKind(num, den) {
  if (den === 30 || den === 31) return 'month';
  if (num === 1) return den === 1 ? 'day' : 'xdays';
  return den === 7 ? 'week' : 'xy';
}

export function renderEdit(root, uuid, newType, setTitle) {
  const existing = uuid ? model(uuid) : null;
  if (uuid && !existing) {
    root.replaceChildren(h('div', { class: 'empty' }, h('p', { text: '习惯已删/找不到' })));
    return;
  }
  const d = existing ? { ...existing.data } : { ...HABIT_DEFAULTS, type: newType };
  const isNum = d.type === 1;
  setTitle(existing ? '编辑习惯' : '新建习惯', colorOf(d.color));

  const field = (label, input, hint) => h('label', { class: 'field' }, h('span', { class: 'flabel', text: label }), input, hint ? h('span', { class: 'fhint', text: hint }) : null);
  const text = (name, value, placeholder, max) => {
    const i = h('input', { type: 'text', name, maxlength: max, placeholder, autocomplete: 'off' });
    i.value = value || '';
    return i;
  };

  const name = text('name', d.name, isNum ? '例如：跑步' : '例如：锻炼', 200);
  const question = text('question', d.question, isNum ? '例如：今天你跑了几公里？' : '例如：你今天锻炼了吗？', 500);
  const description = h('textarea', { name: 'description', rows: 3, maxlength: 5000, placeholder: '（选填）' });
  description.value = d.description || '';
  const category = text('category', d.category, '（选填）', 100);
  const dl = h('datalist', { id: 'cat-list' }, categories().map((c) => h('option', { value: c })));
  category.setAttribute('list', 'cat-list');

  // color
  let color = d.color;
  const swatches = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': '颜色' });
  const paintSwatches = () => {
    swatches.replaceChildren(...PALETTE.map((hex, i) => {
      const b = h('button', { type: 'button', class: `swatch${i === color ? ' on' : ''}`, role: 'radio', 'aria-checked': String(i === color), 'aria-label': `颜色 ${i + 1}`, 'data-color': i,
        onclick: () => { color = i; paintSwatches(); setTitle(existing ? '编辑习惯' : '新建习惯', hex); } });
      b.style.background = hex;
      return b;
    }));
  };
  paintSwatches();

  // frequency
  const freqBox = h('div', { class: 'freq' });
  let kind = freqKind(d.freqNum, d.freqDen);
  const nums = {
    xdays: num(d.freqNum === 1 && d.freqDen > 1 && d.freqDen !== 30 && d.freqDen !== 31 ? d.freqDen : 2),
    week: num(d.freqDen === 7 && d.freqNum > 1 ? d.freqNum : 3),
    month: num(d.freqDen === 30 || d.freqDen === 31 ? d.freqNum : 10),
    xyX: num(kind === 'xy' ? d.freqNum : 3),
    xyY: num(kind === 'xy' ? d.freqDen : 10),
  };
  const radios = FREQ_KINDS.map(([k, label]) => {
    const r = h('input', { type: 'radio', name: 'freq', value: k, checked: k === kind, onchange: () => { kind = k; } });
    let body;
    if (k === 'day') body = [h('span', { text: '每天' })];
    else if (k === 'xdays') body = [h('span', { text: '每' }), nums.xdays, h('span', { text: '天' })];
    else if (k === 'week') body = [h('span', { text: '每周' }), nums.week, h('span', { text: '次' })];
    else if (k === 'month') body = [h('span', { text: '每月' }), nums.month, h('span', { text: '次' })];
    else body = [h('span', { text: '每' }), nums.xyY, h('span', { text: '天' }), nums.xyX, h('span', { text: '次' })];
    const lab = h('label', { class: 'radio-line', 'aria-label': label }, r, ...body);
    lab.addEventListener('focusin', (e) => { if (e.target.tagName === 'INPUT' && e.target.type === 'number') { r.checked = true; kind = k; } });
    return lab;
  });
  freqBox.append(...radios);

  const numFreq = h('select', { name: 'numFreq' },
    h('option', { value: '1', text: '每天' }), h('option', { value: '7', text: '每周' }), h('option', { value: '30', text: '每月' }));
  numFreq.value = String([1, 7, 30].includes(d.freqDen) ? d.freqDen : 1);

  const targetType = h('select', { name: 'targetType' }, h('option', { value: '0', text: '至少' }), h('option', { value: '1', text: '至多' }));
  targetType.value = String(d.targetType || 0);
  const targetValue = h('input', { type: 'text', inputmode: 'decimal', name: 'targetValue', placeholder: '例如：15' });
  targetValue.value = existing ? fmtPlain(d.targetValue) : '';
  const unit = text('unit', d.unit, '例如：公里', 50);

  // reminder
  const remOn = h('input', { type: 'checkbox', name: 'reminderOn', checked: !!d.reminder });
  const remTime = h('input', { type: 'time', name: 'reminderTime' });
  remTime.value = d.reminder ? `${String(d.reminder.hour).padStart(2, '0')}:${String(d.reminder.minute).padStart(2, '0')}` : '08:00';
  const remDaysPacked = d.reminder ? d.reminder.days : 127;
  // show Mon..Sun order; bit index: 0=Sat 1=Sun 2=Mon ... 6=Fri
  const order = [2, 3, 4, 5, 6, 0, 1];
  const dayBoxes = order.map((bit) => h('label', { class: 'wd-box' },
    h('input', { type: 'checkbox', 'data-bit': bit, checked: !!(remDaysPacked & (1 << bit)) }), h('span', { text: WEEKDAY_BITS[bit].slice(1) })));
  const remDays = h('div', { class: 'wd-row', 'aria-label': '提醒的日子' }, dayBoxes);
  const syncRem = () => { remTime.disabled = !remOn.checked; remDays.hidden = !remOn.checked; };
  remOn.addEventListener('change', syncRem);
  syncRem();

  const err = h('p', { class: 'form-error', role: 'alert' });

  const form = h('form', { class: 'edit-form', novalidate: true },
    field('习惯标题', name),
    field('问题', question),
    isNum ? h('div', { class: 'field-row' }, field('单位', unit), field('目标类型', targetType)) : null,
    isNum ? h('div', { class: 'field-row' }, field('目标', targetValue), field('频率', numFreq)) : null,
    isNum ? null : h('fieldset', { class: 'field' }, h('legend', { class: 'flabel', text: '频率' }), freqBox),
    h('div', { class: 'field' }, h('span', { class: 'flabel', text: '颜色' }), swatches),
    field('分类', category, '同一分类的习惯在列表里排在一起'),
    dl,
    h('fieldset', { class: 'field' }, h('legend', { class: 'flabel', text: '提醒' }),
      h('label', { class: 'check-line' }, remOn, h('span', { text: '提醒我' }), remTime), remDays,
      h('span', { class: 'fhint', text: '提醒由手机上的 Loop 发出（同步后生效）' })),
    field('备注', description),
    err,
    h('div', { class: 'form-actions' },
      h('a', { class: 'btn', href: existing ? `#/habit/${uuid}` : '#/', text: '取消' }),
      h('button', { type: 'submit', class: 'btn primary', text: '保存' })));

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    err.textContent = '';
    const out = {
      name: name.value.trim(), question: question.value.trim(), description: description.value.trim(),
      category: category.value.trim(), color, type: d.type,
    };
    if (!out.name) { err.textContent = '习惯标题不能为空'; name.focus(); return; }
    if (isNum) {
      const tv = Number(targetValue.value.trim().replace(',', '.'));
      if (targetValue.value.trim() === '' || !Number.isFinite(tv) || tv < 0 || tv > 1e9) { err.textContent = '目标不能为空，且要是数字'; targetValue.focus(); return; }
      out.targetValue = tv;
      out.targetType = Number(targetType.value);
      out.unit = unit.value.trim();
      out.freqNum = 1;
      out.freqDen = Number(numFreq.value);
    } else {
      let n = 1;
      let dd = 1;
      const v = (i) => parseInt(i.value, 10);
      if (kind === 'xdays') dd = v(nums.xdays);
      else if (kind === 'week') { n = v(nums.week); dd = 7; }
      else if (kind === 'month') { n = v(nums.month); dd = 30; }
      else if (kind === 'xy') { n = v(nums.xyX); dd = v(nums.xyY); }
      if (!Number.isFinite(n) || !Number.isFinite(dd) || dd > 1000) { err.textContent = '频率填得不对'; return; }
      if (n >= dd || n < 1) { n = 1; dd = 1; } // FrequencyPickerDialog.onSaveClicked
      out.freqNum = n;
      out.freqDen = dd;
    }
    if (remOn.checked && remTime.value) {
      const [hh, mm] = remTime.value.split(':').map(Number);
      let days = 0;
      for (const b of dayBoxes) { const c = b.querySelector('input'); if (c.checked) days |= 1 << Number(c.dataset.bit); }
      out.reminder = { hour: hh, minute: mm, days: days || 127 };
    } else {
      out.reminder = null;
    }
    const id = saveHabit(uuid, out);
    location.hash = existing ? `#/habit/${id}` : '#/';
  });

  root.replaceChildren(form);
  if (!existing) setTimeout(() => name.focus(), 50);
  return app;
}

function num(v) {
  const i = h('input', { type: 'number', min: 1, max: 1000, step: 1, class: 'num-small', inputmode: 'numeric' });
  i.value = String(v);
  return i;
}
