# AGENTS.md — Backyard Connect

## Architectural Invariants
- `backyard-connect` is an application-agnostic P2P communication toolkit for 2 online peers over WebRTC Data Channels.
- **No game physics, rules, rendering, or app-specific sync belongs in the framework.**
- **Developer chooses the module**: `core`, `rooms` (one deployment per group), or `federation` (one deployment per user). Do not force end users to pick a mode.
- **Keep the dependency graph acyclic**:
  `packages/protocol` -> `packages/core` -> (`packages/rooms`, `packages/federation`) -> `packages/sdk`.
  `adapters/*` implement `core/server` storage/HTTP contracts and never import `rooms`, `federation`, or `examples`.
- **Browser / server isolation**: Browser entry points (`core`, `rooms`, `federation`) must never import Node-only modules (`node:crypto`), Redis clients, or owner secrets. Server-only code lives in `/server` subpaths.
- **Security**: Separate owner passphrase auth from room-scoped invite/session/reconnect tokens. Atomic 2-seat lock, short TTLs, rate limiting, strict Zod validation, SSRF-safe origin validation.

## Commands
- `pnpm typecheck` — Typecheck all packages and adapters
- `pnpm build` — Build all packages and adapters with `tsup`
- `pnpm test` — Run Vitest test suite
