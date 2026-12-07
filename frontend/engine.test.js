const test = require('node:test');
const assert = require('node:assert/strict');
const { ONE_MINUTE_MS, aggregateTwoMinute, openingRange, analyse } = require('./engine');

const SESSION = Date.UTC(2025, 0, 15, 3, 45); // 09:15 Asia/Kolkata
function candles(highs, lows = highs.map(value => value - 2), start = SESSION) {
  return highs.map((high, index) => ({ timestamp: start + index * ONE_MINUTE_MS, open: high - 1, high, low: lows[index], close: high - .5, volume: 100 + index }));
}
function openingHighs(value = 100) { return Array.from({ length: 15 }, () => value); }
function appendHighCycle(values, candidate, settled) {
  return values.concat([candidate, candidate - 1], ...Array.from({ length: 5 }, () => [settled, settled - 1]));
}
function appendLowCycle(values, candidate, settled) {
  return values.concat([candidate + 1, candidate], ...Array.from({ length: 5 }, () => [settled + 1, settled]));
}

test('aggregates only sequential, completed one-minute pairs into two-minute candles', () => {
  const source = candles([101, 103, 104], [98, 97, 99]);
  const result = aggregateTwoMinute(source, SESSION);
  assert.equal(result.length, 1);
  assert.deepEqual(result[0], { timestamp: SESSION, open: 100, high: 103, low: 97, close: 102.5, volume: 201, sourceTimestamps: [SESSION, SESSION + ONE_MINUTE_MS], highSourceTimestamp: SESSION + ONE_MINUTE_MS, lowSourceTimestamp: SESSION + ONE_MINUTE_MS, highExactEventTimestamp: null, lowExactEventTimestamp: null, completed: true });
});

test('does not create a completed two-minute candle across a missing minute', () => {
  const source = candles([101, 103, 104]);
  source.splice(1, 1);
  assert.deepEqual(aggregateTwoMinute(source, SESSION), []);
});

test('sorts timestamp input and rejects duplicate timestamps', () => {
  const ordered = candles([101, 102]);
  assert.equal(aggregateTwoMinute([ordered[1], ordered[0]], SESSION).length, 1);
  assert.throws(() => aggregateTwoMinute([ordered[0], ordered[0]], SESSION), /Duplicate candle timestamp/);
});

test('opening reference uses exactly 09:15 through 09:29 inclusive', () => {
  const source = candles([...Array(16)].map((_, index) => 110 + index));
  const reference = openingRange(source, SESSION);
  assert.deepEqual(reference, { startTimestamp: SESSION, endTimestamp: SESSION + 14 * ONE_MINUTE_MS, high: 124, low: 108, candleCount: 15 });
  assert.equal(source[15].high, 125, '09:30 candle must not affect the opening reference');
});

test('marks opening reference incomplete when a required 09:15–09:29 candle is missing', () => {
  const source = candles(openingHighs());
  source.splice(7, 1);
  const result = analyse(source, { sessionStartTimestamp: SESSION });
  assert.equal(openingRange(source, SESSION), null);
  assert.equal(result.openingReferenceStatus, 'incomplete');
});

