// App state shared by the views: the record store, preferences, computed habit models and the
// write actions (each edit = one protocol record with updatedAt = now).
import * as core from './core.js';
import { newUuid } from './store.js';

export const app = {
  store: null,
  prefs: null,
  models: new Map(),      // uuid -> computed habit (core.buildHabit + protocol fields)
  today: 0,
  onSyncNeeded: () => {},
};

// ---------------------------------------------------------------- preferences (device-local, like Loop's)
const PREFS_KEY = 'loop.prefs';

function localeFirstWeekday() {
  try {
    const loc = new Intl.Locale(navigator.language || 'zh-CN');
    const info = loc.getWeekInfo ? loc.getWeekInfo() : loc.weekInfo;
    if (info && info.firstDay) return (info.firstDay % 7) + 1; // Intl: 1=Mon..7=Sun -> Loop: 1=Sun..7=Sat
  } catch { /* ignore */ }
  return 2;
}

export const DEFAULT_PREFS = {
  shortToggle: true,          // Loop: pref_short_toggle (app default off; on the web a tap toggles)
  skipEnabled: false,         // pref_skip_enabled
  questionMarks: false,       // pref_unknown_enabled
  firstWeekday: 0,            // pref_first_weekday, 1=Sun..7=Sat (0 = follow locale)
  reverse: false,             // pref_checkmark_reverse_order
  midnightDelay: false,       // pref_midnight_delay
  primaryOrder: 'BY_POSITION',
  secondaryOrder: 'BY_NAME_ASC',
  showArchived: false,
  showCompleted: true,
  category: null,             // category filter (null = all, '' = uncategorized)
  scoreSpinner: 1,
  barNumSpinner: 0,
  barBoolSpinner: 0,
};

export function loadPrefs() {
  let p = {};
  try { p = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}'); } catch { p = {}; }
  app.prefs = { ...DEFAULT_PREFS, ...p };
}

export function setPref(k, v) {
  app.prefs[k] = v;
  localStorage.setItem(PREFS_KEY, JSON.stringify(app.prefs));
}

/** 1 = Sunday ... 7 = Saturday. */
export const firstWeekdayInt = () => app.prefs.firstWeekday || localeFirstWeekday();

export function computeToday() {
  return core.computeToday(new Date(), app.prefs.midnightDelay ? 3 : 0);
}

// ---------------------------------------------------------------- models
export const HABIT_DEFAULTS = {
  name: '', question: '', description: '', category: '', color: 11, freqNum: 1, freqDen: 1,
  type: 0, targetType: 0, targetValue: 0, unit: '', archived: false, position: 0, reminder: null,
};

export function rebuildModels() {
  app.today = computeToday();
  const ctx = { today: app.today, firstWeekday: firstWeekdayInt() - 1 };
  const byHabit = app.store.entriesByHabit();
  const models = new Map();
  for (const r of app.store.habits()) {
    const data = { ...HABIT_DEFAULTS, ...(r.data || {}) };
    const original = (byHabit.get(r.key) || [])
      .map((e) => ({ date: core.fromISO(e.date), value: e.value, notes: e.notes }))
      .filter((e) => e.date !== null);
    const m = core.buildHabit(data, original, ctx);
    m.uuid = r.key;
    m.data = data;
    models.set(r.key, m);
  }
  app.models = models;
}

export const model = (uuid) => app.models.get(uuid);

export function allSorted() {
  return core.sortHabits([...app.models.values()], app.prefs.primaryOrder, app.prefs.secondaryOrder);
}

export function categories() {
  const set = new Set();
  for (const m of app.models.values()) if ((m.category || '').trim()) set.add(m.category.trim());
  return [...set].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

// ---------------------------------------------------------------- writes
function changed() {
  rebuildModels();
  app.onSyncNeeded();
}

/** CreateRepetitionCommand: writes one original entry. UNKNOWN without notes = tombstone. */
export function setEntry(uuid, date, value, notes = '') {
  const key = `${uuid}/${core.toISO(date)}`;
  notes = (notes || '').trim();
  if (value === core.UNKNOWN && !notes) {
    const prev = app.store.get('entry', key);
    if (!prev || prev.deleted) return;
    app.store.put('entry', key, null, true);
  } else {
    app.store.put('entry', key, { value, notes });
  }
  changed();
}

export function saveHabit(uuid, data) {
  const isNew = !uuid;
  if (isNew) uuid = newUuid();
  const prev = app.store.get('habit', uuid);
  const base = prev && !prev.deleted ? { ...HABIT_DEFAULTS, ...prev.data } : { ...HABIT_DEFAULTS };
  const next = { ...base, ...data };
  if (isNew) {
    let max = -1;
    for (const m of app.models.values()) max = Math.max(max, m.position);
    next.position = max + 1;
  }
  app.store.put('habit', uuid, next);
  changed();
  return uuid;
}

export function deleteHabit(uuid) {
  app.store.put('habit', uuid, null, true);
  changed();
}

export function setArchived(uuid, archived) {
  saveHabit(uuid, { archived });
}

export function renameCategory(oldName, newName) {
  for (const m of app.models.values()) {
    if ((m.category || '') === oldName) {
      const prev = app.store.get('habit', m.uuid);
      app.store.put('habit', m.uuid, { ...HABIT_DEFAULTS, ...prev.data, category: newName.trim() });
    }
  }
  changed();
}

/**
 * MemoryHabitList.moveBefore/moveAfter: moves `uuid` next to `refUuid` in the position-ordered list
 * (category first, like the app) and renumbers all positions 0..n-1. Only changed habits are written.
 */
export function moveHabit(uuid, refUuid, before) {
  const list = core.sortHabits([...app.models.values()], 'BY_POSITION', null);
  const habit = list.find((m) => m.uuid === uuid);
  const ref = list.find((m) => m.uuid === refUuid);
  if (!habit || !ref || habit === ref) return;
  list.splice(list.indexOf(habit), 1);
  const refPos = list.indexOf(ref);
  list.splice(before ? refPos : refPos + 1, 0, habit);
  list.forEach((m, i) => {
    if (m.position !== i) {
      const prev = app.store.get('habit', m.uuid);
      app.store.put('habit', m.uuid, { ...HABIT_DEFAULTS, ...prev.data, position: i });
    }
  });
  changed();
}
