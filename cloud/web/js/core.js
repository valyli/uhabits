// Faithful JavaScript port of Loop Habit Tracker's core algorithms
// (uhabits-core/src/commonMain/kotlin/org/isoron/uhabits/core/models/*.kt and
//  ui/screens/habits/show/views/*.kt). Parity with the Kotlin code is checked by
// cloud/tests/web/parity.test.js against fixtures dumped by WebParityDumpTest.kt.
//
// Dates are plain integers: days since 2000-01-01 (Loop's LocalDate.daysSince2000).

export const SKIP = 3;
export const YES_MANUAL = 2;
export const YES_AUTO = 1;
export const NO = 0;
export const UNKNOWN = -1;

export const AT_LEAST = 0;
export const AT_MOST = 1;

// ---------------------------------------------------------------- dates
const DAY_MS = 86400000;
const EPOCH_2000 = Date.UTC(2000, 0, 1);

export function dateOf(year, month, day) {
  return Math.round((Date.UTC(year, month - 1, day) - EPOCH_2000) / DAY_MS);
}

export function ymd(d) {
  const t = new Date(EPOCH_2000 + d * DAY_MS);
  return { year: t.getUTCFullYear(), month: t.getUTCMonth() + 1, day: t.getUTCDate() };
}

export function toISO(d) {
  const { year, month, day } = ymd(d);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export function fromISO(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  return dateOf(+m[1], +m[2], +m[3]);
}

/** Loop's DayOfWeek.daysSinceSunday (0 = Sunday ... 6 = Saturday). 2000-01-01 was a Saturday. */
export function dayOfWeek(d) {
  const mod = ((d % 7) + 7) % 7;
  return (mod + 6) % 7;
}

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

export function monthLength(d) {
  const { year, month } = ymd(d);
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  if (month === 2) return isLeap(year) ? 29 : 28;
  return 31;
}

export function yearLength(d) {
  return isLeap(ymd(d).year) ? 366 : 365;
}

/** firstWeekday: daysSinceSunday of the first day of the week. */
export function startOfWeek(d, firstWeekday) {
  let delta = dayOfWeek(d) - firstWeekday;
  if (delta < 0) delta += 7;
  return d - delta;
}

export function startOfMonth(d) {
  const { year, month } = ymd(d);
  return dateOf(year, month, 1);
}

export function startOfQuarter(d) {
  const { year, month } = ymd(d);
  return dateOf(year, Math.floor((month - 1) / 3) * 3 + 1, 1);
}

export function startOfYear(d) {
  return dateOf(ymd(d).year, 1, 1);
}

export const DAY = 'DAY';
export const WEEK_NUMBER = 'WEEK_NUMBER';
export const MONTH = 'MONTH';
export const QUARTER = 'QUARTER';
export const YEAR = 'YEAR';

/** firstWeekday: Loop's preference integer (1 = Sunday ... 7 = Saturday). */
export function truncateDate(d, field, firstWeekdayInt = 7) {
  switch (field) {
    case WEEK_NUMBER: return startOfWeek(d, firstWeekdayInt - 1);
    case MONTH: return startOfMonth(d);
    case QUARTER: return startOfQuarter(d);
    case YEAR: return startOfYear(d);
    default: return d;
  }
}

/** Today according to the local clock, optionally delayed by some hours (midnight delay). */
export function computeToday(now = new Date(), hourOffset = 0) {
  const t = new Date(now.getTime() - hourOffset * 3600000);
  return dateOf(t.getFullYear(), t.getMonth() + 1, t.getDate());
}

// ---------------------------------------------------------------- Frequency
export function frequency(numerator, denominator) {
  if (numerator === denominator) return { numerator: 1, denominator: 1 };
  return { numerator, denominator };
}

// ---------------------------------------------------------------- Entry
export function entry(date, value, notes = '', completed = false) {
  return { date, value, notes, completed };
}

export function nextToggleValue(value, isSkipEnabled, areQuestionMarksEnabled) {
  switch (value) {
    case YES_AUTO: return YES_MANUAL;
    case YES_MANUAL: return isSkipEnabled ? SKIP : NO;
    case SKIP: return NO;
    case NO: return areQuestionMarksEnabled ? UNKNOWN : YES_MANUAL;
    case UNKNOWN: return YES_MANUAL;
    default: return YES_MANUAL;
  }
}

// ---------------------------------------------------------------- EntryList
export class EntryList {
  constructor() { this.map = new Map(); }

  get(date) { return this.map.get(date) || entry(date, UNKNOWN); }

  /** Newest first, both endpoints included. */
  getByInterval(from, to) {
    const out = [];
    if (from > to) return out;
    for (let cur = to; cur >= from; cur--) out.push(this.get(cur));
    return out;
  }

  add(e) { this.map.set(e.date, e); }

  /** All stored entries, newest first. */
  getKnown() { return [...this.map.values()].sort((a, b) => b.date - a.date); }

  clear() { this.map.clear(); }

  recomputeFrom(originalEntries, freq, isNumerical, today) {
    this.clear();
    const original = originalEntries.getKnown();
    if (isNumerical) {
      for (const e of original) this.add(e);
      if (original.length) {
        const existing = new Set(original.map((e) => e.date));
        const oldest = original[original.length - 1].date;
        for (let cur = today; cur >= oldest; cur--) {
          if (!existing.has(cur)) this.add(entry(cur, UNKNOWN));
        }
      }
    } else {
      const intervals = buildIntervals(freq, original);
      snapIntervalsTogether(intervals);
      const computed = buildEntriesFromInterval(original, intervals);
      for (const e of computed) if (e.value !== UNKNOWN || e.notes !== '') this.add(e);
    }
  }

  /** firstWeekday: daysSinceSunday (Loop's getFirstWeekday()). */
  recomputeCompletion(freq, isNumerical, targetType, targetValue, today, firstWeekday) {
    if (isNumerical) {
      const den = freq.denominator;
      const periodLength = den <= 1 ? 1 : den <= 7 ? 7 : 30;
      const dailyTarget = targetValue / den;
      const baseTarget = den === periodLength ? targetValue : dailyTarget * periodLength;
      const periodStart = (d) => (den <= 1 ? d : den <= 7 ? startOfWeek(d, firstWeekday) : startOfMonth(d));
      const periods = new Map();
      for (const e of this.getKnown()) {
        const k = periodStart(e.date);
        if (!periods.has(k)) periods.set(k, []);
        periods.get(k).push(e);
      }
      const todayStart = periodStart(today);
      if (!periods.has(todayStart)) periods.set(todayStart, []);
      for (const entries of periods.values()) {
        let sum = 0;
        let skipped = 0;
        for (const e of entries) {
          sum += clampedValue(e);
          if (e.value === SKIP) skipped++;
        }
        const target = Math.max(0, baseTarget - dailyTarget * skipped);
        const met = targetType === AT_MOST ? sum / 1000 <= target : sum / 1000 >= target;
        if (entries.length === 0 && met) {
          this.add(entry(today, UNKNOWN, '', true));
        } else {
          for (const e of entries) if (e.completed !== met) this.add({ ...e, completed: met });
        }
      }
    } else {
      for (const e of this.getKnown()) {
        const completed = e.value !== NO && e.value !== UNKNOWN;
        if (e.completed !== completed) this.add({ ...e, completed });
      }
    }
  }

  /** Map monthStart -> [Sat, Sun, Mon, ..., Fri] totals. */
  computeWeekdayFrequency(isNumerical) {
    const map = new Map();
    for (const e of this.getKnown()) {
      const weekday = (dayOfWeek(e.date) + 1) % 7;
      const ms = startOfMonth(e.date);
      let list = map.get(ms);
      if (!list) { list = [0, 0, 0, 0, 0, 0, 0]; map.set(ms, list); }
      if (isNumerical) list[weekday] += e.value;
      else if (e.value === YES_MANUAL) list[weekday] += 1;
    }
    return map;
  }
}

function clampedValue(e) {
  return e.value === SKIP ? 0 : Math.max(0, e.value);
}

export function buildEntriesFromInterval(original, intervals) {
  const result = [];
  if (original.length === 0) return result;
  let from = original[0].date;
  let to = original[0].date;
  for (const e of original) {
    if (e.date < from) from = e.date;
    if (e.date > to) to = e.date;
  }
  for (const it of intervals) {
    if (it.begin < from) from = it.begin;
    if (it.end > to) to = it.end;
  }
  for (let cur = to; cur >= from; cur--) result.push(entry(cur, UNKNOWN));
  for (const it of intervals) {
    for (let cur = it.end; cur >= it.begin; cur--) result[to - cur] = entry(cur, YES_AUTO);
  }
  for (const e of original) {
    const off = to - e.date;
    const value = (result[off].value === UNKNOWN || e.value === SKIP || e.value === YES_MANUAL) ? e.value : YES_AUTO;
    result[off] = entry(e.date, value, e.notes);
  }
  return result;
}

export function snapIntervalsTogether(intervals) {
  for (let i = 1; i < intervals.length; i++) {
    const curr = intervals[i];
    const next = intervals[i - 1];
    const gapNextToCurrent = curr.end - next.begin;
    const gapCenterToEnd = curr.end - curr.center;
    if (gapNextToCurrent >= 0) {
      const shift = Math.min(gapCenterToEnd, gapNextToCurrent + 1);
      intervals[i] = { begin: curr.begin - shift, center: curr.center, end: curr.end - shift };
    }
  }
}

export function buildIntervals(freq, entries) {
  const filtered = entries.filter((e) => e.value === YES_MANUAL);
  const num = freq.numerator;
  const den = freq.denominator;
  const intervals = [];
  for (let i = num - 1; i < filtered.length; i++) {
    const begin = filtered[i].date;
    const center = filtered[i - num + 1].date;
    let size = den;
    if (den === 30 || den === 31) {
      size = ymd(begin).day === monthLength(begin) ? monthLength(begin + 1) : monthLength(begin);
    }
    if (center - begin < size) intervals.push({ begin, center, end: begin + size - 1 });
  }
  return intervals;
}

/** Kotlin's List<Entry>.groupedSum. Returns [{date, value}] newest first. */
export function groupedSum(entries, field, firstWeekdayInt = 7, isNumerical = false) {
  const groups = new Map();
  for (const e of entries) {
    let v;
    if (isNumerical) v = e.value === SKIP ? 0 : Math.max(0, e.value);
    else v = e.value === YES_MANUAL ? 1000 : 0;
    const k = truncateDate(e.date, field, firstWeekdayInt);
    groups.set(k, (groups.get(k) || 0) + v);
  }
  return [...groups].map(([date, value]) => ({ date, value })).sort((a, b) => b.date - a.date);
}

export function countSkippedDays(entries, field, firstWeekdayInt = 7) {
  const groups = new Map();
  for (const e of entries) {
    const k = truncateDate(e.date, field, firstWeekdayInt);
    groups.set(k, (groups.get(k) || 0) + (e.value === SKIP ? 1 : 0));
  }
  return [...groups].map(([date, value]) => ({ date, value })).sort((a, b) => b.date - a.date);
}

// ---------------------------------------------------------------- Score
export function computeScore(freq, previousScore, checkmarkValue) {
  const multiplier = Math.pow(0.5, Math.sqrt(freq) / 13.0);
  let score = previousScore * multiplier;
  score += checkmarkValue * (1 - multiplier);
  return score;
}

export class ScoreList {
  constructor() { this.map = new Map(); }

  get(date) { return this.map.has(date) ? this.map.get(date) : 0; }

  /** Newest first: [{date, value}]. */
  getByInterval(from, to) {
    const out = [];
    if (from > to) return out;
    for (let cur = to; cur >= from; cur--) out.push({ date: cur, value: this.get(cur) });
    return out;
  }

  recompute(freq, isNumerical, targetType, targetValue, computedEntries, from, to) {
    this.map.clear();
    let rollingSum = 0;
    let numerator = freq.numerator;
    let denominator = freq.denominator;
    const f = freq.numerator / freq.denominator;
    const values = computedEntries.getByInterval(from, to).map((e) => e.value);
    const isAtMost = targetType === AT_MOST;
    if (!isNumerical && f < 1.0) { numerator *= 2; denominator *= 2; }
    const window = [];
    let head = 0;
    let previous = isNumerical && isAtMost ? 1.0 : 0.0;
    for (let i = 0; i < values.length; i++) {
      const value = values[values.length - i - 1];
      if (value !== SKIP) {
        window.push(value);
        if (window.length - head > denominator) {
          const oldest = window[head++];
          if (isNumerical) rollingSum -= Math.max(0, oldest);
          else if (oldest === YES_MANUAL) rollingSum -= 1.0;
        }
        if (isNumerical) {
          rollingSum += Math.max(0, value);
          const normalized = rollingSum / 1000;
          let pct;
          if (!isAtMost) {
            pct = targetValue > 0 ? Math.min(1.0, normalized / targetValue) : 1.0;
          } else if (targetValue > 0) {
            pct = Math.min(1, Math.max(0, 1 - (normalized - targetValue) / targetValue));
          } else {
            pct = normalized > 0 ? 0.0 : 1.0;
          }
          previous = computeScore(f, previous, pct);
        } else {
          if (value === YES_MANUAL) rollingSum += 1.0;
          previous = computeScore(f, previous, Math.min(1.0, rollingSum / numerator));
        }
      }
      this.map.set(from + i, previous);
    }
  }
}

// ---------------------------------------------------------------- Streaks
export const streakLength = (s) => s.end - s.start + 1;

export class StreakList {
  constructor() { this.list = []; }

  getBest(limit) {
    const compareNewer = (a, b) => a.end - b.end;
    const compareLonger = (a, b) => (streakLength(a) !== streakLength(b) ? streakLength(a) - streakLength(b) : compareNewer(a, b));
    this.list.sort((s1, s2) => compareLonger(s2, s1));
    return this.list.slice(0, Math.min(this.list.length, limit)).sort((s1, s2) => compareNewer(s2, s1));
  }

  recompute(computedEntries, from, to, today) {
    this.list = [];
    const dates = computedEntries.getByInterval(from, to).filter((e) => e.date <= today && e.completed).map((e) => e.date);
    if (!dates.length) return;
    let begin = dates[0];
    let end = dates[0];
    for (let i = 1; i < dates.length; i++) {
      const cur = dates[i];
      if (cur === begin - 1) {
        begin = cur;
      } else {
        this.list.push({ start: begin, end });
        begin = cur;
        end = cur;
      }
    }
    this.list.push({ start: begin, end });
  }
}

// ---------------------------------------------------------------- Habit
/**
 * Builds a computed habit model from protocol fields.
 *   h = {freqNum, freqDen, type, targetType, targetValue, ...}
 *   original = [{date, value, notes}]
 *   ctx = {today, firstWeekday (daysSinceSunday)}
 */
export function buildHabit(h, original, ctx) {
  const habit = {
    ...h,
    frequency: frequency(h.freqNum || 1, h.freqDen || 1),
    isNumerical: h.type === 1,
    targetType: h.targetType || 0,
    targetValue: h.targetValue || 0,
    originalEntries: new EntryList(),
    computedEntries: new EntryList(),
    scores: new ScoreList(),
    streaks: new StreakList(),
  };
  for (const e of original) habit.originalEntries.add(entry(e.date, e.value, e.notes || ''));
  recompute(habit, ctx);
  return habit;
}

export function recompute(habit, ctx) {
  const { today, firstWeekday } = ctx;
  habit.today = today;
  habit.computedEntries.recomputeFrom(habit.originalEntries, habit.frequency, habit.isNumerical, today);
  habit.computedEntries.recomputeCompletion(habit.frequency, habit.isNumerical, habit.targetType, habit.targetValue, today, firstWeekday);
  const to = today + 30;
  const known = habit.computedEntries.getKnown();
  let from = known.length ? known[known.length - 1].date : today;
  if (from > to) from = to;
  habit.scores.recompute(habit.frequency, habit.isNumerical, habit.targetType, habit.targetValue, habit.computedEntries, from, to);
  habit.streaks.recompute(habit.computedEntries, from, to, today);
}

const oldestKnown = (habit) => {
  const known = habit.computedEntries.getKnown();
  return known.length ? known[known.length - 1].date : habit.today;
};

// ---------------------------------------------------------------- cards
export function overviewCard(habit) {
  const today = habit.today;
  const f = Math.fround;
  const scoreToday = f(habit.scores.get(today));
  const lastMonth = f(habit.scores.get(today - 30));
  const lastYear = f(habit.scores.get(today - 365));
  let total = 0;
  for (const e of habit.originalEntries.getKnown()) if (e.value === YES_MANUAL) total++;
  return { scoreToday, scoreMonthDiff: f(scoreToday - lastMonth), scoreYearDiff: f(scoreToday - lastYear), totalCount: total };
}

export const SCORE_BUCKETS = [1, 7, 31, 92, 365];
export const NUMERICAL_BAR_BUCKETS = [1, 7, 31, 92, 365];
export const BOOL_BAR_BUCKETS = [7, 31, 92, 365];

export function truncateFieldOf(bucketSize) {
  switch (bucketSize) {
    case 1: return DAY;
    case 7: return WEEK_NUMBER;
    case 31: return MONTH;
    case 92: return QUARTER;
    case 365: return YEAR;
    default: return MONTH;
  }
}

/** Returns [{date, value}] newest first, one per bucket (average score). */
export function scoreCard(habit, firstWeekdayInt, spinnerPosition) {
  const field = truncateFieldOf(SCORE_BUCKETS[spinnerPosition]);
  const groups = new Map();
  for (const s of habit.scores.getByInterval(oldestKnown(habit), habit.today)) {
    const k = truncateDate(s.date, field, firstWeekdayInt);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(s.value);
  }
  return [...groups]
    .map(([date, vals]) => ({ date, value: vals.reduce((a, b) => a + b, 0) / vals.length }))
    .sort((a, b) => a.date - b.date)
    .reverse();
}

export function barCard(habit, firstWeekdayInt, spinnerPosition) {
  const bucket = habit.isNumerical ? NUMERICAL_BAR_BUCKETS[spinnerPosition] : BOOL_BAR_BUCKETS[spinnerPosition];
  const entries = habit.computedEntries.getByInterval(oldestKnown(habit), habit.today);
  return groupedSum(entries, truncateFieldOf(bucket), firstWeekdayInt, habit.isNumerical);
}

export function historyCard(habit) {
  const entries = habit.computedEntries.getByInterval(oldestKnown(habit), habit.today);
  const series = entries.map((e) => {
    if (habit.isNumerical) {
      if (e.value === SKIP) return 'HATCHED';
      if (e.completed && e.value > 0) return 'ON';
      if (e.completed) return 'DIMMED';
      if (e.value > 0) return 'GREY';
      return 'OFF';
    }
    switch (e.value) {
      case YES_MANUAL: return 'ON';
      case YES_AUTO: return 'DIMMED';
      case SKIP: return 'HATCHED';
      default: return 'OFF';
    }
  });
  return { series, notes: entries.map((e) => e.notes !== ''), entries };
}

export function streakCard(habit) {
  return habit.streaks.getBest(10);
}

export function frequencyCard(habit) {
  return habit.originalEntries.computeWeekdayFrequency(habit.isNumerical);
}

export function targetCard(habit, firstWeekdayInt) {
  const today = habit.today;
  const entries = habit.computedEntries.getByInterval(oldestKnown(habit), today);
  const first = (list) => (list.length ? list[0].value : 0);
  const sum = (field, fw = 7) => first(groupedSum(entries, field, fw, habit.isNumerical));
  const skip = (field, fw = 7) => first(countSkippedDays(entries, field, fw));

  const valueToday = sum(DAY);
  const skippedToday = skip(DAY);
  const valueWeek = sum(WEEK_NUMBER, firstWeekdayInt);
  const skippedWeek = skip(WEEK_NUMBER, firstWeekdayInt);
  const valueMonth = sum(MONTH);
  const skippedMonth = skip(MONTH);
  const valueQuarter = sum(QUARTER);
  const skippedQuarter = skip(QUARTER);
  const valueYear = sum(YEAR);
  const skippedYear = skip(YEAR);

  const daysInMonth = monthLength(today);
  const daysInWeek = 7;
  const daysInQuarter = 91;
  const daysInYear = yearLength(today);
  const weeksInMonth = Math.trunc(daysInMonth / 7);
  const weeksInQuarter = 13;
  const weeksInYear = 52;
  const monthsInQuarter = 3;
  const monthsInYear = 12;

  const den = habit.frequency.denominator;
  const tv = habit.targetValue;
  const daily = tv / den;

  let tToday = daily;
  let tWeek = den === 7 ? tv : daily * daysInWeek;
  let tMonth = den === 30 ? tv : den === 7 ? tv * weeksInMonth : daily * daysInMonth;
  let tQuarter = den === 30 ? tv * monthsInQuarter : den === 7 ? tv * weeksInQuarter : daily * daysInQuarter;
  let tYear = den === 30 ? tv * monthsInYear : den === 7 ? tv * weeksInYear : daily * daysInYear;

  tToday = Math.max(0, tToday - daily * skippedToday);
  tWeek = Math.max(0, tWeek - daily * skippedWeek);
  tMonth = Math.max(0, tMonth - daily * skippedMonth);
  tQuarter = Math.max(0, tQuarter - daily * skippedQuarter);
  tYear = Math.max(0, tYear - daily * skippedYear);

  const values = [];
  const targets = [];
  const intervals = [];
  if (den <= 1) { values.push(valueToday / 1e3); targets.push(tToday); intervals.push(1); }
  if (den <= 7) { values.push(valueWeek / 1e3); targets.push(tWeek); intervals.push(7); }
  values.push(valueMonth / 1e3, valueQuarter / 1e3, valueYear / 1e3);
  targets.push(tMonth, tQuarter, tYear);
  intervals.push(30, 91, 365);
  return { values, targets, intervals };
}

// ---------------------------------------------------------------- list sorting (MemoryHabitList)
export const ORDERS = ['BY_POSITION', 'BY_NAME_ASC', 'BY_NAME_DESC', 'BY_COLOR_ASC', 'BY_COLOR_DESC',
  'BY_SCORE_DESC', 'BY_SCORE_ASC', 'BY_STATUS_DESC', 'BY_STATUS_ASC'];

function categoryCompare(h1, h2) {
  const c1 = (h1.category || '').trim();
  const c2 = (h2.category || '').trim();
  if (!c1 && !c2) return 0;
  if (!c1) return -1;
  if (!c2) return 1;
  const l1 = c1.toLowerCase();
  const l2 = c2.toLowerCase();
  return l1 < l2 ? -1 : l1 > l2 ? 1 : 0;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function orderComparator(order) {
  const isCompletedToday = (h) => h.computedEntries.get(h.today).completed;
  const statusDesc = (h1, h2) => {
    if (isCompletedToday(h1) !== isCompletedToday(h2)) return isCompletedToday(h1) ? -1 : 1;
    if (h1.isNumerical !== h2.isNumerical) return h1.isNumerical ? -1 : 1;
    return cmp(h2.computedEntries.get(h2.today).value, h1.computedEntries.get(h1.today).value);
  };
  const scoreDesc = (h1, h2) => cmp(h1.scores.get(h1.today), h2.scores.get(h2.today));
  switch (order) {
    case 'BY_NAME_ASC': return (a, b) => cmp(a.name, b.name);
    case 'BY_NAME_DESC': return (a, b) => cmp(b.name, a.name);
    case 'BY_COLOR_ASC': return (a, b) => cmp(a.color, b.color);
    case 'BY_COLOR_DESC': return (a, b) => cmp(b.color, a.color);
    // Loop's naming is inverted here (DESC sorts ascending); kept as-is for parity.
    case 'BY_SCORE_DESC': return scoreDesc;
    case 'BY_SCORE_ASC': return (a, b) => scoreDesc(b, a);
    case 'BY_STATUS_DESC': return statusDesc;
    case 'BY_STATUS_ASC': return (a, b) => statusDesc(b, a);
    default: return (a, b) => cmp(a.position, b.position);
  }
}

export function sortHabits(habits, primary = 'BY_POSITION', secondary = 'BY_NAME_ASC') {
  const p = orderComparator(primary);
  const s = secondary ? orderComparator(secondary) : null;
  return [...habits].sort((a, b) => {
    const c = categoryCompare(a, b);
    if (c) return c;
    const r = p(a, b);
    if (r || !s) return r;
    return s(a, b);
  });
}

// ---------------------------------------------------------------- formatting helpers
/** Kotlin's Double.toShortString() from NumberButtonView. */
export function toShortString(v) {
  const fmt = (x, digits) => {
    const s = x.toFixed(digits);
    return digits ? s.replace(/\.?0+$/, '') : s;
  };
  if (v >= 1e9) return `${(v / 1e9).toFixed(1)}G`;
  if (v >= 1e8) return `${(v / 1e6).toFixed(0)}M`;
  if (v >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (v >= 1e5) return `${(v / 1e3).toFixed(0)}k`;
  if (v >= 1e3) return `${(v / 1e3).toFixed(1)}k`;
  if (v >= 1e2) return fmt(v, 0);
  if (v >= 1e1) return fmt(v, 1);
  return fmt(v, 2);
}
