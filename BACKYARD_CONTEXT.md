# Backyard Connect — Project Context for Codex

Status: approved architectural direction; implementation not yet verified.
Purpose: transfer the finalized context of the ChatGPT planning conversation into a new Codex session in VS Code. This document supersedes earlier brainstorming and is the starting specification, not evidence that features have already been implemented.

## 1. Project identity and objective

**Backyard** is the ecosystem. **Backyard Connect** (`backyard-connect`) is its main open-source framework: a modular, self-hostable, application-agnostic peer-to-peer communication toolkit for private, real-time browser applications.

Tagline: **Deploy once. Connect directly.**

The idea is to let developers build the actual application while Backyard handles connection setup, data transport, private sessions and the supporting infrastructure. Gaming is the first demonstration, not the framework's defining purpose. The project should not require a central Backyard-operated service. Free personal hosting is a design target, not a guarantee.

## 2. Final architectural decisions (do not revert)

- One framework repository: `backyard-connect`. Use a modular TypeScript monorepo with a shared Core and two selectable connection modules, Rooms and Federation.
- **The application developer chooses the module during development.** Do not require applications to present a Rooms/Federation mode selector to end users. An application may support both only if its developer explicitly chooses to do so.
- Core must be independently usable by developers implementing their own signaling workflows. It must not require Vercel, Redis, React or Next.js.
- Rooms and Federation share a common connected-session/data transport interface. Their discovery, admission and connection setup workflows differ.
- Vercel and Redis are replaceable infrastructure adapters, not intrinsic dependencies of the networking engine.
- WebRTC Data Channels carry application data directly between browsers whenever possible; TURN may relay encrypted traffic if direct connectivity fails.
- No game physics, game rules, rendering, controller mapping, document synchronization or other application-specific logic belongs in the framework.
- V1 targets exactly two peers, online at the same time, exchanging data. Audio/video, multi-peer and offline delivery are future extensions.
- No mandatory central room directory, shared Backyard signaling server, account service or paid service operated by the project maintainer.
- MIT license for original framework code; respect upstream licenses and proprietary assets.

## 3. The two connection models

### 3.1 Rooms — one deployment per group

One person forks/deploys an application to their Vercel account, configures storage and an owner passphrase. The owner creates a room and sends an invitation to a friend. The friend opens the owner's website, joins that specific room, and the two browsers connect over WebRTC.

The guest needs no GitHub, Vercel or Redis account. The owner passphrase remains private; guest admission uses a scoped invitation credential. Short local room identifiers are possible because both participants already know the website. A short identifier alone should not be treated as a strong authentication secret.

### 3.2 Federation — one personal deployment per user

This is the user's original idea, and must not be confused with Rooms.

1. Both users independently fork/deploy the same compatible application to their own Vercel accounts.
2. Each configures their own storage and private passphrase, then bookmarks their own site.
3. Each authenticates on their own site. They never share their personal passphrases or need to visit the other's application UI.
4. User A creates a room on A's instance and receives a Smart Room Code.
5. User B pastes that code into the Join Room screen on B's instance.
6. Backyard locates A's signaling endpoint, validates the invitation, reserves the second seat and exchanges the information required for WebRTC.
7. Both peers indicate readiness where the application requires it. The application starts its session after both are connected and ready.
8. Application data moves over the peer connection, not through Vercel during normal direct gameplay/data exchange.

Each deployment serves its own UI and personal authentication. The room creator's infrastructure may handle more room coordination; usage is not necessarily split equally. Both approaches distribute hosting among independent owners/groups rather than making the project maintainer host every user.

### 3.3 Comparison

| Feature | Rooms | Federation |
|---|---|---|
| Deployments for two users | One | Two independent deployments |
| Owner authentication | Owner of shared site | Each user's own site |
| Guest admission | Scoped invitation | Remote room invitation |
| Discovery | Local room lookup | Instance-aware discovery |
| Room identifier | Local code / invite | Smart Room Code |
| Signaling | Shared instance | Remote instance-aware signaling |
| Storage | One room store | Independent stores; creator owns authoritative room |
| Data transport | WebRTC | Same WebRTC transport |
| Application synchronization | Application-owned | Same application-owned logic |
| Version mismatch | Less likely | Explicit compatibility negotiation |
| Mandatory central Backyard service | No | No |

Rooms is simpler and easier for casual guests. Federation offers personal infrastructure ownership and interoperability across independent deployments, at the cost of more connection setup/security work. Neither inherently improves gameplay latency when using equivalent peer network paths.

## 4. Module boundaries

