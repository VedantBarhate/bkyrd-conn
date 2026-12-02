# Roadmap — Backyard Connect

- **Stage 1 — Foundation & Feasibility**: Monorepo, strict TypeScript, package contracts, threat model, CI.
- **Stage 2 — Core Networking**: WebRTC peer lifecycle, reliable/unreliable channels, text/JSON/binary, ping, readiness, bounded buffers.
- **Stage 3 — Core Backend Primitives**: Passphrase hashing/verification, HMAC session tokens, atomic 2-seat reservation, reconnect tokens, rate limiting, Memory & Redis (Lua) adapters.
- **Stage 4 — Rooms Module**: Single-instance client/server, `BYR1` local codes, HTTPS mailbox signaling.
- **Stage 5 — Federation Module**: Cross-instance client/server, `BYC1` Smart Room Codes, CORS signaling, version negotiation.
- **Stage 6 — Public SDK & Examples**: Unified `backyard-connect` subpaths, runnable Rooms & Federation demos, Vercel templates.
- **Stage 7 — Hardening**: Browser integration tests (Playwright), restrictive network/TURN verification, load/rate-limit verification.
- **Stage 8 — Public Release**: npm availability check, versioned publish, live Vercel + Upstash deployment proof.
