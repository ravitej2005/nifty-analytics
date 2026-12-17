'use strict';
const test = require('node:test'); const assert = require('node:assert/strict'); const fs = require('node:fs'); const path = require('node:path');

const stylesheet = fs.readFileSync(path.join(__dirname, 'styles.css'), 'utf8');
const documentMarkup = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8');
const app = fs.readFileSync(path.join(__dirname, 'app.js'), 'utf8');
const phoneRule = /@media\(max-width:620px\)\{[\s\S]*@media\(max-width:360px\)/;

test('provides fixed, equal-width, touch-sized primary navigation at phone widths', () => {
  assert.match(stylesheet, phoneRule);
  assert.match(stylesheet, /html,body\{max-width:100%;overflow-x:clip\}/);
  assert.match(stylesheet, /\.app-header nav\{position:fixed;z-index:20;right:0;bottom:0;left:0;display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(stylesheet, /\.nav-link\{display:flex;min-width:0;min-height:48px/);
  assert.match(stylesheet, /\.nav-icon\{display:none\}/);
  assert.match(stylesheet, /\.app-header nav \.nav-link\{display:flex;flex-direction:column;gap:4px;min-height:56px/);
  assert.match(stylesheet, /\.nav-link:focus-visible\{outline:2px solid var\(--amber\)/);
  assert.equal((documentMarkup.match(/class="nav-icon"/g) || []).length, 3);
  assert.match(documentMarkup, /class="nav-link active" data-page="today" aria-current="page"/);
  assert.match(app, /node\.setAttribute\('aria-current', 'page'\); else node\.removeAttribute\('aria-current'\)/);
  for (const page of ['today', 'history', 'status']) assert.match(documentMarkup, new RegExp(`data-page="${page}"`));
});

test('keeps phone actions touch-friendly and gives both charts a compact, recent viewport', () => {
  assert.match(stylesheet, /\.theme-toggle\{width:44px;height:44px/);
  assert.match(stylesheet, /\.quiet-button\{min-height:44px/);
  assert.match(stylesheet, /\.chart-card header\{display:block;padding:17px\}/);
  assert.match(stylesheet, /\.chart-actions\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\);width:100%/);
  assert.match(stylesheet, /\.chart-actions button\{min-width:0;min-height:44px/);
  assert.match(stylesheet, /\.chart-card:not\(\.history-chart-card\) \.chart-actions\{display:flex;justify-content:flex-start\}/);
  assert.match(stylesheet, /\.chart-card:not\(\.history-chart-card\) \.chart-actions #zoom-in,[^}]*\{flex:0 0 48px;width:48px/);
  assert.match(stylesheet, /#chart,#history-chart\{height:clamp\(320px,92vw,390px\)\}/);
  assert.match(stylesheet, /\.history-chart-card \.chart-actions\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
  assert.match(stylesheet, /\.chart-level-legend\{gap:6px/);
  assert.match(stylesheet, /\.notice\.warning\{border-left-color:var\(--amber\);background:var\(--amber-pale\);color:var\(--charcoal\)\}/);
  assert.match(app, /rightPriceScale: \{ visible: true, borderVisible: true, borderColor: palette\.border, textColor: palette\.text, entireTextOnly: true, minimumWidth: compact \? 62 : 98 \}/);
  assert.match(app, /handleScroll: compact \? \{ mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false \} : true/);
  assert.match(app, /handleScale: compact \? \{ mouseWheel: true, pinch: true, axisPressedMouseMove: true, axisDoubleClickReset: true \} : true/);
  assert.match(stylesheet, /#zoom-in::after,[^}]*\{content:"\+"/);
  assert.match(stylesheet, /#zoom-out::after,[^}]*\{content:"−"/);
  assert.match(app, /\['zoom-in', 'Zoom in'\].*\.setAttribute\('aria-label', label\)/);
  assert.match(app, /fontSize: compact \? 11 : 14/);
  assert.match(app, /timeScale: \{ borderColor: palette\.border, timeVisible: true, secondsVisible: false/);
  for (const id of ['chart', 'history-chart', 'zoom-in', 'history-zoom-in']) assert.match(documentMarkup, new RegExp(`id="${id}"`));
});

test('uses readable metric grids and stacked data cards instead of horizontal table scrolling', () => {
  assert.match(stylesheet, /\.summary-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(stylesheet, /\.status-grid,\.history-metrics\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(stylesheet, /\.table-wrap\{margin-top:12px;overflow:visible/);
  assert.match(stylesheet, /\.table-wrap tbody tr\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(stylesheet, /\.mobile-cell-label\{display:none\}/);
  assert.match(stylesheet, /\.mobile-cell-label\{display:block;color:var\(--taupe\)/);
  assert.doesNotMatch(stylesheet, /(?:^|})\s*table\{/);
  assert.doesNotMatch(stylesheet, /@media\(max-width:620px\)[\s\S]*?\.table-wrap\{[^}]*overflow-x:auto/);
  assert.match(app, /<span class="mobile-cell-label">Time<\/span>/);
  assert.match(app, /<span class="mobile-cell-label">Candidate<\/span>/);
  assert.match(stylesheet, /@media\(max-width:360px\)\{[\s\S]*\.summary-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
});

test('formats mobile History as price-led level timelines and aligned OHLC cards', () => {
  assert.match(app, /class="history-level-row \$\{level\.name\[0\] === 'H' \? 'high' : 'low'\}"/);
  assert.match(app, /class="history-level-value">\$\{price\(level\.price\)\}/);
  assert.match(app, /class="history-level-time-value">\$\{time\(level\.candidateTimestamp\)\}/);
  assert.match(app, /id === 'history-candles' \? 'history-candle-row' : ''/);
  assert.match(stylesheet, /#history-page \.table-wrap tbody tr\.history-level-row\{grid-template-areas:"price badge" "candidate confirmed"/);
  assert.match(stylesheet, /#history-page \.table-wrap tbody tr\.history-candle-row\{grid-template-areas:"time time" "open high" "low close"/);
  assert.match(documentMarkup, /id="history-level-timeline"/);
  assert.match(documentMarkup, /id="history-candles"/);
  for (const id of ['zoom-in', 'zoom-out', 'history-zoom-in', 'history-zoom-out']) assert.match(documentMarkup, new RegExp(`id="${id}">Zoom (in|out)<\\/button>`));
});