| Component | Shared Core | Rooms-specific | Federation-specific |
|---|---|---|---|
| Transport | WebRTC peer lifecycle, channels, text/JSON/binary, ping, backpressure | Uses Core | Uses Core |
| Signaling | SDP/ICE exchange primitives and pluggable signaling contract | Same-instance workflow | Remote endpoint discovery and signaling workflow |
| Security | Token generation/verification primitives, validation, session abstractions | Owner and guest policies | Remote invitation admission and cross-origin trust boundaries |
| Rooms | Room lifecycle/storage contracts, expiry, atomic reservation, readiness primitives | Local lookup, local codes, guest invitation flow | Smart codes, remote room admission, version negotiation |
| Recovery | Connection state and recovery primitives | Local rejoin workflow | Remote rejoin workflow |
| Infrastructure | Replaceable storage/hosting contracts | Single deployment template | Independent deployment template |

Core alone can connect two browsers through manually exchanged SDP/ICE information or a developer-provided signaling implementation. It does not need a room directory, backend or database for that basic use case. Shared backend primitives may be exposed through separate server entry points so browser consumers do not bundle secrets, Node-only code or Redis clients.

The public SDK should make connected-session operations consistent across Rooms and Federation while preserving module-specific configuration and admission behavior. A generic readiness mechanism may be provided, but game start rules remain application-owned.

## 5. Smart Room Codes and cross-instance signaling

Smart Room Code is our proposed invitation format, not an existing product or implemented standard. The mechanism uses established concepts: an address plus an opaque credential identifies a remote resource. It does not require inventing a new transport protocol.

Illustrative decoded payload:

```json
{
  "v": 1,
  "origin": "https://alice-football.vercel.app",
  "roomId": "example-room-id",
  "invite": "opaque-cryptographically-random-secret"
}
```

A versioned, copy-paste-friendly encoding such as `BYC1.<base64url payload>` can be considered. Encoding is not encryption, signing or authentication. Use a cryptographically secure random invitation secret (e.g. at least 128 bits of entropy), short expiry, scope to the intended room/application and atomic one-time admission. Do not include the owner passphrase, database credentials or other long-lived secrets. Avoid logging invitation credentials or putting them in query strings that can leak via history/referrers.

A globally resolvable six-character code across arbitrary independent deployments cannot be assumed without a shared discovery mechanism. We accept a longer invitation code or explicit instance address instead of requiring a global directory.

Proposed minimal flow (validate and finalize in implementation):

1. A authenticates to A's own backend and creates a room with an expiring invite.
2. B authenticates to B's own backend, decodes the invite locally and validates its structure/origin.
3. B's browser contacts A's narrowly scoped HTTPS signaling API using the invite; A atomically admits one guest and issues a room-scoped session credential.
4. The two browsers exchange SDP offers/answers and ICE candidates via the creator's temporary signaling mailbox. They need not expose their entire private application to each other. B's backend need not proxy requests to arbitrary external hosts.
5. WebRTC connects directly or through configured TURN; perform protocol/application compatibility checks and transition to connected/ready states.
6. Expire temporary signaling data; retain only the minimum required for bounded recovery. A remains the authoritative room store for admission/seat allocation.

Prefer a browser-to-creator signaling path where feasible to avoid unnecessary server-to-server requests and SSRF exposure. Evaluate CORS and cross-origin isolation requirements explicitly. Do not confuse cross-instance connectivity with a requirement that both servers maintain mirrored room databases. If server-to-server federation is introduced, document its trust model and enforce rigorous URL/IP/redirect validation.

## 6. Infrastructure and technology stack

| Area | Proposed choice |
|---|---|
| Language | TypeScript, strict typing |
| Backend runtime | Node.js |
| Workspace | pnpm monorepo |
| Transport | Native browser WebRTC Data Channels |
| Signaling | HTTPS mailbox/polling baseline candidate; WebSockets if validated |
| Room storage | In-memory adapter for local development; Upstash Redis adapter for deployed use |
| Security | Web Crypto / Node crypto; appropriate password hashing and secure randomness |
| Validation | Zod or equivalent |
| Build | tsup or equivalent, selected after compatibility check |
| Unit tests | Vitest |
| Browser integration | Playwright |
| CI | GitHub Actions |
| Hosting target | Vercel Hobby for personal/non-commercial deployments |
| Distribution | npm, modular exports; names subject to availability |
| Editor | VS Code with Codex |

