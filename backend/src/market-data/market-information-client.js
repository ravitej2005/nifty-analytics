'use strict';
const API_BASE = 'https://api.upstox.com';
class UpstoxMarketInformationClient {
  constructor({ token, fetchImpl = global.fetch, baseUrl = API_BASE } = {}) { this.token = token; this.fetch = fetchImpl; this.baseUrl = baseUrl; }
  async #request(path) { if (!this.token) throw new Error('UPSTOX_ANALYTICS_TOKEN is not configured.'); const response = await this.fetch(`${this.baseUrl}${path}`, { headers: { Accept: 'application/json', Authorization: `Bearer ${this.token}` } }); if (!response.ok) throw new Error(`Upstox market-information request failed with HTTP ${response.status}.`); return response.json(); }
  exchangeStatus() { return this.#request('/v2/market/status/NSE'); }
  timings(date) { return this.#request(`/v2/market/timings/${encodeURIComponent(date)}`); }
}
module.exports = { UpstoxMarketInformationClient };
