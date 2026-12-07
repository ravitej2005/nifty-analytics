'use strict';

const MARKET_DATA_STATES = Object.freeze({
  CONNECTING: 'CONNECTING',
  DISCONNECTED: 'DISCONNECTED',
  LIVE: 'LIVE',
});

const NIFTY_50_INSTRUMENT_KEY = 'NSE_INDEX|Nifty 50';
const CANDLE_SOURCES = Object.freeze({ HISTORICAL: 'historical_upstox_v3', LIVE: 'live_ltpc_derived' });

function assertCanonicalCandle(candle) {
  if (!candle || typeof candle !== 'object') throw new TypeError('Canonical candle must be an object.');
  if (typeof candle.instrumentKey !== 'string' || !candle.instrumentKey) throw new TypeError('Canonical candle requires an instrument key.');
  if (!Number.isFinite(candle.timestamp) || candle.timestamp % 60_000 !== 0) throw new TypeError('Canonical candle requires a one-minute epoch-millisecond timestamp.');
  if (![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) throw new TypeError('Canonical candle requires finite OHLC values.');
  if (candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low) throw new RangeError('Canonical candle has inconsistent OHLC values.');
  if (candle.volume != null && (!Number.isFinite(candle.volume) || candle.volume < 0)) throw new TypeError('Canonical candle volume must be null or non-negative.');
  if (candle.openInterest != null && (!Number.isFinite(candle.openInterest) || candle.openInterest < 0)) throw new TypeError('Canonical candle open interest must be null or non-negative.');
  if (!Object.values(CANDLE_SOURCES).includes(candle.source)) throw new TypeError('Canonical candle source is invalid.');
}

function assertNormalisedTick(tick) {
  if (!tick || typeof tick !== 'object') throw new TypeError('Market tick must be an object.');
  if (typeof tick.instrumentKey !== 'string' || !tick.instrumentKey) throw new TypeError('Market tick requires an instrumentKey.');
  if (!Number.isFinite(tick.timestamp)) throw new TypeError('Market tick requires an epoch-millisecond timestamp.');
  if (!Number.isFinite(tick.price) || tick.price <= 0) throw new TypeError('Market tick requires a positive finite price.');
  if (tick.volume != null && (!Number.isFinite(tick.volume) || tick.volume < 0)) throw new TypeError('Market tick volume must be a non-negative finite number when supplied.');
}

/**
 * Provider adapters emit this narrow, provider-neutral shape only after their
 * own decoder has verified a provider frame. It deliberately carries neither
 * credentials nor a raw provider payload.
 */
function createNormalisedTick({ instrumentKey, timestamp, price, volume = null }) {
  const tick = { instrumentKey, timestamp, price, volume };
  assertNormalisedTick(tick);
  return Object.freeze(tick);
}

module.exports = { MARKET_DATA_STATES, NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES, assertCanonicalCandle, assertNormalisedTick, createNormalisedTick };
