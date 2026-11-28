// ShowHabitActivity: subtitle, overview, target, score, bar, history, streaks, frequency, notes.
import * as core from './core.js';
import { app, model, setPref, firstWeekdayInt, setArchived, deleteHabit } from './state.js';
import {
  h, s, icon, colorOf, mix, fmtFrequency, fmtNumericFrequency, fmtWeekdays, fmtTime, fmtNumber, fmtPercent,
  fmtSignedPercent, fmtDate, fmtDateShort, weekdayShort, WEEKDAY_SHORT,
} from './util.js';
import { ring } from './list.js';
import { dayAction, confirmDialog } from './dialogs.js';

const CARD_BG = '#FFFFFF';
const LOW = '#E0E0E0';        // Theme.lowContrastTextColor
const MEDIUM = '#9E9E9E';     // Theme.mediumContrastTextColor
const GRID = '#EEEEEE';

const card = (title, ...body) => h('section', { class: 'card' }, title ? h('h2', { class: 'card-title', text: title }) : null, ...body);

function spinner(options, value, onChange, label) {
  const sel = h('select', { class: 'spinner', 'aria-label': label }, options.map((o, i) => h('option', { value: String(i), text: o })));
  sel.value = String(value);
  sel.addEventListener('change', () => onChange(Number(sel.value)));
  return sel;
}

const titleRow = (title, ...tools) => h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: title }), h('div', { class: 'card-tools' }, ...tools));

// ---------------------------------------------------------------- subtitle / notes
function subtitleCard(m) {
  const items = [];
  if (m.isNumerical) {
    items.push(h('span', { class: 'meta' }, icon('target', 'icon small'),
      `${m.targetType === core.AT_MOST ? '至多' : '至少'} ${fmtNumber(m.targetValue)}${m.unit ? ` ${m.unit}` : ''}，${fmtNumericFrequency(m.frequency.denominator)}`));
  } else {
    items.push(h('span', { class: 'meta' }, icon('repeat', 'icon small'), fmtFrequency(m.frequency.numerator, m.frequency.denominator)));
  }
  items.push(h('span', { class: 'meta' }, icon('bell', 'icon small'), m.reminder ? `${fmtTime(m.reminder.hour, m.reminder.minute)} ${fmtWeekdays(m.reminder.days)}` : '关闭'));
  if ((m.category || '').trim()) items.push(h('span', { class: 'meta' }, icon('tag', 'icon small'), m.category));
  if (m.archived) items.push(h('span', { class: 'meta tag', text: '已存档' }));
  return h('section', { class: 'card subtitle' },
    m.question ? h('p', { class: 'question', text: m.question }) : null,
    h('div', { class: 'metas' }, items));
}

// ---------------------------------------------------------------- overview
function overviewCard(m) {
  const o = core.overviewCard(m);
  const color = colorOf(m.color);
  const stat = (value, label) => h('div', { class: 'stat' }, h('span', { class: 'stat-value', text: value }), h('span', { class: 'stat-label', text: label }));
  return card('总览', h('div', { class: 'overview' },
    h('div', { class: 'stat ring-stat' }, ring(o.scoreToday, color, 64, 7, true), h('span', { class: 'stat-label', text: '习惯强度' })),
    stat(fmtSignedPercent(o.scoreMonthDiff), '比上月'),
    stat(fmtSignedPercent(o.scoreYearDiff), '比去年'),
    stat(String(o.totalCount), '总数')));
}

// ---------------------------------------------------------------- target (numeric)
function targetCard(m) {
  const t = core.targetCard(m, firstWeekdayInt());
  const color = colorOf(m.color);
  const LABEL = { 1: '今日', 7: '周', 30: '月', 91: '季度', 365: '年' };
  const rows = t.intervals.map((iv, i) => {
    const v = t.values[i];
    const target = t.targets[i];
    const pct = target > 0 ? Math.min(1, v / target) : 1;
    const fill = h('div', { class: 'tbar-fill' });
    fill.style.width = `${pct * 100}%`;
    fill.style.background = color;
    const remaining = target - v;
    return h('div', { class: 'trow', 'data-interval': iv },
      h('span', { class: 'tlabel', text: LABEL[iv] }),
      h('div', { class: 'tbar', title: `${fmtNumber(v)} / ${fmtNumber(target)}` }, fill),
      h('span', { class: 'tvalue', text: `${fmtNumber(v)} / ${fmtNumber(target)}${m.unit ? ` ${m.unit}` : ''}` }),
      h('span', { class: 'tremain', text: remaining > 0 ? `还差 ${fmtNumber(remaining)}` : '已达成' }));
  });
  return card('目标', h('div', { class: 'target' }, rows));
}

