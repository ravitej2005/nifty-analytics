'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');

const stylesheet = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const documentMarkup = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');

test('keeps every inactive page hidden and enables History grid layout only while active', () => {
  assert.match(stylesheet, /\.page\{display:none\}/);
  assert.match(stylesheet, /\.page\.active\{display:block\}/);
  assert.match(stylesheet, /\.page-stack\{gap:18px;padding-top:28px\}/);
  assert.match(stylesheet, /\.page-stack\.active\{display:grid\}/);
});

test('defines Today, History, and Data Status as one sibling page section each', () => {
  for (const pageId of ['today-page', 'history-page', 'status-page']) assert.equal((documentMarkup.match(new RegExp(`id="${pageId}"`, 'g')) || []).length, 1);
});

test('makes unresolved recovery gaps visually prominent and announces them to assistive technology', () => {
  assert.match(app, /gapNotice\.classList\.toggle\('warning', hasGaps\)/);
  assert.match(app, /gapNotice\.setAttribute\('role', hasGaps \? 'alert' : 'status'\)/);
});

test('labels Today with its India calendar date and never treats History as its source', () => {
  assert.match(documentMarkup, /id="today-date"/);
  assert.match(app, /state\.live\?\.sessionDate === today \? state\.live : null/);
  assert.match(app, /function todayLive\(\) \{ return state\.live\?\.sessionDate === istDate\(Date\.now\(\)\) \? state\.live : null; \}/);
  assert.match(app, /new Intl\.DateTimeFormat\('en-CA', \{ timeZone: 'Asia\/Kolkata'/);
});

test('uses one accessible selector for locally retained History dates', () => {
  assert.match(documentMarkup, /id="session-select"/);
  assert.match(documentMarkup, /latest 30 India calendar days/);
  assert.match(app, /select\.onchange = \(\) => \{ if \(select\.value\) loadHistory\(select\.value\); \}/);
  assert.doesNotMatch(app, /session-button/);
});

test('keeps the untouched Today chart fitted while allowing manual navigation to pause following', () => {
  assert.match(app, /change\.type !== 'none' && state\.atLive/);
  assert.match(app, /fitChartViewport\(state\.chart, candles\); state\.chartFitted = true/);
  assert.match(app, /function fitChartViewport\(chart, candles\)/);
  assert.match(app, /visibleCandleRange\(candles\.length\)/);
  assert.match(app, /container\.addEventListener\('pointerdown', beginManualChartNavigation\)/);
  assert.match(app, /container\.addEventListener\('wheel', beginManualChartNavigation/);
  assert.match(app, /container\.addEventListener\('touchstart', beginManualChartNavigation/);
  assert.match(app, /el\('return-live'\)\.onclick = \(\) => \{ state\.atLive = true; fitChartViewport\(state\.chart, state\.chartCandles\); \}/);
  assert.match(app, /c\.sourceTimestamps\?\.includes\(state\.selectedLevelTimestamp\)/);
});

test('uses a dedicated History chart with actual opening references and never aliases Today chart state', () => {
  for (const id of ['history-chart', 'history-chart-tooltip', 'history-reference-high', 'history-reference-low', 'history-fit-chart', 'history-zoom-in', 'history-zoom-out']) assert.match(documentMarkup, new RegExp(`id="${id}"`));
  assert.match(app, /historyChart: null, historySeries: null, historyLevels: \[\]/);
  assert.match(app, /function updateHistoryChart\(history\)/);
  assert.match(app, /state\.historySeries\.setData\(candles\)/);
  assert.match(app, /line\(analysis\?\.opening\?\.high, 'Reference high', palette\.reference, LightweightCharts\.LineStyle\.Dashed\)/); assert.match(app, /line\(analysis\?\.opening\?\.low, 'Reference low', palette\.reference, LightweightCharts\.LineStyle\.Dashed\)/); assert.match(app, /\(analysis\?\.confirmedLevels \|\| \[\]\)\.forEach\(level => line\(level\.price/);
  assert.match(app, /if \(analysis\?\.pendingHigh\) line\(analysis\.pendingHigh\.price, 'Pending high', palette\.pending, LightweightCharts\.LineStyle\.LargeDashed\)/);
  assert.match(app, /if \(analysis\?\.pendingLow\) line\(analysis\.pendingLow\.price, 'Pending low', palette\.pending, LightweightCharts\.LineStyle\.LargeDashed\)/);
  assert.match(app, /state\.historyLevels\.forEach\(line => state\.historySeries\.removePriceLine\(line\)\)/);
  assert.match(app, /const generation = \+\+state\.historyGeneration/);
  assert.match(app, /generation !== state\.historyGeneration/);
  assert.match(app, /chartData\(history\?\.analysis\?\.twoMinute \|\| \[\]\)/);
  assert.match(stylesheet, /#chart,#history-chart\{height:500px;width:100%\}/);
  assert.match(app, /if \(candles\.length\) fitChartViewport\(state\.historyChart, candles\)/);
});
