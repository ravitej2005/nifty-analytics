'use strict';

const protobuf = require('protobufjs');
const { createNormalisedTick, NIFTY_50_INSTRUMENT_KEY } = require('../contracts');
const { OFFICIAL_SCHEMA } = require('./schema');

const MAX_DATE_EPOCH_MS = 8_640_000_000_000_000;

function asSafeEpochMilliseconds(value) {
  const decimal = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : value && typeof value.toString === 'function' ? value.toString() : null;
  if (!decimal || !/^-?\d+$/.test(decimal)) return Number.NaN;
  const numeric = Number(decimal);
  // Epoch milliseconds must remain exact and representable as a JavaScript
  // Date; never silently round an int64 or accept an invented event time.
  return Number.isSafeInteger(numeric) && Math.abs(numeric) <= MAX_DATE_EPOCH_MS ? numeric : Number.NaN;
}

function findLtpc(feed) {
  if (feed?.ltpc) return feed.ltpc;
  if (feed?.fullFeed?.indexFF?.ltpc) return feed.fullFeed.indexFF.ltpc;
  if (feed?.fullFeed?.marketFF?.ltpc) return feed.fullFeed.marketFF.ltpc;
  if (feed?.firstLevelWithGreeks?.ltpc) return feed.firstLevelWithGreeks.ltpc;
  return null;
}

function createUpstoxV3Decoder({ root = null } = {}) {
  const protobufRoot = root || protobuf.loadSync(OFFICIAL_SCHEMA.localPath);
  const FeedResponse = protobufRoot.lookupType(OFFICIAL_SCHEMA.feedResponseType);

  function decodeFrame(frame) {
    if (!Buffer.isBuffer(frame) && !(frame instanceof Uint8Array)) return { kind: 'rejected', reason: 'non_binary_frame' };
    let message;
    try {
      message = FeedResponse.decode(frame);
    } catch {
      return { kind: 'rejected', reason: 'malformed_protobuf' };
    }
    const object = FeedResponse.toObject(message, { longs: String, enums: String, defaults: false, oneofs: true });
    // Read the decoded enum from the message, not from `toObject(...defaults:false)`:
    // proto3 does not serialize the zero-valued initial_feed enum field.
    const type = FeedResponse.fields.type.resolvedType.valuesById[message.type];
    if (type === 'market_info') {
      const currentTimestamp = asSafeEpochMilliseconds(object.currentTs);
      if (!Number.isFinite(currentTimestamp) || currentTimestamp <= 0) return { kind: 'rejected', reason: 'invalid_market_info_timestamp' };
      return { kind: 'market_info', currentTimestamp, segmentStatus: object.marketInfo?.segmentStatus || {} };
    }
    if (type === 'initial_feed' && !object.feeds?.[NIFTY_50_INSTRUMENT_KEY]) return { kind: 'ignored', reason: 'nifty_50_not_present' };
    if (type !== 'live_feed' && type !== 'initial_feed') return { kind: 'rejected', reason: 'unsupported_message_type' };

    const feed = object.feeds?.[NIFTY_50_INSTRUMENT_KEY];
    if (!feed) return { kind: 'rejected', reason: 'unsupported_message_type' };
    const ltpc = findLtpc(feed);
    if (!ltpc) return { kind: 'rejected', reason: 'nifty_50_ltpc_missing' };
    const price = Number(ltpc.ltp);
    const timestamp = asSafeEpochMilliseconds(ltpc.ltt);
    const volume = ltpc.ltq == null ? null : asSafeEpochMilliseconds(ltpc.ltq);
    if (!Number.isFinite(price) || price <= 0) return { kind: 'rejected', reason: 'invalid_ltp' };
    if (!Number.isFinite(timestamp) || timestamp <= 0) return { kind: 'rejected', reason: 'invalid_ltt' };
    if (volume != null && (!Number.isFinite(volume) || volume < 0)) return { kind: 'rejected', reason: 'invalid_ltq' };
    try {
      return { kind: 'tick', tick: createNormalisedTick({ instrumentKey: NIFTY_50_INSTRUMENT_KEY, timestamp, price, volume }) };
    } catch {
      return { kind: 'rejected', reason: 'invalid_normalised_tick' };
    }
  }

  return Object.freeze({ protocol: OFFICIAL_SCHEMA, FeedResponse, decodeFrame });
}

module.exports = { createUpstoxV3Decoder, asSafeEpochMilliseconds, findLtpc };
