'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ONE_MINUTE_MS, analyse } = require('./engine');

const SESSION = Date.UTC(2025, 0, 15, 3, 45);

function minute(index, high = 100, low = 90) {
  const open = (high + low) / 2;
  return { timestamp: SESSION + index * ONE_MINUTE_MS, open, high, low, close: open, volume: 1 };
}

function opening() { return Array.from({ length: 15 }, (_, index) => minute(index, 100, 90)); }

function appendPair(candles, high, low) {
  const index = candles.length;
  candles.push(minute(index, high, low), minute(index + 1, high - 1, low + 1));
}

function controlledScenario() {
  const candles = opening();
  // Candidate pair followed by five completed 2-minute pairs; each pair is
  // represented by its two source minutes, so no confirmation candle is invented.
  appendPair(candles, 110, 90); // H1 candidate at 09:30
  for (let index = 0; index < 5; index += 1) appendPair(candles, 105, 92); // confirms H1
  appendPair(candles, 120, 92); // H2 candidate
  for (let index = 0; index < 5; index += 1) appendPair(candles, 115, 93); // confirms H2
  appendPair(candles, 115, 80); // L1 candidate
  for (let index = 0; index < 5; index += 1) appendPair(candles, 114, 85); // confirms L1
  appendPair(candles, 114, 70); // L2 candidate
  for (let index = 0; index < 5; index += 1) appendPair(candles, 113, 75); // confirms L2
  return candles;
}

test('controlled shared-engine scenario produces confirmed H1, H2, L1 and L2 with exact prices and timestamps', () => {
  const result = analyse(controlledScenario(), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.highs.map(level => ({ name: level.name, price: level.price, candidateTimestamp: level.candidateTimestamp, confirmationTimestamp: level.confirmationTimestamp, status: level.status })), [
    { name: 'H1', price: 110, candidateTimestamp: SESSION + 15 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 25 * ONE_MINUTE_MS, status: 'confirmed' },
    { name: 'H2', price: 120, candidateTimestamp: SESSION + 27 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 37 * ONE_MINUTE_MS, status: 'confirmed' },
  ]);
  assert.deepEqual(result.lows.map(level => ({ name: level.name, price: level.price, candidateTimestamp: level.candidateTimestamp, confirmationTimestamp: level.confirmationTimestamp, status: level.status })), [
    { name: 'L1', price: 80, candidateTimestamp: SESSION + 39 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 49 * ONE_MINUTE_MS, status: 'confirmed' },
    { name: 'L2', price: 70, candidateTimestamp: SESSION + 51 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 61 * ONE_MINUTE_MS, status: 'confirmed' },
  ]);
  assert.deepEqual(result.confirmedLevels.map(level => level.name), ['H1', 'H2', 'L1', 'L2']);
  assert.equal(result.levels.H1.price, 110);
  assert.equal(result.levels.H2.price, 120);
  assert.equal(result.levels.L1.price, 80);
  assert.equal(result.levels.L2.price, 70);
});

test('bounded analysis cannot reveal controlled future levels before their confirmation candles exist', () => {
  const candles = controlledScenario();
  const beforeH1 = analyse(candles.slice(0, 25), { sessionStartTimestamp: SESSION });
  assert.equal(beforeH1.highs.length, 0);
  assert.equal(beforeH1.pendingHigh.price, 110);
  assert.equal(beforeH1.pendingHigh.completedAfter, 4);
  const atH1 = analyse(candles.slice(0, 27), { sessionStartTimestamp: SESSION });
  assert.equal(candles[26].timestamp, SESSION + 26 * ONE_MINUTE_MS);
  assert.deepEqual(atH1.highs.map(level => level.name), ['H1']);
  assert.equal(atH1.lows.length, 0);
  [[37, 'H2'], [49, 'L1'], [61, 'L2']].forEach(([confirmationMinute, name]) => {
    const before = analyse(candles.slice(0, confirmationMinute + 1), { sessionStartTimestamp: SESSION });
    const after = analyse(candles.slice(0, confirmationMinute + 2), { sessionStartTimestamp: SESSION });
    assert.equal(before.confirmedLevels.some(level => level.name === name), false);
    assert.equal(after.confirmedLevels.some(level => level.name === name), true);
  });
});

test('an incomplete pair cannot advance a controlled candidate confirmation counter', () => {
  const candles = opening();
  appendPair(candles, 110, 90);
  for (let index = 0; index < 4; index += 1) appendPair(candles, 105, 92);
  candles.push(minute(candles.length, 105, 92)); // only the first minute of a fifth pair
  const result = analyse(candles, { sessionStartTimestamp: SESSION, sessionClosed: true });
  assert.equal(result.highs.length, 0);
  assert.deepEqual(result.pendingHigh, { price: 110, candidateTimestamp: SESSION + 15 * ONE_MINUTE_MS, exactEventTimestamp: null, completedAfter: 4, status: 'incomplete_at_session_end' });
});

test('better pending extremes restart their independent counters while equal retests do not', () => {
  const candles = opening();
  appendPair(candles, 110, 90); // pending H = 110
  appendPair(candles, 105, 92); // H counter = 1
  appendPair(candles, 120, 92); // better H replaces 110, counter = 0
  appendPair(candles, 120, 93); // equal H retest counts once, does not replace
  for (let index = 0; index < 4; index += 1) appendPair(candles, 115, 93);
  appendPair(candles, 115, 80); // pending L = 80
  appendPair(candles, 114, 85); // L counter = 1
  appendPair(candles, 114, 70); // better L replaces 80, counter = 0
  appendPair(candles, 113, 70); // equal L retest counts once, does not replace
  for (let index = 0; index < 5; index += 1) appendPair(candles, 113, 75);
  const result = analyse(candles, { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.highs.map(level => ({ price: level.price, candidateTimestamp: level.candidateTimestamp, confirmationTimestamp: level.confirmationTimestamp, completedAfter: level.completedAfter, status: level.status })), [
    { price: 120, candidateTimestamp: SESSION + 19 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 29 * ONE_MINUTE_MS, completedAfter: 5, status: 'confirmed' },
  ]);
  assert.deepEqual(result.lows.map(level => ({ price: level.price, candidateTimestamp: level.candidateTimestamp, confirmationTimestamp: level.confirmationTimestamp, completedAfter: level.completedAfter, status: level.status })), [
    { price: 70, candidateTimestamp: SESSION + 35 * ONE_MINUTE_MS, confirmationTimestamp: SESSION + 45 * ONE_MINUTE_MS, completedAfter: 5, status: 'confirmed' },
  ]);
});
