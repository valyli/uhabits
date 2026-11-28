// DOM + formatting helpers (no innerHTML anywhere: all user data goes through textContent).
import { ymd, dayOfWeek, toShortString } from './core.js';

/** Loop's light palette (uhabits-android res/values/colors.xml lightPalette = PaletteColor.toCsvColor()). */
export const PALETTE = [
  '#D32F2F', '#E64A19', '#F57C00', '#FF8F00', '#F9A825', '#AFB42B', '#7CB342', '#388E3C', '#00897B', '#00ACC1',
  '#039BE5', '#1976D2', '#303F9F', '#5E35B1', '#8E24AA', '#D81B60', '#5D4037', '#424242', '#757575', '#9E9E9E',
];
export const colorOf = (i) => PALETTE[i] ?? PALETTE[8];

/** Loop theme greys (LightTheme): contrast20/40/60/80, card background. */
export const GREY = { c20: '#E0E0E0', c40: '#D8D8D8', c60: '#9E9E9E', c80: '#616161', card: '#FFFFFF' };

export function mix(hexA, hexB, t) {
  const a = parseInt(hexA.slice(1), 16);
  const b = parseInt(hexB.slice(1), 16);
  const ch = (x, s) => (x >> s) & 255;
  const m = (s) => Math.round(ch(a, s) * (1 - t) + ch(b, s) * t);
  return `#${((1 << 24) | (m(16) << 16) | (m(8) << 8) | m(0)).toString(16).slice(1)}`;
}

