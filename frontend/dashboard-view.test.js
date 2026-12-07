'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { marketPresentation } = require('./dashboard-view');

test('presents live transport and recovery as distinct client-facing states', () => {
  assert.equal(marketPresentation({ connection: 'connected', subscription: 'subscribed', service: { state: 'LIVE', recoveryComplete: true } }).state, 'LIVE_RECOVERED');
  assert.equal(marketPresentation({ connection: 'connected', subscription: 'subscribed', service: { state: 'RECOVERY_REQUIRED', recoveryComplete: false, gapCount: 1 } }).state, 'LIVE_RECOVERY_INCOMPLETE');
  assert.equal(marketPresentation({ connection: 'disconnected', service: { state: 'STALE' } }).state, 'STALE');
});
test('presents a closed market honestly while retaining history access messaging', () => {
  const presentation = marketPresentation({ connection: 'disconnected', service: { state: 'MARKET_CLOSED', message: 'NSE market is closed.' } });
  assert.equal(presentation.state, 'MARKET_CLOSED'); assert.match(presentation.detail, /closed/i);
});
test('never uses replay or synthetic data as an unavailable-data fallback', () => {
  const presentation = marketPresentation(null);
  assert.equal(presentation.state, 'UNAVAILABLE'); assert.doesNotMatch(presentation.detail, /replay|demo|synthetic/i);
});
