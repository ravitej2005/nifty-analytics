'use strict';

class ReconnectPolicy {
  constructor({ maxAttempts = 3, baseDelayMs = 1000, maxDelayMs = 30000, now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 0) throw new TypeError('maxAttempts must be a non-negative integer.');
    if (!Number.isFinite(baseDelayMs) || baseDelayMs < 0 || !Number.isFinite(maxDelayMs) || maxDelayMs < baseDelayMs) throw new TypeError('Reconnect delays are invalid.');
    this.maxAttempts = maxAttempts;
    this.baseDelayMs = baseDelayMs;
    this.maxDelayMs = maxDelayMs;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.attempt = 0;
    this.timer = null;
  }

  schedule(task) {
    if (typeof task !== 'function') throw new TypeError('Reconnect task must be a function.');
    if (this.timer !== null || this.attempt >= this.maxAttempts) return null;
    this.attempt += 1;
    const delayMs = Math.min(this.maxDelayMs, this.baseDelayMs * (2 ** (this.attempt - 1)));
    const nextReconnectAt = new Date(this.now() + delayMs).toISOString();
    this.timer = this.setTimer(async () => {
      this.timer = null;
      await task();
    }, delayMs);
    return { attempt: this.attempt, delayMs, nextReconnectAt };
  }

  hasPendingRetry() { return this.timer !== null; }
  reset() { this.cancel(); this.attempt = 0; }
  cancel() { if (this.timer !== null) this.clearTimer(this.timer); this.timer = null; }
}

module.exports = { ReconnectPolicy };