// ---------------------------------------------------------------- shared chart frame
function bucketLabel(date, bucket, prev) {
  const t = core.ymd(date);
  const p = prev === null ? null : core.ymd(prev);
  switch (bucket) {
    case 1: return t.day === 1 || p === null ? [`${t.month}月`, String(t.day)] : ['', String(t.day)];
    case 7: return [p === null || p.month !== t.month ? `${t.month}月` : '', String(t.day)];
    case 31: return [t.month === 1 || p === null ? String(t.year) : '', `${t.month}月`];
    case 92: return [p === null || p.year !== t.year ? String(t.year) : '', `Q${Math.floor((t.month - 1) / 3) + 1}`];
    default: return ['', String(t.year)];
  }
}

function bucketName(date, bucket) {
  const t = core.ymd(date);
  switch (bucket) {
    case 1: return `${fmtDate(date)} ${weekdayShort(date)}`;
    case 7: return `${fmtDateShort(date)} 起的一周`;
    case 31: return `${t.year}年${t.month}月`;
    case 92: return `${t.year}年第${Math.floor((t.month - 1) / 3) + 1}季度`;
    default: return `${t.year}年`;
  }
}

/** Horizontal-scrolling plot with a fixed y-axis on the left and a hover/tap tooltip. */
function chartFrame({ points, colW, height, yTicks, yFmt, drawPlot, tooltip, ariaLabel }) {
  const top = 12;
  const bottom = 34;
  const plotH = height - top - bottom;
  // At least as wide as the card, data right-aligned (newest at the right edge, like Loop).
  const minW = Math.max(200, Math.min(document.documentElement.clientWidth, 900) - 96);
  const width = Math.max(points.length * colW, minW);
  const ox = width - points.length * colW;
  const svg = s('svg', { width, height, class: 'plot', role: 'img', 'aria-label': ariaLabel });
  for (const tk of yTicks) {
    const y = top + plotH * (1 - tk.frac);
    svg.append(s('line', { x1: 0, x2: width, y1: y, y2: y, stroke: GRID, 'stroke-width': 1 }));
  }
  let prev = null;
  points.forEach((p, i) => {
    const [l1, l2] = p.labels || bucketLabel(p.date, p.bucket, prev);
    prev = p.date;
    const x = ox + i * colW + colW / 2;
    if (l2) svg.append(s('text', { x, y: height - bottom + 15, class: 'axis-text', 'text-anchor': 'middle' }, l2));
    if (l1) svg.append(s('text', { x, y: height - bottom + 29, class: 'axis-text strong', 'text-anchor': 'middle' }, l1));
  });
  drawPlot(svg, { top, plotH, colW, ox });
  const cross = s('line', { y1: top, y2: top + plotH, stroke: MEDIUM, 'stroke-width': 1, class: 'crosshair', visibility: 'hidden' });
  svg.append(cross);

  const scroller = h('div', { class: 'chart-scroll' }, svg);
  const axis = h('div', { class: 'y-axis' });
  for (const tk of yTicks) {
    const lab = h('span', { class: 'y-label', text: yFmt(tk.value) });
    lab.style.top = `${top + plotH * (1 - tk.frac) - 7}px`;
    axis.append(lab);
  }
  const tip = h('div', { class: 'tooltip', hidden: true });
  const wrap = h('div', { class: 'chart' }, scroller, axis, tip);
  wrap.style.height = `${height}px`;

  const show = (clientX) => {
    const r = svg.getBoundingClientRect();
    if (!points.length) return;
    const i = Math.max(0, Math.min(points.length - 1, Math.floor((clientX - r.left - ox) / colW)));
    const x = ox + i * colW + colW / 2;
    cross.setAttribute('x1', x); cross.setAttribute('x2', x); cross.setAttribute('visibility', 'visible');
    const [value, label] = tooltip(points[i]);
    tip.replaceChildren(h('strong', { text: value }), h('span', { text: label }));
    tip.hidden = false;
    const wr = wrap.getBoundingClientRect();
    let left = r.left + x - wr.left + 10;
    if (left + 160 > wr.width) left = Math.max(0, r.left + x - wr.left - 170);
    tip.style.left = `${left}px`;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  svg.addEventListener('pointermove', (e) => show(e.clientX));
  svg.addEventListener('pointerdown', (e) => show(e.clientX));
  svg.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  scroller.addEventListener('scroll', hide, { passive: true });
  requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });
  return wrap;
}

