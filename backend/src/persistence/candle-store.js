'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { assertCanonicalCandle } = require('../market-data/contracts');

const DEFAULT_DATA_DIRECTORY = path.resolve(__dirname, '../../data');
const DATABASE_FILENAME = 'nifty-analytics.sqlite';
const SCHEMA_VERSION = 1;

const MIGRATIONS = [{ version: 1, sql: `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS trading_sessions (
    instrument_key TEXT NOT NULL,
    session_date TEXT NOT NULL,
    exchange TEXT NOT NULL,
    session_start_timestamp INTEGER NOT NULL,
    session_close_timestamp INTEGER NOT NULL,
    PRIMARY KEY (instrument_key, session_date)
  );
  CREATE TABLE IF NOT EXISTS one_minute_candles (
    instrument_key TEXT NOT NULL,
    session_date TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
    volume REAL, open_interest REAL,
    source TEXT NOT NULL CHECK(source IN ('historical_upstox_v3', 'live_ltpc_derived')),
    finalized_at TEXT NOT NULL,
    PRIMARY KEY (instrument_key, session_date, timestamp),
    FOREIGN KEY (instrument_key, session_date) REFERENCES trading_sessions(instrument_key, session_date)
  );
  CREATE INDEX IF NOT EXISTS candles_by_session_timestamp ON one_minute_candles(instrument_key, session_date, timestamp);
  CREATE TABLE IF NOT EXISTS recovery_checkpoints (
    instrument_key TEXT PRIMARY KEY,
    session_date TEXT,
    last_processed_candle_timestamp INTEGER,
    recovery_state TEXT NOT NULL,
    last_successful_recovery_at TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS data_gaps (
    instrument_key TEXT NOT NULL,
    session_date TEXT NOT NULL,
    timestamp INTEGER NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('missing', 'resolved')),
    detected_at TEXT NOT NULL,
    resolved_at TEXT,
    PRIMARY KEY (instrument_key, session_date, timestamp)
  );
` }];

