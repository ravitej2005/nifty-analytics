'use strict';

const { NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES, assertCanonicalCandle } = require('./contracts');
const { sessionStartFor, sessionCloseFor, isWithinMarketSession } = require('./live-analysis-session');
const { sessionDateFor, retentionCutoffDate } = require('../persistence/candle-store');

const SERVICE_STATES = Object.freeze({ WAITING_FOR_MARKET: 'WAITING_FOR_MARKET', BACKFILLING: 'BACKFILLING', RECOVERING: 'RECOVERING', LIVE: 'LIVE', STALE: 'STALE', DISCONNECTED: 'DISCONNECTED', RECOVERY_REQUIRED: 'RECOVERY_REQUIRED', MARKET_CLOSED: 'MARKET_CLOSED' });
const ONE_MINUTE_MS = 60_000;

function expectedSessionMinutes(start, endExclusive) { const result = []; for (let timestamp = start; timestamp < endExclusive; timestamp += ONE_MINUTE_MS) result.push(timestamp); return result; }
function completedBoundary(now) { return Math.floor(now / ONE_MINUTE_MS) * ONE_MINUTE_MS; }
function nextIstMidnight(timestamp) { return sessionStartFor(timestamp) + (24 * 60 - (9 * 60 + 15)) * ONE_MINUTE_MS; }
function nextMarketOpen(timestamp) { const todayStart = sessionStartFor(timestamp); return timestamp < todayStart ? todayStart : sessionStartFor(timestamp + 24 * 60 * 60 * 1000); }
function epochMilliseconds(value) { if (typeof value === 'number' && Number.isFinite(value)) return value; if (typeof value === 'string') { const parsed = Date.parse(value); return Number.isFinite(parsed) ? parsed : null; } return null; }
function nseTiming(timings) {
  const entries = Array.isArray(timings?.data) ? timings.data : null;
  if (!entries) return { known: false, timing: null };
  const timing = entries.find(entry => entry && String(entry.exchange).toUpperCase() === 'NSE');
  if (!timing) return { known: true, timing: null };
  const start = epochMilliseconds(timing.start_time ?? timing.startTime);
  const end = epochMilliseconds(timing.end_time ?? timing.endTime);
  return Number.isFinite(start) && Number.isFinite(end) && end > start ? { known: true, timing: { start, end } } : { known: false, timing: null };
}
function exchangeStatusValue(status) { const value = status?.data?.status ?? status?.status; return typeof value === 'string' ? value.trim().toUpperCase() : null; }

