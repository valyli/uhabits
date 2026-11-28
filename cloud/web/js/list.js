// Main screen (ListHabitsScreen): habit cards with the last N days, score ring, categories.
import * as core from './core.js';
import { app, allSorted, categories, setPref, moveHabit, renameCategory } from './state.js';
import { h, s, icon, colorOf, GREY, fmtNumber, weekdayNarrow, fmtPercent } from './util.js';
import { dayAction, habitTypeDialog, promptDialog } from './dialogs.js';

let reorderMode = false;

export function columnCount(width) {
  const cell = width < 600 ? 36 : 44;
  const nameMin = width < 600 ? 140 : 240; // 6 days at 390px, 7 at 412px
  return Math.max(3, Math.min(21, Math.floor((width - nameMin - 16) / cell)));
}

/** Ring.kt: score ring in the habit color over a low-contrast track. */
export function ring(score, color, size = 26, stroke = 3.5, label = false) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const g = s('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'ring', role: 'img', 'aria-label': `习惯强度 ${fmtPercent(score)}` },
    s('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: GREY.c20, 'stroke-width': stroke }),
    s('circle', {
      cx: size / 2, cy: size / 2, r, fill: 'none', stroke: color, 'stroke-width': stroke,
      'stroke-dasharray': `${c * Math.max(0, Math.min(1, score))} ${c}`, transform: `rotate(-90 ${size / 2} ${size / 2})`,
    }));
  if (label) {
    g.append(s('text', { x: size / 2, y: size / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'ring-label' }, fmtPercent(score)));
  }
  return g;
}

/** CheckmarkButtonView drawing. */
function checkCell(m, date) {
  const e = m.computedEntries.get(date);
  const color = colorOf(m.color);
  const qm = app.prefs.questionMarks;
  let ic;
  let fill;
  let label;
  switch (e.value) {
    case core.YES_MANUAL: ic = 'check'; fill = color; label = '完成了'; break;
    case core.YES_AUTO: ic = 'check'; fill = color; label = '完成了（自动）'; break;
    case core.SKIP: ic = 'skip'; fill = color; label = '跳过'; break;
    case core.NO: ic = 'times'; fill = qm ? GREY.c60 : GREY.c40; label = '未完成'; break;
    default: ic = qm ? 'question' : 'times'; fill = GREY.c40; label = '无数据';
  }
  const svg = icon(ic, `cell-icon${e.value === core.YES_AUTO ? ' auto' : ''}`);
  svg.style.fill = e.value === core.YES_AUTO ? 'none' : fill;
  if (e.value === core.YES_AUTO) svg.style.stroke = fill;
  const cell = h('button', { type: 'button', class: 'cell', 'aria-label': `${m.name} ${core.toISO(date)} ${label}`, 'data-date': core.toISO(date), 'data-value': e.value }, svg);
  if (e.notes) cell.append(notesMark(color));
  return cell;
}

/** NumberButtonView drawing. */
function numberCell(m, date) {
  const e = m.computedEntries.get(date);
  const color = colorOf(m.color);
  const v = e.value / 1000;
  const fg = e.completed ? color : v < 0 ? GREY.c40 : GREY.c60;
  const cell = h('button', { type: 'button', class: 'cell num', 'data-date': core.toISO(date), 'data-value': e.value });
  cell.style.color = fg;
  let text;
  if (e.value === core.SKIP) {
    const svg = icon('skip', 'cell-icon');
    svg.style.fill = fg;
    cell.append(svg);
    text = '跳过';
  } else {
    text = v >= 0 ? fmtNumber(v) : app.prefs.questionMarks ? '?' : '0';
    cell.append(h('span', { class: 'num-val', text }));
    if (m.unit) cell.append(h('span', { class: 'num-unit-s', text: m.unit }));
  }
  cell.setAttribute('aria-label', `${m.name} ${core.toISO(date)} ${text}${m.unit ? ` ${m.unit}` : ''}`);
  if (e.notes) cell.append(notesMark(color));
  return cell;
}

function notesMark(color) {
  return s('svg', { class: 'notes-mark', viewBox: '0 0 8 8', 'aria-hidden': 'true' }, s('path', { d: 'M0 0H8V8Z', fill: color }));
}

function wireCell(cell, m, date) {
  let downAt = 0;
  let timer = null;
  let longDone = false;
  const long = () => { longDone = true; dayAction(m, date, true); };
  cell.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    longDone = false;
    downAt = Date.now();
    timer = setTimeout(() => { timer = null; long(); }, 500);
  });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  cell.addEventListener('pointerup', cancel);
  cell.addEventListener('pointerleave', cancel);
  cell.addEventListener('pointercancel', cancel);
  cell.addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); if (!longDone) long(); });
  cell.addEventListener('click', (e) => {
    e.stopPropagation();
    if (longDone) { longDone = false; return; }
    if (Date.now() - downAt > 600 && downAt) return;
    dayAction(m, date, false);
  });
}

function dates(n) {
  const out = [];
  for (let i = 0; i < n; i++) out.push(app.today - i);
  return app.prefs.reverse ? out.reverse() : out;
}

