'use strict';

const { NIFTY_50_INSTRUMENT_KEY, CANDLE_SOURCES, assertCanonicalCandle } = require('./contracts');
const { sessionStartFor, sessionCloseFor, isWithinMarketSession } = require('./live-analysis-session');
const { sessionDateFor } = require('../persistence/candle-store');

const SERVICE_STATES = Object.freeze({ WAITING_FOR_MARKET: 'WAITING_FOR_MARKET', BACKFILLING: 'BACKFILLING', RECOVERING: 'RECOVERING', LIVE: 'LIVE', STALE: 'STALE', DISCONNECTED: 'DISCONNECTED', RECOVERY_REQUIRED: 'RECOVERY_REQUIRED', MARKET_CLOSED: 'MARKET_CLOSED' });
const ONE_MINUTE_MS = 60_000;

function expectedSessionMinutes(start, endExclusive) { const result = []; for (let timestamp = start; timestamp < endExclusive; timestamp += ONE_MINUTE_MS) result.push(timestamp); return result; }
function completedBoundary(now) { return Math.floor(now / ONE_MINUTE_MS) * ONE_MINUTE_MS; }

class MarketDataService {
  constructor({ store, session, client, historicalClient, marketInformationClient = null, status, activationConfirmed = false, providerPermissionConfirmed = false, instrumentKey = NIFTY_50_INSTRUMENT_KEY, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout, retryDelayMs = 5_000, maxRecoveryDelayMs = 60_000 } = {}) {
    if (!store || !session || !client || !historicalClient || !status) throw new TypeError('store, session, client, historicalClient, and status are required.');
    Object.assign(this, { store, session, client, historicalClient, marketInformationClient, status, activationConfirmed, providerPermissionConfirmed, instrumentKey, now, setTimer, clearTimer, retryDelayMs, maxRecoveryDelayMs });
    this.started = false; this.stopped = false; this.recovering = false; this.bufferedLiveCandles = []; this.recoveryTimer = null; this.recoveryAttempt = 0;
  }
  get enabled() { return this.activationConfirmed && this.providerPermissionConfirmed; }
  async start() {
    if (this.started) return; this.started = true; this.stopped = false;
    // Opening read-only access to durable canonical sessions never contacts a
    // provider and keeps History usable when live activation is intentionally off.
    this.store.open();
    if (!this.enabled) {
      this.#restoreMostRecentPersistedSession();
      this.#status(SERVICE_STATES.DISCONNECTED, { recoveryComplete: false, message: 'Live market data is disabled until both server-side activation gates are confirmed. Persisted sessions remain available.' });
      return;
    }
    await this.recoverAndConnect();
  }
  async stop() {
    if (this.stopped) return; this.stopped = true; this.started = false;
    if (this.recoveryTimer !== null) { this.clearTimer(this.recoveryTimer); this.recoveryTimer = null; }
    this.client.disconnect();
    this.store.close?.();
    this.recoveryAttempt = 0;
  }
  async recoverAndConnect() {
    if (!this.enabled || this.stopped || this.recovering) return;
    this.recovering = true;
    try {
      this.store.open();
      this.#status(SERVICE_STATES.RECOVERING, { recoveryComplete: false, message: 'Determining NSE market session.' });
      const market = await this.#marketOpen();
      if (!market.open) {
        this.#restoreMostRecentPersistedSession();
        this.#status(SERVICE_STATES.MARKET_CLOSED, { recoveryComplete: false, message: market.message || 'NSE market is closed. Persisted canonical sessions remain available.' });
        return;
      }
      const timestamp = this.now(); const sessionStartTimestamp = sessionStartFor(timestamp); const sessionCloseTimestamp = sessionCloseFor(sessionStartTimestamp); const sessionDate = sessionDateFor(sessionStartTimestamp);
      this.#status(SERVICE_STATES.BACKFILLING, { recoveryComplete: false, message: 'Recovering finalized current-session candles.' });
      // Start transport promptly; client reconnect scheduling is disabled. Its finalized
      // candle callback is buffered through acceptLiveCandle while REST recovery runs.
      // A recovery retry may run while an existing healthy socket is connected;
      // the transport client makes that connect call a no-op in that case.
      await this.client.connect();
      const historical = await this.historicalClient.intraday(this.instrumentKey);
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
    } finally { this.recovering = false; }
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
    this.#cancelRecovery();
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
  }
  async #marketOpen() {
    if (!this.marketInformationClient) return { open: true };
    const date = sessionDateFor(this.now());
    const [status, timings] = await Promise.all([this.marketInformationClient.exchangeStatus(), this.marketInformationClient.timings(date)]);
    const statusValue = JSON.stringify(status).toLowerCase();
    const timingValue = JSON.stringify(timings).toLowerCase();
    if (statusValue.includes('closed') || timingValue.includes('holiday') || timingValue.includes('closed')) return { open: false, message: 'NSE market is closed according to provider market information.' };
    if (!statusValue.includes('open')) return { open: false, message: 'NSE market state could not be confirmed as open.' };
    return { open: true };
  }
  #restoreMostRecentPersistedSession() {
    const sessions = this.store.listSessions?.(this.instrumentKey) || [];
    const latest = sessions[0];
    if (!latest) return false;
    const canonical = this.store.listCandles({ instrumentKey: this.instrumentKey, sessionDate: latest.sessionDate });
    if (!canonical.length) return false;
    const snapshot = this.session.rebuildFromCompletedCandles(canonical, { sessionClosed: true });
    this.status.updateCanonicalProgress({
      latestFinalizedCandleTimestamp: snapshot.latestCompletedOneMinute?.timestamp ?? null,
      latestAnalysisCandleTimestamp: snapshot.latestCompletedTwoMinute?.timestamp ?? null,
    });
    return true;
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
module.exports = { MarketDataService, SERVICE_STATES, expectedSessionMinutes, completedBoundary };
