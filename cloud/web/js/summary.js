// 本周总览：所有习惯放在一起看一周（Loop App 里没有这一页）。
import * as core from './core.js';
import { app, allSorted, firstWeekdayInt } from './state.js';
import { h, s, colorOf, fmtNumber, fmtSignedPercent, fmtDateShort, weekdayNarrow, GREY } from './util.js';
import { ring } from './list.js';

const TREND_WEEKS = 8;
let weekOffset = 0;   // 0 = 本周，1 = 上周 ...

/** Week [from, to] for an offset; `to` is capped at today for the current week. */
function weekRange(today, offset) {
  const start = core.startOfWeek(today, firstWeekdayInt() - 1) - 7 * offset;
  return { start, end: start + 6, to: Math.min(start + 6, today) };
}

/** Expected amount per week: check-ins for yes/no habits, the target amount for numeric habits. */
function weeklyGoal(m) {
  const { numerator: num, denominator: den } = m.frequency;
  if (m.isNumerical) return den === 7 ? m.targetValue : (m.targetValue / den) * 7;
  return Math.min(7, (num / den) * 7);
}

/** Done amount in [from, to]: YES_MANUAL count, or the sum of numeric values. */
function doneIn(m, from, to) {
  let n = 0;
  for (const e of m.computedEntries.getByInterval(from, to)) {
    if (m.isNumerical) { if (e.value > 0) n += e.value / 1000; } else if (e.value === core.YES_MANUAL) n++;
  }
  return n;
}

function skippedIn(m, from, to) {
  let n = 0;
  for (const e of m.computedEntries.getByInterval(from, to)) if (e.value === core.SKIP) n++;
  return n;
}

/** Weekly goal minus skipped days (Loop's TargetCard does the same for numeric habits). */
function adjustedGoal(m, from, to) {
  const goal = weeklyGoal(m);
  const perDay = m.isNumerical ? m.targetValue / m.frequency.denominator : m.frequency.numerator / m.frequency.denominator;
  return Math.max(0, goal - perDay * skippedIn(m, from, to));
}

function status(m, done, goal, finished) {
  const atMost = m.isNumerical && m.targetType === core.AT_MOST;
  if (atMost) return done <= goal + 1e-9 ? 'ok' : 'over';
  if (done + 1e-9 >= goal) return 'ok';
  return finished ? 'miss' : 'pending';
}

const STATUS_TEXT = { ok: '达标', miss: '没达标', pending: '进行中', over: '超了' };

function fmtAmount(m, v) {
  if (!m.isNumerical) return `${Math.round(v)} 次`;
  return `${fmtNumber(v)}${m.unit ? ` ${m.unit}` : ''}`;
}

function fmtGoal(m, goal) {
  if (!m.isNumerical) return Number.isInteger(goal) ? `${goal} 次` : `约 ${fmtNumber(goal)} 次`;
  return `${m.targetType === core.AT_MOST ? '至多' : ''}${fmtNumber(goal)}${m.unit ? ` ${m.unit}` : ''}`;
}

/** One dot per day of the week (Loop colours: done = habit colour, auto = light, skip = outlined). */
function weekDots(m, range, today) {
  const color = colorOf(m.color);
  const g = s('svg', { viewBox: '0 0 168 34', class: 'week-dots', role: 'img', 'aria-label': '这一周每天的情况' });
  for (let i = 0; i < 7; i++) {
    const d = range.start + i;
    const cx = 12 + i * 24;
    g.append(s('text', { x: cx, y: 9, 'text-anchor': 'middle', class: 'dot-label' }, weekdayNarrow(d)));
    if (d > today) { g.append(s('circle', { cx, cy: 23, r: 3, fill: GREY.c20 })); continue; }
    const e = m.computedEntries.get(d);
    let done = false;
    let partial = false;
    if (m.isNumerical) {
      done = e.value > 0 && (m.targetType === core.AT_MOST || e.value / 1000 >= m.targetValue / m.frequency.denominator - 1e-9);
      partial = e.value > 0 && !done;
    } else {
      done = e.value === core.YES_MANUAL;
      partial = e.value === core.YES_AUTO;
    }
    if (e.value === core.SKIP) {
      g.append(s('circle', { cx, cy: 23, r: 7, fill: 'none', stroke: color, 'stroke-width': 2 }));
    } else if (done) {
      g.append(s('circle', { cx, cy: 23, r: 8, fill: color }));
    } else if (partial) {
      g.append(s('circle', { cx, cy: 23, r: 8, fill: color, 'fill-opacity': 0.35 }));
    } else {
      g.append(s('circle', { cx, cy: 23, r: 8, fill: GREY.c20 }));
    }
    if (d === today) g.append(s('rect', { x: cx - 11, y: 12, width: 22, height: 22, rx: 6, fill: 'none', stroke: GREY.c60, 'stroke-width': 1 }));
  }
  return g;
}

