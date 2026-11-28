// Parity: the JS port in cloud/web/js/core.js must reproduce Loop's Kotlin results.
// Fixtures are produced by uhabits-core/src/jvmTest/.../WebParityDumpTest.kt:
//   ./gradlew :uhabits-core:jvmTest --tests '*WebParityDumpTest*'
//   cp uhabits-core/build/web-parity/fixtures.json cloud/tests/web/fixtures/loop-parity.json
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as core from '../../web/js/core.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/loop-parity.json', import.meta.url), 'utf8'));
const EPS = 1e-9;
const close = (a, b, msg, eps = EPS) => assert.ok(Math.abs(a - b) <= eps, `${msg}: js=${a} kotlin=${b}`);

for (const sc of fx.scenarios) {
  const today = core.fromISO(sc.today);
  const fwInt = sc.firstWeekday;
  const ctx = { today, firstWeekday: fwInt - 1 };
  for (const h of sc.habits) {
    test(`${sc.today} fw=${fwInt} ${h.name}`, () => {
      const original = h.original.map(([d, value, notes]) => ({ date: core.fromISO(d), value, notes }));
      const habit = core.buildHabit(h, original, ctx);

      const computed = habit.computedEntries.getKnown().map((e) => [core.toISO(e.date), e.value, e.notes, e.completed]);
      assert.deepEqual(computed, h.computed, 'computed entries');

      const known = habit.computedEntries.getKnown();
      const oldest = known.length ? known[known.length - 1].date : today;
      const scores = habit.scores.getByInterval(oldest, today + 30).map((s) => s.value);
      assert.equal(scores.length, h.scores.length, 'score count');
      scores.forEach((v, i) => close(v, h.scores[i], `score[${i}]`));

      const streaks = core.streakCard(habit).map((s) => [core.toISO(s.start), core.toISO(s.end)]);
      assert.deepEqual(streaks, h.streaks, 'best streaks');

      const ov = core.overviewCard(habit);
      close(ov.scoreToday, h.overview.scoreToday, 'overview.scoreToday', 1e-6);
      close(ov.scoreMonthDiff, h.overview.scoreMonthDiff, 'overview.scoreMonthDiff', 1e-6);
      close(ov.scoreYearDiff, h.overview.scoreYearDiff, 'overview.scoreYearDiff', 1e-6);
      assert.equal(ov.totalCount, h.overview.totalCount, 'overview.totalCount');

      const tc = core.targetCard(habit, fwInt);
      assert.deepEqual(tc.intervals, h.target.intervals, 'target intervals');
      tc.values.forEach((v, i) => close(v, h.target.values[i], `target.values[${i}]`));
      tc.targets.forEach((v, i) => close(v, h.target.targets[i], `target.targets[${i}]`));

      h.scoreCard.forEach((expected, pos) => {
        const got = core.scoreCard(habit, fwInt, pos);
        assert.deepEqual(got.map((s) => core.toISO(s.date)), expected.map((s) => s[0]), `scoreCard[${pos}] dates`);
        got.forEach((s, i) => close(s.value, expected[i][1], `scoreCard[${pos}][${i}]`));
      });

      h.barCard.forEach((expected, pos) => {
        const got = core.barCard(habit, fwInt, pos).map((e) => [core.toISO(e.date), e.value]);
        assert.deepEqual(got, expected, `barCard[${pos}]`);
      });

      const hc = core.historyCard(habit);
      assert.deepEqual(hc.series, h.history.series, 'history series');
      assert.deepEqual(hc.notes, h.history.notes, 'history notes');

      const freq = Object.fromEntries([...core.frequencyCard(habit)].sort((a, b) => a[0] - b[0]).map(([k, v]) => [core.toISO(k), v]));
      assert.deepEqual(freq, h.frequency, 'frequency card');
    });
  }
}

test('nextToggleValue matches Entry.nextToggleValue', () => {
  const { YES_AUTO, YES_MANUAL, SKIP, NO, UNKNOWN, nextToggleValue: n } = core;
  assert.equal(n(YES_AUTO, false, false), YES_MANUAL);
  assert.equal(n(YES_MANUAL, false, false), NO);
  assert.equal(n(YES_MANUAL, true, false), SKIP);
  assert.equal(n(SKIP, true, false), NO);
  assert.equal(n(NO, false, false), YES_MANUAL);
  assert.equal(n(NO, false, true), UNKNOWN);
  assert.equal(n(UNKNOWN, false, true), YES_MANUAL);
});

test('dates match Loop LocalDate', () => {
  assert.equal(core.dateOf(2000, 1, 1), 0);
  assert.equal(core.dayOfWeek(0), 6); // Saturday
  assert.equal(core.toISO(core.dateOf(2024, 2, 29)), '2024-02-29');
  assert.equal(core.toISO(core.dateOf(1999, 12, 31)), '1999-12-31');
  assert.equal(core.dateOf(1999, 12, 31), -1);
  assert.equal(core.toISO(core.startOfWeek(core.dateOf(2026, 11, 28), 1)), '2026-11-23');
  assert.equal(core.toShortString(1234), '1.2k');
  assert.equal(core.toShortString(12.25), '12.3');
  assert.equal(core.toShortString(5), '5');
});
