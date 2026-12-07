'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');

const stylesheet = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const documentMarkup = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const server = fs.readFileSync(path.join(__dirname, '../backend/src/server.js'), 'utf8');

test('restores only the persisted appearance preference before dashboard and login styles load', () => {
  const dashboardBootstrap = /localStorage\.getItem\('nifty-analytics-theme'\)==='dark'\?'dark':'light'/;
  const loginBootstrap = /localStorage\.getItem\(\\'nifty-analytics-theme\\'\)===\\'dark\\'\?\\'dark\\':\\'light\\'/;
  assert.match(documentMarkup, dashboardBootstrap);
  assert.match(server, loginBootstrap);
  assert.match(app, /localStorage\.setItem\('nifty-analytics-theme', next\)/);
});

test('provides dark UI and chart tokens while retaining light as the default theme', () => {
  assert.match(stylesheet, /:root\{\s*color-scheme:light;/);
  assert.match(stylesheet, /:root\[data-theme="dark"\]\{[\s\S]*--ivory:#101b2a;[\s\S]*--paper:#19283a;[\s\S]*--line:#34465a;/);
  assert.match(documentMarkup, /id="theme-toggle"[\s\S]*aria-pressed="false"/);
  assert.match(app, /function applyTheme\(theme, persist = true\)/);
  assert.match(app, /state\.chart\.applyOptions\(chartOptions\(\)\)/);
  assert.match(app, /timeVisible: true, secondsVisible: false/);
});
