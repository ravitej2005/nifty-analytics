# NIFTY 50 Analytics

A Node.js-based NIFTY 50 market analytics application that collects market data, reconstructs finalized market candles, and presents market levels and historical session analysis.

The application uses Upstox market data, SQLite persistence, and TradingView Lightweight Charts to provide live and historical market analysis.

**Copyright © 2026 Ravitej Mulay. All rights reserved.**

This repository is publicly available for viewing purposes only. No permission is granted to copy, modify, distribute, publish, or commercially use this software without prior written permission from the copyright holder.

## Features

- Live NIFTY 50 market-data integration through Upstox V3 WebSocket.
- Finalized one-minute candle processing.
- Completed two-minute analysis candles.
- Historical market-session recovery.
- SQLite-based persistent candle storage.
- Historical session browsing and analysis.
- Opening reference, confirmed highs and lows, and pending levels.
- Interactive candlestick charts.
- Mobile-responsive dashboard.
- Authenticated application access.
- Automatic historical data retention.

## Repository Structure

```text
backend/
  scripts/
  src/
    market-data/
    upstox-v3/
    persistence/
  data/                 Runtime database (ignored)
  package.json
  package-lock.json

frontend/
  app.js
  engine.js
  chart-adapter.js
  index.html
  styles.css
  *.test.js

README.md
```

The backend serves the static frontend and provides the application's APIs. There is no separate frontend build process.

## Technology Stack

- Node.js 24+
- Express
- SQLite (`node:sqlite`)
- Upstox V3 API and WebSocket
- Protocol Buffers
- TradingView Lightweight Charts
- HTML, CSS, and JavaScript

## Application Overview

### Today

Displays the current market-data state, completed candles, opening reference, confirmed and pending market levels, recovery status, and two-minute analysis chart.

### Sessions / History

Displays previously stored market sessions and reconstructs historical analysis using the shared analysis engine.

### Data Status

Provides operational information, including connection state, accepted tick timestamps, candle timestamps, recovery status, and unresolved missing-minute records.

## Configuration

For local development, copy the example environment file:

```bash
cd backend
cp .env.example .env
```

Configure the required environment variables:

| Variable | Description |
|---|---|
| `NIFTY_APP_PASSWORD_HASH` | Application password verifier |
| `UPSTOX_ANALYTICS_TOKEN` | Server-side Upstox credential |
| `UPSTOX_LIVE_ACTIVATION_CONFIRMED` | Live-data activation confirmation |
| `UPSTOX_PROVIDER_PERMISSION_CONFIRMED` | Provider-permission confirmation |
| `NIFTY_DATA_DIR` | Optional persistent SQLite directory |
| `HOST` | Server listener host |
| `PORT` | Server port |
| `NODE_ENV` | Runtime environment |

Never commit real credentials, passwords, tokens, or `.env` files.

Live market-data activation requires both confirmation flags to be enabled. Keep them disabled until the necessary provider permission has been obtained.

## Local Setup

Requirements: Node.js 24 or newer.

```bash
cd backend
npm ci
npm test
npm start
```

Open:

```text
http://localhost:3000
```

The application uses an authenticated sign-in endpoint and server-side sessions.

## Data Storage

SQLite is used for persistent market-candle storage.

The default database location is:

```text
backend/data/nifty-analytics.sqlite
```

The data directory can be changed using `NIFTY_DATA_DIR`.

The application includes:

- SQLite WAL mode.
- Database migrations.
- Foreign-key enforcement.
- Transactional persistence.
- Unique candle identities.
- Historical-over-live precedence.
- Durable missing-data records.
- Retention of the latest 30 Asia/Kolkata calendar dates.

Only finalized one-minute candles are persisted. Missing OHLC values are not fabricated.

## Historical Recovery

The backend manages market-data recovery and connection lifecycle.

Historical recovery reconciles completed market candles with stored data and rebuilds the shared analysis engine. Recovery remains incomplete when required market data is missing.

The browser does not initiate provider connections.

## Charts

The application uses [TradingView Lightweight Charts™](https://github.com/tradingview/lightweight-charts) for interactive two-minute candlestick charts.

Chart functionality includes:

- Crosshair OHLC inspection.
- Time-range zooming.
- Drag scrolling.
- Fit-to-session.
- Return to Live.

TradingView Lightweight Charts™ is distributed under the Apache 2.0 license. See its [license](https://github.com/tradingview/lightweight-charts/blob/master/LICENSE).

## Testing

Run the complete test suite:

```bash
cd backend
npm test
```

The tests cover backend functionality, market-data processing, persistence, recovery, frontend calculations, and UI layout.

## Deployment Considerations

A production deployment should provide:

- HTTPS through a TLS-terminating reverse proxy.
- Secure server-side credential storage.
- Persistent storage for SQLite.
- Restricted application access.
- Protected database backups.
- Appropriate provider permissions.

Run a single backend instance against a given SQLite database.

The repository does not include deployment infrastructure or production credentials.

## Backup and Restore

Stop the backend before copying the SQLite database and its corresponding WAL/SHM files.

Restore the database only while the backend is stopped.

Do not run multiple backend processes against the same SQLite database.

## Copyright and Usage

Copyright © 2026 Ravitej Mulay. All rights reserved.

This repository is published for public viewing and reference purposes only.

No license is granted to use, reproduce, modify, distribute, sublicense, or commercially exploit this software without prior written permission from the copyright holder.

Third-party dependencies remain subject to their respective licenses.
