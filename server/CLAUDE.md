# server — the Chronicle server

One Node process: serves the built client, answers the API, streams live
changes. Design and rationale: `plans/v2-server-design.md`. TypeScript,
bundled by esbuild (`scripts/build-server.mjs`) into `dist-server/main.mjs`,
**no `node_modules` at runtime** — `node:http`, `node:sqlite`, `node:crypto`,
`node:zlib`, plus `@simplewebauthn/server`, which esbuild bundles into the
one file. Keep it that way; the Docker image carries no `node_modules`.

## Files

- `main.ts` — env → `createApp` → listen. SIGTERM closes streams cleanly.
- `app.ts` — every route, the CSRF check, the HTTPS-only sign-in rule.
- `db.ts` — SQLite schema (`CREATE TABLE IF NOT EXISTS`), `transaction()`.
- `auth.ts` — scrypt passwords, hashed session tokens, rate limits, the
  "recently verified" window.
- `passkeys.ts` — WebAuthn via `@simplewebauthn/server` (bundled): sign up,
  sign in, add, rename, remove, and "confirm it's you". Ceremonies are
  single-use and expire after 5 minutes.
- `softAuthenticator.ts` — a software passkey authenticator for tests.
- `records.ts` — the record store and `PushApplier` (merge, authorise, validate).
- `access.ts` — **the privacy boundary**, pure: who may read/edit what.
- `validate.ts` — per-kind field schemas.
- `sync.ts` — pull, push, and `whileWatching` (the one broadcast rule).
- `hub.ts` — SSE connections and presence.
- `social.ts` — invites, connections, suggestions, grants, public links,
  account deletion.
- `static.ts` — dist/ with caching rules, the CSP, the build-id stamp.
- `buildid.mjs` — hash of every shipped file (`INPUTS`); `/version` and the deploy
  workflow's live check both use it. Plain JS so CI runs it without a build.
- `testkit.ts` — a real server on port 0 + a cookie-keeping client with an
  SSE reader. Every server test goes through HTTP with it.

## Invariants

- **`computeAccess` is the only answer to "who may see this".** Pulls, live
  deltas, presence and write authorisation all call it. It fails closed. A
  change to it is a security change — extend `access.test.ts` first.
- **Broadcasts are before/after comparisons, never special cases.**
  `SyncService.whileWatching(owner, change)` computes every connected
  affected account's access before and after `change` and sends the
  difference. Anything that can change visibility — a push, a grant, a
  revocation, a disconnect, a deletion — runs inside it. Adding a new kind
  of change means wrapping it, not writing a new notification path.
- **Records never change owner and trees never mix.** A record's parent must
  belong to the same owner (`checkStructure`); an editor's writes stay inside
  the granted subtree and cannot move or delete the granted subject itself.
- **Every field merges on its own clock; a tombstone is permanent.** A write
  only replaces a field whose stamp is older; a deleted record ignores all
  later writes. Clocks more than 5 minutes ahead of the server are refused.
- **A shared record is validated before it is stored** (`validate.ts`) — it is
  rendered on other people's screens.
- **Capability tokens are hashed at rest and never travel in a URL path.**
  Invite and public-link tokens arrive in request bodies (paths end up in
  proxy access logs); session tokens live in an HttpOnly cookie.
- **Every non-GET `/api` request needs `X-Chronicle: 1`** — the CSRF guard.
- **Behind the proxy (`TRUST_PROXY=true`), sign-in refuses plain HTTP.**
- **The address the rate limits count is `X-Real-IP`, else the last
  `X-Forwarded-For` entry** (`clientAddress` in `http.ts`). CapRover's nginx
  sets the first and appends to the second; every earlier `X-Forwarded-For`
  entry is whatever the client sent, and taking the first one let a made-up
  address per request walk past every per-address limit.
- **Nothing may throw out of `handle()` in `app.ts`.** An exception from a
  request listener is uncaught and ends the process, every open stream with
  it; a malformed `%` in a path parameter once did exactly that, signed out.
  Parsing and routing run inside its try; handlers inside their own catch.
- **A passkey or a password — never neither.** An account may have no
  password (a passkey-only sign-up stores an empty hash, which no password
  matches), but removing its last passkey is refused while it has none.
  Passkeys are discoverable and always require user verification.
- **Changes that could take an account over need a recent proof.** Adding a
  passkey, setting or changing the password, removing a passkey and deleting
  the account are refused with `403 {code: "confirm-identity"}` unless the
  session signed in or confirmed (password or passkey) in the last 10
  minutes (`sessions.verified_at`). The client parks the action, asks, and
  runs it again.
- **The WebAuthn origin comes from `PUBLIC_ORIGIN`** when set, otherwise from
  the request's host and scheme (which `TRUST_PROXY` makes the proxy's). A
  passkey is bound to that host: moving the app to another domain orphans
  every passkey, and people sign in with a password or a new passkey.
- **`node:sqlite` is loaded via `createRequire`**, not `import`: Vitest strips
  the `node:` prefix, and `sqlite` only exists with it.

## Running it

```
npm run dev:server   # esbuild --watch + restart, on :8787, data in .data/
npm run dev          # Vite on :5173, proxying /api and /version to :8787
npm test             # includes server/**/*.test.ts
```

Production env: `PORT` (80), `DATA_DIR` (`/data` — **must be the CapRover
volume `chronicle-data`**, which no other app shares; CapRover volume names
are global), `TRUST_PROXY` (true), `STATIC_DIR` (../dist), `PUBLIC_ORIGIN`
(optional, e.g. `https://chronicle.timpanini.com`).

**`TRUST_PROXY` defaults to on, in the code and in the Dockerfile**, because
the only way in is CapRover's nginx, which sets `X-Forwarded-*`. Exposed
directly, a client could spoof those headers (rate limits, the HTTPS-only
sign-in rule); `npm run dev:server` and the e2e runs set it to `false`.

**Container**: `docker-entrypoint.sh` starts as root, gives anything in
`/data` not owned by `node` to `node` (a volume first written by an older
root container), then `exec su-exec node …`, so node is PID 1 and gets SIGTERM
on a deploy. `HEALTHCHECK` asks `/version`. `/version` reads `version` from
`package.json`, which the image carries next to `dist-server/`
(`npm_package_version` is unset under plain `node`). The file list the build id
hashes (`INPUTS` in `buildid.mjs`) must equal the Dockerfile's build-stage
`COPY` lines; `test/deploy-contract.test.mjs` fails otherwise.

## Not built

- Any account recovery (there is no email on file, on purpose). Another
  signed-in device keeps the timelines; it can set a new password or add a
  passkey only if it can still confirm it's you — with a passkey it holds,
  or within 10 minutes of its own sign-in.
- Incremental pulls: a reconnect pulls everything visible. Fine at family
  scale; `records` has no sequence column yet.
- Backups: the database is one SQLite file (WAL) in the persistent directory.
