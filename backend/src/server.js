'use strict';

// Configuration is injected by the private server environment. Do not load
// local credential files from application code.
const crypto = require('node:crypto');
const express = require('express');
const path = require('path');
const { createMarketDataStatus } = require('./market-data/status');
const { LiveAnalysisSession } = require('./market-data/live-analysis-session');
const { NIFTY_50_INSTRUMENT_KEY } = require('./market-data/contracts');
const { UpstoxMarketDataClient } = require('./market-data/upstox-client');
const { CandleStore } = require('./persistence/candle-store');
const { UpstoxHistoricalClient } = require('./market-data/upstox-historical-client');
const { UpstoxMarketInformationClient } = require('./market-data/market-information-client');
const { MarketDataService } = require('./market-data/market-data-service');
const { verifyPassword, passwordHashDiagnostic, LoginLimiter } = require('./auth');

const PRIVATE_SESSION_COOKIE = 'nifty_private_session';

function sessionFromRequest(req) { return req.get('Cookie')?.split(';').map(value => value.trim()).find(value => value.startsWith(`${PRIVATE_SESSION_COOKIE}=`))?.slice(PRIVATE_SESSION_COOKIE.length + 1); }
function pruneExpiredSessions(sessions, now = Date.now()) { for (const [session, expiresAt] of sessions) if (expiresAt <= now) sessions.delete(session); }
function activeSession(req, sessions, now = Date.now()) { pruneExpiredSessions(sessions, now); const session = sessionFromRequest(req); const expiresAt = sessions.get(session); if (!expiresAt) return false; return true; }
function privateApiAuthorizer(sessions, now = Date.now) { return (req, res, next) => { if (!activeSession(req, sessions, now())) return res.status(401).json({ success: false, message: 'Private access is required.' }); next(); }; }
function noStore(res) { res.set('Cache-Control', 'no-store, private'); res.set('Pragma', 'no-cache'); }
function secureCookieEnabled() { return process.env.NODE_ENV === 'production'; }
function sessionCookieOptions(sessionTtlMs) { return { httpOnly: true, sameSite: 'strict', secure: secureCookieEnabled(), maxAge: sessionTtlMs, path: '/' }; }

function historySnapshot(store, sessionDate) {
  const candles = store.listCandles({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, sessionDate });
  const session = new LiveAnalysisSession();
  // A retained session is never a live transport view. Reconstruct with the
  // shared engine while explicitly preserving its closed historical lifecycle.
  session.rebuildFromCompletedCandles(candles, { sessionClosed: true });
  const snapshot = session.publicSnapshot();
  return { ...snapshot, sessionDate, historical: true, unresolvedGaps: store.listGaps({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, sessionDate }) };
}

