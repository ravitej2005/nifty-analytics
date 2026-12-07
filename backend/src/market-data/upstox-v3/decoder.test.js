'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const protobuf = require('protobufjs');
const { NIFTY_50_INSTRUMENT_KEY } = require('../contracts');
const { createUpstoxV3Decoder } = require('./decoder');

const decoder = createUpstoxV3Decoder();
const Long = protobuf.util.Long;
const int64 = value => Long.fromString(value, false);
// protobufjs verification accepts numeric enum values for object fixtures.
// These values are defined by the vendored official schema: Type and MarketStatus.
const TYPE = Object.freeze({ INITIAL_FEED: 0, LIVE_FEED: 1, MARKET_INFO: 2 });
const MARKET_STATUS = Object.freeze({ NORMAL_OPEN: 2 });

function frame(payload) {
  const error = decoder.FeedResponse.verify(payload);
  assert.equal(error, null, `official-schema fixture is invalid: ${error}`);
  return decoder.FeedResponse.encode(decoder.FeedResponse.create(payload)).finish();
}

test('records immutable official Upstox V3 schema provenance', () => {
  assert.deepEqual(decoder.protocol, {
    provider: 'Upstox',
    sdkPackage: 'upstox-js-sdk',
    sdkVersion: '2.32.0',
    repository: 'https://github.com/upstox/upstox-nodejs',
    sourcePath: 'src/feeder/proto/MarketDataFeedV3.proto',
    gitBlobSha: '0eccfe0def5ebc26c1ede4b696c1c701436e9e50',
    feedResponseType: 'com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse',
    localPath: decoder.protocol.localPath,
  });
});

test('decodes a schema-encoded NIFTY 50 LTPC live-feed update to a normalised tick', () => {
  const result = decoder.decodeFrame(frame({
    type: TYPE.LIVE_FEED,
    currentTs: int64('1736911800123'),
    feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 23650.25, ltt: int64('1736911800000'), ltq: int64('50'), cp: 23590 } } },
  }));
  assert.equal(result.kind, 'tick');
  assert.deepEqual(result.tick, { instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: 1736911800000, price: 23650.25, volume: 50 });
});

test('supports schema-defined NIFTY 50 index full-feed LTPC updates', () => {
  const result = decoder.decodeFrame(frame({
    type: TYPE.LIVE_FEED,
    feeds: { [NIFTY_50_INSTRUMENT_KEY]: { fullFeed: { indexFF: { ltpc: { ltp: 23651, ltt: int64('1736911801000') } } } } },
  }));
  assert.equal(result.kind, 'tick');
  assert.deepEqual(result.tick, { instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp: 1736911801000, price: 23651, volume: null });
});

test('accepts market-info messages without exposing raw provider frames', () => {
  const result = decoder.decodeFrame(frame({ type: TYPE.MARKET_INFO, currentTs: int64('1736911802000'), marketInfo: { segmentStatus: { NSE_INDEX: MARKET_STATUS.NORMAL_OPEN } } }));
  assert.deepEqual(result, { kind: 'market_info', currentTimestamp: 1736911802000, segmentStatus: { NSE_INDEX: 'NORMAL_OPEN' } });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.MARKET_INFO })), { kind: 'rejected', reason: 'invalid_market_info_timestamp' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.MARKET_INFO, currentTs: int64('8640000000000001') })), { kind: 'rejected', reason: 'invalid_market_info_timestamp' });
});

test('rejects malformed, non-binary, unsupported, and irrelevant-instrument messages safely', () => {
  assert.deepEqual(decoder.decodeFrame('not-a-buffer'), { kind: 'rejected', reason: 'non_binary_frame' });
  assert.deepEqual(decoder.decodeFrame(Buffer.from([0xff, 0xff, 0xff])), { kind: 'rejected', reason: 'malformed_protobuf' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.INITIAL_FEED, feeds: {} })), { kind: 'ignored', reason: 'nifty_50_not_present' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { 'NSE_INDEX|India VIX': { ltpc: { ltp: 12, ltt: int64('1736911800000'), ltq: int64('1') } } } })), { kind: 'rejected', reason: 'unsupported_message_type' });
});

test('rejects a NIFTY 50 feed without LTPC or required valid LTPC values', () => {
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: {} } })), { kind: 'rejected', reason: 'nifty_50_ltpc_missing' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 0, ltt: int64('1736911800000'), ltq: int64('1') } } } })), { kind: 'rejected', reason: 'invalid_ltp' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 23000, ltq: int64('1') } } } })), { kind: 'rejected', reason: 'invalid_ltt' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 23000, ltt: int64('1736911800000'), ltq: int64('-1') } } } })), { kind: 'rejected', reason: 'invalid_ltq' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 23000, ltt: int64('9007199254740992'), ltq: int64('1') } } } })), { kind: 'rejected', reason: 'invalid_ltt' });
  assert.deepEqual(decoder.decodeFrame(frame({ type: TYPE.LIVE_FEED, feeds: { [NIFTY_50_INSTRUMENT_KEY]: { ltpc: { ltp: 23000, ltt: int64('8640000000000001'), ltq: int64('1') } } } })), { kind: 'rejected', reason: 'invalid_ltt' });
});
