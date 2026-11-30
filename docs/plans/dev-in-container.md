# Plan — omp-deck dev-in-container (bind-mounted source)

> **SUPERSEDED (2026-11-29)** — the whole-repo-mount + named-shadow-volume shape described below is dead. Current shape: prod loopback `127.0.0.1:8788` (server) + `127.0.0.1:5173` (Vite) with host-side `kb`/`data`/`agent` binds; dev loopback `127.0.0.1:8789` (server) + `127.0.0.1:5174` (Vite) with `.deck-dev` seeded copies (kb/data/agent) under `./.deck-dev/`, surgical mounts (manifests + node_modules + packages/ + apps/ — no repo root, no .git, no root .env), shared ./workspace, no shadow volumes. Loopback-only; plain HTTP by default (HTTPS when dev certs exist under apps/web/ssl/). Dated content below is history, not the current design.

## Final design (verified 2026-11-29)

- **Image** — `Dockerfile.dev` bakes the full install: manifests (root + 4
  sub-package manifests), `bun install` (dev deps + runtime deps), web
  sources NOT copied (bind mount only), `USER 1000:1000`, no dist baked.
- **Mounts** — one whole-repo bind mount `.:/app` (sources + manifests +
  everything the repo bakes) + five named shadow volumes
  (root `node_modules`, `packages/protocol/node_modules`,
  `apps/server/node_modules`, `apps/web/node_modules`,
  `apps/bridges/telegram/node_modules`) shadowed from the host. Host
  `node_modules` is never installed; a fresh clone boots directly.
- **Updates** — in-container: `docker compose ... exec omp-deck bun install`
  (verifies lockfile consistency, re-links), `bun add <pkg>` (writes
  `package.json` + `bun.lock` on the host tree via the mounted file).
- **Stack** — project `omp-deck-dev`, image `omp-deck-dev:latest`, loopback-only
  (ports `8789` server + `5174` web, Vite live, plain HTTP),
  dev data dir `./.deck-dev/data` + agent volume `./.deck-dev/agent:/data/omp-agent`,
  shared workspace `./workspace:/workspace`, `restart: "no"`,
  `healthcheck: !reset` (prod healthcheck dropped — dev brings its own).
- **Web** — plain HTTP; no ssl dir. Vite serves the web half on `5174`.
- **Ports** — dev server `8789` (prod 8788 untouched), dev web `5174`
  (prod owns 8788 server + 5173 Vite; the bundle is not served).

**Known caveat:** `docker compose watch` unsupported — shadow volumes in
`.:/app` mounts would sync a nonexistent file. Use `docker compose restart`
for a full recreate; bind mounts give live HMR otherwise.


## Context

