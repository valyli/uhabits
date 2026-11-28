// Sync/merge logic of cloud/web/js/store.js against an in-memory server that mimics
// cloud/lambda/api.py do_sync (LWW, seq cursor, 10 s overlap, paging with more/continue).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store, rid } from '../../web/js/store.js';

class FakeServer {
  constructor(page = 1000) {
    this.items = new Map();
    this.page = page;
    this.lastSeq = 0;
    this.calls = [];
  }

  nextSeq() {
    this.lastSeq = Math.max(this.lastSeq + 1, Date.now() * 1000);
    return this.lastSeq;
  }

  sync(body) {
    this.calls.push(JSON.parse(JSON.stringify(body)));
    if ((body.changes || []).length > 500) throw new Error('too many changes');
    const latest = new Map();
    for (const r of body.changes || []) {
      const k = rid(r.kind, r.key);
      if (!latest.has(k) || r.updatedAt >= latest.get(k).updatedAt) latest.set(k, r);
    }
    const rejected = [];
    for (const [k, r] of latest) {
      const cur = this.items.get(k);
      if (cur && cur.updatedAt >= r.updatedAt) {
        if (cur.updatedAt > r.updatedAt || JSON.stringify(cur.data) !== JSON.stringify(r.data ?? null) || cur.deleted !== r.deleted) {
          rejected.push({ ...cur });
        }
        continue;
      }
      this.items.set(k, { kind: r.kind, key: r.key, updatedAt: r.updatedAt, deleted: r.deleted, data: r.data ?? null, seq: this.nextSeq() });
    }
    const lo = body.continue ? body.since : Math.max(0, body.since - 10_000_000);
    const all = [...this.items.values()].filter((i) => i.seq > lo).sort((a, b) => a.seq - b.seq);
    const out = all.slice(0, this.page).map((i) => ({ ...i }));
    const more = all.length > this.page;
    const seq = Math.max(body.since, ...out.map((o) => o.seq));
    return { seq, changes: out, more, rejected };
  }
}

function memStorage() {
  const m = new Map();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) };
}

const client = (server, opts = {}) => new Store({ post: async (b) => server.sync(b), ...opts });

test('local edits are uploaded and acknowledged', async () => {
  const s = new FakeServer();
  const a = client(s);
  a.put('habit', 'aa'.repeat(16), { name: 'Run' });
  a.put('entry', `${'aa'.repeat(16)}/2026-11-28`, { value: 2, notes: '' });
  assert.equal(a.pending.size, 2);
  await a.sync();
  assert.equal(a.pending.size, 0);
  assert.equal(s.items.size, 2);
  assert.ok(a.seq > 0);
});

test('two clients converge with last-writer-wins and tombstones', async () => {
  const s = new FakeServer();
  let t = 1000;
  const now = () => t;
  const a = client(s, { now });
  const b = client(s, { now });
  const key = `${'bb'.repeat(16)}/2026-11-27`;
  a.put('entry', key, { value: 2, notes: '' });
  await a.sync();
  await b.sync();
  assert.equal(b.get('entry', key).data.value, 2);

  t = 2000; b.put('entry', key, { value: 3, notes: 'skip' });
  t = 3000; a.put('entry', key, null, true); // a clears the entry later
  await b.sync();
  await a.sync();
  await b.sync();
  assert.equal(a.get('entry', key).deleted, true);
  assert.equal(b.get('entry', key).deleted, true);
  assert.equal(b.entriesByHabit().size, 0);
});

test('older local change loses: server version comes back via rejected', async () => {
  const s = new FakeServer();
  let t = 5000;
  const a = client(s, { now: () => t });
  const b = client(s, { now: () => t });
  const k = 'cc'.repeat(16);
  t = 5000; b.put('habit', k, { name: 'new' });
  await b.sync();
  t = 4000; a.put('habit', k, { name: 'old' }); // a's clock is behind
  await a.sync();
  assert.equal(a.get('habit', k).data.name, 'new');
  assert.equal(a.pending.size, 0);
  assert.equal(s.items.get(rid('habit', k)).data.name, 'new');
});

test('tie on updatedAt: server keeps its version and the client adopts it', async () => {
  const s = new FakeServer();
  const a = client(s, { now: () => 7000 });
  const b = client(s, { now: () => 7000 });
  const k = 'dd'.repeat(16);
  b.put('habit', k, { name: 'from b' });
  await b.sync();
  a.put('habit', k, { name: 'from a' });
  await a.sync();
  assert.equal(a.get('habit', k).data.name, 'from b');
});

test('paging with more/continue fetches everything; uploads are batched by 500', async () => {
  const s = new FakeServer(100);
  const a = client(s);
  for (let i = 0; i < 1234; i++) {
    const d = new Date(Date.UTC(2020, 0, 1) + i * 86400000).toISOString().slice(0, 10);
    a.put('entry', `${'ee'.repeat(16)}/${d}`, { value: 2, notes: '' });
  }
  await a.sync();
  assert.equal(s.items.size, 1234);
  assert.ok(s.calls.every((c) => c.changes.length <= 500));
  const b = client(s);
  await b.sync();
  assert.equal(b.records.size, 1234);
  const cont = s.calls.filter((c) => c.continue);
  assert.ok(cont.length >= 12, `continue calls: ${cont.length}`);
  assert.ok(cont.every((c) => c.changes.length === 0));
});

test('network failure keeps local changes for the next round', async () => {
  const s = new FakeServer();
  let fail = true;
  const a = new Store({ post: async (b) => { if (fail) throw new Error('offline'); return s.sync(b); } });
  a.put('habit', 'ff'.repeat(16), { name: 'x' });
  await assert.rejects(a.sync());
  assert.equal(a.pending.size, 1);
  fail = false;
  await a.sync();
  assert.equal(a.pending.size, 0);
  assert.equal(s.items.size, 1);
});

test('edit made while a request is in flight stays pending', async () => {
  const s = new FakeServer();
  let release;
  const gate = new Promise((r) => { release = r; });
  let t = 100;
  const a = new Store({ now: () => t, post: async (b) => { await gate; return s.sync(b); } });
  const k = '11'.repeat(16);
  a.put('habit', k, { name: 'v1' });
  const p = a.sync();
  t = 200; a.put('habit', k, { name: 'v2' });
  release();
  await p;
  assert.equal(a.get('habit', k).data.name, 'v2');
  // the queued second round (or the next one) uploads v2
  await a.sync();
  assert.equal(s.items.get(rid('habit', k)).data.name, 'v2');
  assert.equal(a.pending.size, 0);
});

test('state persists across reloads (seq, records, pending)', async () => {
  const s = new FakeServer();
  const storage = memStorage();
  const a = client(s, { storage });
  a.put('habit', '22'.repeat(16), { name: 'kept' });
  await a.sync();
  a.put('habit', '33'.repeat(16), { name: 'unsynced' });
  const again = client(s, { storage });
  assert.equal(again.seq, a.seq);
  assert.equal(again.records.size, 2);
  assert.deepEqual([...again.pending.keys()], [rid('habit', '33'.repeat(16))]);
});

test('applying server changes does not create local changes', async () => {
  const s = new FakeServer();
  const a = client(s);
  const b = client(s);
  a.put('habit', '44'.repeat(16), { name: 'h' });
  await a.sync();
  await b.sync();
  assert.equal(b.pending.size, 0);
  await b.sync();
  const last = s.calls[s.calls.length - 1];
  assert.equal(last.changes.length, 0);
});
