# Backyard Connect

**Deploy once. Connect directly.**

`backyard-connect` is a modular, self-hostable, application-agnostic peer-to-peer communication toolkit for private, real-time browser applications (2 online peers over WebRTC Data Channels).

## Project Status — Experimental Prototype

This repository is an experimental implementation of Backyard Connect, created to explore architectural approaches, networking mechanisms, federation, and SDK packaging.

Active development continues in the official Backyard Connect repository:

https://github.com/VedantBarhate/backyard-connect

This repository is retained for historical and technical reference. It is not the official distribution of Backyard Connect and is not recommended for production use.

## Architecture at a Glance

Developers choose **one** connection model at build time (end users never pick a networking mode):

1. **Core (`backyard-connect/core`)**: Standalone WebRTC peer lifecycle (reliable + unreliable channels, text/JSON/binary payloads, ping, readiness, bounded buffers) with manual or custom signaling.
2. **Rooms (`backyard-connect/rooms`)**: **One deployment per group.** The owner deploys once, logs in with a private passphrase to create a room, and shares a local room code (`BYR1.<roomId>.<invite>`) with a guest. The guest needs no account or passphrase.
3. **Federation (`backyard-connect/federation`)**: **One personal deployment per user.** Each user deploys their own copy with their own passphrase and Redis store. User A creates a room and gets a Smart Room Code (`BYC1.<base64url>`). User B pastes it on B's own site; B's browser contacts A's signaling endpoint via CORS, atomically claims the second seat, exchanges WebRTC SDP/ICE, checks version compatibility, and connects directly peer-to-peer.

## Quick Start (Local Demos)

```bash
pnpm install
pnpm build
pnpm test
```

Run the **Rooms** demo (single deployment on `http://localhost:4101`):
```bash
pnpm demo:rooms
```

Run the **Federation** demo (two independent deployments on `http://localhost:4201` and `http://localhost:4202`):
```bash
pnpm demo:federation
```

## Security & Honest Limits
- **Owner vs Guest**: Owner passphrase only gates creating rooms on an instance. Joining uses a room-scoped, 192-bit random invite token (one-time by default).
- **2-Peer Lock**: Seat reservation is atomic (`MemoryRoomStore` / Redis Lua `EVAL` in `RedisRoomStore`). A third participant is rejected with `ROOM_FULL`.
- **Direct P2P & TURN**: Game/app data travels over encrypted WebRTC Data Channels, not through Vercel. Restrictive NATs may require configuring a TURN server via `iceServers`.
- **Free Tier**: Vercel Hobby is non-commercial and subject to platform quotas.

## License
MIT — see [LICENSE](./LICENSE).