test('new candidate detection starts at 09:30, not in the opening reference', () => {
  const highs = openingHighs().concat([110, 109]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  assert.equal(result.pendingHigh.price, 110);
  assert.equal(result.pendingHigh.candidateTimestamp, SESSION + 15 * ONE_MINUTE_MS);
});

test('confirms a high only after five subsequent completed two-minute candles', () => {
  const highs = openingHighs().concat([110, 109, 108, 107, 106, 105, 104, 103, 102, 101, 100, 99]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  assert.equal(result.highs.length, 1);
  assert.equal(result.highs[0].price, 110);
  assert.equal(result.highs[0].completedAfter, 5);
  assert.equal(result.highs[0].confirmationTimestamp, SESSION + 25 * ONE_MINUTE_MS);
});

test('does not confirm a high when the fifth later candle is incomplete', () => {
  const highs = openingHighs().concat([110, 109, 108, 107, 106, 105, 104, 103, 102, 101, 100]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  assert.equal(result.highs.length, 0);
  assert.equal(result.levels.H1, null);
  assert.equal(result.pendingHigh.price, 110);
  assert.equal(result.pendingHigh.completedAfter, 4);
});

test('a higher High replaces an unconfirmed candidate and equal retest does not restart it', () => {
  const highs = openingHighs().concat([105,104,110,109,110,108,107,106,105,104,103,102,101,100,99]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  assert.equal(result.highs.length, 1);
  assert.equal(result.highs[0].price, 110);
  assert.equal(result.highs[0].candidateTimestamp, SESSION + 17 * ONE_MINUTE_MS);
  assert.equal(result.highs[0].confirmationTimestamp, SESSION + 27 * ONE_MINUTE_MS);
});

test('a lower Low replaces an unconfirmed candidate and equal retest does not restart it', () => {
  const highs = openingHighs(120).concat(Array.from({ length: 15 }, () => 119));
  const lows = highs.map(high => high - 2);
  lows.splice(15, 15, 110,111,100,101,100,102,103,104,105,106,107,108,109,110,111);
  const result = analyse(candles(highs, lows), { sessionStartTimestamp: SESSION });
  assert.equal(result.lows.length, 1);
  assert.equal(result.lows[0].price, 100);
  assert.equal(result.lows[0].candidateTimestamp, SESSION + 17 * ONE_MINUTE_MS);
});

test('does not record a lower High after a confirmed High', () => {
  const highs = openingHighs().concat([110,109,108,107,106,105,104,103,102,101,100,99,108,107,106,105,104,103,102,101]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.highs.map(high => high.price), [110]);
});

test('does not record a higher Low after a confirmed Low', () => {
  const highs = openingHighs(120).concat(Array.from({ length: 21 }, () => 119));
  const lows = highs.map(high => high - 2);
  lows.splice(15, 21, 100,101,102,103,104,105,106,107,108,109,110,111,105,106,107,108,109,110,111,112,113);
  const result = analyse(candles(highs, lows), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.lows.map(low => low.price), [100]);
});

test('H1 through H4 remain in session history with strictly increasing prices', () => {
  let highs = openingHighs(100);
  [110, 120, 130, 140].forEach(price => { highs = appendHighCycle(highs, price, price - 2); });
  const lows = Array.from({ length: highs.length }, () => 98);
  const result = analyse(candles(highs, lows), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.highs.map(level => level.name), ['H1', 'H2', 'H3', 'H4']);
  assert.deepEqual(result.highs.map(level => level.price), [110, 120, 130, 140]);
  assert.ok(result.highs.every((level, index) => index === 0 || level.price > result.highs[index - 1].price));
  assert.equal(result.confirmedLevels.length, 4);
});

test('L1 through L4 remain in session history with strictly decreasing prices', () => {
  let lows = Array.from({ length: 15 }, () => 118);
  [100, 90, 80, 70].forEach(price => { lows = appendLowCycle(lows, price, price + 2); });
  const highs = Array.from({ length: lows.length }, () => 120);
  const result = analyse(candles(highs, lows), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.lows.map(level => level.name), ['L1', 'L2', 'L3', 'L4']);
  assert.deepEqual(result.lows.map(level => level.price), [100, 90, 80, 70]);
  assert.ok(result.lows.every((level, index) => index === 0 || level.price < result.lows[index - 1].price));
});

test('High and Low sequences progress independently and chronological history preserves both', () => {
  let highs = openingHighs(120);
  let lows = Array.from({ length: 15 }, () => 118);
  [130, 140].forEach((price, index) => {
    highs = appendHighCycle(highs, price, price - 2);
    lows = appendLowCycle(lows, [100, 90][index], [102, 92][index]);
  });
  const result = analyse(candles(highs, lows), { sessionStartTimestamp: SESSION });
  assert.deepEqual(result.highs.map(level => level.name), ['H1', 'H2']);
  assert.deepEqual(result.lows.map(level => level.name), ['L1', 'L2']);
  assert.deepEqual(result.confirmedLevels.map(level => level.name), ['H1', 'L1', 'H2', 'L2']);
});

test('candle timestamps are preserved and exact event time is unavailable for OHLC input', () => {
  const highs = openingHighs().concat([110,109,108,107,106,105,104,103,102,101,100,99]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION });
  const h1 = result.highs[0];
  assert.equal(h1.candidateTimestamp, SESSION + 15 * ONE_MINUTE_MS);
  assert.equal(h1.exactEventTimestamp, null);
  assert.equal(h1.confirmationTimestamp, SESSION + 25 * ONE_MINUTE_MS);
});

test('marks unconfirmed candidates incomplete at session end without confirming them', () => {
  const highs = openingHighs().concat([110,109,108,107,106,105,104,103,102]);
  const result = analyse(candles(highs), { sessionStartTimestamp: SESSION, sessionClosed: true });
  assert.equal(result.highs.length, 0);
  assert.equal(result.pendingHigh.price, 110);
  assert.equal(result.pendingHigh.status, 'incomplete_at_session_end');
});

test('starts a fresh sequence when a new session is analysed', () => {
  const firstSession = analyse(candles(appendHighCycle(openingHighs(), 110, 108)), { sessionStartTimestamp: SESSION });
  const secondSessionStart = SESSION + 24 * 60 * 60 * 1000;
  const secondSession = analyse(candles(appendHighCycle(openingHighs(), 115, 113), undefined, secondSessionStart), { sessionStartTimestamp: secondSessionStart });
  assert.equal(firstSession.highs[0].sequence, 1);
  assert.equal(secondSession.highs[0].sequence, 1);
  assert.equal(secondSession.highs[0].price, 115);
});