function header(days) {
  return h('div', { class: 'list-head' },
    h('div', { class: 'name-col' }),
    h('div', { class: 'cells' }, days.map((d) => h('div', { class: `day${d === app.today ? ' today' : ''}` },
      h('span', { class: 'wd', text: weekdayNarrow(d) }), h('span', { class: 'dn', text: String(core.ymd(d).day) })))));
}

function row(m, days, siblings) {
  const color = colorOf(m.color);
  const score = m.scores.get(app.today);
  const nameBox = h('a', { class: 'name-col', href: `#/habit/${m.uuid}` },
    ring(score, color),
    h('span', { class: 'hname', text: m.name || '（未命名）', style: { color } }));
  const r = h('div', { class: `habit-row${m.archived ? ' archived' : ''}`, 'data-uuid': m.uuid }, nameBox);
  if (reorderMode) {
    const i = siblings.indexOf(m);
    const up = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '上移', onclick: () => moveHabit(m.uuid, siblings[i - 1].uuid, true) }, icon('up'));
    const down = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '下移', onclick: () => moveHabit(m.uuid, siblings[i + 1].uuid, false) }, icon('down'));
    up.disabled = i <= 0;
    down.disabled = i >= siblings.length - 1;
    r.append(h('div', { class: 'reorder-tools' }, up, down,
      h('a', { class: 'icon-btn', href: `#/edit/${m.uuid}`, 'aria-label': '编辑' }, icon('edit'))));
  } else {
    const cells = h('div', { class: 'cells' });
    for (const d of days) {
      const c = m.isNumerical ? numberCell(m, d) : checkCell(m, d);
      wireCell(c, m, d);
      cells.append(c);
    }
    r.append(cells);
  }
  return r;
}

function visibleHabits() {
  const p = app.prefs;
  return allSorted().filter((m) => {
    if (!p.showArchived && m.archived) return false;
    if (!p.showCompleted && m.computedEntries.get(app.today).completed) return false;
    if (p.category !== null && p.category !== undefined && (m.category || '').trim() !== p.category) return false;
    return true;
  });
}

function chips(rerender) {
  const cats = categories();
  const hasUncat = [...app.models.values()].some((m) => !(m.category || '').trim());
  if (!cats.length) return null;
  const cur = app.prefs.category;
  const chip = (label, value) => h('button', {
    type: 'button', class: `chip${cur === value ? ' on' : ''}`, text: label, 'aria-pressed': String(cur === value),
    onclick: () => { setPref('category', value); rerender(); },
  });
  return h('div', { class: 'chips', role: 'toolbar', 'aria-label': '分类' },
    chip('全部', null), cats.map((c) => chip(c, c)), hasUncat ? chip('未分类', '') : null);
}

export function renderList(root, rerender) {
  const width = root.clientWidth || window.innerWidth;
  const days = dates(columnCount(width));
  const habits = visibleHabits();
  const total = app.models.size;
  root.replaceChildren();
  const c = chips(rerender);
  if (c) root.append(c);
  if (reorderMode) {
    root.append(h('div', { class: 'banner' },
      h('span', { text: app.prefs.primaryOrder === 'BY_POSITION' ? '调整顺序：用 ↑ ↓ 在分类内移动。' : '调整顺序需要先把排序改成「手动」。' }),
      h('button', { type: 'button', class: 'btn small', text: '完成', onclick: () => { reorderMode = false; rerender(); } })));
  }
  if (!total) {
    root.append(h('div', { class: 'empty' },
      h('p', { text: '你还没有任何习惯' }),
      h('button', { type: 'button', class: 'btn primary', text: '添加新习惯', onclick: addHabit })));
    return;
  }
  if (!habits.length) {
    root.append(h('div', { class: 'empty' }, h('p', { text: app.prefs.showCompleted ? '没有符合筛选条件的习惯' : '你已经完成了今天所有的习惯！' })));
    return;
  }
  const list = h('div', { class: 'list' });
  if (!reorderMode) list.append(header(days));
  let lastCat = null;
  const groups = new Map();
  for (const m of habits) {
    const cat = (m.category || '').trim();
    if (!groups.has(cat)) groups.set(cat, []);
    groups.get(cat).push(m);
  }
  const showHeaders = groups.size > 1 || (groups.size === 1 && !groups.has(''));
  for (const m of habits) {
    const cat = (m.category || '').trim();
    if (cat !== lastCat) {
      lastCat = cat;
      if (showHeaders) {
        const head = h('div', { class: 'cat-head' }, icon('tag', 'icon small'), h('span', { text: cat || '未分类' }));
        if (reorderMode && cat) {
          head.append(h('button', { type: 'button', class: 'btn small', text: '改名', onclick: async () => {
            const name = await promptDialog(`把分类「${cat}」改名为（留空 = 取消分类）`, cat);
            if (name !== null && name.trim() !== cat) renameCategory(m.category, name.trim());
          } }));
        }
        list.append(head);
      }
    }
    list.append(row(m, days, groups.get(cat)));
  }
  root.append(list);
}

export function setReorder(on) { reorderMode = on; }

export async function addHabit() {
  const type = await habitTypeDialog();
  if (type !== null) location.hash = `#/new/${type}`;
}