Vercel hosts application files and short-lived backend operations such as authentication, room admission and signaling. It does not run the actual game simulation or act as the default gameplay relay. Redis stores temporary shared room/signaling state because serverless requests may be served by different instances. Use atomic operations and expiry; never rely on process-local memory for deployed coordination.

The earlier conversation discussed Vercel WebSockets and one-click Redis provisioning. Do not assume either works on Hobby exactly as proposed. Check current official documentation and perform a real deployment proof. HTTPS short polling with bounded backoff/expiry is a reasonable fallback and may be the simplest V1 baseline. This transport choice is a proposed implementation refinement, not a previously measured result. Do not assume arbitrary WebSocket libraries can run unchanged in Vercel Functions.

STUN helps discover network paths; TURN relays traffic where necessary. Make ICE servers configurable. No unlimited free TURN service is assumed. Do not embed permanent TURN credentials in client bundles; use an appropriate credential provisioning approach. Document what happens when no direct path or usable relay exists.

## 7. Public API direction (illustrative, not implemented)

```ts
import { createPeer } from 'backyard-connect/core';
import { createClient as createRoomsClient } from 'backyard-connect/rooms';
import { createClient as createFederatedClient } from 'backyard-connect/federation';

// Application developer chooses one module:
const network = createRoomsClient(config);
// or: const network = createFederatedClient(config);

const invitation = await network.createRoom();
// On the second peer: await network.joinRoom(invitation);
// Wait for connection establishment before sending.
network.onMessage((message) => { /* application handles payload */ });
network.send({ type: 'example', payload: 'Hello' });
network.setReady(true);
network.disconnect();
```

Define a common connected-session interface early, including reliable/ordered messaging, optional unreliable updates, binary payloads, connection state, errors, subscriptions/unsubscribe, cleanup and bounded buffering. Decide precise method signatures, asynchronous behavior, payload limits, event schemas and package exports during Stage 1 and refine through evidence. The API above is not a compatibility promise.

The framework must carry arbitrary application payloads without knowing whether they describe a football kick, chat message or playback position. It does not automatically synchronize simulations or convert a single-player game into multiplayer.

## 8. Proposed repository layout

```text
backyard-connect/
  AGENTS.md
  README.md
  BACKYARD_CONTEXT.md
  ARCHITECTURE.md
  ROADMAP.md
  PROGRESS.md
  LICENSE
  package.json
  pnpm-workspace.yaml
  tsconfig.json
  packages/
    core/             # browser transport + shared primitives, separate server entry points
    protocol/         # shared types, schemas, protocol versions
    rooms/            # single-instance client/server workflow
    federation/       # cross-instance client/server workflow, smart codes
    sdk/              # common contracts and public exports
  adapters/
    memory/
    redis/
    vercel/
  examples/
    basic-p2p/
    rooms-demo/
    federation-demo/
  templates/
    rooms-vercel/
    federation-vercel/
  tests/
  docs/
  .github/
```

This is a target, not a mandate to create empty packages immediately. Keep the dependency graph acyclic: protocol/contracts and core below Rooms/Federation; infrastructure adapters implement contracts; public SDK composes/exports them. Avoid importing application examples into libraries. Keep browser and server bundles isolated. Decide whether to publish one package with subpath exports or multiple workspace packages after validating the distribution design. `backyard-connect` and any npm scope availability are unverified.

## 9. Framework development roadmap — eight stages

Implement one approved stage at a time. Security and tests begin at Stage 1; Stage 7 is hardening, not the first time they are considered.

### Stage 1 — Foundation and feasibility
- Inspect the repository and local toolchain. Establish strict TypeScript, workspace/package contracts, dependency boundaries, build/test scripts, linting and CI basics.
- Write architecture, protocol sketches, threat model, roadmap and progress documentation.
- Validate deployment assumptions early: Vercel Hobby serverless endpoints, Redis provisioning/atomic operations, signaling options, CORS and cross-origin requests between two deployments, and configurable ICE/TURN.
- Small isolated feasibility experiments are allowed; no game or full production module implementation.
- Exit gate: reproducible local workspace, passing smoke tests, documented contracts, verified evidence or clearly identified blockers for deployment assumptions. Do not mark external tests passed without actually running them.

### Stage 2 — Core networking
- Browser peer lifecycle, manual offer/answer and ICE exchange, reliable/ordered and optional unreliable channels, text/JSON/binary payloads, ping, connection state, bounded buffers and cleanup.
- Configurable ICE servers, explicit error handling and custom signaling contract.
- Minimal two-browser connection demonstration without Rooms or Federation; no required Redis/backend.
- Exit gate: two real browser contexts exchange messages and binary data, detect closure and clean up; test transport behavior and record network conditions.

