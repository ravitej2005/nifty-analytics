'use strict';

const { MARKET_DATA_STATES, NIFTY_50_INSTRUMENT_KEY } = require('./contracts');

function safeErrorMessage(error) {
  return String(error)
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .replace(/Basic\s+[^\s]+/gi, 'Basic [redacted]')
    .replace(/(access[_-]?token|token|authorization)=([^\s&]+)/gi, '$1=[redacted]')
    .replace(/wss:\/\/[^\s]+/gi, '[redacted-websocket-url]')
    .replace(/https?:\/\/[^\s]*[?&](?:access[_-]?token|token|authorization)=[^\s&]+[^\s]*/gi, '[redacted-provider-url]')
    .slice(0, 240);
}

const MAX_PUBLIC_GAP_TIMESTAMPS = 12;

function publicCurrentCandle(candle) {
  if (!candle) return null;
  const { timestamp, open, high, low, close, volume } = candle;
  return { timestamp, open, high, low, close, volume: volume ?? null, completed: false };
}

function ageMs(now, timestamp) {
  return Number.isFinite(timestamp) ? Math.max(0, now - timestamp) : null;
}

function createMarketDataStatus({ now = () => Date.now() } = {}) {
  const state = {
    provider: 'Upstox',
    instrument: { key: NIFTY_50_INSTRUMENT_KEY, verified: true },
    displayState: MARKET_DATA_STATES.DISCONNECTED,
    authorization: 'not_attempted',
    connection: 'disconnected',
    subscription: 'not_attempted',
    decoder: 'not_configured',
    activation: 'disabled_pending_provider_permission',
    messageCount: 0,
    decodedMessageCount: 0,
    invalidMessageCount: 0,
    reconnectAttempt: 0,
    nextReconnectAt: null,
    lastReceivedAt: null,
    lastDecodedAt: null,
    lastMarketTimestamp: null,
    lastPrice: null,
    currentUnfinishedCandle: null,
    latestFinalizedCandleTimestamp: null,
    latestAnalysisCandleTimestamp: null,
    lastError: null,
    liveQualifiedForCurrentSubscription: false,
    service: { state: 'DISCONNECTED', recoveryComplete: false, lastSuccessfulRecoveryAt: null, gapCount: 0, missingMinuteTimestamps: [], message: null },
  };

  function resetLiveStateIfNecessary() {
    if (state.connection !== 'connected' || state.subscription !== 'subscribed') state.liveQualifiedForCurrentSubscription = false;
    const isSubscribed = state.connection === 'connected' && state.subscription === 'subscribed';
    const isLive = isSubscribed && state.liveQualifiedForCurrentSubscription;
    // An authorized, open, subscribed socket is still connecting until a valid
    // NIFTY tick is accepted. It must not be shown as LIVE prematurely.
    state.displayState = isLive ? MARKET_DATA_STATES.LIVE : (state.connection === 'connecting' || isSubscribed) ? MARKET_DATA_STATES.CONNECTING : MARKET_DATA_STATES.DISCONNECTED;
  }

  return {
    update(patch) { Object.assign(state, patch); resetLiveStateIfNecessary(); },
    recordMessage() { state.messageCount += 1; state.lastReceivedAt = new Date().toISOString(); },
    recordDecoded({ timestamp, price }) {
      state.decodedMessageCount += 1;
      state.lastDecodedAt = new Date().toISOString();
      if (Number.isFinite(timestamp)) state.lastMarketTimestamp = new Date(timestamp).toISOString();
      if (Number.isFinite(price)) state.lastPrice = price;
      state.lastError = null;
      state.liveQualifiedForCurrentSubscription = true;
      resetLiveStateIfNecessary();
    },
    recordInvalidMessage() { state.invalidMessageCount += 1; },
    updateCurrentUnfinishedCandle(candle) { state.currentUnfinishedCandle = publicCurrentCandle(candle); },
    updateCanonicalProgress({ latestFinalizedCandleTimestamp = null, latestAnalysisCandleTimestamp = null } = {}) {
      state.latestFinalizedCandleTimestamp = Number.isFinite(latestFinalizedCandleTimestamp) ? latestFinalizedCandleTimestamp : null;
      state.latestAnalysisCandleTimestamp = Number.isFinite(latestAnalysisCandleTimestamp) ? latestAnalysisCandleTimestamp : null;
    },
    clearCurrentUnfinishedCandle() { state.currentUnfinishedCandle = null; },
    recordReconnect({ attempt, nextReconnectAt = null }) { state.reconnectAttempt = attempt; state.nextReconnectAt = nextReconnectAt; },
    recordError(error) { state.lastError = safeErrorMessage(error); },
    updateService(patch) {
      const missingMinuteTimestamps = Array.isArray(patch.missingMinuteTimestamps)
        ? patch.missingMinuteTimestamps.filter(Number.isFinite).sort((a, b) => a - b).slice(0, MAX_PUBLIC_GAP_TIMESTAMPS)
        : state.service.missingMinuteTimestamps;
      state.service = { ...state.service, ...patch, missingMinuteTimestamps };
    },
    publicSnapshot() {
      const timestamp = now();
      return {
        provider: state.provider,
        instrument: state.instrument,
        state: state.displayState,
        authorization: state.authorization,
        connection: state.connection,
        subscription: state.subscription,
        decoder: state.decoder,
        activation: state.activation,
        messageCount: state.messageCount,
        decodedMessageCount: state.decodedMessageCount,
        invalidMessageCount: state.invalidMessageCount,
        reconnectAttempt: state.reconnectAttempt,
        nextReconnectAt: state.nextReconnectAt,
        lastReceivedAt: state.lastReceivedAt,
        lastDecodedAt: state.lastDecodedAt,
        // These are accepted, normalised NIFTY 50 observations only. They
        // deliberately exclude tokens, authorized URLs, and raw frames.
        lastMarketTimestamp: state.lastMarketTimestamp,
        lastPrice: state.lastPrice,
        currentUnfinishedCandle: state.currentUnfinishedCandle ? { ...state.currentUnfinishedCandle } : null,
        latestFinalizedCandleTimestamp: state.latestFinalizedCandleTimestamp,
        latestAnalysisCandleTimestamp: state.latestAnalysisCandleTimestamp,
        freshness: {
          tickAgeMs: state.lastMarketTimestamp ? ageMs(timestamp, Date.parse(state.lastMarketTimestamp)) : null,
          finalizedCandleAgeMs: ageMs(timestamp, state.latestFinalizedCandleTimestamp),
          analysisCandleAgeMs: ageMs(timestamp, state.latestAnalysisCandleTimestamp),
        },
        lastError: state.lastError,
        service: { ...state.service, missingMinuteTimestamps: [...state.service.missingMinuteTimestamps] },
      };
    },
  };
}

module.exports = { createMarketDataStatus, safeErrorMessage, MAX_PUBLIC_GAP_TIMESTAMPS, ageMs };
