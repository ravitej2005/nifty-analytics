'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { NIFTY_50_INSTRUMENT_KEY, createNormalisedTick } = require('./contracts');
const { TickCandleBuilder, minuteStart } = require('./tick-candle-builder');

const START = Date.UTC(2025, 0, 15, 3, 45);
const tick = (offset, price, volume = null) => createNormalisedTick({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: START + offset, price, volume });

test('builds and finalises an engine-compatible one-minute OHLC candle without inventing volume from LTPC quantities', () => {
  const finalised = [];
  const builder = new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, onCandle: candle => finalised.push(candle) });
  builder.ingest(tick(1000, 100, 5));
  builder.ingest(tick(12000, 105, 3));
  builder.ingest(tick(35000, 98, 2));
  const transition = builder.ingest(tick(60000, 101, 7));
  assert.deepEqual(transition.candle, { timestamp: START, open: 100, high: 105, low: 98, close: 98, volume: null, completed: true });
  assert.equal(finalised.length, 1);
  assert.deepEqual(builder.snapshot().currentCandle, { timestamp: START + 60000, open: 101, high: 101, low: 101, close: 101, volume: null, completed: false });
});

test('does not fabricate missing minute candles and reports gaps', () => {
  const gaps = [];
  const candles = [];
  const builder = new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, onCandle: candle => candles.push(candle), onGap: gap => gaps.push(gap) });
  builder.ingest(tick(0, 100));
  builder.ingest(tick(3 * 60000, 103));
  assert.equal(candles.length, 1);
  assert.deepEqual(gaps, [{ afterTimestamp: START, beforeTimestamp: START + 3 * 60000, missingMinutes: 2 }]);
  assert.equal(builder.snapshot().missingMinutes, 2);
});

test('rejects late or duplicate ticks without mutating OHLC', () => {
  const builder = new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY });
  builder.ingest(tick(15000, 100));
  assert.deepEqual(builder.ingest(tick(15000, 101)), { accepted: false, reason: 'non_monotonic_timestamp' });
  assert.deepEqual(builder.ingest(tick(14000, 99)), { accepted: false, reason: 'non_monotonic_timestamp' });
  assert.deepEqual(builder.snapshot().currentCandle, { timestamp: START, open: 100, high: 100, low: 100, close: 100, volume: null, completed: false });
  assert.equal(builder.snapshot().rejectedLateTicks, 2);
});

test('ignores valid ticks for other instruments', () => {
  const builder = new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY });
  const other = createNormalisedTick({ instrumentKey: 'NSE_INDEX|India VIX', timestamp: START, price: 12 });
  assert.deepEqual(builder.ingest(other), { accepted: false, reason: 'instrument_mismatch' });
  assert.equal(builder.snapshot().currentCandle, null);
  assert.equal(builder.snapshot().ignoredInstrumentTicks, 1);
});

test('rejects malformed ticks and uses epoch-minute buckets', () => {
  assert.equal(minuteStart(START + 59999), START);
  const builder = new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY });
  assert.throws(() => builder.ingest({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: START, price: 0 }), /positive finite price/);
  assert.throws(() => createNormalisedTick({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: Number.NaN, price: 100 }), /epoch-millisecond timestamp/);
});
