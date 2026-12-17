'use strict';

const { NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES, assertCanonicalCandle } = require('./contracts');

const API_BASE = 'https://api.upstox.com';
const INTRADAY_PATH = instrumentKey => `/v3/historical-candle/intraday/${encodeURIComponent(instrumentKey)}/minutes/1`;
const HISTORICAL_PATH = (instrumentKey, toDate, fromDate) => `/v3/historical-candle/${encodeURIComponent(instrumentKey)}/minutes/1/${toDate}/${fromDate}`;

function redactError(error) { return String(error?.message || error).replace(/Bearer\s+[^\s]+/gi, 'Bearer [redacted]').replace(/(token|authorization)=([^\s&]+)/gi, '$1=[redacted]').slice(0, 240); }
function parseTimestamp(value) { const timestamp = typeof value === 'number' ? value : Date.parse(value); if (!Number.isFinite(timestamp)) throw new TypeError('Provider candle timestamp is invalid.'); return Math.floor(timestamp / 60_000) * 60_000; }
function normaliseProviderCandle(raw, instrumentKey = NIFTY_50_INSTRUMENT_KEY) {
  if (!Array.isArray(raw) || raw.length < 5) throw new TypeError('Provider candle row is invalid.');
  const [timestampValue, open, high, low, close, volume, openInterest] = raw;
  const candle = { instrumentKey, timestamp: parseTimestamp(timestampValue), open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: volume == null ? null : Number(volume), openInterest: openInterest == null ? null : Number(openInterest), source: CANDLE_SOURCES.HISTORICAL };
  assertCanonicalCandle(candle);
  return candle;
}

class UpstoxHistoricalClient {
  constructor({ token, fetchImpl = global.fetch, baseUrl = API_BASE } = {}) { this.token = token; this.fetch = fetchImpl; this.baseUrl = baseUrl; }
  async #request(path) {
    if (!this.token) throw new Error('UPSTOX_ANALYTICS_TOKEN is not configured.');
    const response = await this.fetch(`${this.baseUrl}${path}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.token}` } });
    if (!response.ok) throw new Error(`Upstox historical request failed with HTTP ${response.status}.`);
    const body = await response.json();
    const candles = body?.data?.candles;
    if (!Array.isArray(candles)) throw new Error('Upstox historical response did not contain candle data.');
    return candles.map(row => normaliseProviderCandle(row)).sort((a, b) => a.timestamp - b.timestamp);
  }
  intraday(instrumentKey = NIFTY_50_INSTRUMENT_KEY) { return this.#request(INTRADAY_PATH(instrumentKey)); }
  historical({ instrumentKey = NIFTY_50_INSTRUMENT_KEY, fromDate, toDate }) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate || '') || !/^\d{4}-\d{2}-\d{2}$/.test(toDate || '')) throw new TypeError('Historical candle dates must use YYYY-MM-DD.');
    return this.#request(HISTORICAL_PATH(instrumentKey, toDate, fromDate));
  }
  sessionDate(instrumentKey = NIFTY_50_INSTRUMENT_KEY, sessionDate) { return this.historical({ instrumentKey, fromDate: sessionDate, toDate: sessionDate }); }
}
module.exports = { UpstoxHistoricalClient, API_BASE, INTRADAY_PATH, HISTORICAL_PATH, normaliseProviderCandle, parseTimestamp, redactError };
