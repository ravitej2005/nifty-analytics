'use strict';

const crypto = require('node:crypto');

const SCRYPT_PREFIX = 'scrypt';
const KEY_LENGTH = 64;

function timingSafeEqual(left, right) {
  const a = Buffer.from(left || ''); const b = Buffer.from(right || '');
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function hashPassword(password, { salt = crypto.randomBytes(16), cost = 16384, blockSize = 8, parallelization = 1 } = {}) {
  if (typeof password !== 'string' || password.length < 12) throw new TypeError('Password must contain at least 12 characters.');
  const derived = crypto.scryptSync(password, salt, KEY_LENGTH, { N: cost, r: blockSize, p: parallelization, maxmem: 64 * 1024 * 1024 });
  return `${SCRYPT_PREFIX}$${cost}$${blockSize}$${parallelization}$${salt.toString('base64url')}$${derived.toString('base64url')}`;
}

function passwordHashDiagnostic(encoded) {
  if (typeof encoded !== 'string') return { configured: false, valid: false, reason: 'missing' };
  const [prefix, cost, blockSize, parallelization, salt, expected, ...extra] = encoded.split('$');
  if (extra.length || prefix !== SCRYPT_PREFIX) return { configured: true, valid: false, reason: 'unsupported_format' };
  if (!/^[0-9]+$/.test(cost || '') || !/^[0-9]+$/.test(blockSize || '') || !/^[0-9]+$/.test(parallelization || '')) return { configured: true, valid: false, reason: 'invalid_parameters' };
  if (!salt || !expected) return { configured: true, valid: false, reason: 'missing_hash_component' };
  try {
    const saltBytes = Buffer.from(salt, 'base64url'); const expectedBytes = Buffer.from(expected, 'base64url');
    if (!saltBytes.length || expectedBytes.length !== KEY_LENGTH) return { configured: true, valid: false, reason: 'invalid_hash_component' };
  } catch { return { configured: true, valid: false, reason: 'invalid_hash_component' }; }
  return { configured: true, valid: true, reason: null };
}

function verifyPassword(password, encoded) {
  const diagnostic = passwordHashDiagnostic(encoded);
  if (typeof password !== 'string' || !diagnostic.valid) return false;
  const [, cost, blockSize, parallelization, salt, expected] = encoded.split('$');
  try {
    const derived = crypto.scryptSync(password, Buffer.from(salt, 'base64url'), KEY_LENGTH, { N: Number(cost), r: Number(blockSize), p: Number(parallelization), maxmem: 64 * 1024 * 1024 });
    return timingSafeEqual(derived, Buffer.from(expected, 'base64url'));
  } catch { return false; }
}

class LoginLimiter {
  constructor({ now = Date.now, windowMs = 15 * 60_000, maxAttempts = 5 } = {}) { this.now = now; this.windowMs = windowMs; this.maxAttempts = maxAttempts; this.attempts = new Map(); }
  #key(request) { return request.ip || request.socket?.remoteAddress || 'unknown'; }
  pruneExpired() { const timestamp = this.now(); for (const [key, entry] of this.attempts) if (entry.resetAt <= timestamp) this.attempts.delete(key); }
  allowed(request) { this.pruneExpired(); const entry = this.attempts.get(this.#key(request)); return !entry || entry.count < this.maxAttempts; }
  recordFailure(request) { this.pruneExpired(); const key = this.#key(request); const previous = this.attempts.get(key); const entry = !previous ? { count: 0, resetAt: this.now() + this.windowMs } : previous; entry.count += 1; this.attempts.set(key, entry); }
  clear(request) { this.attempts.delete(this.#key(request)); }
}

module.exports = { hashPassword, verifyPassword, passwordHashDiagnostic, LoginLimiter, timingSafeEqual };
