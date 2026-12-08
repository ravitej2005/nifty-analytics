'use strict';

const { normaliseOneMinuteCandles, analyse, ONE_MINUTE_MS } = require('../../../frontend/engine');

const OPENING_START_MINUTE_IST = 9 * 60 + 15;
const MARKET_CLOSE_MINUTE_IST = 15 * 60 + 30;
const IST_TIME_ZONE = 'Asia/Kolkata';

function calendarDateFor(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: IST_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function sessionStartFor(timestamp) {
  if (!Number.isFinite(timestamp)) throw new TypeError('timestamp must be an epoch millisecond value.');
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: IST_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, Number(part.value)]));
  return Date.UTC(values.year, values.month - 1, values.day, 0, OPENING_START_MINUTE_IST - 330);
}

function sessionCloseFor(sessionStartTimestamp) {
  return sessionStartTimestamp + (MARKET_CLOSE_MINUTE_IST - OPENING_START_MINUTE_IST) * ONE_MINUTE_MS;
}

function isWithinMarketSession(timestamp, sessionStartTimestamp = sessionStartFor(timestamp)) {
  return timestamp >= sessionStartTimestamp && timestamp < sessionCloseFor(sessionStartTimestamp);
}

function incompleteWarning(candles, sessionStartTimestamp) {
  const expected = Array.from({ length: 15 }, (_, index) => sessionStartTimestamp + index * ONE_MINUTE_MS);
  const received = new Set(candles.map(candle => candle.timestamp));
  const missing = expected.filter(timestamp => !received.has(timestamp));
  if (!missing.length) return null;
  return `Opening reference incomplete: ${missing.length} required 09:15–09:29 one-minute candle${missing.length === 1 ? ' is' : 's are'} unavailable.`;
}

/**
 * Provider-neutral live session boundary. It deliberately owns no socket and
 * receives only final one-minute candles emitted by TickCandleBuilder.
 */
class LiveAnalysisSession {
  constructor({ engine = { normaliseOneMinuteCandles, analyse }, now = () => Date.now() } = {}) {
    this.engine = engine;
    this.now = now;
    this.reset();
  }

  reset() {
    this.sessionStartTimestamp = null;
    this.sessionClosed = false;
    this.candles = [];
    this.latestCompletedOneMinute = null;
    this.metrics = { acceptedCandles: 0, rejectedDuplicateCandles: 0, rejectedOutOfOrderCandles: 0, rejectedOutsideSessionCandles: 0, sessionResets: 0 };
  }

  ingestCompletedCandle(candle) {
    const [validated] = this.engine.normaliseOneMinuteCandles([candle]);
    const candidateSessionStart = sessionStartFor(validated.timestamp);
    // Never let a pre-open/post-close candle erase the completed prior session.
    if (!isWithinMarketSession(validated.timestamp, candidateSessionStart)) {
      this.metrics.rejectedOutsideSessionCandles += 1;
      return { accepted: false, reason: 'outside_market_session' };
    }
    if (this.sessionStartTimestamp == null) this.sessionStartTimestamp = candidateSessionStart;
    if (candidateSessionStart !== this.sessionStartTimestamp) {
      if (candidateSessionStart > this.sessionStartTimestamp) {
        this.#startSession(candidateSessionStart);
      } else {
        this.metrics.rejectedOutsideSessionCandles += 1;
        return { accepted: false, reason: 'outside_active_session' };
      }
    }
    const closeTimestamp = sessionCloseFor(this.sessionStartTimestamp);
    if (validated.timestamp < this.sessionStartTimestamp || validated.timestamp >= closeTimestamp || this.sessionClosed) {
      this.metrics.rejectedOutsideSessionCandles += 1;
      return { accepted: false, reason: 'outside_active_session' };
    }
    const previous = this.candles.at(-1);
    if (previous) {
      if (validated.timestamp === previous.timestamp) {
        this.metrics.rejectedDuplicateCandles += 1;
        return { accepted: false, reason: 'duplicate_candle' };
      }
      if (validated.timestamp < previous.timestamp) {
        this.metrics.rejectedOutOfOrderCandles += 1;
        return { accepted: false, reason: 'out_of_order_candle' };
      }
    }
    this.candles.push(Object.freeze({ ...validated, completed: true }));
    this.latestCompletedOneMinute = this.candles.at(-1);
    this.metrics.acceptedCandles += 1;
    return { accepted: true, analysis: this.analysis() };
  }

