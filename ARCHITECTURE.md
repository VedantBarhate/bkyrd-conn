# Architecture — Backyard Connect

## Dependency Graph (Acyclic)

```text
packages/protocol
   ▲
   │
packages/core  (browser: WebRTC + HttpMailboxTransport | /server: crypto, rate-limit, RoomCoordinator)
   ▲
   ├── adapters/memory  (MemoryRoomStore, MemorySignalingStore)
   ├── adapters/redis   (RedisRoomStore, RedisSignalingStore via Upstash REST + Lua)
   └── adapters/vercel  (Web Fetch HTTP handler + CORS + Node listener)
         ▲
         ├── packages/rooms       (single-deployment client + /server)
         └── packages/federation  (cross-instance Smart Room Code client + /server)
               ▲
               └── packages/sdk   (public `backyard-connect` subpath exports)
```

## Browser vs Server Isolation
- Browser entry points (`core`, `rooms`, `federation`) use only Web APIs (`RTCPeerConnection`, `fetch`, `TextEncoder`, `btoa`/`atob`).
- Server entry points (`core/server`, `rooms/server`, `federation/server`) use Node `crypto` (`scryptSync`, `timingSafeEqual`, `createHmac`, `randomBytes`) and storage adapters.
- Owner passphrases and `BACKYARD_SESSION_SECRET` never leave the server.

## Smart Room Code (`BYC1`)
```json
{
  "v": 1,
  "origin": "https://alice-app.vercel.app",
  "roomId": "ABCD234567",
  "invite": "<192-bit base64url secret>",
  "appId": "my-game",
  "appVersion": "1.0.0"
}
```
Encoded as `BYC1.<base64url(json)>`. Decoding validates structure, origin scheme (HTTPS, or HTTP localhost for local dev), and `appId`/`appVersion` compatibility before making any network request.
