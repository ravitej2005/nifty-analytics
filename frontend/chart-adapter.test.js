'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const vm = require('node:vm');
const { chartData, formatChartTime, candleForLevel, dataChange, nextBarSpacing, visibleCandleRange, tooltipData } = require('./chart-adapter');

test('loads as a browser script alongside dashboard-view without redeclaring its global binding', () => {
  const context = { window: {} }; vm.createContext(context);
  vm.runInContext(fs.readFileSync(require.resolve('./dashboard-view'), 'utf8'), context);
  vm.runInContext(fs.readFileSync(require.resolve('./chart-adapter'), 'utf8'), context);
  assert.equal(typeof context.window.NiftyAnalyticsChart.chartData, 'function');
  assert.equal(typeof context.window.NiftyAnalyticsDashboardView.marketPresentation, 'function');
});
test('maps only completed analysis OHLC timestamps into Lightweight Charts epoch seconds', () => {
  const mapped = chartData([{ timestamp: Date.UTC(2025, 0, 15, 4, 0), open: 100, high: 105, low: 99, close: 103, volume: null }]);
  assert.deepEqual(mapped, [{ time: 1736913600, open: 100, high: 105, low: 99, close: 103 }]);
});
test('formats UTC epoch seconds as India market time for the chart axis without altering the timestamp', () => {
  const timestamp = Date.UTC(2025, 0, 15, 4, 0) / 1000;
  assert.match(formatChartTime(timestamp), /15 Jan.*09:30/);
  assert.match(formatChartTime(timestamp, true), /09:30/);
  assert.doesNotMatch(formatChartTime(timestamp, true), /Jan/);
  assert.equal(timestamp, Date.UTC(2025, 0, 15, 4, 0) / 1000);
});
test('identifies every confirmed level through its exact source candle, including highs formed in the second minute of a two-minute pair', () => {
  const candles = [
    { timestamp: 120_000, sourceTimestamps: [120_000, 180_000] },
    { timestamp: 240_000, sourceTimestamps: [240_000, 300_000] },
    { timestamp: 360_000, sourceTimestamps: [360_000, 420_000] },
  ];
  assert.equal(candleForLevel(candles, { candidateTimestamp: 120_000 }), candles[0]);
  assert.equal(candleForLevel(candles, { candidateTimestamp: 300_000 }), candles[1]);
  assert.equal(candleForLevel(candles, { candidateTimestamp: 420_000 }), candles[2]);
  assert.equal(candleForLevel(candles, { candidateTimestamp: 480_000 }), null);
});
test('filters invalid OHLC, sorts timestamps, and resolves duplicate 2-minute timestamps for the v4 series contract', () => {
  const mapped = chartData([
    { timestamp: 120_000, open: 103, high: 105, low: 102, close: 104 },
    { timestamp: 0, open: 100, high: 102, low: 99, close: 101 },
    { timestamp: 120_000, open: 104, high: 106, low: 103, close: 105 },
    { timestamp: 60_000, open: 100, high: 99, low: 101, close: 100 },
    { timestamp: null, open: 100, high: 102, low: 99, close: 101 },
  ]);
  assert.deepEqual(mapped, [
    { time: 0, open: 100, high: 102, low: 99, close: 101 },
    { time: 120, open: 104, high: 106, low: 103, close: 105 },
  ]);
});
test('chart zoom changes only viewport bar spacing and never the candle interval/data', () => {
  assert.equal(nextBarSpacing(6, 'in'), 8); assert.equal(nextBarSpacing(2, 'out'), 2); assert.equal(nextBarSpacing(30, 'in'), 30);
});
test('mobile chart viewport keeps a recent, pannable candle window without changing chart data', () => {
  assert.deepEqual(visibleCandleRange(100), { from: 64, to: 102 });
  assert.deepEqual(visibleCandleRange(12), { from: 0, to: 14 });
  assert.deepEqual(visibleCandleRange(100, 20), { from: 80, to: 102 });
  assert.equal(visibleCandleRange(0), null);
});
test('uses incremental updates only for an unchanged valid chart prefix', () => {
  const original = chartData([{ timestamp: 0, open: 100, high: 102, low: 99, close: 101 }]);
  const extended = chartData([...original.map(candle => ({ ...candle, timestamp: candle.time * 1000 })), { timestamp: 120_000, open: 101, high: 103, low: 100, close: 102 }]);
  assert.deepEqual(dataChange(original, extended), { type: 'append', candles: [extended[1]] });
  assert.equal(dataChange(extended, original).type, 'replace');
});
test('crosshair tooltip reports the actual hovered candle and hides unavailable volume', () => {
  assert.deepEqual(tooltipData({ open: 100, high: 102, low: 99, close: 101, volume: null }, 1736913600), { timestamp: 1736913600000, open: 100, high: 102, low: 99, close: 101, volume: null, direction: 'Bullish' });
  assert.equal(tooltipData(null, 1736913600), null);
});
