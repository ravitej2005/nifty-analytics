'use strict';

function marketPresentation(marketStatus = null) {
  const service = marketStatus?.service || {};
  const connected = marketStatus?.connection === 'connected' && marketStatus?.subscription === 'subscribed';
  if (service.state === 'MARKET_CLOSED') return { state: 'MARKET_CLOSED', label: 'Market closed', detail: service.message || 'The most recent persisted session remains available in Sessions / History.' };
  if (connected && service.state === 'LIVE' && service.recoveryComplete === true) return { state: 'LIVE_RECOVERED', label: 'Live · recovery complete', detail: 'Accepted ticks and canonical completed candles are reconciled.' };
  if (connected) return { state: 'LIVE_RECOVERY_INCOMPLETE', label: 'Connected · recovery incomplete', detail: 'Accepted ticks may be arriving, but missing completed minutes remain unresolved.' };
  if (service.state === 'STALE') return { state: 'STALE', label: 'Stale · recovering', detail: service.message || 'The service is recovering completed market data.' };
  if (marketStatus?.connection === 'connecting') return { state: 'CONNECTING', label: 'Connecting', detail: 'Waiting for an accepted NIFTY 50 tick.' };
  return { state: 'UNAVAILABLE', label: 'Live data unavailable', detail: service.message || 'No qualified live market-data session is available.' };
}

const api = { marketPresentation };
if (typeof module !== 'undefined' && module.exports) module.exports = api;
if (typeof window !== 'undefined') window.NiftyAnalyticsDashboardView = api;
