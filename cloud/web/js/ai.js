// AI 记录：说一句话（打字 / 输入法语音 / 浏览器语音识别），AI 判断记到哪个习惯、记多少，确认后写入。
import * as core from './core.js';
import { app, model, setEntry, saveHabit } from './state.js';
import { h, icon, colorOf, fmtNumber } from './util.js';

const KEY = 'loop.ai.chat';
let chat = load();          // [{role: 'user'|'assistant', text, result?, done?}]
let busy = false;

function load() {
  try { return JSON.parse(sessionStorage.getItem(KEY)) || []; } catch { return []; }
}
function save() { sessionStorage.setItem(KEY, JSON.stringify(chat.slice(-40))); }

/** Only the turns since the last confirmed/cancelled record go to the model as context. */
function historyForModel() {
  let start = 0;
  chat.forEach((m, i) => { if (m.closed) start = i + 1; });
  return chat.slice(start).map((m) => ({ role: m.role, content: m.role === 'assistant' ? (m.result?.message || m.text) : m.text }));
}

const KIND_VALUE = { yes: core.YES_MANUAL, no: core.NO, skip: core.SKIP };

function dateLabel(iso) {
  const d = core.fromISO(iso);
  const diff = app.today - d;
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (diff === 2) return '前天';
  const t = core.ymd(d);
  return `${t.month}月${t.day}日`;
}

function valueLabel(it, unit) {
  if (it.kind === 'yes') return '完成';
  if (it.kind === 'no') return '没做';
  if (it.kind === 'skip') return '跳过';
  return `${fmtNumber(it.amount)}${unit ? ` ${unit}` : ''}`;
}

function habitOf(it, result) {
  const m = /^new:(\d+)$/.exec(it.habitKey);
  if (m) {
    const nh = result.newHabits[Number(m[1])];
    return { isNew: true, idx: Number(m[1]), name: nh?.name || '新习惯', unit: nh?.unit || '', color: 8 };
  }
  const hm = model(it.habitKey);
  return hm ? { isNew: false, name: hm.name, unit: hm.unit || '', color: hm.color, m: hm } : null;
}

/** Write the checked items (creating any new habits they need). Returns a short summary. */
function apply(result, checkedItems, checkedNew) {
  const created = new Map();
  const ensureNew = (idx) => {
    if (created.has(idx)) return created.get(idx);
    const nh = result.newHabits[idx];
    const numeric = nh.type === 'numeric';
    const uuid = saveHabit(null, {
      name: nh.name.slice(0, 200), type: numeric ? 1 : 0, unit: numeric ? (nh.unit || '').slice(0, 50) : '',
      freqNum: 1, freqDen: numeric ? 7 : 1, targetValue: 0, color: (app.models.size * 3 + 2) % 20,
    });
    created.set(idx, uuid);
    return uuid;
  };
  for (const idx of checkedNew) ensureNew(idx);
  const lines = [];
  for (const it of checkedItems) {
    const hb = habitOf(it, result);
    if (!hb) continue;
    const uuid = hb.isNew ? ensureNew(hb.idx) : it.habitKey;
    const date = core.fromISO(it.date);
    const value = it.kind === 'amount' ? Math.round(Number(it.amount) * 1000) : KIND_VALUE[it.kind];
    const old = model(uuid)?.originalEntries.get(date);
    let notes = (it.notes || '').trim();
    if (old && old.notes && notes && !old.notes.includes(notes)) notes = `${old.notes}；${notes}`;
    else if (old && old.notes && !notes) notes = old.notes;
    setEntry(uuid, date, value, notes.slice(0, 5000));
    lines.push(`${hb.name} ${dateLabel(it.date)} ${valueLabel(it, hb.unit)}`);
  }
  return lines;
}

function recordCard(msg, rerender) {
  const r = msg.result;
  if (msg.done) {
    return h('div', { class: 'ai-card done' },
      h('div', { class: 'ai-card-title', text: msg.done === 'cancel' ? '没有记录' : '已记录 ✓' }),
      msg.done !== 'cancel' ? h('ul', { class: 'ai-done-list' }, msg.doneLines.map((t) => h('li', { text: t }))) : null);
  }
  const checks = [];
  const rows = r.items.map((it, i) => {
    const hb = habitOf(it, r);
    if (!hb) return null;
    const cb = h('input', { type: 'checkbox', checked: true, 'aria-label': '记这一条' });
    checks.push({ cb, it, i });
    return h('label', { class: 'ai-item' }, cb,
      h('span', { class: 'dot', style: { background: colorOf(hb.color) } }),
      h('span', { class: 'ai-item-main' },
        h('span', { class: 'ai-item-name', text: `${hb.isNew ? '新建「' : ''}${hb.name}${hb.isNew ? '」' : ''}` }),
        h('span', { class: 'ai-item-val', text: `${dateLabel(it.date)} · ${valueLabel(it, hb.unit)}` }),
        it.notes ? h('span', { class: 'ai-item-notes', text: it.notes }) : null));
  });
  const used = new Set(r.items.map((it) => /^new:(\d+)$/.exec(it.habitKey)?.[1]).filter(Boolean).map(Number));
  const newChecks = [];
  const newRows = r.newHabits.map((nh, idx) => {
    if (used.has(idx)) return null;
    const cb = h('input', { type: 'checkbox', 'aria-label': '新建这个习惯' });
    newChecks.push({ cb, idx });
    return h('label', { class: 'ai-item suggest' }, cb,
      h('span', { class: 'ai-item-main' },
        h('span', { class: 'ai-item-name', text: `建议新建习惯「${nh.name}」${nh.type === 'numeric' && nh.unit ? `（${nh.unit}）` : ''}` }),
        nh.reason ? h('span', { class: 'ai-item-notes', text: nh.reason }) : null));
  });
  const ok = h('button', {
    type: 'button', class: 'btn primary', text: '记录',
    onclick: () => {
      const items = checks.filter((c) => c.cb.checked).map((c) => c.it);
      const nws = newChecks.filter((c) => c.cb.checked).map((c) => c.idx);
      msg.doneLines = apply(r, items, nws);
      if (!msg.doneLines.length && nws.length) msg.doneLines = nws.map((i) => `新建习惯「${r.newHabits[i].name}」`);
      msg.done = msg.doneLines.length ? 'ok' : 'cancel';
      msg.closed = true;
      save(); rerender();
    },
  });
  const cancel = h('button', { type: 'button', class: 'btn', text: '不对，不记', onclick: () => { msg.done = 'cancel'; msg.closed = true; save(); rerender(); } });
  return h('div', { class: 'ai-card' }, h('div', { class: 'ai-card-title', text: '准备这样记' }), rows, newRows, h('div', { class: 'dlg-actions' }, ok, cancel));
}

