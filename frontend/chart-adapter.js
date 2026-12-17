'use strict';

function chartData(candles) {
  if (!Array.isArray(candles)) return [];
  const byTimestamp = new Map();
  for (const candle of candles) {
    const { timestamp, open, high, low, close } = candle || {};
    if (!Number.isFinite(timestamp) || timestamp % 1000 !== 0 || ![open, high, low, close].every(Number.isFinite)) continue;
    if (high < Math.max(open, close) || low > Math.min(open, close) || high < low) continue;
    // Lightweight Charts v4 requires unique, ascending UTC-second times.
    byTimestamp.set(timestamp, { time: timestamp / 1000, open, high, low, close });
  }
  return [...byTimestamp.entries()].sort(([left], [right]) => left - right).map(([, candle]) => candle);
}

function formatChartTime(time, compact = false) {
  const seconds = typeof time === 'number' ? time : time?.timestamp;
  if (!Number.isFinite(seconds)) return '';
  const options = compact
    ? { hour: '2-digit', minute: '2-digit', hour12: false }
    : { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false };
  return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', ...options }).format(new Date(seconds * 1000));
}

function candleForLevel(twoMinuteCandles, level) {
  if (!Array.isArray(twoMinuteCandles) || !Number.isFinite(level?.candidateTimestamp)) return null;
  return twoMinuteCandles.find(candle => candle?.timestamp === level.candidateTimestamp || candle?.sourceTimestamps?.includes(level.candidateTimestamp)) || null;
}

function dataChange(previous, next) {
  if (!previous.length) return { type: next.length ? 'replace' : 'none', candles: next };
  if (!next.length) return { type: 'replace', candles: next };
  const unchangedPrefix = previous.length <= next.length && previous.every((candle, index) => {
    const candidate = next[index]; return candidate && candle.time === candidate.time && candle.open === candidate.open && candle.high === candidate.high && candle.low === candidate.low && candle.close === candidate.close;
  });
  if (!unchangedPrefix) return { type: 'replace', candles: next };
  return { type: previous.length === next.length ? 'none' : 'append', candles: next.slice(previous.length) };
}

function nextBarSpacing(current, direction) {
  const value = Number.isFinite(current) ? current : 6;
  return direction === 'in' ? Math.min(30, value + 2) : Math.max(2, value - 2);
}

function visibleCandleRange(candleCount, visibleBars = 36) {
  if (!Number.isFinite(candleCount) || candleCount < 1) return null;
  const count = Math.floor(candleCount);
  const bars = Number.isFinite(visibleBars) ? Math.max(1, Math.floor(visibleBars)) : 36;
  return { from: Math.max(0, count - bars), to: count + 2 };
}

function tooltipData(point, epochSeconds) {
  if (!point || !Number.isFinite(epochSeconds)) return null;
  return { timestamp: epochSeconds * 1000, open: point.open, high: point.high, low: point.low, close: point.close, volume: Number.isFinite(point.volume) && point.volume > 0 ? point.volume : null, direction: point.close >= point.open ? 'Bullish' : 'Bearish' };
}

const chartAdapterApi = { chartData, formatChartTime, candleForLevel, dataChange, nextBarSpacing, visibleCandleRange, tooltipData };
if (typeof module !== 'undefined' && module.exports) module.exports = chartAdapterApi;
if (typeof window !== 'undefined') window.NiftyAnalyticsChart = chartAdapterApi;
