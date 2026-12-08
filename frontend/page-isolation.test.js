'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');

const stylesheet = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const documentMarkup = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');

test('keeps every inactive page hidden and enables History grid layout only while active', () => {
  assert.match(stylesheet, /\.page\{display:none\}/);
  assert.match(stylesheet, /\.page\.active\{display:block\}/);
  assert.match(stylesheet, /\.page-stack\{gap:18px;padding-top:28px\}/);
  assert.match(stylesheet, /\.page-stack\.active\{display:grid\}/);
});

test('defines Today, History, and Data Status as one sibling page section each', () => {
  for (const pageId of ['today-page', 'history-page', 'status-page']) assert.equal((documentMarkup.match(new RegExp(`id="${pageId}"`, 'g')) || []).length, 1);
});

test('labels Today with its India calendar date and never treats History as its source', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(documentMarkup, /id="today-date"/);
  assert.match(app, /state\.live\?\.sessionDate === today \? state\.live : null/);
  assert.match(app, /function todayLive\(\) \{ return state\.live\?\.sessionDate === istDate\(Date\.now\(\)\) \? state\.live : null; \}/);
  assert.match(app, /new Intl\.DateTimeFormat\('en-CA', \{ timeZone: 'Asia\/Kolkata'/);
});

test('uses one accessible selector for locally retained History dates', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(documentMarkup, /id="session-select"/);
  assert.match(documentMarkup, /latest 30 India calendar days/);
  assert.match(app, /select\.onchange = \(\) => \{ if \(select\.value\) loadHistory\(select\.value\); \}/);
  assert.doesNotMatch(app, /session-button/);
});

test('keeps the untouched Today chart fitted while allowing manual navigation to pause following', () => {
  const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
  assert.match(app, /change\.type !== 'none' && state\.atLive/);
  assert.match(app, /state\.chart\.timeScale\(\)\.fitContent\(\); state\.chartFitted = true/);
  assert.match(app, /container\.addEventListener\('pointerdown', beginManualChartNavigation\)/);
  assert.match(app, /container\.addEventListener\('wheel', beginManualChartNavigation/);
  assert.match(app, /container\.addEventListener\('touchstart', beginManualChartNavigation/);
  assert.match(app, /el\('return-live'\)\.onclick = \(\) => \{ state\.atLive = true; state\.chart\?\.timeScale\(\)\.fitContent\(\); \}/);
  assert.match(app, /c\.sourceTimestamps\?\.includes\(state\.selectedLevelTimestamp\)/);
});