// ---------------------------------------------------------------- score
function scoreCard(m, rerender) {
  const pos = app.prefs.scoreSpinner;
  const bucket = core.SCORE_BUCKETS[pos];
  const color = colorOf(m.color);
  const data = core.scoreCard(m, firstWeekdayInt(), pos).slice(0, 400).reverse();
  const points = data.map((d) => ({ date: d.date, value: d.value, bucket }));
  const colW = bucket === 1 ? 22 : 30;
  const ticks = [0, 0.2, 0.4, 0.6, 0.8, 1].map((v) => ({ value: v, frac: v }));
  const chart = chartFrame({
    points, colW, height: 220, yTicks: ticks, yFmt: fmtPercent, ariaLabel: `成绩图，${points.length} 个点`,
    tooltip: (p) => [fmtPercent(p.value), bucketName(p.date, bucket)],
    drawPlot: (svg, { top, plotH, ox }) => {
      const xy = points.map((p, i) => [ox + i * colW + colW / 2, top + plotH * (1 - p.value)]);
      if (xy.length > 1) {
        const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
        svg.append(s('path', { d: `${line}L${xy[xy.length - 1][0]},${top + plotH}L${xy[0][0]},${top + plotH}Z`, fill: color, 'fill-opacity': 0.1 }));
        svg.append(s('path', { d: line, fill: 'none', stroke: color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      }
      for (const [x, y] of xy) svg.append(s('circle', { cx: x, cy: y, r: 4, fill: color, stroke: CARD_BG, 'stroke-width': 2 }));
    },
  });
  return h('section', { class: 'card', 'data-card': 'score' },
    titleRow('成绩', spinner(['天', '周', '月', '季度', '年'], pos, (v) => { setPref('scoreSpinner', v); rerender(); }, '成绩图的时间单位')),
    chart);
}

// ---------------------------------------------------------------- bar
function niceMax(v) {
  if (v <= 0) return 1;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const k of [1, 2, 2.5, 5, 10]) if (k * p >= v) return k * p;
  return 10 * p;
}

function barCard(m, rerender) {
  const isNum = m.isNumerical;
  const pos = isNum ? app.prefs.barNumSpinner : app.prefs.barBoolSpinner;
  const sizes = isNum ? core.NUMERICAL_BAR_BUCKETS : core.BOOL_BAR_BUCKETS;
  const bucket = sizes[Math.min(pos, sizes.length - 1)];
  const color = colorOf(m.color);
  const raw = core.barCard(m, firstWeekdayInt(), Math.min(pos, sizes.length - 1)).slice(0, 300).reverse();
  const points = raw.map((d) => ({ date: d.date, value: d.value / 1000, bucket }));
  const max = niceMax(Math.max(0, ...points.map((p) => p.value)));
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((f) => ({ value: max * f, frac: f }));
  const colW = 30;
  const unit = isNum ? (m.unit ? ` ${m.unit}` : '') : ' 次';
  let maxIdx = -1;
  points.forEach((p, i) => { if (maxIdx < 0 || p.value > points[maxIdx].value) maxIdx = i; });
  const chart = chartFrame({
    points, colW, height: 220, yTicks: ticks, yFmt: (v) => fmtNumber(v), ariaLabel: `历史柱状图，${points.length} 根柱子`,
    tooltip: (p) => [`${fmtNumber(p.value)}${unit}`, bucketName(p.date, bucket)],
    drawPlot: (svg, { top, plotH, ox }) => {
      const bw = Math.min(18, colW - 8);
      points.forEach((p, i) => {
        if (p.value <= 0) return;
        const hgt = Math.max(1, plotH * (p.value / max));
        const x = ox + i * colW + (colW - bw) / 2;
        const y = top + plotH - hgt;
        const rr = Math.min(4, hgt, bw / 2);
        svg.append(s('path', {
          d: `M${x},${top + plotH}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + bw - rr}Q${x + bw},${y} ${x + bw},${y + rr}V${top + plotH}Z`,
          fill: color, class: 'bar',
        }));
        if (i === points.length - 1 || i === maxIdx) {
          svg.append(s('text', { x: x + bw / 2, y: y - 4, 'text-anchor': 'middle', class: 'bar-label' }, fmtNumber(p.value)));
        }
      });
    },
  });
  const opts = isNum ? ['天', '周', '月', '季度', '年'] : ['周', '月', '季度', '年'];
  return h('section', { class: 'card', 'data-card': 'bar' },
    titleRow('历史', spinner(opts, Math.min(pos, sizes.length - 1), (v) => { setPref(isNum ? 'barNumSpinner' : 'barBoolSpinner', v); rerender(); }, '柱状图的时间单位')),
    chart);
}

// ---------------------------------------------------------------- history calendar
function luminosity(hex) {
  const n = parseInt(hex.slice(1), 16);
  return 0.21 * ((n >> 16) & 255) / 255 + 0.72 * ((n >> 8) & 255) / 255 + 0.07 * (n & 255) / 255;
}
function contrast(a, b) {
  const r = (luminosity(a) + 0.05) / (luminosity(b) + 0.05);
  return r >= 1 ? r : 1 / r;
}

function historyCard(m) {
  const color = colorOf(m.color);
  const hc = core.historyCard(m);
  const today = app.today;
  const fw = firstWeekdayInt() - 1;
  const firstWeekdayOffset = (core.dayOfWeek(today) - fw + 7) % 7;
  const weeksOfData = Math.ceil((hc.series.length + 7) / 7);
  const fitColumns = Math.floor((Math.min(document.documentElement.clientWidth, 900) - 100) / 30);
  const nColumns = Math.max(fitColumns, 10, Math.min(weeksOfData + 1, 260));
  const sq = 30;
  const gap = 3;
  const headH = 20;
  const topLeftOffset = (nColumns - 1) * 7 + firstWeekdayOffset;
  const topLeft = today - topLeftOffset;
  const width = nColumns * sq;
  const height = headH + 7 * sq;
  const svg = s('svg', { width, height, class: 'history', role: 'grid', 'aria-label': '日历' });
  let lastMonth = '';
  let lastYear = '';
  let overflow = 0;
  for (let col = 0; col < nColumns; col++) {
    const topDate = topLeft + 7 * col;
    const t = core.ymd(topDate);
    const monthText = `${t.month}月`;
    const yearText = String(t.year);
    let head = '';
    if (monthText !== lastMonth) { head = monthText; lastMonth = monthText; } else if (yearText !== lastYear) { head = yearText; lastYear = yearText; }
    if (head) svg.append(s('text', { x: overflow + col * sq, y: 14, class: 'axis-text' }, head));
    overflow = Math.max(0, overflow + head.length * 9 + 0.1 * sq - sq);
    for (let row = 0; row < 7; row++) {
      const date = topDate + row;
      const offset = today - date;
      if (offset < 0) continue;
      const kind = offset < hc.series.length ? hc.series[offset] : 'OFF';
      const hasNotes = offset < hc.notes.length && hc.notes[offset];
      let fill;
      if (kind === 'ON') fill = color;
      else if (kind === 'OFF') fill = LOW;
      else if (kind === 'GREY') fill = MEDIUM;
      else fill = mix(color, CARD_BG, 0.5);
      const x = col * sq;
      const y = headH + row * sq;
      const w = sq - gap;
      const g = s('g', { class: 'hday', 'data-date': core.toISO(date), 'data-kind': kind, role: 'gridcell', tabindex: '-1', 'aria-label': `${fmtDate(date)} ${kind}` });
      g.append(s('rect', { x, y, width: w, height: w, rx: w * 0.15, fill }));
      if (kind === 'HATCHED') {
        let k = w / 10;
        for (let i = 0; i < 5; i++) {
          g.append(s('line', { x1: x + k, y1: y, x2: x, y2: y + k, stroke: CARD_BG, 'stroke-width': 0.75 }));
          g.append(s('line', { x1: x + w - k, y1: y + w, x2: x + w, y2: y + w - k, stroke: CARD_BG, 'stroke-width': 0.75 }));
          k += w / 5;
        }
      }
      const textColor = contrast(fill, CARD_BG) > contrast(fill, MEDIUM) ? CARD_BG : '#616161';
      g.append(s('text', { x: x + w / 2, y: y + w / 2, 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'hday-num', fill: textColor }, String(core.ymd(date).day)));
      if (hasNotes) g.append(s('circle', { cx: x + w - 4, cy: y + 4, r: 2.5, fill: kind === 'ON' || kind === 'GREY' ? LOW : color }));
      svg.append(g);
    }
  }
  // tap / long press on a day
  let timer = null;
  let longDone = false;
  const dateAt = (e) => {
    const g = e.target.closest && e.target.closest('.hday');
    return g ? core.fromISO(g.dataset.date) : null;
  };
  svg.addEventListener('pointerdown', (e) => {
    const d = dateAt(e);
    longDone = false;
    if (d === null || e.button !== 0) return;
    timer = setTimeout(() => { timer = null; longDone = true; dayAction(m, d, true); }, 500);
  });
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  svg.addEventListener('pointerup', cancel);
  svg.addEventListener('pointerleave', cancel);
  svg.addEventListener('pointercancel', cancel);
  svg.addEventListener('contextmenu', (e) => { e.preventDefault(); cancel(); const d = dateAt(e); if (d !== null && !longDone) dayAction(m, d, true); longDone = false; });
  svg.addEventListener('click', (e) => { if (longDone) { longDone = false; return; } const d = dateAt(e); if (d !== null) dayAction(m, d, false); });

  const scroller = h('div', { class: 'chart-scroll' }, svg);
  const names = h('div', { class: 'wd-names' });
  names.style.paddingTop = `${headH}px`;
  for (let row = 0; row < 7; row++) {
    const n = h('span', { text: WEEKDAY_SHORT[core.dayOfWeek(topLeft + row)] });
    n.style.height = `${sq}px`;
    n.style.lineHeight = `${sq - gap}px`;
    names.append(n);
  }
  requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });
  const hint = m.isNumerical ? '点一个日子输入数值。' : (app.prefs.shortToggle ? '点一下切换，长按可写备注。' : '长按切换，点一下可写备注。');
  return h('section', { class: 'card', 'data-card': 'history' },
    h('h2', { class: 'card-title', text: '日历' }),
    h('div', { class: 'history-wrap' }, scroller, names),
    h('p', { class: 'card-hint', text: hint }));
}