The production stack runs from the repo's own Dockerfile + `docker-compose.yml` (container on `127.0.0.1:8788`). Today's dev loop is host-side: `bun run dev` spawns Bun server (8788) and Vite (5173) on the host, and one working tree cannot host a production deck you're chatting in and a dev deck you're iterating on at the same time (that's why `CONTRIBUTING.md` prescribes git worktrees + env isolation).

This plan adds the **dev** loop — server `bun --hot` + Vite with HMR — as a container with the code bind-mounted from the host, keeping production on the existing stack untouched. It is a **new dev mode**, not a flag on `docker-compose.yml`.

End state: bring up `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build` (project `omp-deck-dev`), which runs the server (`bun --hot`) and Vite dev server with host edits visible and hot-reloading, on loopback ports **8789** (server) and **5174** (vite), with a **separate dev DB/data dir** so the production bind-mounted `./apps/server/data` is untouched. Production compose, port mapping, and the running production container are unchanged.

## Verified facts (2026-11-28)

### Confirmed
- **Bind mounts + HMR are the textbook pattern** — Docker docs, the Compose spec (`develop.watch` actions: `rebuild`, `restart`, `sync`, `sync+restart`, `sync+exec`; GA Oct 2023 / Compose v2.22), Vite-in-container guides, and the Stack Overflow hot-reload answer all confirm: bind-mount source, map the port, no `--host` flag needed (Vite's config defaults host to 0.0.0.0). The HMR websocket rides the same port — no nginx, no `Upgrade`/`Connection` headers.
- **Vite under the `oven/bun:1.3.14` fallback shim works as a long-running dev server** (verified empirically 2026-11-28): `vite --version` → 5.4.21; HTTP 200 on `/`; TS and JSX transforms served; HMR websocket upgrades (`vite-hmr` subprotocol) and `full-reload` on host edit, including across a bind-mounted source. The `.bin/vite` shebang `#!/usr/bin/env node` resolves to the shim; TS/JSX transforms and HMR all run through it.
- **`bun --hot` under bind-mounted source works** (verified empirically: host edit → container bun watcher re-ran the module).
- **Compose 2.40.3 merge semantics** (verified empirically): `environment` merges by key (override wins); `ports` is **appended** (unique key: ip/target/published/protocol); `volumes` merges by `target` (override's bind replaces the base); `healthcheck` subkeys merge (only `test` is replaced); a `top-level` `name:` in the override renames the project (verified working); service-level `name:` is not valid.
- **Linux propagates bind-mount file changes natively** — no `CHOKIDAR_USEPOLLING=true` (macOS/Windows only). Native `inotify` flows through the mount for both `bun --hot` and Vite.
- **`vite.config.ts` defaults** `server.host` via `OMP_DECK_HOST ?? "0.0.0.0"`, `server.port` via `OMP_DECK_WEB_PORT ?? "5173"`, proxies `/api` (http) and `/ws` (`ws: true`) to the server; `/api`/`/ws` proxying verified working (200 OK through the proxy). No `--host` flag needed.
- **Plain HTTP**: the dev stack serves plain HTTP — no ssl dir is mounted or used; browsers need no CA trust. (The 2026-11-28 cert-mount fact is superseded.)
- **Config nuance — dev `OMP_DECK_WEB_DIST` must be set to empty** in the override (base pins it to `/app/apps/web/dist`; env merges by key), otherwise the dev server resolves and serves the stale prod bundle.
- **`node` in `oven/bun:1.3.14` is a fallback shim, not Node.js** — `/usr/local/bun-node-fallback-bin/node`; bare `node` errors (`Missing script to execute…`) and `node --version` also errors (exit 1, not in the plan previously); `node script.js` and `node -e` work (verified: prints `2`). Vite and its transforms work through the shim (see above).
- **Existing prod bind mounts prove the mechanism on this box** — `apps/server/data` (deck.db, drafts/) and `./workspace` are already bind-mounted; the container reads/writes them in place.
- **`apps/desktop` has no `package.json`** (stale, not a workspace entry) — excluded by the lockfile; do not ship it in the dev image.
- **Compose config parses**; production image `omp-deck:latest` (1.98GB) healthy; resources ample (280G free).

### Not yet verified (execution-phase work)
- The **actual repo app** dev-mode inside the container — production `vite build` proves the build path, not the dev loop; the synthetic-project probes above are evidence, not a substitute for the repo smoke test.
- `bun --hot` restart semantics (state regeneration after module-level change) — only re-run is proven.
- Browser-side HMR check against the real `apps/web` — do it in the verification pass.

## Decisions (default recommendations, post-critique)

1. **Layout** — single container (server + web). The production runtime is one container in the same family. `bun --hot src/index.ts` + `vite` run side-by-side (mirroring the host `dev` script). The `/api`/`/ws` proxies in `vite.config.ts` keep working with the server on `0.0.0.0:8787` (same container). Two containers remain a separate decision, not this plan.
2. **node_modules policy** — container-local full install, docker-baked.
   Whole-repo mount `.:/app` + named shadow volumes at `/app/node_modules`,
   `/app/packages/protocol/node_modules`, `/app/apps/server/node_modules`,
   `/app/apps/web/node_modules`, `/app/apps/bridges/telegram/node_modules`.
   `Dockerfile.dev` bakes the install (dev deps included); the image has
   **no sources** — everything under `/app` except shadow volumes comes
   from the bind mount. In-container `bun install` / `bun add` write
   `package.json` + `bun.lock` on the HOST tree (mounted files — atomic
   tmp+rename works on directory mounts), while the installed tree lives
   in the shadow volumes.
3. **Image** — separate `Dockerfile.dev`, never an edit of the production `Dockerfile`. `FROM oven/bun:1.3.14 AS runtime`-style: copy only manifests, no `COPY` of sources (bind mount only), `USER 1000:1000`, no dist baked. (Appending a `dev` stage after `runtime` in the existing Dockerfile is equally cache-safe — existing layers stay intact — but it edits the production file, so `Dockerfile.dev` is the choice consistent with the plan's non-goal. Keep the note in the file.)
4. **Compose file** — `docker-compose.dev.yml` override, never an edit of `docker-compose.yml`. `-f` combination; the override **must** set a top-level `name: omp-deck-dev` (never `up` against the base project — it would recreate the production container) and `image: omp-deck-dev:latest` (never build against `omp-deck:latest`).
5. **Dev data + agent dir (separate, never nested under prod data)** — sibling dir outside both, e.g. `./.deck-dev` at repo root:
   - `OMP_DECK_DATA_DIR: ./.deck-dev` → container path `/data/omp-deck` (dev DB, drafts/uploads under it, managed `.env`/audit — all in the dev dir).
   - `OMP_DECK_DB_PATH: /data/omp-deck/deck.dev.db`.
   - `OMP_AGENT_DIR: /data/omp-agent` with `./.deck-dev/agent:/data/omp-agent` (a **dedicated dev agent volume**, never the prod `omp-deck-agent` named volume).
   - `OMP_DECK_DEFAULT_CWD: /workspace` (keep prod's shared workspace mount — see note), `NODE_ENV=development`, `OMP_DECK_WEB_DIST: ""` (stale-dist fix), `OMP_DECK_HOST: "0.0.0.0"`, `OMP_DECK_WEB_PORT: "5174"`.
   - Add `./.deck-dev` to `.gitignore`; `chmod 700 ./.deck-dev`; unset provider keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`) in the override.
6. **Ports** — dev server **8789** (loopback, `127.0.0.1:8789:8789`), dev vite **5174** (loopback, `127.0.0.1:5174:5174`). Production keeps 8788/5173 (do not touch). Ports **append** under the override — verify merged output with `docker compose config` before `up`. Vite 5174 mirrors the CONTRIBUTING.md worktree scheme (avoids collision with a host-side dev server).
7. **Web in dev — plain HTTP** — no ssl dir is mounted or used; browsers need no CA trust. (The 2026-11-28 cert-mount plan is superseded.)
8. **node_modules policy note** — `apps/web/node_modules` is a host-managed symlink/dep tree; a crashed container can leave `.vite`/`.bin` state dirty. Reinstall on the host after a crash.
9. **Supervisor** — commit to one concrete form at implementation time: `CMD bun run --filter '@omp-deck/server' --filter '@omp-deck/web' dev` (single command; bun runs both apps and forwards SIGTERM; verify graceful shutdown in the smoke pass) or a tiny shell supervisor. Do not add `concurrently`/`wait-on` — not in the lockfile. `stop_signal: SIGTERM` + `stop_grace_period: 10s` reach only PID 1 — verify in verification.
10. **`docker compose watch`** — still optional / out of the first cut: bind mounts already give instant feedback; watch syncs 1GB+ node_modules on every edit and conflicts with mounting host node_modules. Actions (`rebuild`, `restart`, `sync`, `sync+restart`, `sync+exec`) noted for the follow-up; GA Oct 2023 / Compose v2.22.
11. **Workspace** — keep the shared `./workspace` mount (deliberate: the dev loop targets the same tree; prod and dev both mount it). State as a known shared-state tradeoff; a dedicated dev workspace is a future option.
12. **Stale-dist note** — with `OMP_DECK_WEB_DIST: ""`, the dev server serves the landing stub — but the guard is only effective when no `dist/` exists on the bind mount: the empty value is dropped by the `Boolean(c)` filter in `resolveWebDist` (`config.ts:68-71`), so the fallback chain (`cwd/public` → `../web/dist` → `../../apps/web/dist`) could still resolve a stale bundle if one exists. Vite owns the web half in dev; remove `dist/` before bring-up if a prod build ever lands in the tree.
13. **Process lifecycle** — `restart: "no"` (dev stack must not auto-start on boot; the base file's `unless-stopped` is overridden — verify with `docker compose config`). Light probe: `/api/health` on 8789. `.dockerignore` ships neither build nor context.
14. **Docs** — add a CONTRIBUTING.md section (container dev loop + worktree fallback for macOS/Windows and when container dev is not viable); keep `docs/deployment.md` unchanged (it documents the shipped stack). Add a kill-switch line: production compose, `omp-deck-omp-deck-1`, and host `127.0.0.1:8788` stay untouched.

## Steps

1. **Verify the dev target builds** — `Dockerfile.dev`: copy only manifests (no sources — bind mount only), no dist, `USER 1000:1000`. Run `docker build -f Dockerfile.dev -t omp-deck-dev:latest .`; then `docker run --rm omp-deck-dev:latest sh -c 'bun --version && node -e "console.log(\'shim ok\')"'` (node REPL/version errors are expected — do not smoke-test `node --version`).
2. **Write `docker-compose.dev.yml`** — overlay: `name: omp-deck-dev` (top-level), `image: omp-deck-dev:latest`, `build: { context: ., dockerfile: Dockerfile.dev }`, `volumes:` = repo root `.:/app` (+ `./.deck-dev/kb:/home/bun/kb`, `./.deck-dev/data:/data/omp-deck`, `./.deck-dev/agent:/data/omp-agent`, `./workspace:/workspace`), `command:` = dev loop (see decision 9), `ports:` = `127.0.0.1:8789:8789` + `127.0.0.1:5174:5174`, `environment:` = decisions 5 (dev data/agent/web-dist), `healthcheck: !reset` (or a light `/api/health` probe), `restart: "no"` (must not auto-start; overrides the base file's `unless-stopped`), `stop_signal: SIGTERM` + `stop_grace_period: 10s` inherited.
3. **Verify merge** — `docker compose -f docker-compose.yml -f docker-compose.dev.yml config`: project `omp-deck-dev`, ports 8789 + 5174 only (8788/5173 must NOT appear), no `OMP_DECK_WEB_DIST`, own dev data dir, dev agent dir, no prod provider keys.
4. **Bring up** — `docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build`. Confirm `docker compose ps` shows `omp-deck-dev-omp-deck-dev-1` healthy-ish (no prod container is recreated; prod stack unchanged).
5. **Verify**:
   - `curl -fsS http://127.0.0.1:8789/api/health` → `ok: true` (server half).
   - `curl -fsS http://127.0.0.1:5174` → 200 (web half; plain HTTP, no CA/-k needed).
   - Edit a host source file (e.g. touch `apps/web/src/App.tsx` or a server route) → confirm HMR/re-render in the running container (manual browser check or curl of the served page).
   - Stop/restart the dev stack → confirm the dev DB/agent dir persist under `./.deck-dev` (not lost) and the production container is untouched.
   - Confirm `docker compose ps` shows the production stack healthy and distinct (8788/5173 → prod; 8789/5174 → dev).

## Known caveats

- Browser hits plain HTTP on 127.0.0.1:5174 — no CA trust needed; the dev stack serves plain HTTP and no ssl dir.
- `--frozen-lockfile` may break against an un-regenerated lockfile the same way the production build did — it was fixed for the production stack; do not re-run the fix blindly, and never bake a lockfile edit into this phase.
- Vite under the bun shim is proven for the synthetic-project path; the repo app inside the container is the verification gate. If the web half breaks, fall back to a Node-based dev image (`node:24` base, **not** `node:24-alpine` — `@oh-my-pi/pi-natives` ships glibc-linked `.node` binaries) with bun alongside for the server half.
- `apps/desktop` (no `package.json`, stale, excluded from the lockfile) — never ship it; same behavior as the production build.
- `./apps/web/ssl/` contains CA + server private keys (untracked) — do not commit or bake into the image; add to `.gitignore` and keep the file mode 600.
- Host bun version is irrelevant — everything runs in the container; the repo is bind-mounted read-write but nothing hosts-side is executed.
- `bun install` inside the container rewrites `package.json`/`bun.lock` on the host tree; a `git checkout`/`git status` there reflects container-side updates.
- `node --version` errors on the shim; `__DEV_URL__` define (`http://0.0.0.0:5174`) is unused dead code (grep confirms no consumer) — ignore both in the dev loop.

## Out of scope

- Changing the production stack (Dockerfile/compose/data bind mounts).
- `docker compose watch` (follow-up, see decision 10).
- Two-container split, nginx/proxy/auth, Tailscale.
- `apps/desktop` removal (separate task).
- Marking `OMP_DECK_DOCKER_COMPOSE_PLAN.md` / `PLAN.md` as executed (offer at the end) — **resolved: both files were deleted 2026-11-28 (stale, prod stack shipped).**

## Critique summary

See `docs/plans/dev-in-container-critiques.md`. Four read-only perspectives were run (security, reusability+compatibility, completeness, correctness via deep online research + repo probes). One-line outcome: the dev mode is feasible and largely verified, but the plan needed 10 P0 + 7 P1 fixes (17 rows) before it could ship — primarily **project/service isolation** (dev stack must never recreate prod), **separate ports/image** (8788 is prod's), **node_modules policy chosen + mounts fixed** (`.:/app`), **dev data/agent dirs isolated from prod** (sibling dir, own agent volume), **no-context/key hygiene** (`.dockerignore` + ssl gitignore, dev env, stale dist), and **healthcheck drop done correctly** (`!reset`). Details and evidence in the critiques file.