function loginPage() {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><script>(()=>{try{document.documentElement.dataset.theme=localStorage.getItem(\'nifty-analytics-theme\')===\'dark\'?\'dark\':\'light\';}catch{document.documentElement.dataset.theme=\'light\';}})();</script><title>Sign in · NIFTY 50 Analytics</title><link rel="stylesheet" href="/styles.css"></head><body class="login-body"><main class="login-shell"><section class="login-card"><p class="section-kicker">Private NIFTY 50 analytics</p><h1>Welcome back</h1><p class="muted">Enter your application password to view private market analysis.</p><form method="post" action="/api/private-session"><label>Password<input name="password" type="password" autocomplete="current-password" minlength="12" required autofocus></label><button class="primary" type="submit">Sign in</button></form><p class="muted small">Your Upstox credentials are never entered here.</p></section></main></body></html>';
}

function createApp({ marketDataStatus = createMarketDataStatus(), liveAnalysisSession = new LiveAnalysisSession(), store = null, passwordHash = process.env.NIFTY_APP_PASSWORD_HASH, sessionTtlMs = 8 * 60 * 60 * 1000, now = Date.now, loginLimiter = new LoginLimiter({ now }) } = {}) {
  const app = express(); const frontendDirectory = path.join(__dirname, '../../frontend'); const sessions = new Map(); const requirePrivateAccess = privateApiAuthorizer(sessions, now);
  app.use(express.json()); app.use(express.urlencoded({ extended: false }));
  // Styling for the server-rendered sign-in form contains no private data.
  app.get('/styles.css', (req, res) => res.sendFile(path.join(frontendDirectory, 'styles.css')));
  app.get('/private-session', (req, res) => activeSession(req, sessions, now()) ? res.redirect('/') : res.type('html').send(loginPage()));
  app.post('/api/private-session', (req, res) => {
    noStore(res); pruneExpiredSessions(sessions, now());
    if (!loginLimiter.allowed(req)) return res.status(429).type('html').send('<!doctype html><title>Try again later</title><p>Too many sign-in attempts. Please try again later.</p>');
    const password = req.body?.password;
    if (!verifyPassword(password, passwordHash)) { loginLimiter.recordFailure(req); return res.status(401).type('html').send('<!doctype html><title>Sign in denied</title><p>Incorrect password. <a href="/private-session">Try again</a>.</p>'); }
    loginLimiter.clear(req);
    const session = crypto.randomBytes(32).toString('base64url'); sessions.set(session, now() + sessionTtlMs);
    res.cookie(PRIVATE_SESSION_COOKIE, session, sessionCookieOptions(sessionTtlMs)); return res.redirect(303, '/');
  });
  app.post('/api/logout', requirePrivateAccess, (req, res) => { sessions.delete(sessionFromRequest(req)); noStore(res); res.clearCookie(PRIVATE_SESSION_COOKIE, sessionCookieOptions(0)); res.status(204).end(); });
  app.get('/api/private-session', (req, res) => { noStore(res); res.json({ success: true, authenticated: activeSession(req, sessions, now()) }); });
  app.get('/api/health', (req, res) => res.json({ success: true, message: 'NIFTY Analytics backend is running', timestamp: new Date().toISOString() }));
  app.get('/assets/lightweight-charts.js', requirePrivateAccess, (req, res) => {
    res.set('Cache-Control', 'private, max-age=3600');
    const packageDirectory = path.dirname(require.resolve('lightweight-charts'));
    res.type('application/javascript').sendFile(path.join(packageDirectory, 'dist/lightweight-charts.standalone.production.js'));
  });
  app.use('/assets', express.static(path.join(frontendDirectory, 'assets'), { fallthrough: true }));
  app.get('/', (req, res) => activeSession(req, sessions, now()) ? res.sendFile(path.join(frontendDirectory, 'index.html')) : res.redirect('/private-session'));
  app.get('/api/market/status', requirePrivateAccess, (req, res) => { noStore(res); res.json({ success: true, ...marketDataStatus.publicSnapshot() }); });
  app.get('/api/market/live-analysis', requirePrivateAccess, (req, res) => { noStore(res); res.json({ success: true, ...liveAnalysisSession.publicSnapshot() }); });
  app.get('/api/sessions', requirePrivateAccess, (req, res) => { noStore(res); if (!store) return res.json({ success: true, sessions: [] }); res.json({ success: true, sessions: store.listSessions(NIFTY_50_INSTRUMENT_KEY) }); });
  app.get('/api/sessions/:date', requirePrivateAccess, (req, res) => { noStore(res); if (!store || !/^\d{4}-\d{2}-\d{2}$/.test(req.params.date)) return res.status(404).json({ success: false, message: 'Historical session is unavailable.' }); const sessionsForDate = store.listSessions(NIFTY_50_INSTRUMENT_KEY).some(session => session.sessionDate === req.params.date); if (!sessionsForDate) return res.status(404).json({ success: false, message: 'Historical session is unavailable.' }); res.json({ success: true, ...historySnapshot(store, req.params.date) }); });
  app.use((req, res, next) => { if (req.path.startsWith('/api/')) return next(); if (!activeSession(req, sessions, now())) return res.redirect('/private-session'); express.static(frontendDirectory)(req, res, next); });
  return app;
}

function startServer({ store = null, service = null, installSignalHandlers = true } = {}) {
  const port = Number(process.env.PORT || 3000); const host = process.env.HOST || '127.0.0.1';
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') throw new Error('Only loopback HOST values are allowed for this private local server.');
  const passwordDiagnostic = passwordHashDiagnostic(process.env.NIFTY_APP_PASSWORD_HASH);
  if (!passwordDiagnostic.valid) throw new Error(`NIFTY_APP_PASSWORD_HASH is not usable (${passwordDiagnostic.reason}); inject a valid scrypt password hash into the server process environment.`);
  const marketDataStatus = createMarketDataStatus(); const liveAnalysisSession = new LiveAnalysisSession(); const liveActivationConfirmed = process.env.UPSTOX_LIVE_ACTIVATION_CONFIRMED === 'true'; const providerPermissionConfirmed = process.env.UPSTOX_PROVIDER_PERMISSION_CONFIRMED === 'true'; const candleStore = store || new CandleStore(); let marketDataService = service;
  const upstoxClient = new UpstoxMarketDataClient({ token: process.env.UPSTOX_ANALYTICS_TOKEN, status: marketDataStatus, activationConfirmed: liveActivationConfirmed, providerPermissionConfirmed, liveAnalysisSession, ingestIntoSession: false, reconnectEnabled: false, onCandle: candle => marketDataService?.acceptLiveCandle(candle).catch(error => marketDataStatus.recordError(error)), onUnexpectedDisconnect: () => marketDataService?.handleUnexpectedDisconnect() });
  marketDataService ||= new MarketDataService({ store: candleStore, session: liveAnalysisSession, client: upstoxClient, historicalClient: new UpstoxHistoricalClient({ token: process.env.UPSTOX_ANALYTICS_TOKEN }), marketInformationClient: new UpstoxMarketInformationClient({ token: process.env.UPSTOX_ANALYTICS_TOKEN }), status: marketDataStatus, activationConfirmed: liveActivationConfirmed, providerPermissionConfirmed });
  const app = createApp({ marketDataStatus, liveAnalysisSession, store: candleStore }); const marketCloseTimer = setInterval(() => marketDataService.closeSessionIfPast(), 30_000);
  const server = app.listen(port, host, () => { marketDataService.start().catch(error => marketDataStatus.recordError(error)); console.log(`NIFTY Analytics backend listening on ${host}:${port}`); });
  let shutdownPromise = null; const shutdown = () => { if (!shutdownPromise) shutdownPromise = (async () => { clearInterval(marketCloseTimer); await marketDataService.stop(); })(); return shutdownPromise; };
  server.shutdown = async () => { await new Promise(resolve => server.close(resolve)); await shutdown(); }; server.on('close', () => { shutdown().catch(() => {}); });
  if (installSignalHandlers) { const signalShutdown = () => server.shutdown().finally(() => process.exit(0)); process.once('SIGINT', signalShutdown); process.once('SIGTERM', signalShutdown); }
  return server;
}
if (require.main === module) startServer();
module.exports = { createApp, startServer, privateApiAuthorizer, PRIVATE_SESSION_COOKIE, activeSession, pruneExpiredSessions, historySnapshot, sessionCookieOptions };
