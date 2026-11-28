// Local replica of the user's records + sync with POST /sync (see cloud/SYNC-PROTOCOL.md).
// Pure logic: the HTTP call and the persistent storage are injected, so this runs in Node tests.

const BATCH = 500;

export const rid = (kind, key) => `${kind}#${key}`;

export function newUuid() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

export class Store {
  /**
   * @param {object} o
   * @param {(body: object) => Promise<object>} o.post  calls POST /sync, returns the parsed response
   * @param {{getItem, setItem, removeItem}} [o.storage]  e.g. localStorage
   * @param {string} [o.storageKey]
   * @param {() => number} [o.now]
   */
  constructor({ post, storage = null, storageKey = 'loop.store', now = () => Date.now(), client = 'web' }) {
    this.post = post;
    this.storage = storage;
    this.storageKey = storageKey;
    this.now = now;
    this.client = client;
    this.records = new Map();   // rid -> record {kind, key, updatedAt, deleted, data}
    this.pending = new Map();   // rid -> record changed locally, not yet acknowledged by the server
    this.seq = 0;
    this.listeners = new Set();
    this.syncing = null;
    this.lastSync = null;       // time of the last successful sync
    this.load();
  }

  // ------------------------------------------------------------ persistence
  load() {
    if (!this.storage) return;
    try {
      const raw = this.storage.getItem(this.storageKey);
      if (!raw) return;
      const s = JSON.parse(raw);
      this.seq = s.seq || 0;
      for (const r of s.records || []) this.records.set(rid(r.kind, r.key), r);
      for (const k of s.pending || []) if (this.records.has(k)) this.pending.set(k, this.records.get(k));
      this.lastSync = s.lastSync || null;
    } catch {
      this.records.clear();
      this.pending.clear();
      this.seq = 0;
    }
  }

  save() {
    if (!this.storage) return;
    const s = { seq: this.seq, records: [...this.records.values()], pending: [...this.pending.keys()], lastSync: this.lastSync };
    try {
      this.storage.setItem(this.storageKey, JSON.stringify(s));
    } catch {
      // Quota exceeded: keep working from memory; the server still has everything.
    }
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  emit(info) { for (const fn of this.listeners) fn(info); }

  // ------------------------------------------------------------ local edits
  /** Records a local change. updatedAt = now (bumped past the previous value if the clock went back). */
  put(kind, key, data, deleted = false) {
    const k = rid(kind, key);
    const prev = this.records.get(k);
    let updatedAt = this.now();
    if (prev && updatedAt <= prev.updatedAt) updatedAt = prev.updatedAt + 1;
    const rec = { kind, key, updatedAt, deleted, data: deleted ? null : data };
    this.records.set(k, rec);
    this.pending.set(k, rec);
    this.save();
    this.emit({ local: true });
    return rec;
  }

  get(kind, key) { return this.records.get(rid(kind, key)); }

  /**
   * Applies a record from the server with last-writer-wins.
   * force: the server kept its own version on a tie (rejected list) - take it.
   */
  applyRemote(r, force = false) {
    const k = rid(r.kind, r.key);
    const local = this.records.get(k);
    if (local && !(r.updatedAt > local.updatedAt || (force && r.updatedAt >= local.updatedAt))) return false;
    if (local && r.updatedAt === local.updatedAt && !!r.deleted === !!local.deleted &&
        JSON.stringify(r.data ?? null) === JSON.stringify(local.data ?? null)) {
      const p = this.pending.get(k);
      if (p && p.updatedAt <= r.updatedAt) this.pending.delete(k);
      return false;
    }
    const rec = { kind: r.kind, key: r.key, updatedAt: r.updatedAt, deleted: !!r.deleted, data: r.deleted ? null : r.data ?? null };
    this.records.set(k, rec);
    const p = this.pending.get(k);
    if (p && p.updatedAt <= r.updatedAt) this.pending.delete(k);
    return true;
  }

  // ------------------------------------------------------------ sync
  /** One sync round. Concurrent calls share the running round; a call during a round queues one more. */
  sync() {
    if (this.syncing) {
      this.again = true;
      return this.syncing;
    }
    this.syncing = (async () => {
      try {
        do {
          this.again = false;
          await this.round();
        } while (this.again);
      } finally {
        this.syncing = null;
      }
    })();
    return this.syncing;
  }

  async round() {
    const queue = [...this.pending.values()];
    let more = false;
    let changed = false;
    do {
      const batch = more ? [] : queue.splice(0, BATCH);
      const body = { since: this.seq, changes: batch.map(strip), client: this.client };
      if (more) body.continue = true;
      const resp = await this.post(body);
      for (const r of resp.changes || []) changed = this.applyRemote(r) || changed;
      for (const r of resp.rejected || []) changed = this.applyRemote(r, true) || changed;
      for (const s of batch) {
        const k = rid(s.kind, s.key);
        if (this.pending.get(k) === s) this.pending.delete(k);
      }
      if (typeof resp.seq === 'number' && resp.seq > this.seq) this.seq = resp.seq;
      more = !!resp.more;
      this.save();
    } while (more || queue.length);
    this.lastSync = this.now();
    this.save();
    this.emit({ remote: changed });
  }

  // ------------------------------------------------------------ queries
  habits({ includeDeleted = false } = {}) {
    const out = [];
    for (const r of this.records.values()) {
      if (r.kind === 'habit' && (includeDeleted || !r.deleted)) out.push(r);
    }
    return out;
  }

  /** Map habitUuid -> [{dateISO, value, notes}] of live entries (tombstones = UNKNOWN, skipped). */
  entriesByHabit() {
    const map = new Map();
    for (const r of this.records.values()) {
      if (r.kind !== 'entry' || r.deleted || !r.data) continue;
      const i = r.key.indexOf('/');
      const habit = r.key.slice(0, i);
      if (!map.has(habit)) map.set(habit, []);
      map.get(habit).push({ date: r.key.slice(i + 1), value: r.data.value, notes: r.data.notes || '' });
    }
    return map;
  }
}

const strip = (r) => ({ kind: r.kind, key: r.key, updatedAt: r.updatedAt, deleted: r.deleted, data: r.data });
