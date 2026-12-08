# NIFTY 50 Private Analytics

A private, single-client NIFTY 50 market-analysis application. It stores canonical finalized one-minute candles locally, reconstructs the shared analysis engine after restart, and presents completed two-minute analysis candles. It does **not** place orders, manage portfolios, offer public registration, or expose provider credentials/data publicly.

## Private sign-in

The application uses one memorable application password, separate from Upstox credentials. The browser submits it only to the same-origin sign-in endpoint; the server verifies an `scrypt` password hash and creates an HttpOnly, SameSite=Strict server-side session.

Configure the server with a password hash, never plaintext:

```dotenv
NIFTY_APP_PASSWORD_HASH=scrypt$...
```

Generate a hash locally with Node 24+ without placing the password in a shell history file:

```js
const { hashPassword } = require('./src/auth');
console.log(hashPassword('choose a long private password'));
```

Set the output as `NIFTY_APP_PASSWORD_HASH` using your private server environment configuration. For local development, `npm start` loads the ignored `backend/.env` through Node's `--env-file=.env`; use externally injected environment variables for managed deployment. Password sign-in has a per-client rate limit. `/` redirects unauthenticated visitors to `/private-session`; logout invalidates the server-side session.

Before starting, validate only the configured hash structure (the command never prints the hash or a password):

```bash
cd ~/MySpace/projects/nifty-analytics/backend
npm run diagnose:password-hash
```

A valid configured hash reports `{"configured":true,"valid":true,"reason":null}`. If it reports `missing`, configure `NIFTY_APP_PASSWORD_HASH` in the environment that launches the process, or in the ignored `backend/.env` when using the local `npm start` command.

## Market data and recovery

- Upstox credentials stay server-side and are separate from the client password.
- Live activation remains guarded by both existing server-side confirmation flags. Disabled gates make zero provider calls.
- SQLite canonical storage defaults to `backend/data/nifty-analytics.sqlite`; set `NIFTY_DATA_DIR` for another private durable directory. Existing data is never reset by normal startup.
- Local sessions use a fixed rolling retention window of the latest 30 Asia/Kolkata calendar dates, including today; cleanup runs at startup and daily rollover.
- Storage uses WAL, foreign keys, migrations, transactions, unique candle identities, historical-over-live precedence, and durable gap records.
- The backend lifecycle manager—not the browser—owns connection/recovery scheduling. Browser polling never starts a provider connection.
- Only finalized one-minute candles persist. A later-minute accepted tick finalizes the prior minute; no current minute or missing OHLC is fabricated.
- Historical recovery reconciles current-session completed candles and buffered finalized live candles, then rebuilds the existing shared analysis engine.
- Recovery remains incomplete while any required completed minute is missing. A connected socket is not treated as a complete recovery.

## Product pages

After sign-in, **Today** is the default page. It shows current accepted tick, completed canonical candles, opening reference, confirmed/pending levels, recovery state, and a two-minute analysis chart.

**Sessions / History** lists persisted dates and rebuilds each selected date with the same shared engine. Historical sessions are explicitly labelled historical and never mixed with today’s live snapshot. Incomplete saved sessions retain their unresolved-gap warning.

**Data status** contains operational details: transport state, accepted tick time/age, unfinished minute, canonical/analysis timestamps, recovery time, and unresolved missing-minute timestamps.

Before open, after close, weekends, and holidays, the UI retains completed stored sessions and reports market/recovery state without presenting old data as current live data. Market status is derived by the backend lifecycle/market-information integration; the UI does not invent a market schedule.

## Chart controls

The chart uses [TradingView Lightweight Charts™](https://www.tradingview.com/lightweight-charts/) (pinned package version) for completed two-minute candles. It supports crosshair OHLC inspection, wheel/touch scaling where supported, drag scrolling, zoom buttons, fit-to-session, and Return to Live. Zoom affects only the visible time range; it never changes the two-minute interval or analysis calculations. New candles extend the chart when viewing live; scrolling back preserves the chosen view until Return to Live.

TradingView Lightweight Charts™ is subject to its [Apache 2.0 licence](https://github.com/tradingview/lightweight-charts/blob/master/LICENSE).

## Local operation

Node **24 or newer** is required because SQLite persistence uses Node's built-in `node:sqlite` module. Use the committed lockfile for a reproducible install:

```bash
cd ~/MySpace/projects/nifty-analytics/backend
npm ci
npm test
npm start
```

`npm run dev` is available for local development and uses the same ignored `.env` configuration file as `npm start`.

Open `http://localhost:3000`. The server intentionally accepts only loopback host values. For future deployment, use TLS, secure cookie configuration, durable SQLite storage, controlled access, and provider-policy confirmation. Deployment is not performed by this project.

## Backup

Stop the backend before copying `nifty-analytics.sqlite` and any corresponding `-wal` / `-shm` files. Restore only while the backend is stopped. Do not run more than one backend process against the same SQLite database.
