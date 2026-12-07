'use strict';

const crypto = require('node:crypto');
const WebSocket = require('ws');
const { NIFTY_50_INSTRUMENT_KEY } = require('./contracts');
const { TickCandleBuilder } = require('./tick-candle-builder');
const { createUpstoxV3Decoder } = require('./upstox-v3/decoder');
const { ReconnectPolicy } = require('./reconnect-policy');

const AUTHORIZE_URL = 'https://api.upstox.com/v3/feed/market-data-feed/authorize';
const NIFTY_50_SUBSCRIPTION_MODE = 'ltpc';

function redactProviderError(error) {
  const message = error instanceof Error ? error.message : String(error);
  return message
    .replace(/Bearer\s+[^\s]+/gi, 'Bearer [redacted]')
    .replace(/Basic\s+[^\s]+/gi, 'Basic [redacted]')
    .replace(/(access[_-]?token|token|authorization)=([^\s&]+)/gi, '$1=[redacted]')
    .replace(/wss:\/\/[^\s]+/gi, '[redacted-websocket-url]')
    .replace(/https?:\/\/[^\s]*[?&](?:access[_-]?token|token|authorization)=[^\s&]+[^\s]*/gi, '[redacted-provider-url]')
    .slice(0, 240);
}

function buildNifty50SubscriptionFrame(guid = crypto.randomUUID()) {
  return Buffer.from(JSON.stringify({
    guid,
    method: 'sub',
    data: { mode: NIFTY_50_SUBSCRIPTION_MODE, instrumentKeys: [NIFTY_50_INSTRUMENT_KEY] },
  }), 'utf8');
}

class UpstoxMarketDataClient {
  constructor({
    token,
    status,
    activationConfirmed = false,
    providerPermissionConfirmed = false,
    fetchImpl = global.fetch,
    webSocketFactory = url => new WebSocket(url),
    decoder = createUpstoxV3Decoder(),
    candleBuilder = null,
    reconnectPolicy = new ReconnectPolicy(),
    liveAnalysisSession = null,
    onCandle = () => {},
    onGap = () => {},
    reconnectEnabled = false,
    onUnexpectedDisconnect = () => {},
    ingestIntoSession = true,
  }) {
    if (!status) throw new TypeError('status is required.');
    this.token = token;
    this.status = status;
    this.activationConfirmed = activationConfirmed;
    this.providerPermissionConfirmed = providerPermissionConfirmed;
    this.fetch = fetchImpl;
    this.webSocketFactory = webSocketFactory;
    this.decoder = decoder;
    this.reconnectPolicy = reconnectPolicy;
    this.reconnectEnabled = reconnectEnabled;
    this.onUnexpectedDisconnect = onUnexpectedDisconnect;
    this.ingestIntoSession = ingestIntoSession;
    this.socket = null;
    this.intentionalDisconnect = false;
    this.connecting = false;
    this.connectionGeneration = 0;
    this.liveAnalysisSession = liveAnalysisSession;
    const handleCandle = candle => {
      if (this.liveAnalysisSession && this.ingestIntoSession) this.liveAnalysisSession.ingestCompletedCandle(candle);
      onCandle(candle);
    };
    this.candleBuilder = candleBuilder || new TickCandleBuilder({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, onCandle: handleCandle, onGap });
    this.status.update({ activation: activationConfirmed && providerPermissionConfirmed ? 'enabled_private_use_only' : 'disabled_pending_provider_permission', decoder: 'ready' });
  }