export function h(tag, attrs, ...children) {
  const e = document.createElement(tag);
  setAttrs(e, attrs);
  append(e, children);
  return e;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export function s(tag, attrs, ...children) {
  const e = document.createElementNS(SVG_NS, tag);
  setAttrs(e, attrs);
  append(e, children);
  return e;
}

function setAttrs(e, attrs) {
  if (!attrs) return;
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') e.setAttribute('class', v);
    else if (k === 'text') e.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v);
    else if (k in e && !(e instanceof SVGElement) && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
}

function append(e, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    e.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

// ---------------------------------------------------------------- icons (SVG paths, 24x24)
const ICONS = {
  check: 'M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z',
  times: 'M19 6.4 17.6 5 12 10.6 6.4 5 5 6.4 10.6 12 5 17.6 6.4 19 12 13.4 17.6 19 19 17.6 13.4 12z',
  skip: 'M4 18l8.5-6L4 6v12zm9-12v12l8.5-6L13 6z',
  question: 'M11 18h2v-2h-2v2zm1-16C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm0 18c-4.4 0-8-3.6-8-8s3.6-8 8-8 8 3.6 8 8-3.6 8-8 8zm0-14c-2.2 0-4 1.8-4 4h2c0-1.1.9-2 2-2s2 .9 2 2c0 2-3 1.8-3 5h2c0-2.3 3-2.5 3-5 0-2.2-1.8-4-4-4z',
  plus: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
  back: 'M20 11H7.8l5.6-5.6L12 4l-8 8 8 8 1.4-1.4L7.8 13H20v-2z',
  more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
  filter: 'M10 18h4v-2h-4v2zM3 6v2h18V6H3zm3 7h12v-2H6v2z',
  edit: 'M3 17.2V21h3.8l11-11.1-3.7-3.7L3 17.2zM20.7 7c.4-.4.4-1 0-1.4l-2.3-2.3c-.4-.4-1-.4-1.4 0l-1.8 1.8 3.7 3.7L20.7 7z',
  up: 'M7.4 15.4 12 10.8l4.6 4.6L18 14l-6-6-6 6z',
  down: 'M7.4 8.6 12 13.2l4.6-4.6L18 10l-6 6-6-6z',
  sync: 'M12 4V1L8 5l4 4V6c3.3 0 6 2.7 6 6 0 1-.3 2-.7 2.8l1.5 1.5C19.5 15 20 13.6 20 12c0-4.4-3.6-8-8-8zm0 14c-3.3 0-6-2.7-6-6 0-1 .3-2 .7-2.8L5.2 7.7C4.5 9 4 10.4 4 12c0 4.4 3.6 8 8 8v3l4-4-4-4v3z',
  bell: 'M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.1-1.6-5.6-4.5-6.3V4c0-.8-.7-1.5-1.5-1.5s-1.5.7-1.5 1.5v.7C7.6 5.4 6 7.9 6 11v5l-2 2v1h16v-1l-2-2z',
  tag: 'M21.4 11.6l-9-9C12.1 2.2 11.6 2 11 2H4c-1.1 0-2 .9-2 2v7c0 .6.2 1.1.6 1.4l9 9c.4.4.9.6 1.4.6s1.1-.2 1.4-.6l7-7c.4-.4.6-.9.6-1.4s-.2-1.1-.6-1.4zM5.5 7C4.7 7 4 6.3 4 5.5S4.7 4 5.5 4 7 4.7 7 5.5 6.3 7 5.5 7z',
  calendar: 'M19 4h-1V2h-2v2H8V2H6v2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 16H5V10h14v10zM5 8V6h14v2H5z',
  target: 'M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10 10-4.5 10-10S17.5 2 12 2zm0 18c-4.4 0-8-3.6-8-8s3.6-8 8-8 8 3.6 8 8-3.6 8-8 8zm0-14c-3.3 0-6 2.7-6 6s2.7 6 6 6 6-2.7 6-6-2.7-6-6-6zm0 10c-2.2 0-4-1.8-4-4s1.8-4 4-4 4 1.8 4 4-1.8 4-4 4zm0-6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
  mic: 'M12 14c1.7 0 3-1.3 3-3V5c0-1.7-1.3-3-3-3S9 3.3 9 5v6c0 1.7 1.3 3 3 3zm5.3-3c0 3-2.5 5.1-5.3 5.1S6.7 14 6.7 11H5c0 3.4 2.7 6.2 6 6.7V21h2v-3.3c3.3-.5 6-3.3 6-6.7h-1.7z',
  chart: 'M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z',
  repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
};

export function icon(name, cls = 'icon') {
  return s('svg', { viewBox: '0 0 24 24', class: cls, 'aria-hidden': 'true' }, s('path', { d: ICONS[name] }));
}

// ---------------------------------------------------------------- Chinese date formatting
export const WEEKDAY_SHORT = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
export const WEEKDAY_NARROW = ['日', '一', '二', '三', '四', '五', '六'];

export const fmtDate = (d) => { const t = ymd(d); return `${t.year}年${t.month}月${t.day}日`; };
export const fmtDateShort = (d) => { const t = ymd(d); return `${t.month}月${t.day}日`; };
export const fmtMonth = (d) => `${ymd(d).month}月`;
export const weekdayShort = (d) => WEEKDAY_SHORT[dayOfWeek(d)];
export const weekdayNarrow = (d) => WEEKDAY_NARROW[dayOfWeek(d)];

export function fmtTime(hour, minute) {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

/** formatFrequency() from EditHabitActivity.kt, Chinese strings from values-zh-rCN. */
export function fmtFrequency(num, den) {
  if (num === 1 && (den === 30 || den === 31)) return '每月';
  if (den === 30 || den === 31) return `每月 ${num} 次`;
  if (num === 1 && den === 1) return '每天';
  if (num === 1 && den === 7) return '每周';
  if (num === 1 && den > 1) return `每 ${den} 天`;
  if (den === 7) return `每周 ${num} 次`;
  return `每 ${den} 天 ${num} 次`;
}

export function fmtNumericFrequency(den) {
  return den === 1 ? '每天' : den === 7 ? '每周' : den === 30 ? '每月' : `每 ${den} 天`;
}

/** WeekdayList bit i: 0 = Saturday, 1 = Sunday, 2 = Monday ... 6 = Friday. */
export const WEEKDAY_BITS = ['周六', '周日', '周一', '周二', '周三', '周四', '周五'];

/** WeekdayList.toFormattedString(). */
export function fmtWeekdays(packed) {
  const arr = [0, 1, 2, 3, 4, 5, 6].map((i) => !!(packed & (1 << i)));
  const on = arr.map((v, i) => (v ? i : -1)).filter((i) => i >= 0);
  if (on.length === 7) return '每天';
  if (on.length === 1) return WEEKDAY_BITS[on[0]].replace('周', '星期');
  if (on.length === 2 && arr[0] && arr[1]) return '周末';
  if (on.length === 5 && !arr[0] && !arr[1]) return '工作日';
  return on.map((i) => WEEKDAY_BITS[i]).join('、');
}

export function fmtNumber(v) {
  if (!Number.isFinite(v)) return '';
  return toShortString(v);
}

/** Plain decimal for inputs (up to 3 decimals, like DecimalFormat("#.###")). */
export function fmtPlain(v) {
  return String(Math.round(v * 1000) / 1000);
}

export function fmtPercent(v) {
  return `${Math.round(v * 100)}%`;
}

export function fmtSignedPercent(v) {
  const p = Math.round(v * 100);
  return `${p > 0 ? '+' : ''}${p}%`;
}

export function relTime(ms) {
  if (!ms) return '从未';
  const d = Date.now() - ms;
  if (d < 60000) return '刚刚';
  if (d < 3600000) return `${Math.floor(d / 60000)} 分钟前`;
  if (d < 86400000) return `${Math.floor(d / 3600000)} 小时前`;
  const t = new Date(ms);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
}

/** Long-press + click on one element. Long press = 500 ms or right click. */
export function pressable(el, { onTap, onLong }) {
  let timer = null;
  let longFired = false;
  let startX = 0;
  let startY = 0;
  const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    longFired = false;
    startX = e.clientX; startY = e.clientY;
    cancel();
    timer = setTimeout(() => { timer = null; longFired = true; onLong(e); }, 500);
  });
  el.addEventListener('pointermove', (e) => {
    if (timer && (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8)) cancel();
  });
  el.addEventListener('pointerup', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (longFired) return;
    cancel();
    longFired = true;
    onLong(e);
  });
  el.addEventListener('click', (e) => {
    if (longFired) { longFired = false; e.preventDefault(); return; }
    onTap(e);
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (e.shiftKey) onLong(e); else onTap(e); }
  });
}