  rebuildFromCompletedCandles(candles, { sessionClosed = false } = {}) {
    if (!Array.isArray(candles)) throw new TypeError('Completed candles must be an array.');
    this.reset();
    for (const candle of candles.slice().sort((a, b) => a.timestamp - b.timestamp)) {
      const result = this.ingestCompletedCandle(candle);
      if (!result.accepted) throw new Error(`Cannot rebuild live analysis from ${result.reason}.`);
    }
    if (sessionClosed) this.closeSession();
    return this.publicSnapshot();
  }

  closeSession() {
    if (this.sessionStartTimestamp != null) this.sessionClosed = true;
  }

  closeIfPast(timestamp = this.now()) {
    if (this.sessionStartTimestamp != null && timestamp >= sessionCloseFor(this.sessionStartTimestamp)) this.closeSession();
    return this.sessionClosed;
  }

  analysis() {
    if (this.sessionStartTimestamp == null) return this.#emptyAnalysis();
    return this.engine.analyse(this.candles, { sessionStartTimestamp: this.sessionStartTimestamp, sessionClosed: this.sessionClosed });
  }

  publicSnapshot() {
    const analysis = this.analysis();
    return {
      actualDataQualified: this.metrics.acceptedCandles > 0,
      source: this.metrics.acceptedCandles > 0 ? 'Upstox V3 actual NIFTY 50 market data' : 'Actual Upstox data unavailable — no completed accepted candle received.',
      sessionDate: this.sessionStartTimestamp == null ? calendarDateFor(this.now()) : calendarDateFor(this.sessionStartTimestamp),
      activeSessionDate: this.sessionStartTimestamp == null ? null : calendarDateFor(this.sessionStartTimestamp),
      sessionStartTimestamp: this.sessionStartTimestamp,
      sessionClosed: this.sessionClosed,
      oneMinuteCandles: this.candles.map(candle => ({ ...candle })),
      latestCompletedOneMinute: this.latestCompletedOneMinute ? { ...this.latestCompletedOneMinute } : null,
      latestCompletedTwoMinute: analysis.twoMinute.at(-1) || null,
      analysis: {
        ...analysis,
        twoMinute: analysis.twoMinute.map(candle => ({ ...candle })),
        highs: analysis.highs.map(level => ({ ...level })),
        lows: analysis.lows.map(level => ({ ...level })),
        confirmedLevels: (analysis.confirmedLevels || []).map(level => ({ ...level })),
        pendingHigh: analysis.pendingHigh ? { ...analysis.pendingHigh } : null,
        pendingLow: analysis.pendingLow ? { ...analysis.pendingLow } : null,
      },
      warning: analysis.openingReferenceStatus === 'incomplete' && this.sessionStartTimestamp != null ? incompleteWarning(this.candles, this.sessionStartTimestamp) : null,
      metrics: { ...this.metrics },
    };
  }

  #startSession(sessionStartTimestamp) {
    const sessionResets = this.metrics.sessionResets + 1;
    this.sessionStartTimestamp = sessionStartTimestamp;
    this.sessionClosed = false;
    this.candles = [];
    this.latestCompletedOneMinute = null;
    this.metrics = { acceptedCandles: 0, rejectedDuplicateCandles: 0, rejectedOutOfOrderCandles: 0, rejectedOutsideSessionCandles: 0, sessionResets };
  }

  #emptyAnalysis() {
    return { opening: null, openingReferenceStatus: 'incomplete', twoMinute: [], highs: [], lows: [], confirmedLevels: [], levels: { H1: null, H2: null, L1: null, L2: null }, pendingHigh: null, pendingLow: null };
  }
}

module.exports = { LiveAnalysisSession, calendarDateFor, sessionStartFor, sessionCloseFor, isWithinMarketSession, incompleteWarning, IST_TIME_ZONE };