// ---------------------------------------------------------------- streaks
function streakDate(d) {
  const t = core.ymd(d);
  return t.year === core.ymd(app.today).year ? `${t.month}月${t.day}日` : `${t.year}/${t.month}/${t.day}`;
}

function streakCard(m) {
  const streaks = core.streakCard(m);
  const color = colorOf(m.color);
  if (!streaks.length) return card('最佳连续完成次数', h('p', { class: 'card-hint', text: '还没有记录' }));
  const maxLen = Math.max(...streaks.map(core.streakLength));
  const rows = streaks.map((st) => {
    const len = core.streakLength(st);
    const pct = len / maxLen;
    const bar = h('span', { class: 'sbar', text: String(len) });
    bar.style.width = `max(2.4em, ${pct * 46}%)`;
    bar.style.background = pct >= 1 ? color : pct >= 0.8 ? `${color}C0` : pct >= 0.5 ? `${color}60` : '#E0E0E0';
    bar.style.color = pct >= 0.5 ? (pct >= 0.8 ? '#FFFFFF' : '#202020') : '#616161';
    return h('div', { class: 'srow' },
      h('span', { class: 'sdate start', text: streakDate(st.start) }), bar, h('span', { class: 'sdate', text: streakDate(st.end) }));
  });
  return card('最佳连续完成次数', h('div', { class: 'streaks' }, rows));
}

