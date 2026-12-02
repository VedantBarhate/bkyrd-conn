# Progress — Backyard Connect

## Implemented & Verified Locally
- [x] Monorepo workspace (`pnpm`), strict TypeScript, `tsup` ESM/CJS/DTS builds, Vitest, GitHub Actions CI, MIT License.
- [x] `@backyard-connect/protocol`: Error codes, `BackyardSession` contract, Zod schemas, `BYC1` Smart Room Code codec & origin validator.
- [x] `@backyard-connect/core`: Browser `createPeer` (WebRTC reliable/unreliable/control channels, ping, readiness, compat check, bounded buffers) + `HttpMailboxTransport`; Server `RoomCoordinator`, `scrypt` passphrase auth, HMAC tokens, sliding-window rate limiter.
- [x] `@backyard-connect/adapter-memory`: In-memory `RoomStore` & `SignalingStore`.
- [x] `@backyard-connect/adapter-redis`: Upstash REST `RedisExecutor` + atomic Lua `reserveGuestSeat` & `pushSignal`.
- [x] `@backyard-connect/adapter-vercel`: Web Fetch HTTP handler, CORS policy for Federation, Node HTTP listener.
- [x] `@backyard-connect/rooms` & `@backyard-connect/federation`: Full client & server modules.
- [x] `backyard-connect` SDK + runnable `basic-p2p`, `rooms-demo`, and `federation-demo` + Vercel templates.

## Pending External Verification
- [ ] Live Vercel Hobby deployment + Upstash Redis provisioning proof (requires user Vercel/Upstash credentials).
- [ ] Real restrictive-NAT TURN relay test.
- [ ] npm package name check & publish.