  async authorize() {
    if (!this.token) throw new Error('UPSTOX_ANALYTICS_TOKEN is not configured.');
    this.status.update({ authorization: 'in_progress' });
    const response = await this.fetch(AUTHORIZE_URL, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.token}` } });
    if (!response.ok) {
      this.status.update({ authorization: 'failed' });
      throw new Error(`Upstox authorization failed with HTTP ${response.status}.`);
    }
    const body = await response.json();
    const url = body?.data?.authorized_redirect_uri;
    if (!url || !url.startsWith('wss://')) {
      this.status.update({ authorization: 'failed' });
      throw new Error('Upstox authorization response did not provide a valid WebSocket URL.');
    }
    this.status.update({ authorization: 'authorized' });
    return url;
  }

  async connect() {
    if (!this.activationConfirmed || !this.providerPermissionConfirmed) {
      this.status.update({ connection: 'disconnected', subscription: 'disabled', activation: 'disabled_pending_provider_permission' });
      throw new Error('Live market data activation is disabled pending provider permission confirmation.');
    }
    if (this.connecting || this.socket?.readyState === WebSocket.OPEN || this.socket?.readyState === WebSocket.CONNECTING) return;
    this.intentionalDisconnect = false;
    this.connecting = true;
    const generation = ++this.connectionGeneration;
    this.status.update({ connection: 'connecting', subscription: 'not_attempted' });
    try {
      const authorizedUrl = await this.authorize();
      if (generation !== this.connectionGeneration || this.intentionalDisconnect) {
        this.connecting = false;
        return;
      }
      const socket = this.webSocketFactory(authorizedUrl);
      if (generation !== this.connectionGeneration || this.intentionalDisconnect) {
        socket.close?.(1000);
        this.connecting = false;
        return;
      }
      this.socket = socket;
      // Leave Node ws at its Buffer default: the Stage 2 decoder intentionally
      // accepts only binary Buffer frames and rejects text/provider objects.
      this.#bindSocket(socket, generation);
    } catch (error) {
      this.connecting = false;
      this.status.update({ connection: 'disconnected', subscription: 'not_attempted' });
      this.status.recordError(redactProviderError(error));
      if (this.reconnectEnabled) this.#scheduleReconnect();
      throw error;
    }
  }

  disconnect() {
    this.intentionalDisconnect = true;
    this.connectionGeneration += 1;
    this.connecting = false;
    this.reconnectPolicy.cancel();
    this.status.clearCurrentUnfinishedCandle();
    this.status.recordReconnect({ attempt: 0, nextReconnectAt: null });
    const socket = this.socket;
    this.socket = null;
    if (socket && socket.readyState !== WebSocket.CLOSED && socket.readyState !== WebSocket.CLOSING) socket.close(1000);
    this.status.update({ connection: 'disconnected', subscription: 'not_attempted' });
  }

  #bindSocket(socket, generation) {
    socket.once('open', () => {
      if (socket !== this.socket || generation !== this.connectionGeneration || this.intentionalDisconnect) return;
      this.connecting = false;
      this.status.update({ connection: 'connected' });
      try {
        socket.send(buildNifty50SubscriptionFrame());
        this.status.update({ subscription: 'subscribed' });
      } catch (error) {
        this.status.update({ subscription: 'failed' });
        this.status.recordError(redactProviderError(error));
        socket.close();
      }
    });
    socket.on('message', data => {
      if (socket === this.socket && generation === this.connectionGeneration) this.#handleMessage(data);
    });
    socket.on('ping', () => {
      if (socket === this.socket && generation === this.connectionGeneration) this.status.update({ heartbeat: 'ping_received' });
    });
    socket.on('pong', () => {
      if (socket === this.socket && generation === this.connectionGeneration) this.status.update({ heartbeat: 'pong_received' });
    });
    socket.on('error', error => {
      if (socket === this.socket && generation === this.connectionGeneration) this.status.recordError(redactProviderError(error));
    });
    socket.on('close', () => {
      if (socket !== this.socket || generation !== this.connectionGeneration) return;
      this.socket = null;
      this.connecting = false;
      this.status.clearCurrentUnfinishedCandle();
      this.status.update({ connection: 'disconnected', subscription: 'not_attempted' });
      if (!this.intentionalDisconnect) {
        this.onUnexpectedDisconnect();
        if (this.reconnectEnabled) this.#scheduleReconnect();
      }
    });
  }

  #handleMessage(data) {
    try {
      this.status.recordMessage();
      const result = this.decoder.decodeFrame(data);
      if (result.kind === 'tick') {
        const accepted = this.candleBuilder.ingest(result.tick);
        if (accepted.accepted) {
          this.reconnectPolicy.reset();
          this.status.recordReconnect({ attempt: 0, nextReconnectAt: null });
          this.status.recordDecoded({ timestamp: result.tick.timestamp, price: result.tick.price });
          this.status.updateCurrentUnfinishedCandle(this.candleBuilder.snapshot?.().currentCandle || null);
        }
        return;
      }
      if (result.kind === 'rejected') this.status.recordInvalidMessage();
    } catch (error) {
      this.status.recordInvalidMessage();
      this.status.recordError(redactProviderError(error));
    }
  }

  #scheduleReconnect() {
    if (this.intentionalDisconnect || !this.activationConfirmed || !this.providerPermissionConfirmed) return;
    const schedule = this.reconnectPolicy.schedule(async () => {
      if (this.intentionalDisconnect || !this.activationConfirmed || !this.providerPermissionConfirmed) return;
      try { await this.connect(); } catch { /* Safe status already records a redacted failure. */ }
    });
    if (schedule) this.status.recordReconnect({ attempt: schedule.attempt, nextReconnectAt: schedule.nextReconnectAt });
    else if (!this.reconnectPolicy.hasPendingRetry()) this.status.recordReconnect({ attempt: this.reconnectPolicy.attempt, nextReconnectAt: null });
  }
}

module.exports = { UpstoxMarketDataClient, NIFTY_50_INSTRUMENT_KEY, NIFTY_50_SUBSCRIPTION_MODE, AUTHORIZE_URL, buildNifty50SubscriptionFrame, redactProviderError };
