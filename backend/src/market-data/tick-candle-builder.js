'use strict';

const { assertNormalisedTick } = require('./contracts');

const ONE_MINUTE_MS = 60 * 1000;

function minuteStart(timestamp) {
  return Math.floor(timestamp / ONE_MINUTE_MS) * ONE_MINUTE_MS;
}

/**
 * Builds OHLC candles from monotonic, provider-normalised market ticks.
 * A candle becomes final only when a later minute receives a valid tick; gaps
 * are observed and reported but never filled with invented candles/prices.
 */
class TickCandleBuilder {
  constructor({ instrumentKey, onCandle = () => {}, onGap = () => {} }) {
    if (typeof instrumentKey !== 'string' || !instrumentKey) throw new TypeError('instrumentKey is required.');
    if (typeof onCandle !== 'function' || typeof onGap !== 'function') throw new TypeError('onCandle and onGap must be functions.');
    this.instrumentKey = instrumentKey;
    this.onCandle = onCandle;
    this.onGap = onGap;
    this.current = null;
    this.lastTickTimestamp = null;
    this.metrics = { acceptedTicks: 0, ignoredInstrumentTicks: 0, rejectedLateTicks: 0, finalisedCandles: 0, missingMinutes: 0 };
  }

  ingest(tick) {
    assertNormalisedTick(tick);
    if (tick.instrumentKey !== this.instrumentKey) {
      this.metrics.ignoredInstrumentTicks += 1;
      return { accepted: false, reason: 'instrument_mismatch' };
    }
    if (this.lastTickTimestamp != null && tick.timestamp <= this.lastTickTimestamp) {
      this.metrics.rejectedLateTicks += 1;
      return { accepted: false, reason: 'non_monotonic_timestamp' };
    }

    const bucket = minuteStart(tick.timestamp);
    this.lastTickTimestamp = tick.timestamp;
    this.metrics.acceptedTicks += 1;
    if (!this.current) {
      this.current = this.#newCandle(bucket, tick);
      return { accepted: true, candle: null };
    }
    if (bucket === this.current.timestamp) {
      this.#updateCandle(tick);
      return { accepted: true, candle: null };
    }

    const finalised = Object.freeze({ ...this.current, completed: true });
    this.onCandle(finalised);
    this.metrics.finalisedCandles += 1;
    const skippedMinutes = Math.max(0, (bucket - this.current.timestamp) / ONE_MINUTE_MS - 1);
    if (skippedMinutes) {
      this.metrics.missingMinutes += skippedMinutes;
      this.onGap({ afterTimestamp: this.current.timestamp, beforeTimestamp: bucket, missingMinutes: skippedMinutes });
    }
    this.current = this.#newCandle(bucket, tick);
    return { accepted: true, candle: finalised };
  }

  snapshot() {
    return Object.freeze({ ...this.metrics, currentCandle: this.current ? { ...this.current, completed: false } : null, lastTickTimestamp: this.lastTickTimestamp });
  }

  #newCandle(timestamp, tick) {
    // Upstox LTPC supplies last traded quantity, not cumulative traded volume.
    // Summing quote-level ltq would invent a candle volume, so it is omitted.
    return { timestamp, open: tick.price, high: tick.price, low: tick.price, close: tick.price, volume: null };
  }

  #updateCandle(tick) {
    this.current.high = Math.max(this.current.high, tick.price);
    this.current.low = Math.min(this.current.low, tick.price);
    this.current.close = tick.price;
  }
}

module.exports = { ONE_MINUTE_MS, minuteStart, TickCandleBuilder };
