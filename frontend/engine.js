(() => {
// Deterministic NIFTY candle and High/Low analysis engine.
// All timestamps are epoch milliseconds. A two-minute candle is emitted only when
// two sequential, contiguous one-minute source candles are present.
// 09:15 through 09:29 Asia/Kolkata: fifteen 1-minute candles. The 09:29
// candle closes at 09:30, when candidate detection begins.
const OPENING_RANGE_CANDLES = 15;
const CONFIRMATION_CANDLES = 5;
const ONE_MINUTE_MS = 60 * 1000;
const TWO_MINUTE_MS = 2 * ONE_MINUTE_MS;

function assertCandle(candle, index) {
  if (!candle || !Number.isFinite(candle.timestamp) || ![candle.open, candle.high, candle.low, candle.close].every(Number.isFinite)) {
    throw new TypeError(`Invalid candle at index ${index}.`);
  }
  if (candle.high < Math.max(candle.open, candle.close) || candle.low > Math.min(candle.open, candle.close) || candle.high < candle.low) {
    throw new RangeError(`Inconsistent OHLC values at index ${index}.`);
  }
}

function normaliseOneMinuteCandles(candles) {
  if (!Array.isArray(candles)) throw new TypeError('Candles must be an array.');
  const sorted = candles.map((candle, index) => ({ ...candle, _inputIndex: index })).sort((a, b) => a.timestamp - b.timestamp);
  sorted.forEach(assertCandle);
  for (let index = 1; index < sorted.length; index += 1) {
    if (sorted[index].timestamp === sorted[index - 1].timestamp) throw new RangeError(`Duplicate candle timestamp: ${sorted[index].timestamp}.`);
  }
  return sorted.map(({ _inputIndex, ...candle }) => candle);
}

function aggregateTwoMinute(candles, sessionStartTimestamp) {
  const source = normaliseOneMinuteCandles(candles);
  if (!source.length) return [];
  const sessionStart = sessionStartTimestamp == null ? source[0].timestamp : sessionStartTimestamp;
  if (!Number.isFinite(sessionStart)) throw new TypeError('sessionStartTimestamp must be an epoch timestamp.');
  const buckets = new Map();
  for (const candle of source) {
    const elapsed = candle.timestamp - sessionStart;
    if (elapsed < 0 || elapsed % ONE_MINUTE_MS !== 0) continue;
    const bucketStart = sessionStart + Math.floor(elapsed / TWO_MINUTE_MS) * TWO_MINUTE_MS;
    if (!buckets.has(bucketStart)) buckets.set(bucketStart, []);
    buckets.get(bucketStart).push(candle);
  }
  return [...buckets.entries()].sort(([a], [b]) => a - b).flatMap(([timestamp, pair]) => {
    const ordered = pair.sort((a, b) => a.timestamp - b.timestamp);
    if (ordered.length !== 2 || ordered[1].timestamp !== ordered[0].timestamp + ONE_MINUTE_MS) return [];
    const highSource = ordered[1].high > ordered[0].high ? ordered[1] : ordered[0];
    const lowSource = ordered[1].low < ordered[0].low ? ordered[1] : ordered[0];
    return [{
      timestamp,
      open: ordered[0].open,
      high: highSource.high,
      low: lowSource.low,
      close: ordered[1].close,
      volume: ordered.reduce((sum, candle) => sum + (Number.isFinite(candle.volume) ? candle.volume : 0), 0),
      sourceTimestamps: ordered.map(candle => candle.timestamp),
      highSourceTimestamp: highSource.timestamp,
      lowSourceTimestamp: lowSource.timestamp,
      highExactEventTimestamp: Number.isFinite(highSource.exactHighTimestamp) ? highSource.exactHighTimestamp : null,
      lowExactEventTimestamp: Number.isFinite(lowSource.exactLowTimestamp) ? lowSource.exactLowTimestamp : null,
      completed: true,
    }];
  });
}

function openingRange(candles, sessionStartTimestamp) {
  const source = normaliseOneMinuteCandles(candles);
  if (!source.length) return null;
  const sessionStart = sessionStartTimestamp == null ? source[0].timestamp : sessionStartTimestamp;
  const expected = Array.from({ length: OPENING_RANGE_CANDLES }, (_, index) => sessionStart + index * ONE_MINUTE_MS);
  const lookup = new Map(source.map(candle => [candle.timestamp, candle]));
  const openingCandles = expected.map(timestamp => lookup.get(timestamp));
  if (openingCandles.some(candle => !candle)) return null;
  return {
    startTimestamp: sessionStart,
    endTimestamp: expected.at(-1),
    high: Math.max(...openingCandles.map(candle => candle.high)),
    low: Math.min(...openingCandles.map(candle => candle.low)),
    candleCount: openingCandles.length,
  };
}

function candidate(price, timestamp, exactEventTimestamp = null) {
  return { price, candidateTimestamp: timestamp, exactEventTimestamp, completedAfter: 0 };
}

function namedLevels(highs, lows) {
  return {
    H1: highs[0] || null,
    L1: lows[0] || null,
    H2: highs[1] || null,
    L2: lows[1] || null,
  };
}

function analyse(candles, options = {}) {
  const source = normaliseOneMinuteCandles(candles);
  const sessionStartTimestamp = options.sessionStartTimestamp == null ? source[0]?.timestamp : options.sessionStartTimestamp;
  const opening = openingRange(source, sessionStartTimestamp);
  const firstCandidateTimestamp = sessionStartTimestamp + OPENING_RANGE_CANDLES * ONE_MINUTE_MS;
  // Candidate pairs are aligned from 09:30, not from the 09:15 opening-reference start.
  // This prevents a 09:29 candle from being combined with a 09:30 candidate candle.
  const twoMinute = aggregateTwoMinute(source, firstCandidateTimestamp);
  if (!opening) return { opening: null, openingReferenceStatus: 'incomplete', twoMinute, highs: [], lows: [], levels: namedLevels([], []), pendingHigh: null, pendingLow: null };

  const eligible = twoMinute.filter(candle => candle.timestamp >= firstCandidateTimestamp);
  const highs = [];
  const lows = [];
  let confirmedHigh = opening.high;
  let confirmedLow = opening.low;
  let pendingHigh = null;
  let pendingLow = null;

  for (const candle of eligible) {
    // Strict extremes replace their own pending candidate. Equal-price retests do nothing.
    if (pendingHigh && candle.high > pendingHigh.price) pendingHigh = candidate(candle.high, candle.highSourceTimestamp, candle.highExactEventTimestamp);
    else if (!pendingHigh && candle.high > confirmedHigh) pendingHigh = candidate(candle.high, candle.highSourceTimestamp, candle.highExactEventTimestamp);
    if (pendingLow && candle.low < pendingLow.price) pendingLow = candidate(candle.low, candle.lowSourceTimestamp, candle.lowExactEventTimestamp);
    else if (!pendingLow && candle.low < confirmedLow) pendingLow = candidate(candle.low, candle.lowSourceTimestamp, candle.lowExactEventTimestamp);

    if (pendingHigh && candle.timestamp > pendingHigh.candidateTimestamp) {
      pendingHigh.completedAfter += 1;
      if (pendingHigh.completedAfter === CONFIRMATION_CANDLES) {
        const confirmed = { ...pendingHigh, confirmationTimestamp: candle.timestamp, sequence: highs.length + 1, name: `H${highs.length + 1}`, status: 'confirmed' };
        highs.push(confirmed);
        confirmedHigh = confirmed.price;
        pendingHigh = null;
      }
    }
    if (pendingLow && candle.timestamp > pendingLow.candidateTimestamp) {
      pendingLow.completedAfter += 1;
      if (pendingLow.completedAfter === CONFIRMATION_CANDLES) {
        const confirmed = { ...pendingLow, confirmationTimestamp: candle.timestamp, sequence: lows.length + 1, name: `L${lows.length + 1}`, status: 'confirmed' };
        lows.push(confirmed);
        confirmedLow = confirmed.price;
        pendingLow = null;
      }
    }
  }
  const sessionClosed = options.sessionClosed === true;
  const pendingHighState = pendingHigh ? { ...pendingHigh, status: sessionClosed ? 'incomplete_at_session_end' : 'pending' } : null;
  const pendingLowState = pendingLow ? { ...pendingLow, status: sessionClosed ? 'incomplete_at_session_end' : 'pending' } : null;
  const confirmedLevels = [...highs, ...lows].sort((a, b) => a.confirmationTimestamp - b.confirmationTimestamp);
  return { opening, openingReferenceStatus: 'complete', twoMinute, highs, lows, confirmedLevels, levels: namedLevels(highs, lows), pendingHigh: pendingHighState, pendingLow: pendingLowState };
}

const api = { ONE_MINUTE_MS, TWO_MINUTE_MS, OPENING_RANGE_CANDLES, CONFIRMATION_CANDLES, normaliseOneMinuteCandles, aggregateTwoMinute, openingRange, namedLevels, analyse };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.NiftyAnalyticsEngine = api;
})();
