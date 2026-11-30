# Contributing to omp-deck

Thanks for your interest. omp-deck is a small enough project that there is no
heavyweight process — but a few conventions keep the codebase tidy.

## Repo layout

```
apps/
  server/          # Bun + Hono backend that embeds @oh-my-pi/pi-coding-agent
  web/             # Vite + React + Tailwind frontend
  bridges/
    telegram/      # Standalone Bun process — long-poll Telegram bridge
packages/
  protocol/        # Dep-free shared types (REST + WS frames)
docs/              # Markdown documentation site
```

Workspaces are wired through Bun's `workspaces` field in the root `package.json`.

## Production (deploying)

Prod is loopback-only, one command from the repo root:

```sh
docker compose up -d --build
```

Web on <http://127.0.0.1:5173> (Vite), API server on `127.0.0.1:8788` — both
loopback-only. Host bind-mounts default to `./kb`, `./data`, `./agent`,
`./workspace`. Copy `.env.example` → `.env` (gitignored; `.env.example` is
committed) for any `OMP_DECK_*` overrides — never commit `.env`.

## Dev loop

The dev service runs **only in a docker stack** — never host-side. The
dev stack mounts surgical source paths into the container (`apps/`,
`packages/`, root manifests, host-installed `node_modules/` — no repo root,
no `.git`, no root `.env`) plus the dev-only `./.deck-dev/{kb,data,agent}`
copies and the shared `./workspace` (host-installed node_modules, `bun install`),
so host edits land live. Update commands run **host-side**,
writes land on the host tree:

```sh
# Preferred: the launcher (Windows: double-click Start-OMP-Deck.cmd)
bash Start-OMP-Deck.sh

# Or, raw:
docker compose -f docker-compose.yml -f docker-compose.dev.yml up -d --build
```

Open <http://127.0.0.1:5174> (server on `:8789`; loopback-only — plain HTTP by default, HTTPS when dev certs exist under `apps/web/ssl/`, in which case Vite serves HTTPS). The stack is isolated from production: own project
(`omp-deck-dev`), own image (`omp-deck-dev:latest`), ports `8789`/`5174`,
dev copies under `./.deck-dev/` (`kb`, `data`, `agent` — never the prod
`./kb`, `./data`, or `./agent`), shared workspace `./workspace` (same tree — see below).
No host networking, no named shadow volumes.

```sh
# host-side — the sources are mounted, so installs/adds land on the host tree
bun install
bun add <pkg>

# logs, stop, status
docker compose -f docker-compose.yml -f docker-compose.dev.yml logs -f omp-deck
docker compose -f docker-compose.yml -f docker-compose.dev.yml stop
docker compose -f docker-compose.yml -f docker-compose.dev.yml ps
```

`apps/web/dist/` must not be stale if you run a prod build in the tree —
it is gitignored and the dev stack never serves it (Vite owns the web
half — `OMP_DECK_WEB_DIST` stays empty in dev).

### What differs from production

- **Same environment, same user** — `USER 1000:1000`, host-installed
  node_modules (bind-mounted tree); `NODE_ENV=development`; server on
  `8789`; nothing else differs.
- **Development-only data** — `OMP_DECK_DB_PATH=/data/omp-deck/deck.dev.db`,
  `OMP_DECK_DATA_DIR=/data/omp-deck`, `OMP_AGENT_DIR=/data/omp-agent`, served
  by dev copies under `./.deck-dev/` (`kb`, `data`, `agent`, seeded once by
  the launcher). Env keys left empty.
- **No auto-start** — launched manually above (`restart: "no"`).

**Kill-switch:** the production stack — `docker-compose.yml`, container
`omp-deck-omp-deck-1`, host port `127.0.0.1:8788` — is never touched by this
path. `./.deck-dev/` is never overwritten by a prod bring-up either.

### Why the container and not a host checkout

A host checkout would need a second node_modules + Vite + 8789/5174 ports
and is still the "production" environment by definition — the dev stack
shares the app's exact production image (same user, same bun, same install
semantics) with only the dev entrypoint and dev-only env vars swapped in.
One checkout, one loop.

## Worktree-first development

All development happens in a git worktree, not the primary checkout.

- Main should stay clean. Create worktrees with `git worktree add .wt/<name> -b <branch>` and work in them.
- The primary checkout remains the prod / pristine reference; the deck warns when a session would start there.
- `.wt/` is where worktrees live in this repo and is gitignored (`.wt/*`).

The deck surfaces this in the UI: the workspace picker shows a worktree filter (Sidebar and the session picker) and warns when the chosen location is the primary checkout of a repo with more than one worktree. `POST /sessions` also returns a non-fatal `warning` field in the response when a fresh session would start there.

See `.wt/plan-dev-isolation.md` for the phased isolation plan (worktree-first adoption, hooks, GitHub rulesets).

## Code quality

- In-container: `docker compose -f docker-compose.yml -f docker-compose.dev.yml exec omp-deck bun run typecheck` must pass before opening a PR.
- In-container: `docker compose -f docker-compose.yml -f docker-compose.dev.yml exec omp-deck bun run --filter '@omp-deck/web' build` must build clean.
- New REST routes go through `packages/protocol` types — no `any` at the wire.
- New SDK touchpoints go through `apps/server/src/bridge` — the route layer
  must not import `@oh-my-pi/pi-coding-agent` directly.
- WS broadcast frames go through `apps/server/src/broadcast-bus.ts`.
- Deck slash commands live in `apps/server/src/deck-slash-commands.ts`.

## Testing changes

Bun test runs across server + web + protocol workspaces:

```sh
# from the repo root (in the container)
docker compose -f docker-compose.yml -f docker-compose.dev.yml exec omp-deck bun test
# or per workspace
docker compose -f docker-compose.yml -f docker-compose.dev.yml exec omp-deck sh -c 'cd apps/server && bun test'
docker compose -f docker-compose.yml -f docker-compose.dev.yml exec omp-deck sh -c 'cd apps/web && bun test' 
```

Coverage is partial — heavy on the bridge layer (plan-mode, queue shadow,
todo synthesis, ext-ui dialogs, reducer event handling) and DB layer
(tasks, routines, notifications, deck-action steps). UI components +
routes are still primarily verified end-to-end via:

1. `bun run typecheck` across every workspace (in-container, above).
2. Manual browser smoke against <http://127.0.0.1:5174>.
3. API smokes — small PowerShell or curl scripts under `.logs/` (gitignored).

When you add a feature with non-trivial state, ship at least the
bridge-side test alongside it. Reducer cases want a unit test apiece —
look at `apps/web/src/lib/reducer.test.ts` for the pattern.

## Style

- TypeScript strict mode is on. No `// @ts-ignore` without a justification comment.
- Tailwind tokens through the theme system (`rgb(var(--token) / <alpha-value>)`).
  Do not introduce raw hex colors outside `apps/web/src/styles.css`.
- React: function components, hooks. No class components, no HOCs.
- Server: Hono + Bun. No Express.

## Commits

Conventional Commits welcome but not enforced. Keep messages descriptive —
"fix bug" is not enough; "fix: kanban refetch missed broadcast on inbox-promote"
is.

## Filing issues

If you hit a bug, a minimal repro plus your `bun --version`, OS, and
`@oh-my-pi/pi-coding-agent` version is all we need.

## License

By contributing you agree that your contributions are licensed under the MIT
license (see [LICENSE](./LICENSE)).
