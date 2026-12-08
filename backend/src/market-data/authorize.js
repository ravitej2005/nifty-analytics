'use strict';

// Manual server-side authorization diagnostic. It deliberately never prints the
// response payload, token, or one-time WebSocket URL. Configuration must be
// supplied by the caller's server environment; this utility never reads .env.

async function testUpstoxAuthorization() {
  const token = process.env.UPSTOX_ANALYTICS_TOKEN;
  if (!token) {
    console.error('Analytics token is missing from the server environment.');
    process.exitCode = 1;
    return;
  }

  try {
    const response = await fetch('https://api.upstox.com/v3/feed/market-data-feed/authorize', {
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
    });
    if (!response.ok) {
      console.error(`Upstox authorization failed with HTTP ${response.status}.`);
      process.exitCode = 1;
      return;
    }
    const result = await response.json();
    if (!result?.data?.authorized_redirect_uri?.startsWith('wss://')) {
      console.error('Upstox authorization response did not contain a valid WebSocket URL.');
      process.exitCode = 1;
      return;
    }
    console.log('Upstox authorization endpoint responded successfully; no live connection was attempted.');
  } catch {
    console.error('Upstox authorization request failed.');
    process.exitCode = 1;
  }
}

testUpstoxAuthorization();