/** Last N weeks as small bars, with the weekly goal as a dashed line. */
function trend(m, today) {
  const color = colorOf(m.color);
  const W = 128;
  const H = 34;
  const vals = [];
  for (let k = TREND_WEEKS - 1; k >= 0; k--) {
    const r = weekRange(today, weekOffset + k);
    vals.push({ v: doneIn(m, r.start, r.to), r });
  }
  const goal = weeklyGoal(m);
  const max = Math.max(goal, ...vals.map((x) => x.v), 1e-9);
  const bw = W / TREND_WEEKS;
  const g = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'trend', role: 'img', 'aria-label': `最近 ${TREND_WEEKS} 周` });
  vals.forEach((x, i) => {
    const bh = x.v > 0 ? Math.max(2, (H - 4) * (x.v / max)) : 0;
    const bar = s('rect', { x: i * bw + 2, y: H - bh, width: bw - 4, height: bh, rx: 2, fill: color, 'fill-opacity': i === TREND_WEEKS - 1 ? 1 : 0.55 });
    bar.append(s('title', {}, `${fmtDateShort(x.r.start)} 那周：${fmtAmount(m, x.v)}`));
    g.append(bar);
    g.append(s('rect', { x: i * bw + 2, y: H - 1, width: bw - 4, height: 1, fill: GREY.c20 }));
  });
  if (goal > 0) {
    const gy = H - (H - 4) * (goal / max);
    g.append(s('line', { x1: 0, x2: W, y1: gy, y2: gy, stroke: GREY.c60, 'stroke-width': 1, 'stroke-dasharray': '3 3' }));
  }
  return g;
}

function habitRow(m, range, today) {
  const finished = range.end <= today;
  const done = doneIn(m, range.start, range.to);
  const goal = adjustedGoal(m, range.start, range.to);
  const st = status(m, done, goal, finished);
  const scoreNow = m.scores.get(range.to);
  const scoreBefore = m.scores.get(range.start - 1);
  const diff = scoreNow - scoreBefore;
  return h('a', { class: 'sum-row', href: `#/habit/${m.uuid}` },
    h('div', { class: 'sum-head' },
      ring(scoreNow, colorOf(m.color), 30, 4),
      h('div', { class: 'sum-name' },
        h('div', { class: 'sum-title', text: m.name || '（未命名）' }),
        h('div', { class: 'sum-sub' },
          h('span', { text: `${fmtAmount(m, done)} / 目标 ${fmtGoal(m, goal)}` }),
          h('span', { class: `sum-badge ${st}`, text: STATUS_TEXT[st] }))),
      h('div', { class: `sum-diff ${diff >= 0.005 ? 'up' : diff <= -0.005 ? 'down' : ''}`, title: '这一周习惯强度的变化' },
        h('span', { class: 'sum-diff-v', text: fmtSignedPercent(diff) }),
        h('span', { class: 'sum-diff-l', text: '强度' }))),
    h('div', { class: 'sum-charts' }, weekDots(m, range, today), trend(m, today)));
}

export function renderSummary(root, setTitle, rerender) {
  setTitle('每周总览', null);
  const today = app.today;
  const range = weekRange(today, weekOffset);
  const habits = allSorted().filter((m) => !m.archived);
  const label = weekOffset === 0 ? '本周' : weekOffset === 1 ? '上周' : `${weekOffset} 周前`;

  const nav = h('div', { class: 'sum-nav' },
    h('button', { type: 'button', class: 'btn small', text: '‹ 前一周', onclick: () => { weekOffset++; rerender(); } }),
    h('div', { class: 'sum-range' },
      h('strong', { text: label }),
      h('span', { text: `${fmtDateShort(range.start)}–${fmtDateShort(range.end)}` })),
    h('button', { type: 'button', class: 'btn small', text: '后一周 ›', disabled: weekOffset === 0, onclick: () => { weekOffset = Math.max(0, weekOffset - 1); rerender(); } }));

  if (!habits.length) {
    root.replaceChildren(h('div', { class: 'summary' }, nav, h('p', { class: 'empty', text: '还没有习惯。先在首页添加一个吧。' })));
    return;
  }

  const finished = range.end <= today;
  let ok = 0;
  let checkins = 0;
  for (const m of habits) {
    const done = doneIn(m, range.start, range.to);
    if (status(m, done, adjustedGoal(m, range.start, range.to), finished) === 'ok') ok++;
    if (!m.isNumerical) checkins += done;
  }
  const tiles = h('div', { class: 'sum-tiles' },
    h('div', { class: 'sum-tile' }, h('b', { text: `${ok} / ${habits.length}` }), h('span', { text: finished ? '个习惯达标' : '个习惯已经达标' })),
    h('div', { class: 'sum-tile' }, h('b', { text: String(checkins) }), h('span', { text: '次打卡（是/否习惯）' })));

  root.replaceChildren(h('div', { class: 'summary' },
    nav, tiles,
    h('section', { class: 'card sum-list' }, habits.map((m) => habitRow(m, range, today))),
    h('p', { class: 'note', text: '圆点是这一周每天的情况，右边小柱是最近 8 周，虚线是每周目标。点一行看这个习惯的详细报告。' })));
}