function bubble(msg, rerender) {
  if (msg.role === 'user') return h('div', { class: 'ai-msg user' }, h('div', { class: 'ai-bubble', text: msg.text }));
  const r = msg.result;
  return h('div', { class: 'ai-msg assistant' },
    h('div', { class: `ai-bubble${msg.error ? ' error' : ''}`, text: r ? r.message : msg.text }),
    r && r.action === 'record' && r.items.length ? recordCard(msg, rerender) : null,
    r && r.action !== 'record' && r.newHabits?.length ? recordCard(msg, rerender) : null);
}

export function renderAi(root, setTitle, api) {
  setTitle('AI 记录', null, [
    h('button', { type: 'button', class: 'btn small', text: '清空', onclick: () => { chat = []; save(); rerender(); } }),
  ]);
  const list = h('div', { class: 'ai-list' });
  const input = h('textarea', { class: 'ai-input', rows: 2, placeholder: '说说做了什么，比如：早上跑了 5 公里，晚上陪孩子玩了 1 小时', 'aria-label': '要记录的内容', maxlength: 1000 });
  const send = h('button', { type: 'button', class: 'btn primary ai-send', text: '发送' });
  const status = h('div', { class: 'ai-status' });

  function rerender() {
    list.replaceChildren(...(chat.length ? chat.map((m) => bubble(m, rerender))
      : [h('div', { class: 'ai-empty' },
        h('p', { text: '用一句话告诉我今天做了什么，我来判断记到哪个习惯、记多少。说不清的地方我会问你。' }),
        h('p', { class: 'note', text: '手机上可以点输入法键盘上的话筒直接说。' }))]));
    list.scrollTop = list.scrollHeight;
    window.scrollTo(0, document.body.scrollHeight);
  }

  async function submit() {
    const text = input.value.trim();
    if (!text || busy) return;
    busy = true; send.disabled = true; status.textContent = 'AI 正在看…';
    const history = historyForModel();
    chat.push({ role: 'user', text }); save(); input.value = ''; rerender();
    try {
      const res = await api('POST', '/ai/log', { text, history, today: core.toISO(app.today) });
      chat.push({ role: 'assistant', result: res, text: res.message });
    } catch (e) {
      chat.push({ role: 'assistant', text: e.message || 'AI 暂时不可用', error: true });
    } finally {
      busy = false; send.disabled = false; status.textContent = ''; save(); rerender(); input.focus();
    }
  }
  send.addEventListener('click', submit);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submit(); } });

  // Browser speech recognition where available (Chrome on Android/desktop); otherwise the keyboard mic works.
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let mic = null;
  if (SR) {
    mic = h('button', { type: 'button', class: 'icon-btn ai-mic', 'aria-label': '语音输入', title: '语音输入' }, icon('mic'));
    let rec = null;
    mic.addEventListener('click', () => {
      if (rec) { rec.stop(); return; }
      rec = new SR();
      rec.lang = 'zh-CN'; rec.interimResults = true; rec.continuous = false;
      const before = input.value;
      rec.onresult = (ev) => {
        let t = '';
        for (const r of ev.results) t += r[0].transcript;
        input.value = (before ? `${before} ` : '') + t;
      };
      rec.onend = () => { rec = null; mic.classList.remove('on'); status.textContent = ''; };
      rec.onerror = (ev) => { status.textContent = ev.error === 'not-allowed' ? '没有麦克风权限，可以用输入法的话筒' : '语音识别没听清，再试一次'; };
      mic.classList.add('on'); status.textContent = '在听…说完停一下就好';
      rec.start();
    });
  }

  root.replaceChildren(h('div', { class: 'ai-page' }, list,
    h('div', { class: 'ai-bar' }, status, h('div', { class: 'ai-row' }, mic, input, send))));
  rerender();
  setTimeout(() => input.focus(), 50);
}
