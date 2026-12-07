'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { ReconnectPolicy } = require('./reconnect-policy');

function fakeTimers() {
  const timers = [];
  return {
    timers,
    setTimer(task, delay) { const timer = { task, delay, cleared: false }; timers.push(timer); return timer; },
    clearTimer(timer) { timer.cleared = true; },
  };
}

test('bounds exponential reconnect attempts and permits only one pending retry', async () => {
  const clock = fakeTimers();
  const policy = new ReconnectPolicy({ maxAttempts: 2, baseDelayMs: 100, maxDelayMs: 150, now: () => 1000, ...clock });
  const first = policy.schedule(async () => {});
  assert.deepEqual(first, { attempt: 1, delayMs: 100, nextReconnectAt: '1970-01-01T00:00:01.100Z' });
  assert.equal(policy.schedule(async () => {}), null);
  await clock.timers[0].task();
  const second = policy.schedule(async () => {});
  assert.deepEqual(second, { attempt: 2, delayMs: 150, nextReconnectAt: '1970-01-01T00:00:01.150Z' });
  await clock.timers[1].task();
  assert.equal(policy.schedule(async () => {}), null);
});

test('cancels pending work and resets retry accounting after a valid tick', () => {
  const clock = fakeTimers();
  const policy = new ReconnectPolicy({ maxAttempts: 2, baseDelayMs: 10, now: () => 0, ...clock });
  policy.schedule(async () => {});
  policy.reset();
  assert.equal(clock.timers[0].cleared, true);
  const schedule = policy.schedule(async () => {});
  assert.equal(schedule.attempt, 1);
});