// ---------------------------------------------------------------- frequency
function countWeekdayOccurrencesInMonth(monthStart) {
  const weekday = (core.dayOfWeek(monthStart) + 1) % 7;
  const freq = [0, 0, 0, 0, 0, 0, 0];
  for (let d = weekday; d < weekday + core.monthLength(monthStart); d++) freq[d % 7] += 1;
  return freq;
}

function frequencyCard(m) {
  const map = core.frequencyCard(m);
  const color = colorOf(m.color);
  // FrequencyChart.initColors: grid, mixColors(grid, primary, 0.66), mixColors(grid, primary, 0.33), primary
  const colors = [GRID, mix(GRID, color, 0.34), mix(GRID, color, 0.67), color];
  let maxFreq = 1;
  for (const v of map.values()) for (const x of v) maxFreq = Math.max(maxFreq, x);
  const months = [];
  let cur = core.startOfMonth(app.today);
  let oldest = cur;
  for (const k of map.keys()) if (k < oldest) oldest = k;
  for (let i = 0; i < 120 && cur >= oldest; i++) { months.unshift(cur); cur = core.startOfMonth(cur - 1); }
  const fitMonths = Math.max(6, Math.floor((Math.min(document.documentElement.clientWidth, 900) - 100) / 36));
  while (months.length < fitMonths) months.unshift(core.startOfMonth(months[0] - 1));
  const fw = firstWeekdayInt() - 1;
  const colW = 36;
  const rowH = 28;
  const svg = s('svg', { width: months.length * colW, height: 7 * rowH + 36, class: 'freq', role: 'img', 'aria-label': '频率：每月按星期几统计' });
  months.forEach((ms, ci) => {
    const vals = map.get(ms);
    const occ = countWeekdayOccurrencesInMonth(ms);
    for (let row = 0; row < 7; row++) {
      const dss = (fw + row) % 7;
      const idx = (dss + 1) % 7;
      const cx = ci * colW + colW / 2;
      const cy = row * rowH + rowH / 2;
      svg.append(s('line', { x1: ci * colW, x2: (ci + 1) * colW, y1: row * rowH, y2: row * rowH, stroke: GRID, 'stroke-width': 1 }));
      if (!vals) continue;
      const v = Math.max(0, vals[idx]);
      const scale = v / (m.isNumerical ? maxFreq : occ[idx]);
      const maxR = (rowH - 2 * rowH * 0.2) / 2;
      const ci2 = Math.min(colors.length - 1, Math.round((colors.length - 1) * scale));
      if (v > 0) {
        const c = s('circle', { cx, cy, r: Math.max(1, maxR * Math.min(1, scale)), fill: colors[ci2] });
        c.append(s('title', {}, `${core.ymd(ms).year}年${core.ymd(ms).month}月 ${WEEKDAY_SHORT[dss]}：${m.isNumerical ? fmtNumber(v / 1000) : v}`));
        svg.append(c);
      }
    }
    const t = core.ymd(ms);
    svg.append(s('text', { x: ci * colW + colW / 2, y: 7 * rowH + 15, class: 'axis-text', 'text-anchor': 'middle' }, `${t.month}月`));
    if (t.month === 1 || ci === 0) svg.append(s('text', { x: ci * colW + colW / 2, y: 7 * rowH + 30, class: 'axis-text strong', 'text-anchor': 'middle' }, String(t.year)));
  });
  const scroller = h('div', { class: 'chart-scroll' }, svg);
  const names = h('div', { class: 'wd-names' });
  for (let row = 0; row < 7; row++) {
    const n = h('span', { text: WEEKDAY_SHORT[(fw + row) % 7] });
    n.style.height = `${rowH}px`;
    n.style.lineHeight = `${rowH}px`;
    names.append(n);
  }
  requestAnimationFrame(() => { scroller.scrollLeft = scroller.scrollWidth; });
  return h('section', { class: 'card', 'data-card': 'frequency' }, h('h2', { class: 'card-title', text: '频率' }), h('div', { class: 'history-wrap' }, scroller, names));
}

