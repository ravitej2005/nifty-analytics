# Upstox V3 decoder protocol record

The decoder in this directory uses the response schema from the official Upstox Node.js SDK, not a reconstructed wire format.

| Item | Verified source |
| --- | --- |
| Provider documentation | [Market Data Feed V3](https://upstox.com/developer/api-documentation/v3/get-market-data-feed/) |
| Official SDK installation reference | [Installing the Upstox SDK](https://upstox.com/developer/api-documentation/installing-sdk/) |
| SDK package | `upstox-js-sdk` version `2.32.0` |
| Official repository | <https://github.com/upstox/upstox-nodejs> |
| Feeder implementation | `src/feeder/MarketDataFeederV3.js` |
| Schema source | `src/feeder/proto/MarketDataFeedV3.proto` |
| Immutable schema blob | `0eccfe0def5ebc26c1ede4b696c1c701436e9e50` |
| Decoded root message | `com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse` |

`MarketDataFeedV3.proto` is an unchanged vendored copy of that schema, with source metadata comments only. The official feeder uses `protobufjs` to load that schema and decode each inbound WebSocket binary frame as `FeedResponse`; this project follows that same response-decoding path.

## Supported decoder output

- `market_info`: a validated `currentTs` and public segment status map only.
- `live_feed` and `initial_feed`: only a feed containing `NSE_INDEX|Nifty 50` and a valid schema-defined LTPC payload is normalized to the provider-neutral tick contract.
- LTPC carried directly, within `IndexFullFeed`, `MarketFullFeed`, or `FirstLevelWithGreeks` is supported because each is explicitly defined by the official schema.

## Deliberate exclusions

- No subscription encoder is included here.
- No connection/authentication code is changed here.
- No raw frames, tokens, authorization values, or socket URLs are returned by this decoder.
- Unrecognized, malformed, invalid, and non-NIFTY messages return concise reason codes rather than raw provider payloads.