function sessionDateFor(timestamp) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(timestamp));
  const values = Object.fromEntries(parts.filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

function sourceRank(source) { return source === 'historical_upstox_v3' ? 2 : source === 'live_ltpc_derived' ? 1 : 0; }
function retentionCutoffDate(timestamp, retainedCalendarDays = 30) {
  if (!Number.isFinite(timestamp) || !Number.isInteger(retainedCalendarDays) || retainedCalendarDays < 1) throw new TypeError('A timestamp and positive retained calendar-day count are required.');
  const current = sessionDateFor(timestamp); const [year, month, day] = current.split('-').map(Number);
  const cutoff = new Date(Date.UTC(year, month - 1, day - (retainedCalendarDays - 1)));
  return cutoff.toISOString().slice(0, 10);
}

class CandleStore {
  constructor({ directory = process.env.NIFTY_DATA_DIR || DEFAULT_DATA_DIRECTORY, filename = DATABASE_FILENAME, now = () => new Date().toISOString() } = {}) {
    this.directory = path.resolve(directory);
    this.filename = filename;
    this.path = path.join(this.directory, filename);
    this.now = now;
    this.db = null;
  }

  open() {
    if (this.db) return this;
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    // Node 24 supplies node:sqlite. The local test harness can run an older Node,
    // so defer loading it until storage is actually opened instead of failing server
    // module import while gates are dormant.
    let DatabaseSync;
    try { ({ DatabaseSync } = require('node:sqlite')); } catch { throw new Error('Node.js 24 or later with node:sqlite is required for persistent market-data storage.'); }
    this.db = new DatabaseSync(this.path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.#migrate();
    return this;
  }

  close() { if (this.db) { this.db.close(); this.db = null; } }
  #requireOpen() { if (!this.db) throw new Error('CandleStore is not open.'); }
  #migrate() {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const applied = new Set(this.db.prepare('SELECT version FROM schema_migrations').all().map(row => row.version));
    for (const migration of MIGRATIONS) if (!applied.has(migration.version)) {
      this.db.exec('BEGIN IMMEDIATE');
      try { this.db.exec(migration.sql); this.db.prepare('INSERT INTO schema_migrations(version, applied_at) VALUES (?, ?)').run(migration.version, this.now()); this.db.exec('COMMIT'); }
      catch (error) { this.db.exec('ROLLBACK'); throw error; }
    }
  }

  upsertSession({ instrumentKey, sessionDate, exchange = 'NSE', sessionStartTimestamp, sessionCloseTimestamp }) {
    this.#requireOpen();
    this.db.prepare(`INSERT INTO trading_sessions(instrument_key, session_date, exchange, session_start_timestamp, session_close_timestamp)
      VALUES (?, ?, ?, ?, ?) ON CONFLICT(instrument_key, session_date) DO UPDATE SET exchange=excluded.exchange, session_start_timestamp=excluded.session_start_timestamp, session_close_timestamp=excluded.session_close_timestamp`)
      .run(instrumentKey, sessionDate, exchange, sessionStartTimestamp, sessionCloseTimestamp);
  }

  reconcileCandles({ instrumentKey, sessionDate, sessionStartTimestamp, sessionCloseTimestamp, candles, expectedTimestamps = [] }) {
    this.#requireOpen();
    const canonical = new Map();
    for (const candle of candles) {
      assertCanonicalCandle(candle);
      if (candle.instrumentKey !== instrumentKey || sessionDateFor(candle.timestamp) !== sessionDate || candle.timestamp < sessionStartTimestamp || candle.timestamp >= sessionCloseTimestamp) throw new TypeError('Candle does not belong to requested canonical session.');
      const previous = canonical.get(candle.timestamp);
      if (!previous || sourceRank(candle.source) >= sourceRank(previous.source)) canonical.set(candle.timestamp, candle);
    }
    const write = this.db.prepare(`INSERT INTO one_minute_candles(instrument_key, session_date, timestamp, open, high, low, close, volume, open_interest, source, finalized_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(instrument_key, session_date, timestamp) DO UPDATE SET
       open=excluded.open, high=excluded.high, low=excluded.low, close=excluded.close, volume=excluded.volume, open_interest=excluded.open_interest, source=excluded.source, finalized_at=excluded.finalized_at
      WHERE CASE excluded.source WHEN 'historical_upstox_v3' THEN 2 ELSE 1 END >= CASE one_minute_candles.source WHEN 'historical_upstox_v3' THEN 2 ELSE 1 END`);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.upsertSession({ instrumentKey, sessionDate, sessionStartTimestamp, sessionCloseTimestamp });
      for (const candle of canonical.values()) write.run(instrumentKey, sessionDate, candle.timestamp, candle.open, candle.high, candle.low, candle.close, candle.volume, candle.openInterest, candle.source, candle.finalizedAt || this.now());
      const existing = new Set(this.listCandles({ instrumentKey, sessionDate }).map(candle => candle.timestamp));
      const markGap = this.db.prepare(`INSERT INTO data_gaps(instrument_key, session_date, timestamp, status, detected_at, resolved_at) VALUES (?, ?, ?, 'missing', ?, NULL)
        ON CONFLICT(instrument_key, session_date, timestamp) DO UPDATE SET status='missing', detected_at=excluded.detected_at, resolved_at=NULL`);
      const resolveGap = this.db.prepare(`UPDATE data_gaps SET status='resolved', resolved_at=? WHERE instrument_key=? AND session_date=? AND timestamp=?`);
      for (const timestamp of expectedTimestamps) { if (existing.has(timestamp)) resolveGap.run(this.now(), instrumentKey, sessionDate, timestamp); else markGap.run(instrumentKey, sessionDate, timestamp, this.now()); }
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return this.listCandles({ instrumentKey, sessionDate });
  }

  listCandles({ instrumentKey, sessionDate }) {
    this.#requireOpen();
    return this.db.prepare(`SELECT timestamp, open, high, low, close, volume, open_interest AS openInterest, source, finalized_at AS finalizedAt FROM one_minute_candles WHERE instrument_key=? AND session_date=? ORDER BY timestamp`).all(instrumentKey, sessionDate)
      .map(row => ({ ...row, instrumentKey, volume: row.volume == null ? null : row.volume, openInterest: row.openInterest == null ? null : row.openInterest, completed: true }));
  }
  listGaps({ instrumentKey, sessionDate }) { this.#requireOpen(); return this.db.prepare(`SELECT timestamp, status, detected_at AS detectedAt, resolved_at AS resolvedAt FROM data_gaps WHERE instrument_key=? AND session_date=? AND status='missing' ORDER BY timestamp`).all(instrumentKey, sessionDate); }
  pruneSessionsBefore({ instrumentKey, cutoffDate }) {
    this.#requireOpen();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoffDate)) throw new TypeError('Retention cutoff must be a YYYY-MM-DD date.');
    const expired = this.db.prepare('SELECT session_date AS sessionDate FROM trading_sessions WHERE instrument_key=? AND session_date<? ORDER BY session_date').all(instrumentKey, cutoffDate).map(row => row.sessionDate);
    if (!expired.length) return { cutoffDate, deletedSessionDates: [] };
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const removeCandles = this.db.prepare('DELETE FROM one_minute_candles WHERE instrument_key=? AND session_date<?');
      const removeGaps = this.db.prepare('DELETE FROM data_gaps WHERE instrument_key=? AND session_date<?');
      const clearExpiredCheckpoint = this.db.prepare('DELETE FROM recovery_checkpoints WHERE instrument_key=? AND session_date<?');
      const removeSessions = this.db.prepare('DELETE FROM trading_sessions WHERE instrument_key=? AND session_date<?');
      removeCandles.run(instrumentKey, cutoffDate); removeGaps.run(instrumentKey, cutoffDate); clearExpiredCheckpoint.run(instrumentKey, cutoffDate); removeSessions.run(instrumentKey, cutoffDate);
      this.db.exec('COMMIT');
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
    return { cutoffDate, deletedSessionDates: expired };
  }
  listSessions(instrumentKey) { this.#requireOpen(); return this.db.prepare(`SELECT session_date AS sessionDate, session_start_timestamp AS sessionStartTimestamp, session_close_timestamp AS sessionCloseTimestamp FROM trading_sessions WHERE instrument_key=? ORDER BY session_date DESC`).all(instrumentKey); }
  saveCheckpoint({ instrumentKey, sessionDate = null, lastProcessedCandleTimestamp = null, recoveryState, lastSuccessfulRecoveryAt = null }) { this.#requireOpen(); this.db.prepare(`INSERT INTO recovery_checkpoints(instrument_key, session_date, last_processed_candle_timestamp, recovery_state, last_successful_recovery_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(instrument_key) DO UPDATE SET session_date=excluded.session_date,last_processed_candle_timestamp=excluded.last_processed_candle_timestamp,recovery_state=excluded.recovery_state,last_successful_recovery_at=excluded.last_successful_recovery_at,updated_at=excluded.updated_at`).run(instrumentKey, sessionDate, lastProcessedCandleTimestamp, recoveryState, lastSuccessfulRecoveryAt, this.now()); }
  checkpoint(instrumentKey) { this.#requireOpen(); const row = this.db.prepare(`SELECT session_date AS sessionDate,last_processed_candle_timestamp AS lastProcessedCandleTimestamp,recovery_state AS recoveryState,last_successful_recovery_at AS lastSuccessfulRecoveryAt,updated_at AS updatedAt FROM recovery_checkpoints WHERE instrument_key=?`).get(instrumentKey); return row || null; }
  migrationVersion() { this.#requireOpen(); return this.db.prepare('SELECT MAX(version) AS version FROM schema_migrations').get().version || 0; }
}

module.exports = { CandleStore, DEFAULT_DATA_DIRECTORY, DATABASE_FILENAME, SCHEMA_VERSION, sessionDateFor, retentionCutoffDate, sourceRank };
