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
