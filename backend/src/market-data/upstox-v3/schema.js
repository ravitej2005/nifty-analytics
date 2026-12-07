'use strict';

const path = require('node:path');

const OFFICIAL_SCHEMA = Object.freeze({
  provider: 'Upstox',
  sdkPackage: 'upstox-js-sdk',
  sdkVersion: '2.32.0',
  repository: 'https://github.com/upstox/upstox-nodejs',
  sourcePath: 'src/feeder/proto/MarketDataFeedV3.proto',
  gitBlobSha: '0eccfe0def5ebc26c1ede4b696c1c701436e9e50',
  feedResponseType: 'com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse',
  localPath: path.join(__dirname, 'MarketDataFeedV3.proto'),
});

module.exports = { OFFICIAL_SCHEMA };