### Stage 3 — Core backend primitives
- Passphrase verification, owner sessions, secure invitation tokens, room lifecycle/expiry, atomic reservation and readiness primitives, validation and rate limiting.
- In-memory and Redis storage adapters with shared contract tests. Separate server-only dependencies from client code.
- Exit gate: tests cover expiry, replay, simultaneous joins, unauthorized operations, and storage behavior. Verify deployed storage rather than assuming in-memory tests prove serverless correctness.

### Stage 4 — Rooms module
- Owner login, create room, local code/invitation, guest admission without owner passphrase, automated signaling, two-peer capacity, readiness, leave/expiry and basic reconnection.
- One Vercel deployment, one storage instance, two browsers. Guest needs no hosting account.
- Exit gate: real two-browser session on a deployed instance, with negative tests for unauthorized/expired/reused invites and third participant rejection.

### Stage 5 — Federation module
- Versioned Smart Room Codes, safe parsing, remote discovery, scoped admission, cross-instance signaling, origin/trust policies, protocol/application compatibility, remote rejoin/recovery.
- Two independent Vercel deployments with separate Redis stores and separate owner passphrases; both users remain on their own sites.
- Exit gate: create on A, join from B, exchange data, synchronize readiness, reject invalid invites and incompatible versions; test cross-network paths where available. No mandatory global directory or central Backyard service.

### Stage 6 — Public SDK and developer experience
- Stabilize shared connected-session API and independent Core/Rooms/Federation entry points, type declarations, browser/server separation, structured errors/events and configuration.
- Deployment adapters/templates, minimal examples, package export checks and clean consumer installation tests.
- Exit gate: a fresh consumer can integrate each module independently without importing the other connection model or internal infrastructure code unnecessarily.

### Stage 7 — Reliability, security and deployment hardening
- Browser compatibility, restrictive networks and forced TURN tests, disconnect/recovery, concurrent admission, malformed/oversized inputs, rate limits, invitation replay and origin attacks, version mismatches and resource use.
- Measure latency and throughput under documented conditions; do not promise universal direct connectivity or unlimited free usage.
- Review security, dependency boundaries, storage expiry and cleanup. Document unsupported scenarios.
- Exit gate: test matrix with actual results, resolved release-blocking defects, explicit known limitations and reproducible deployments.

### Stage 8 — Public release
- Publish versioned npm distribution after package availability/authorization checks, documentation, quickstarts, API reference, examples, deploy templates, license, contribution/security guidance and changelog.
- Verify installation in a clean consumer project. Target v1.0.0 only if release criteria are met; prereleases are acceptable.
- Exit gate: release artifacts and instructions verified, with remaining limitations documented. Do not publish, push or deploy externally without appropriate user approval/credentials.

## 10. V1 scope and non-goals

V1: exactly two online peers; text/JSON/binary data; reliable and optional unreliable channels; standalone Core; Rooms and Federation; secure owner/guest/remote admission; Smart Room Codes; compatible session lifecycle; Redis/memory adapters; Vercel deployment path; configurable STUN/TURN; basic recovery and documented tests.

Future: WebRTC media tracks for microphone/camera/screen sharing, media renegotiation, multi-peer connections, offline delivery, persistent identity/contact systems, additional hosting adapters and more advanced collaboration. Design extension points now without implementing these features prematurely.

Not promised: automatic game conversion, automatic document synchronization, persistent chat, anonymity, guaranteed direct connections, cheat-proof P2P games, unlimited free hosting, arbitrary native program execution or a mandatory centralized service.

## 11. Future applications and independent repositories

The framework must be completed independently of real applications. Minimal test pages (message/ping/binary demonstrations) are appropriate, not full products.

| Repository | Plan | Connection model |
|---|---|---|
| backyard-connect | Build framework from scratch | Core, Rooms and Federation modules |
| backyard-football | Original 1v1 top-down 2D football, TypeScript/Canvas, proposed host-authoritative simulation | Federation is the original intended model; developer may choose Rooms |
| backyard-cricket07 | Future fork/adaptation of existing browser port | Federation intended; Rooms also possible |
| backyard-chat | Live private text messages | Either |
| backyard-share | Direct file transfer | Either; application implements chunking/backpressure handling |
| backyard-watch | Synchronize playback of independently available media | Either; application implements timing/drift correction/player integration |
| backyard-board / backyard-code / backyard-docs | Collaborative data applications | Either; application implements conflict/state synchronization |
| backyard-call | Voice/video calls | Requires media extension |

