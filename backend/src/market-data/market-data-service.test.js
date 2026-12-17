'use strict';
const test = require('node:test'); const assert = require('node:assert/strict');
const { MarketDataService, SERVICE_STATES, exchangeStatusValue, nseTiming } = require('./market-data-service');
const { LiveAnalysisSession } = require('./live-analysis-session');
const { createMarketDataStatus } = require('./status');
const { NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES } = require('./contracts');
const START = Date.UTC(2025, 0, 15, 3, 45);
const candle = (minute, price = 100, source = CANDLE_SOURCES.HISTORICAL) => ({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: START + minute * 60_000, open: price, high: price + 1, low: price - 1, close: price, volume: null, openInterest: null, source });
function fakeStore() { const rows = new Map(); const sessionDates = new Set(); return { opened: 0, closed: 0, gaps: [], prunes: [], open() { this.opened += 1; }, close() { this.closed += 1; }, pruneSessionsBefore(request) { this.prunes.push(request); return { ...request, deletedSessionDates: [] }; }, listSessions() { return [...sessionDates].sort().reverse().map(sessionDate => ({ sessionDate })); }, listCandles({ sessionDate } = {}) { return [...rows.values()].filter(item => !sessionDate || item.sessionDate === sessionDate).sort((left, right) => left.timestamp - right.timestamp).map(item => ({ ...item, completed: true })); }, reconcileCandles({ sessionDate, candles, expectedTimestamps }) { sessionDates.add(sessionDate); for (const item of candles) { const previous = rows.get(`${sessionDate}:${item.timestamp}`); if (!previous || item.source === CANDLE_SOURCES.HISTORICAL) rows.set(`${sessionDate}:${item.timestamp}`, { ...item, sessionDate }); } this.gaps = expectedTimestamps.filter(timestamp => !rows.has(`${sessionDate}:${timestamp}`)).map(timestamp => ({ timestamp })); return this.listCandles({ sessionDate }); }, listGaps() { return this.gaps; }, saveCheckpoint(checkpoint) { this.checkpoint = checkpoint; } }; }
function serviceFixture({ enabled = true, historical = Array.from({ length: 15 }, (_, minute) => candle(minute)), now = () => START + 15 * 60_000, setTimer = () => ({}), marketInformationClient = null } = {}) { const status = createMarketDataStatus({ now }); const store = fakeStore(); const session = new LiveAnalysisSession({ now }); const client = { connects: 0, disconnects: 0, async connect() { this.connects += 1; }, disconnect() { this.disconnects += 1; } }; const historicalClient = { calls: 0, sessionDateCalls: 0, async intraday() { this.calls += 1; return historical; }, async sessionDate(_instrumentKey, sessionDate) { this.calls += 1; this.sessionDateCalls += 1; this.lastSessionDate = sessionDate; return historical; } }; const service = new MarketDataService({ store, session, client, historicalClient, marketInformationClient, status, activationConfirmed: enabled, providerPermissionConfirmed: enabled, now, setTimer }); return { service, status, store, session, client, historicalClient }; }
test('startup retention is local-only and keeps disabled provider gates at zero calls', async () => { const { service, client, historicalClient, store, status } = serviceFixture({ enabled: false }); await service.start(); assert.equal(store.opened, 1); assert.equal(store.prunes.length, 1); assert.equal(client.connects, 0); assert.equal(historicalClient.calls, 0); assert.equal(status.publicSnapshot().service.state, SERVICE_STATES.DISCONNECTED); await service.stop(); assert.equal(client.disconnects, 1); });
test('defers retention cleanup during recovery and completes it after reconciliation', async () => { let resolveHistorical; const historical = new Promise(resolve => { resolveHistorical = resolve; }); const fixture = serviceFixture({ historical }); const starting = fixture.service.start(); await Promise.resolve(); assert.equal(fixture.store.prunes.length, 1); resolveHistorical(Array.from({ length: 15 }, (_, minute) => candle(minute))); await starting; assert.equal(fixture.store.prunes.length, 2); await fixture.service.stop(); });
test('retention cleanup failure records an error without preventing service startup', async () => { const fixture = serviceFixture({ enabled: false }); fixture.store.pruneSessionsBefore = () => { throw new Error('retention unavailable'); }; await fixture.service.start(); assert.equal(fixture.store.opened, 1); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.DISCONNECTED); assert.match(fixture.status.publicSnapshot().lastError, /retention unavailable/); await fixture.service.stop(); });
test('a new IST calendar date never restores yesterday’s persisted session into Today while History retains it', async () => { const today = START + 24 * 60 * 60_000; const fixture = serviceFixture({ enabled: false, now: () => today }); fixture.store.reconcileCandles({ sessionDate: '2025-01-15', candles: Array.from({ length: 15 }, (_, minute) => candle(minute)), expectedTimestamps: [] }); await fixture.service.start(); const snapshot = fixture.session.publicSnapshot(); assert.equal(snapshot.actualDataQualified, false); assert.equal(snapshot.sessionDate, '2025-01-16'); assert.equal(fixture.store.listSessions().map(session => session.sessionDate).includes('2025-01-15'), true); assert.equal(fixture.client.connects, 0); assert.equal(fixture.historicalClient.calls, 0); await fixture.service.stop(); });
test('after close retains current-date canonical data through midnight while reporting MARKET_CLOSED', async () => { const fixture = serviceFixture(); await fixture.service.start(); assert.equal(fixture.service.closeSessionIfPast(START + 376 * 60_000), true); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED); assert.equal(fixture.session.publicSnapshot().sessionClosed, true); assert.equal(fixture.session.publicSnapshot().sessionDate, '2025-01-15'); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles.length, 15); await fixture.service.stop(); });
test('midnight IST resets Today and schedules current-date recovery without deleting prior History', async () => { let currentTime = START + 20 * 60_000; const timers = []; const fixture = serviceFixture({ now: () => currentTime, setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } }); await fixture.service.start(); const midnight = timers.find(timer => timer.delay > 10 * 60 * 60_000); assert.ok(midnight); currentTime = START + 24 * 60 * 60_000; await midnight.task(); const snapshot = fixture.session.publicSnapshot(); assert.equal(snapshot.actualDataQualified, false); assert.equal(snapshot.sessionDate, '2025-01-16'); assert.equal(fixture.store.prunes.length >= 2, true); assert.equal(fixture.store.listSessions().some(session => session.sessionDate === '2025-01-15'), true); await fixture.service.stop(); });
test('before current-day market open waits without socket, historical, or market-information requests', async () => { const beforeOpen = START + 24 * 60 * 60_000 - 60_000; const timers = []; const marketInformationClient = { calls: 0, async exchangeStatus() { this.calls += 1; }, async timings() { this.calls += 1; } }; const fixture = serviceFixture({ now: () => beforeOpen, marketInformationClient, setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } }); await fixture.service.start(); assert.equal(fixture.session.publicSnapshot().actualDataQualified, false); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.WAITING_FOR_MARKET); assert.equal(fixture.client.connects, 0); assert.equal(fixture.historicalClient.calls, 0); assert.equal(marketInformationClient.calls, 0); assert.ok(timers.some(timer => timer.delay === 60_000)); await fixture.service.stop(); });
test('weekend or holiday leaves Today empty rather than substituting a prior session', async () => { const fixture = serviceFixture({ marketInformationClient: { async exchangeStatus() { return { status: 'success', data: { exchange: 'NSE', status: 'NORMAL_CLOSE' } }; }, async timings() { return { status: 'success', data: [] }; } } }); fixture.store.reconcileCandles({ sessionDate: '2025-01-14', candles: Array.from({ length: 15 }, (_, minute) => candle(minute)), expectedTimestamps: [] }); await fixture.service.start(); assert.equal(fixture.session.publicSnapshot().actualDataQualified, false); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED); assert.equal(fixture.historicalClient.calls, 0); await fixture.service.stop(); });
test('parses only documented NSE fields and honors offset/epoch timing windows', () => { assert.equal(exchangeStatusValue({ status: 'success', data: { exchange: 'NSE', status: 'NORMAL_OPEN', note: 'closed elsewhere' } }), 'NORMAL_OPEN'); assert.equal(exchangeStatusValue({ data: { status: 42 } }), null); const timing = nseTiming({ data: [{ exchange: 'BSE', start_time: 1, end_time: 2 }, { exchange: 'NSE', start_time: '2025-01-15T09:15:00+05:30', end_time: '2025-01-15T15:30:00+05:30' }] }); assert.deepEqual(timing, { known: true, timing: { start: START, end: START + 375 * 60_000 } }); assert.deepEqual(nseTiming({ data: [] }), { known: true, timing: null }); assert.deepEqual(nseTiming({ unexpected: true }), { known: false, timing: null }); });
test('missing, delayed, malformed, or unexpected market information retries without falsely reporting MARKET_CLOSED', async () => { const timers = []; const fixture = serviceFixture({ marketInformationClient: { async exchangeStatus() { return { status: 'success', data: { exchange: 'NSE', status: 'NORMAL_OPEN' } }; }, async timings() { return { unexpected: true }; } }, setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } }); await fixture.service.start(); assert.equal(fixture.client.connects, 1); await fixture.service.stop(); const failing = serviceFixture({ marketInformationClient: { async exchangeStatus() { throw new Error('delayed'); }, async timings() { return {}; } }, setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } }); await failing.service.start(); assert.equal(failing.status.publicSnapshot().service.state, SERVICE_STATES.RECOVERY_REQUIRED); assert.notEqual(failing.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED); await failing.service.stop(); });
test('regular IST lifecycle opens at 09:15, backfills at 09:17 and 09:30, and reconciles after 15:30 through intraday', async () => { const times = [0, 2, 15].map(minute => START + minute * 60_000); for (const current of times) { const fixture = serviceFixture({ now: () => current }); await fixture.service.start(); assert.equal(fixture.client.connects, 1); assert.equal(fixture.historicalClient.calls, 1); await fixture.service.stop(); } const closing = serviceFixture({ now: () => START + 375 * 60_000, historical: Array.from({ length: 375 }, (_, minute) => candle(minute)) }); await closing.service.start(); assert.equal(closing.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED); assert.equal(closing.client.connects, 0); assert.equal(closing.historicalClient.calls, 1); assert.equal(closing.historicalClient.sessionDateCalls, 0); assert.equal(closing.session.publicSnapshot().sessionClosed, true); await closing.service.stop(); });
test('post-close current-day intraday recovery filters 10 out-of-session rows, sorts descending provider output, and rebuilds 375 canonical candles', async () => {
  const regular = Array.from({ length: 375 }, (_, minute) => candle(minute, 100 + minute / 10));
  // A post-opening strict high creates H1 after five later complete pairs,
  // demonstrating that the recovered canonical sequence drives shared analysis.
  regular[15] = { ...regular[15], high: 200, close: 150 };
  const afterClose = Array.from({ length: 10 }, (_, index) => ({ ...candle(375 + index, 200 + index), timestamp: START + (375 + index) * 60_000 }));
  const fixture = serviceFixture({ now: () => START + 376 * 60_000, historical: [...afterClose, ...regular].reverse() });
  await fixture.service.start();
  const snapshot = fixture.session.publicSnapshot(); const persisted = fixture.store.listCandles({ sessionDate: '2025-01-15' });
  assert.equal(fixture.historicalClient.calls, 1); assert.equal(fixture.historicalClient.sessionDateCalls, 0); assert.equal(fixture.client.connects, 0);
  assert.equal(snapshot.sessionClosed, true); assert.equal(snapshot.oneMinuteCandles.length, 375); assert.equal(persisted.length, 375);
  assert.equal(persisted[0].timestamp, START); assert.equal(persisted.at(-1).timestamp, START + 374 * 60_000); assert.equal(persisted.some(item => item.timestamp >= START + 375 * 60_000), false);
  assert.equal(snapshot.analysis.openingReferenceStatus, 'complete'); assert.equal(snapshot.analysis.opening.high, 102.4); assert.equal(snapshot.analysis.opening.low, 99);
  assert.equal(snapshot.analysis.twoMinute.length, 180); assert.equal(snapshot.analysis.twoMinute[0].timestamp, START + 15 * 60_000); assert.equal(snapshot.analysis.highs[0]?.price, 200);
  assert.equal(fixture.status.publicSnapshot().service.recoveryComplete, true); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.MARKET_CLOSED);
  await fixture.service.recoverAndConnect(); assert.equal(fixture.store.listCandles({ sessionDate: '2025-01-15' }).length, 375);
  await fixture.service.stop();
});
test('post-close missing provider candles remain durable gaps and never report a completed recovery', async () => {
  const historical = Array.from({ length: 375 }, (_, minute) => candle(minute)).filter(item => item.timestamp !== START + 7 * 60_000);
  const fixture = serviceFixture({ now: () => START + 376 * 60_000, historical });
  await fixture.service.start();
  assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.RECOVERY_REQUIRED);
  assert.equal(fixture.status.publicSnapshot().service.recoveryComplete, false);
  assert.equal(fixture.store.gaps.some(gap => gap.timestamp === START + 7 * 60_000), true);
  await fixture.service.stop();
});
test('a successful live finalized candle is persisted and recovery completion never makes a disconnected transport LIVE', async () => { const fixture = serviceFixture({ historical: [] }); await fixture.service.start(); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.RECOVERY_REQUIRED); await fixture.service.acceptLiveCandle(candle(0, 101, CANDLE_SOURCES.LIVE)); assert.equal(fixture.store.listCandles({ sessionDate: '2025-01-15' }).length, 1); fixture.status.update({ connection: 'disconnected', subscription: 'not_attempted' }); assert.equal(fixture.status.publicSnapshot().state, 'DISCONNECTED'); await fixture.service.stop(); });
test('next trading date starts a fresh current-date session without mixing yesterday candles', async () => { let currentTime = START + 24 * 60 * 60_000 + 15 * 60_000; const nextStart = START + 24 * 60 * 60_000; const nextCandle = minute => ({ ...candle(minute, 200), timestamp: nextStart + minute * 60_000 }); const fixture = serviceFixture({ now: () => currentTime, historical: Array.from({ length: 15 }, (_, minute) => nextCandle(minute)) }); fixture.store.reconcileCandles({ sessionDate: '2025-01-15', candles: Array.from({ length: 15 }, (_, minute) => candle(minute)), expectedTimestamps: [] }); await fixture.service.start(); const snapshot = fixture.session.publicSnapshot(); assert.equal(snapshot.sessionDate, '2025-01-16'); assert.equal(snapshot.oneMinuteCandles.every(item => item.timestamp >= nextStart), true); assert.equal(snapshot.analysis.opening.startTimestamp, nextStart); await fixture.service.stop(); });
test('startup recovers 09:15 reference from history before publishing recovered state', async () => { const { service, session, status, client } = serviceFixture(); await service.start(); assert.equal(client.connects, 1); assert.equal(session.publicSnapshot().analysis.openingReferenceStatus, 'complete'); assert.equal(status.publicSnapshot().service.recoveryComplete, true); await service.stop(); });
test('missing opening minute is recorded as a safe bounded gap list and keeps recovery incomplete despite live ticks', async () => { const historical = Array.from({ length: 15 }, (_, minute) => candle(minute)).filter(item => item.timestamp !== START + 7 * 60_000); const { service, session, store, status } = serviceFixture({ historical }); status.recordDecoded({ timestamp: START + 15 * 60_000 + 1_000, price: 101 }); await service.start(); const snapshot = status.publicSnapshot(); assert.equal(session.publicSnapshot().analysis.openingReferenceStatus, 'incomplete'); assert.equal(store.gaps.some(gap => gap.timestamp === START + 7 * 60_000), true); assert.equal(snapshot.lastMarketTimestamp, new Date(START + 15 * 60_000 + 1_000).toISOString()); assert.equal(snapshot.service.recoveryComplete, false); assert.equal(snapshot.service.state, SERVICE_STATES.RECOVERY_REQUIRED); assert.deepEqual(snapshot.service.missingMinuteTimestamps, [START + 7 * 60_000]); await service.stop(); });
test('buffered live candles reconcile without duplicates and historical candle wins overlap', async () => { const fixture = serviceFixture({ historical: [candle(0, 105), ...Array.from({ length: 14 }, (_, index) => candle(index + 1, 100))] }); fixture.client.connect = async () => { fixture.client.connects += 1; await fixture.service.acceptLiveCandle(candle(0, 100, CANDLE_SOURCES.LIVE)); }; await fixture.service.start(); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles[0].close, 105); assert.equal(fixture.session.publicSnapshot().oneMinuteCandles.length, 15); await fixture.service.stop(); });
test('reconnection and detected gaps schedule one manager-owned recovery retry without duplicates', async () => { const timers = []; const { service, status } = serviceFixture({ historical: [], setTimer: (task, delay) => { const timer = { task, delay }; timers.push(timer); return timer; } }); await service.start(); assert.equal(timers.filter(timer => timer.delay === 5_000).length, 1); await service.handleUnexpectedDisconnect(); await service.handleUnexpectedDisconnect(); assert.equal(timers.filter(timer => timer.delay === 5_000).length, 1); assert.equal(status.publicSnapshot().service.state, SERVICE_STATES.STALE); await service.stop(); });
test('drops out-of-session live-derived candles before persistence and analysis rebuild', async () => { const { service, session } = serviceFixture(); await service.start(); await service.acceptLiveCandle({ ...candle(0, 100, CANDLE_SOURCES.LIVE), timestamp: START - 60_000 }); assert.equal(session.publicSnapshot().oneMinuteCandles.some(item => item.timestamp === START - 60_000), false); await service.stop(); });
test('stopping during an in-flight historical request prevents later reconciliation against closed storage', async () => { let resolveHistorical; const historical = new Promise(resolve => { resolveHistorical = resolve; }); const fixture = serviceFixture({ historical }); const starting = fixture.service.start(); await Promise.resolve(); await fixture.service.stop(); resolveHistorical(Array.from({ length: 15 }, (_, minute) => candle(minute))); await starting; assert.equal(fixture.store.listCandles({ sessionDate: '2025-01-15' }).length, 0); assert.equal(fixture.store.closed, 1); assert.equal(fixture.status.publicSnapshot().service.state, SERVICE_STATES.BACKFILLING); });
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
  const firstRecovery = timers.find(timer => timer.delay === 5_000); assert.ok(firstRecovery);
  await firstRecovery.task();
  assert.equal(timers.filter(timer => timer.delay === 9_000).length, 1);
  assert.equal(fixture.status.publicSnapshot().service.recoveryComplete, false);
  assert.ok(fixture.status.publicSnapshot().service.gapCount > 0);
  await fixture.service.stop();
});
test('start and shutdown are idempotent; shutdown disconnects before storage closes', async () => { const { service, client, store } = serviceFixture(); const order = []; client.disconnect = () => { order.push('disconnect'); client.disconnects += 1; }; store.close = () => { order.push('close'); store.closed += 1; }; await service.start(); await service.start(); assert.equal(client.connects, 1); await service.stop(); await service.stop(); assert.deepEqual(order, ['disconnect', 'close']); });