class MarketDataService {
  constructor({ store, session, client, historicalClient, marketInformationClient = null, status, activationConfirmed = false, providerPermissionConfirmed = false, instrumentKey = NIFTY_50_INSTRUMENT_KEY, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, retryDelayMs = 5_000, maxRecoveryDelayMs = 60_000 } = {}) {
    if (!store || !session || !client || !historicalClient || !status) throw new TypeError('store, session, client, historicalClient, and status are required.');
    Object.assign(this, { store, session, client, historicalClient, marketInformationClient, status, activationConfirmed, providerPermissionConfirmed, instrumentKey, now, setTimer, clearTimer, retryDelayMs, maxRecoveryDelayMs });
    this.started = false; this.stopped = false; this.recovering = false; this.reconciling = false; this.retentionPending = false; this.bufferedLiveCandles = []; this.recoveryTimer = null; this.dayBoundaryTimer = null; this.marketOpenTimer = null; this.recoveryAttempt = 0;
  }
  get enabled() { return this.activationConfirmed && this.providerPermissionConfirmed; }
  async start() {
    if (this.started) return; this.started = true; this.stopped = false;
    // Opening read-only access to durable canonical sessions never contacts a
    // provider and keeps History usable when live activation is intentionally off.
    this.store.open();
    this.#runRetentionCleanup();
    this.#scheduleDayBoundary();
    if (!this.enabled) {
      this.#restoreCurrentPersistedSession();
      this.#status(SERVICE_STATES.DISCONNECTED, { recoveryComplete: false, message: 'Live market data is disabled until both server-side activation gates are confirmed. Today remains empty until current-date canonical data is available.' });
      return;
    }
    await this.recoverAndConnect();
  }
  async stop() {
    if (this.stopped) return; this.stopped = true; this.started = false;
    if (this.recoveryTimer !== null) { this.clearTimer(this.recoveryTimer); this.recoveryTimer = null; }
    if (this.dayBoundaryTimer !== null) { this.clearTimer(this.dayBoundaryTimer); this.dayBoundaryTimer = null; }
    if (this.marketOpenTimer !== null) { this.clearTimer(this.marketOpenTimer); this.marketOpenTimer = null; }
    this.client.disconnect();
    this.store.close?.();
    this.recoveryAttempt = 0;
  }
  async recoverAndConnect() {
    if (!this.enabled || this.stopped || this.recovering) return;
    this.recovering = true;
    try {
      this.store.open();
      const timestamp = this.now(); const sessionStartTimestamp = sessionStartFor(timestamp); const sessionCloseTimestamp = sessionCloseFor(sessionStartTimestamp); const sessionDate = sessionDateFor(sessionStartTimestamp);
      // Local IST boundaries are authoritative for when collection may run. Do
      // not let an optional provider-information response classify pre-open or
      // post-close time as a different regular session.
      if (timestamp < sessionStartTimestamp) {
        this.session.reset(); this.status.updateCanonicalProgress();
        this.#status(SERVICE_STATES.WAITING_FOR_MARKET, { recoveryComplete: false, gapCount: 0, missingMinuteTimestamps: [], message: 'Waiting for the current India-date market session to open.' });
        this.#scheduleMarketOpen();
        return;
      }
      if (timestamp >= sessionCloseTimestamp) {
        // Upstox intraday V3 is the verified source for the current India date,
        // including after the regular session closes. Date-range history remains
        // available for explicitly requested older dates, not current recovery.
        this.#status(SERVICE_STATES.RECOVERING, { recoveryComplete: false, message: 'Recovering finalized candles for the closed current-date NSE session.' });
        const historical = await this.#currentSessionIntraday();
        if (this.stopped) return;
        const finalizedHistorical = historical.filter(candle => candle.timestamp >= sessionStartTimestamp && candle.timestamp < sessionCloseTimestamp).map(candle => ({ ...candle, finalizedAt: new Date(this.now()).toISOString() }));
        const reconciliation = await this.#reconcile({ sessionDate, sessionStartTimestamp, sessionCloseTimestamp, historical: finalizedHistorical, cutoff: sessionCloseTimestamp });
        this.session.closeIfPast(timestamp); this.client.disconnect();
        if (reconciliation.gapCount) {
          this.#status(SERVICE_STATES.RECOVERY_REQUIRED, { recoveryComplete: false, message: 'Closed-session historical recovery has unresolved completed-minute gaps. Retrying provider backfill.' });
          this.#scheduleRecovery();
        } else {
          this.#cancelRecovery(); this.recoveryAttempt = 0;
          this.#status(SERVICE_STATES.MARKET_CLOSED, { recoveryComplete: true, message: 'NSE regular session has closed; final current-date canonical data was reconciled from historical candles.' });
        }
        return;
      }
      this.#status(SERVICE_STATES.RECOVERING, { recoveryComplete: false, message: 'Verifying the current NSE market session.' });
      const market = await this.#marketOpen(timestamp);
      if (market.open === false) {
        this.#restoreCurrentPersistedSession();
        this.#status(SERVICE_STATES.MARKET_CLOSED, { recoveryComplete: false, message: market.message || 'NSE market is closed. No current-date session data is substituted from prior dates.' });
        return;
      }
      if (market.open !== true) throw new Error(market.message || 'NSE market state could not be verified; retrying without classifying the market as closed.');
      this.#status(SERVICE_STATES.BACKFILLING, { recoveryComplete: false, message: 'Recovering finalized current-session candles.' });
      // Start transport promptly; client reconnect scheduling is disabled. Its finalized
      // candle callback is buffered through acceptLiveCandle while REST recovery runs.
      // A recovery retry may run while an existing healthy socket is connected;
      // the transport client makes that connect call a no-op in that case.
      await this.client.connect();
      const historical = await this.#currentSessionIntraday();
      // Shutdown is allowed to close SQLite while an HTTP request is pending.
      // Never reconcile or schedule new work after that lifecycle generation ends.
      if (this.stopped) return;
      const cutoff = Math.min(completedBoundary(this.now()), sessionCloseTimestamp);
      const finalizedHistorical = historical.filter(candle => candle.timestamp >= sessionStartTimestamp && candle.timestamp < cutoff).map(candle => ({ ...candle, finalizedAt: new Date(this.now()).toISOString() }));
      const reconciliation = await this.#reconcile({ sessionDate, sessionStartTimestamp, sessionCloseTimestamp, historical: finalizedHistorical, cutoff });
      if (reconciliation.gapCount) {
        this.#status(SERVICE_STATES.RECOVERY_REQUIRED, {
          recoveryComplete: false,
          message: 'Historical recovery has unresolved completed-minute gaps. Retrying available intraday backfill; live ticks do not fabricate skipped candles.',
        });
        this.#scheduleRecovery();
      } else {
        this.#cancelRecovery();
        this.recoveryAttempt = 0;
        this.#status(SERVICE_STATES.LIVE, { recoveryComplete: true, message: 'Historical recovery reconciled; awaiting/processing live WebSocket data.' });
      }
    } catch (error) {
      this.status.recordError(error);
      this.#status(SERVICE_STATES.RECOVERY_REQUIRED, { recoveryComplete: false, message: 'Recovery could not complete; retained durable data requires recovery.' });
      this.#scheduleRecovery();
    } finally { this.recovering = false; this.#runRetentionCleanup(); }
  }
  async acceptLiveCandle(candle) {
    const canonical = { ...candle, instrumentKey: this.instrumentKey, volume: candle.volume ?? null, openInterest: null, source: CANDLE_SOURCES.LIVE, finalizedAt: new Date(this.now()).toISOString() };
    assertCanonicalCandle(canonical);
    if (!isWithinMarketSession(canonical.timestamp)) return;
    if (this.recovering) {
      this.bufferedLiveCandles.push(canonical);
      return;
    }
    await this.#reconcileCurrent([canonical]);
  }
  async handleUnexpectedDisconnect() {
    if (!this.enabled || this.stopped) return;
    this.#status(SERVICE_STATES.STALE, { recoveryComplete: false, message: 'WebSocket interrupted; recovering missed finalized candles.' });
    this.#scheduleRecovery();
  }
  closeSessionIfPast(timestamp = this.now()) {
    if (!this.session.closeIfPast(timestamp)) return false;
    this.#cancelRecovery(); this.client.disconnect();
    this.#status(SERVICE_STATES.MARKET_CLOSED, { recoveryComplete: true, message: 'NSE regular session has closed. Final canonical data remains available.' });
    return true;
  }
  async #reconcileCurrent(liveCandles) {
    const timestamp = liveCandles.at(-1).timestamp;
    const sessionStartTimestamp = sessionStartFor(timestamp);
    const sessionCloseTimestamp = sessionCloseFor(sessionStartTimestamp);
    const sessionDate = sessionDateFor(sessionStartTimestamp);
    const result = await this.#reconcile({
      sessionDate,
      sessionStartTimestamp,
      sessionCloseTimestamp,
      historical: [],
      live: liveCandles,
      cutoff: Math.min(completedBoundary(this.now()), sessionCloseTimestamp),
    });
    if (result.gapCount) {
      this.#status(SERVICE_STATES.RECOVERY_REQUIRED, { recoveryComplete: false, message: 'Live reconciliation has unresolved historical data gaps.' });
      this.#scheduleRecovery();
    } else {
      this.#cancelRecovery();
      this.recoveryAttempt = 0;
      this.#status(SERVICE_STATES.LIVE, { recoveryComplete: true, message: 'Canonical completed candles are reconciled; awaiting/processing live WebSocket data.' });
    }
  }
  async #reconcile({ sessionDate, sessionStartTimestamp, sessionCloseTimestamp, historical = [], live = [], cutoff }) {
    this.reconciling = true;
    try {
    const sessionEnd = Math.min(cutoff, sessionCloseTimestamp);
    const belongsToSession = candle => candle.timestamp >= sessionStartTimestamp && candle.timestamp < sessionCloseTimestamp;
    const inCompletedSession = candle => belongsToSession(candle) && candle.timestamp < sessionEnd;
    // A live candle reaches this boundary only after TickCandleBuilder observed
    // a later-minute tick, so it is demonstrably final even if local wall-clock
    // cutoff lags that provider event. Persist/rebuild it now; use cutoff only
    // for the historical expected-minute/gap set.
    const buffered = this.bufferedLiveCandles.splice(0).filter(belongsToSession);
    const completed = [...historical.filter(inCompletedSession), ...live, ...buffered].filter(belongsToSession);
    const canonical = this.store.reconcileCandles({ instrumentKey: this.instrumentKey, sessionDate, sessionStartTimestamp, sessionCloseTimestamp, candles: completed, expectedTimestamps: expectedSessionMinutes(sessionStartTimestamp, cutoff) });
    // Rebuild is the commit point for publication: never publish recovered analysis
    // until canonical data, gaps and shared-engine reconstruction all succeeded.
    const snapshot = this.session.rebuildFromCompletedCandles(canonical.filter(belongsToSession));
    this.status.updateCanonicalProgress({
      latestFinalizedCandleTimestamp: snapshot.latestCompletedOneMinute?.timestamp ?? null,
      latestAnalysisCandleTimestamp: snapshot.latestCompletedTwoMinute?.timestamp ?? null,
    });
    const gaps = this.store.listGaps({ instrumentKey: this.instrumentKey, sessionDate });
    this.store.saveCheckpoint({ instrumentKey: this.instrumentKey, sessionDate, lastProcessedCandleTimestamp: canonical.at(-1)?.timestamp ?? null, recoveryState: gaps.length ? SERVICE_STATES.RECOVERY_REQUIRED : SERVICE_STATES.LIVE, lastSuccessfulRecoveryAt: gaps.length ? null : new Date(this.now()).toISOString() });
    this.status.updateService({
      gapCount: gaps.length,
      missingMinuteTimestamps: gaps.map(gap => gap.timestamp),
      lastSuccessfulRecoveryAt: gaps.length ? null : new Date(this.now()).toISOString(),
    });
    return { gapCount: gaps.length, candleCount: canonical.length };
    } finally { this.reconciling = false; this.#runRetentionCleanup(); }
  }
  async #currentSessionIntraday() {
    // Current-date recovery always uses the verified intraday V3 endpoint. The
    // historical date-range client remains available for explicit older dates.
    return this.historicalClient.intraday(this.instrumentKey);
  }
  async #marketOpen(timestamp) {
    if (!this.marketInformationClient) return { open: true };
    const date = sessionDateFor(timestamp);
    let status; let timings;
    try { [status, timings] = await Promise.all([this.marketInformationClient.exchangeStatus(), this.marketInformationClient.timings(date)]); }
    catch { return { open: null, message: 'NSE market-information request was unavailable; retrying without classifying the market as closed.' }; }
    const exchangeStatus = exchangeStatusValue(status);
    const timing = nseTiming(timings);
    // The documented exchange-status response carries data.status such as
    // NORMAL_OPEN/NORMAL_CLOSE. Do not inspect unrelated nested text.
    if (exchangeStatus === 'NORMAL_CLOSE') return { open: false, message: 'NSE is closed according to the provider exchange status.' };
    if (exchangeStatus !== 'NORMAL_OPEN') return { open: null, message: 'NSE market-information response did not contain a confirmed normal-open status.' };
    // A missing/unknown timings body is non-authoritative: status remains the
    // live source. A valid NSE timing window, however, must include this time.
    // Missing, malformed, or unexpected timings are not proof of a holiday.
    // Only a documented explicit exchange close can classify Today as closed.
    if (timing.timing && (timestamp < timing.timing.start || timestamp >= timing.timing.end)) return { open: null, message: 'Provider NSE timing does not include the current instant; retrying without classifying the market as closed.' };
    return { open: true };
  }
  #restoreCurrentPersistedSession() {
    const sessionDate = sessionDateFor(this.now());
    const exists = (this.store.listSessions?.(this.instrumentKey) || []).some(session => session.sessionDate === sessionDate);
    if (!exists) { this.session.reset(); this.status.updateCanonicalProgress(); return false; }
    const canonical = this.store.listCandles({ instrumentKey: this.instrumentKey, sessionDate });
    if (!canonical.length) { this.session.reset(); this.status.updateCanonicalProgress(); return false; }
    const snapshot = this.session.rebuildFromCompletedCandles(canonical, { sessionClosed: this.now() >= sessionCloseFor(sessionStartFor(this.now())) });
    this.status.updateCanonicalProgress({
      latestFinalizedCandleTimestamp: snapshot.latestCompletedOneMinute?.timestamp ?? null,
      latestAnalysisCandleTimestamp: snapshot.latestCompletedTwoMinute?.timestamp ?? null,
    });
    return true;
  }
  #runRetentionCleanup() {
    this.retentionPending = true;
    if (this.recovering || this.reconciling || this.stopped || !this.store.pruneSessionsBefore) return false;
    try { this.store.pruneSessionsBefore({ instrumentKey: this.instrumentKey, cutoffDate: retentionCutoffDate(this.now()) }); this.retentionPending = false; return true; }
    catch (error) { this.status.recordError(error); return false; }
  }
  #scheduleDayBoundary() {
    if (this.dayBoundaryTimer !== null || this.stopped) return;
    const delay = Math.max(1, nextIstMidnight(this.now()) - this.now());
    this.dayBoundaryTimer = this.setTimer(async () => {
      this.dayBoundaryTimer = null;
      this.session.reset(); this.bufferedLiveCandles = []; this.#cancelRecovery(); this.recoveryAttempt = 0;
      this.status.updateCanonicalProgress(); this.#runRetentionCleanup();
      this.#status(SERVICE_STATES.WAITING_FOR_MARKET, { recoveryComplete: false, gapCount: 0, missingMinuteTimestamps: [], message: 'New India calendar date. Waiting for current-date market data.' });
      this.#scheduleDayBoundary();
      if (this.enabled) await this.recoverAndConnect();
      else this.#restoreCurrentPersistedSession();
    }, delay);
  }
  #scheduleMarketOpen() {
    if (this.marketOpenTimer !== null || this.stopped || !this.enabled) return;
    const delay = Math.max(1, nextMarketOpen(this.now()) - this.now());
    this.marketOpenTimer = this.setTimer(async () => {
      this.marketOpenTimer = null;
      await this.recoverAndConnect();
    }, delay);
  }
  #scheduleRecovery() {
    if (this.recoveryTimer !== null || this.stopped) return;
    const delay = Math.min(this.retryDelayMs * (2 ** this.recoveryAttempt), this.maxRecoveryDelayMs);
    this.recoveryAttempt += 1;
    this.recoveryTimer = this.setTimer(async () => {
      this.recoveryTimer = null;
      await this.recoverAndConnect();
    }, delay);
  }
  #cancelRecovery() {
    if (this.recoveryTimer !== null) this.clearTimer(this.recoveryTimer);
    this.recoveryTimer = null;
  }
  #status(state, patch) { this.status.updateService({ state, ...patch }); }
}
module.exports = { MarketDataService, SERVICE_STATES, expectedSessionMinutes, completedBoundary, nextIstMidnight, nextMarketOpen, exchangeStatusValue, nseTiming };