// ---------------------------------------------------------------- page
export function renderDetail(root, uuid, setTitle, rerender) {
  const m = model(uuid);
  if (!m) {
    setTitle('习惯', null);
    root.replaceChildren(h('div', { class: 'empty' }, h('p', { text: '习惯已删/找不到' }), h('a', { class: 'btn', href: '#/', text: '返回列表' })));
    return;
  }
  setTitle(m.name || '（未命名）', colorOf(m.color), [
    h('a', { class: 'icon-btn', href: `#/edit/${uuid}`, 'aria-label': '编辑', title: '编辑' }, icon('edit')),
  ], [
    [m.archived ? '取消存档' : '存档', () => { setArchived(uuid, !m.archived); }],
    ['删除', async () => {
      if (await confirmDialog(`删除「${m.name}」？它的打卡记录也会一起删掉，手机上同步后也会删除。`, '删除', true)) {
        deleteHabit(uuid);
        location.hash = '#/';
      }
    }],
  ]);
  const cards = [subtitleCard(m)];
  if (m.description) cards.push(card('备注', h('p', { class: 'description', text: m.description })));
  cards.push(m.isNumerical ? targetCard(m) : overviewCard(m));
  cards.push(scoreCard(m, rerender), barCard(m, rerender), historyCard(m), streakCard(m), frequencyCard(m));
  root.replaceChildren(h('div', { class: 'detail' }, cards));
}
