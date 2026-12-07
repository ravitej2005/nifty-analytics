'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { MarketDataService, SERVICE_STATES } = require('./market-data-service');
const { LiveAnalysisSession } = require('./live-analysis-session');
const { createMarketDataStatus } = require('./status');
const { NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES } = require('./contracts');
const START = Date.UTC(2025, 0, 15, 3, 45);
const candle = (minute, price = 100, source = CANDLE_SOURCES.HISTORICAL) => ({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: START + minute * 60_000, open: price, high: price + 1, low: price - 1, close: price, volume: null, openInterest: null, source });
function fakeStore() { const rows = new Map(); return { opened: 0, closed: 0, gaps: [], open() { this.opened += 1; }, close() { this.closed += 1; }, listSessions() { return [{ sessionDate: '2025-01-15' }]; }, listCandles() { return [...rows.values()].sort((a, b) => a.timestamp - b.timestamp).map(item => ({ ...item, completed: true })); }, reconcileCandles({ candles, expectedTimestamps }) { for (const item of candles) { const previous = rows.get(item.timestamp); if (!previous || item.source === CANDLE_SOURCES.HISTORICAL) rows.set(item.timestamp, item); } this.gaps = expectedTimestamps.filter(timestamp => !rows.has(timestamp)).map(timestamp => ({ timestamp })); return [...rows.values()].sort((a, b) => a.timestamp - b.timestamp).map(item => ({ ...item, completed: true })); }, listGaps() { return this.gaps; }, saveCheckpoint(checkpoint) { this.checkpoint = checkpoint; } }; }
function serviceFixture({ enabled = true, historical = Array.from({ length: 15 }, (_, minute) => candle(minute)), now = () => START + 15 * 60_000, setTimer = () => ({}) } = {}) { const status = createMarketDataStatus(); const store = fakeStore(); const session = new LiveAnalysisSession(); const client = { connects: 0, disconnects: 0, async connect() { this.connects += 1; }, disconnect() { this.disconnects += 1; } }; const historicalClient = { calls: 0, async intraday() { this.calls += 1; return historical; } }; const service = new MarketDataService({ store, session, client, historicalClient, status, activationConfirmed: enabled, providerPermissionConfirmed: enabled, now, setTimer }); return { service, status, store, session, client, historicalClient }; }
test('disabled gates make zero provider and socket calls while opening storage for private History access', async () => { const { service, client, historicalClient, store, status } = serviceFixture({ enabled: false }); await service.start(); assert.equal(store.opened, 1); assert.equal(client.connects, 0); assert.equal(historicalClient.calls, 0); assert.equal(status.publicSnapshot().service.state, SERVICE_STATES.DISCONNECTED); await service.stop(); assert.equal(client.disconnects, 1); });
test('market-closed lifecycle reconstructs the most recent persisted canonical session without provider calls', async () => { const fixture = serviceFixture({ enabled: false }); fixture.store.reconcileCandles({ candles: Array.from({ length: 15 }, (_, minute) => candle(minute)), expectedTimestamps: [] }); await fixture.service.start(); const snapshot = fixture.session.publicSnapshot(); assert.equal(snapshot.sessionClosed, true); assert.equal(snapshot.analysis.openingReferenceStatus, 'complete'); assert.equal(fixture.client.connects, 0); assert.equal(fixture.historicalClient.calls, 0); await fixture.service.stop(); });
test('after close retains canonical session while reporting MARKET_CLOSED instead of live', async () => { const fixture = serviceFixture(); await fixture.service.start(); assert.equal(fixture.service.closeSessionIfPast(START + 376 * 60_000), true); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED); assert.equal(fixture.session.publicSnapshot().sessionClosed, true); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles.length, 15); await fixture.service.stop(); });
test('startup recovers 09:15 reference from history before publishing recovered state', async () => { const { service, session, status, client } = serviceFixture(); await service.start(); assert.equal(client.connects, 1); assert.equal(session.publicSnapshot().analysis.openingReferenceStatus, 'complete'); assert.equal(status.publicSnapshot().service.recoveryComplete, true); await service.stop(); });
test('missing opening minute is recorded as a safe bounded gap list and keeps recovery incomplete despite live ticks', async () => { const historical = Array.from({ length: 15 }, (_, minute) => candle(minute)).filter(item => item.timestamp !== START + 7 * 60_000); const { service, session, store, status } = serviceFixture({ historical }); status.recordDecoded({ timestamp: START + 15 * 60_000 + 1_000, price: 101 }); await service.start(); const snapshot = status.publicSnapshot(); assert.equal(session.publicSnapshot().analysis.openingReferenceStatus, 'incomplete'); assert.equal(store.gaps.some(gap => gap.timestamp === START + 7 * 60_000), true); assert.equal(snapshot.lastMarketTimestamp, new Date(START + 15 * 60_000 + 1_000).toISOString()); assert.equal(snapshot.service.recoveryComplete, false); assert.equal(snapshot.service.state, SERVICE_STATES.RECOVERY_REQUIRED); assert.deepEqual(snapshot.service.missingMinuteTimestamps, [START + 7 * 60_000]); await service.stop(); });
test('buffered live candles reconcile without duplicates and historical candle wins overlap', async () => { const fixture = serviceFixture({ historical: [candle(0, 105), ...Array.from({ length: 14 }, (_, index) => candle(index + 1, 100))] }); fixture.client.connect = async () => { fixture.client.connects += 1; await fixture.service.acceptLiveCandle(candle(0, 100, CANDLE_SOURCES.LIVE)); }; await fixture.service.start(); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles[0].close, 105); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles.length, 15); await fixture.service.stop(); });
test('reconnection and detected gaps schedule manager-owned recovery without duplicate timers', async () => { const timers = []; const { service, status } = serviceFixture({ historical: [], setTimer: task => { const timer = { task }; timers.push(timer); return timer; } }); await service.start(); assert.equal(timers.length, 1); await service.handleUnexpectedDisconnect(); await service.handleUnexpectedDisconnect(); assert.equal(timers.length, 1); assert.equal(status.publicSnapshot().service.state, SERVICE_STATES.STALE); await service.stop(); });
test('drops out-of-session live-derived candles before persistence and analysis rebuild', async () => { const { service, session } = serviceFixture(); await service.start(); await service.acceptLiveCandle({ ...candle(0, 100, CANDLE_SOURCES.LIVE), timestamp: START - 60_000 }); assert.equal(session.publicSnapshot().oneMinuteCandles.some(item => item.timestamp === START - 60_000), false); await service.stop(); });
test('later-minute live finalization persists while a historical recovery is in flight and restores sequential analysis', async () => {
  let resolveHistorical;
  const pendingHistorical = new Promise(resolve => { resolveHistorical = resolve; });
  const status = createMarketDataStatus(); const store = fakeStore(); const session = new LiveAnalysisSession();
  const client = { async connect() {}, disconnect() {} };
  const service = new MarketDataService({ store, session, client, historicalClient: { intraday: async () => pendingHistorical }, status, activationConfirmed: true, providerPermissionConfirmed: true, now: () => START + 17 * 60_000, setTimer: () => ({}) });
  const starting = service.start();
  await Promise.resolve();
  await service.acceptLiveCandle(candle(15, 115, CANDLE_SOURCES.LIVE));
  await service.acceptLiveCandle(candle(16, 116, CANDLE_SOURCES.LIVE));
  resolveHistorical(Array.from({ length: 15 }, (_, minute) => candle(minute)));
  await starting;
  const snapshot = session.publicSnapshot();
  assert.equal(snapshot.latestCompletedOneMinute.timestamp, START + 16 * 60_000);
  assert.equal(snapshot.oneMinuteCandles.length, 17);
  assert.equal(snapshot.latestCompletedTwoMinute.timestamp, START + 15 * 60_000);
  await service.stop();
});
test('a live-finalized missing minute resolves its gap and recovery completion stays stable without new gaps', async () => {
  const historical = Array.from({ length: 17 }, (_, minute) => candle(minute)).filter(item => item.timestamp !== START + 15 * 60_000);
  const timers = [];
  let currentTime = START + 16 * 60_000;
  const fixture = serviceFixture({ historical, now: () => currentTime, setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } });
  await fixture.service.start();
  assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.RECOVERY_REQUIRED);
  assert.deepEqual(fixture.status.publicSnapshot().service.missingMinuteTimestamps, [START + 15 * 60_000]);
  await fixture.service.acceptLiveCandle(candle(15, 115, CANDLE_SOURCES.LIVE));
  const recovered = fixture.status.publicSnapshot();
  assert.equal(recovered.service.gapCount, 0);
  assert.equal(recovered.service.recoveryComplete, true);
  assert.equal(recovered.service.state, SERVICE_STATES.LIVE);
  assert.equal(fixture.session.publicSnapshot().latestCompletedTwoMinute, null);
  currentTime = START + 17 * 60_000;
  await fixture.service.acceptLiveCandle(candle(16, 116, CANDLE_SOURCES.LIVE));
  // The shared engine timestamps each 2-minute candle at its 09:30-aligned
  // pair start: finalized 09:30 + 09:31 produces the 09:30 candle.
  assert.equal(fixture.session.publicSnapshot().latestCompletedTwoMinute.timestamp, START + 15 * 60_000);
  assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.LIVE);
  assert.equal(fixture.status.publicSnapshot().service.recoveryComplete, true);
  await fixture.service.stop();
});
test('does not discard a finalized live candle when recovery cutoff is behind its provider-finalized minute', async () => {
  let currentTime = START + 16 * 60_000;
  let resolveHistorical;
  const pendingHistorical = new Promise(resolve => { resolveHistorical = resolve; });
  const status = createMarketDataStatus({ now: () => currentTime }); const store = fakeStore(); const session = new LiveAnalysisSession();
  const service = new MarketDataService({ store, session, client: { async connect() {}, disconnect() {} }, historicalClient: { intraday: async () => pendingHistorical }, status, activationConfirmed: true, providerPermissionConfirmed: true, now: () => currentTime, setTimer: () => ({}) });
  const starting = service.start();
  await Promise.resolve();
  await service.acceptLiveCandle(candle(16, 116, CANDLE_SOURCES.LIVE));
  resolveHistorical(Array.from({ length: 16 }, (_, minute) => candle(minute)));
  await starting;
  const snapshot = session.publicSnapshot();
  assert.equal(snapshot.latestCompletedOneMinute.timestamp, START + 16 * 60_000);
  assert.equal(status.publicSnapshot().latestFinalizedCandleTimestamp, START + 16 * 60_000);
  await service.stop();
});
test('unavailable historical gaps retry with bounded backoff and remain visible', async () => {
  const timers = [];
  const fixture = serviceFixture({ historical: [], setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } });
  fixture.service.maxRecoveryDelayMs = 9_000;
  await fixture.service.start();
  assert.equal(timers.length, 1); assert.equal(timers[0].delay, 5_000);
  await timers.shift().task();
  assert.equal(timers.length, 1); assert.equal(timers[0].delay, 9_000);
  assert.equal(fixture.status.publicSnapshot().service.recoveryComplete, false);
  assert.ok(fixture.status.publicSnapshot().service.gapCount > 0);
  await fixture.service.stop();
});
test('start and shutdown are idempotent; shutdown disconnects before storage closes', async () => { const { service, client, store } = serviceFixture(); const order = []; client.disconnect = () => { order.push('disconnect'); client.disconnects += 1; }; store.close = () => { order.push('close'); store.closed += 1; }; await service.start(); await service.start(); assert.equal(client.connects, 1); await service.stop(); await service.stop(); assert.deepEqual(order, ['disconnect', 'close']); });