Application developers choose the appropriate module, not the end user. A game can reuse the same simulation/rendering code in either architecture if it targets the common session interface; both modes require integration tests. Even when users visit one shared website, there are two running browser game instances. In Federation, each website serves its own game files; gameplay still synchronizes via WebRTC.

### Future Cricket 07 integration context

Candidate upstream: https://github.com/Dhaiwat10/cricket07-browser (verify repository, current source, build and license before implementation). Earlier planning identified a WebAssembly/WebGPU browser port with existing deterministic lockstep netplay and a separate signaling/room service. The intended approach is to retain compatible runtime, graphics/audio/input mapping and lockstep machinery, adapting its signaling/data transport to Backyard rather than reimplementing the game.

This integration is not tested. Verify actual upstream implementation, message reliability/timing requirements, compatible game builds/assets, browser COOP/COEP requirements, deployment size and build environment. Do not redistribute EA proprietary game assets or translated executable merely because the upstream tools are MIT-licensed. Require legally obtained compatible game files and confirm distribution rights. Do not work on Cricket 07 during framework stages.

## 12. Security and correctness requirements

- Separate owner authentication from room-scoped invitation/session credentials. Never require remote participants to learn another owner's passphrase.
- Store password verifiers securely; use secure cookies or scoped tokens with explicit expiry and CSRF protections appropriate to the design. Never expose server secrets via client configuration.
- Use strong random tokens, atomic admission and expiry; restrict each room to two participants. Define replay and reconnect behavior explicitly.
- Validate protocol messages, payload sizes, rate limits, origins, remote URLs and application/protocol compatibility. CORS is not authentication.
- Avoid arbitrary server-side URL fetching; if needed, enforce SSRF protections including redirects and private/internal destinations. Treat remote instances as untrusted.
- Use HTTPS and WebRTC's encrypted transport. Do not claim end-to-end identity authentication or anonymity beyond the implemented threat model. Peers may learn network information; a compromised application can expose data.
- Do not place secrets in repository files, logs, URLs or browser bundles. Provide `.env.example` with placeholders only.
- Test actual browsers and real deployments; never label a mocked connection as a verified network connection. Document relay/provider dependencies and free-tier limits.

## 13. Codex workflow and instructions

User develops in VS Code using Codex. The user prefers stage-by-stage implementation and approval before proceeding. This file replaces the long ChatGPT conversation as the consolidated context.

1. Read this document completely and inspect existing repository contents before proposing changes. Existing code and observed test results take precedence over illustrative directory/API sketches; report contradictions before changing the architecture.
2. Create or update `AGENTS.md`, `README.md`, `ARCHITECTURE.md`, `ROADMAP.md` and `PROGRESS.md` as appropriate in the approved stage. Keep this context and architectural decisions consistent.
3. Implement only the approved stage. Do not start later stages, games, media or unrelated features without explicit approval.
4. Make changes directly in the workspace, run relevant checks, and fix problems in scope. Do not invent successful deployment/test outcomes.
5. Report files changed, decisions/deviations, exact test commands and results, blockers, external actions requiring user setup, and whether exit criteria are met. Update progress documentation.
6. Do not overwrite unrelated work, commit secrets, push, publish packages or provision paid/external services without approval.
7. Stop at the stage boundary and ask for approval before proceeding. If blocked on live account access, provide exact reproducible manual verification steps and mark the check pending.

## 14. Initial status and open decisions

No actual implementation, benchmark, package publication or deployment is established by this conversation. Inspect the repository for current state. The following require validation rather than assumptions:

- Actual Vercel Hobby capabilities/quotas, signaling transport and Redis integration experience.
- Browser-to-remote signaling and security/CORS behavior; whether additional server federation is necessary.
- Invitation format, precise protocol and common SDK contracts.
- TURN availability, cost and credential strategy; real-world connection success.
- npm package name/scope and export/build design.
- Future Cricket 07 compatibility and licensing (out of V1 framework scope).

## 15. First Codex prompt

> Read BACKYARD_CONTEXT.md completely and inspect the current workspace. Treat this file as the finalized project direction from my previous ChatGPT conversation. Prepare a concrete implementation plan for Stage 1 only, including package boundaries, proposed contracts, toolchain setup, threat model and the smallest experiments needed to verify Vercel/Redis/cross-instance signaling feasibility. Identify contradictions, assumptions, blockers and any proposed deviations. Do not write implementation code or proceed to later stages yet. Wait for my approval of the Stage 1 plan.

