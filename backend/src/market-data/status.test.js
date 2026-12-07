'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMarketDataStatus } = require('./status');

test('never reports LIVE before a decoded subscribed message', () => {
  const status = createMarketDataStatus();
  status.update({ connection: 'connected', subscription: 'subscribed', decoder: 'ready' });
  assert.equal(status.publicSnapshot().state, 'CONNECTING');
  status.recordDecoded({ timestamp: Date.UTC(2025, 0, 15, 3, 45), price: 23600 });
  assert.equal(status.publicSnapshot().state, 'LIVE');
  status.update({ connection: 'disconnected' });
  status.update({ connection: 'connected', subscription: 'subscribed' });
  assert.equal(status.publicSnapshot().state, 'CONNECTING');
});

test('exposes only safe unfinished-minute and bounded missing-gap observability data', () => {
  const status = createMarketDataStatus();
  status.updateCurrentUnfinishedCandle({ timestamp: Date.UTC(2025, 0, 15, 3, 45), open: 100, high: 102, low: 99, close: 101, volume: null, completed: true, providerUrl: 'wss://private.example/secret' });
  status.updateService({ gapCount: 14, missingMinuteTimestamps: Array.from({ length: 14 }, (_, index) => Date.UTC(2025, 0, 15, 3, 45) + index * 60_000).reverse() });
  const snapshot = status.publicSnapshot();
  assert.deepEqual(snapshot.currentUnfinishedCandle, { timestamp: Date.UTC(2025, 0, 15, 3, 45), open: 100, high: 102, low: 99, close: 101, volume: null, completed: false });
  assert.equal(snapshot.service.gapCount, 14);
  assert.equal(snapshot.service.missingMinuteTimestamps.length, 12);
  assert.deepEqual(snapshot.service.missingMinuteTimestamps, [...snapshot.service.missingMinuteTimestamps].sort((a, b) => a - b));
  assert.equal(JSON.stringify(snapshot).includes('private.example'), false);
});

test('calculates safe freshness from canonical and accepted provider timestamps without treating connection as a tick', () => {
  const current = Date.UTC(2025, 0, 15, 8, 42, 30);
  const status = createMarketDataStatus({ now: () => current });
  status.update({ connection: 'connected', subscription: 'subscribed' });
  assert.equal(status.publicSnapshot().freshness.tickAgeMs, null);
  status.recordDecoded({ timestamp: current - 7_000, price: 23650 });
  status.updateCanonicalProgress({ latestFinalizedCandleTimestamp: current - 90_000, latestAnalysisCandleTimestamp: current - 270_000 });
  const snapshot = status.publicSnapshot();
  assert.equal(snapshot.freshness.tickAgeMs, 7_000);
  assert.equal(snapshot.freshness.finalizedCandleAgeMs, 90_000);
  assert.equal(snapshot.freshness.analysisCandleAgeMs, 270_000);
});

test('public status contains diagnostics but no credentials or provider URLs', () => {
  const status = createMarketDataStatus();
  status.recordMessage();
  status.recordInvalidMessage();
  status.recordReconnect({ attempt: 2, nextReconnectAt: '2025-01-15T03:46:00.000Z' });
  const snapshot = status.publicSnapshot();
  assert.equal(snapshot.messageCount, 1);
  assert.equal(snapshot.invalidMessageCount, 1);
  assert.equal(snapshot.reconnectAttempt, 2);
  assert.equal(snapshot.lastPrice, null);
  assert.equal(snapshot.lastMarketTimestamp, null);
  status.update({ connection: 'connected', subscription: 'subscribed' });
  status.recordDecoded({ timestamp: Date.UTC(2025, 0, 15, 3, 45), price: 23650.25 });
  assert.equal(status.publicSnapshot().lastPrice, 23650.25);
  assert.equal(status.publicSnapshot().lastMarketTimestamp, '2025-01-15T03:45:00.000Z');
  assert.equal(JSON.stringify(snapshot).match(/token|authorization.*bearer|wss:/i), null);
  status.recordError('connection failed wss://private.example/one-time-secret?access_token=query-secret Bearer server-only-token Basic basic-secret token=plain-secret');
  const redacted = JSON.stringify(status.publicSnapshot());
  assert.equal(redacted.includes('one-time-secret'), false);
  assert.equal(redacted.includes('server-only-token'), false);
  assert.equal(redacted.includes('query-secret'), false);
  assert.equal(redacted.includes('basic-secret'), false);
  assert.equal(redacted.includes('plain-secret'), false);
});
