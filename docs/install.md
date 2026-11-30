# Installing omp-deck

omp-deck is the cockpit UI for [`oh-my-pi`](https://github.com/can1357/oh-my-pi)
(`omp`).

> **Fastest path:** `npm install -g omp-deck && omp-deck` — needs Bun ≥ 1.3.14
> on `PATH`. Boots on <http://127.0.0.1:8788>; authenticate via Settings →
> Providers (OAuth) or Settings → Env (API key). The `omp` CLI is **not**
> required — the deck bundles the SDK in-process. See the [README quickstart](../README.md#quickstart).

The longer paths below clone from source and run the **dev container** —
bind-mounted sources + Vite HMR + `bun --hot`, the same image family as
production. Two flavors depending on whether you already use omp on this machine:

- [Path A — You already have omp installed and authenticated](#path-a--existing-omp-user)
- [Path B — Fresh install (no omp yet)](#path-b--fresh-install)
- [Verifying the install](#verifying-the-install)
- [Where state lives](#where-state-lives)
- [Uninstall / clean slate](#uninstall--clean-slate)

## Prerequisites

| Tool | Version | Why |
|---|---|---|
| [Bun](https://bun.sh) | ≥ 1.3.14 | Runtime for both the deck server and the web bundler. |
| [Docker](https://docs.docker.com/get-docker/) | any recent (with Compose v2) | Required for the dev container path below. |
| Git | any recent | To clone the repo. |
| A modern browser | Chrome / Edge / Firefox / Safari, recent | Renders the deck. WebSocket support is required. |

You do **not** need Node.js — Bun runs everything.

---

## Path A — Existing omp user

If `omp` already works in a terminal on this machine, your `~/.omp/agent`
directory is already authenticated and populated with sessions. The deck will
pick it up automatically — no re-auth needed.

```sh
git clone https://github.com/bjb2/omp-deck.git
cd omp-deck
bash Start-OMP-Deck.sh          # Windows: double-click Start-OMP-Deck.cmd
```

Open <http://127.0.0.1:5174> — web (Vite) on `127.0.0.1:5174`, API server on
`127.0.0.1:8789`; the deck and its sessions run inside the dev container —
kb/data/agent are copies seeded under `./.deck-dev/`, never prod's live data.
Pick a workspace, create a session, send a prompt.

That's it.

### Optional: custom data dir

In the dev container, the deck writes its SQLite database (`deck.dev.db`),
env file, and bridge state under `./.deck-dev/data/` — a copy of prod's data,
never prod's live data. In prod (the default compose file), state lives under
`./data/` (override via `OMP_DECK_DATA`); kb/data/agent are the prod bind-mounts
(`./kb`, `./data`, `./agent` — override via `OMP_DECK_KB_HOST` / `OMP_DECK_DATA` / `OMP_DECK_AGENT_HOST`).

---

## Path B — Fresh install

You don't have omp on this machine. We'll install the agent globally, then
clone and run the deck.

### 1. Install Bun

Follow <https://bun.sh>. The one-liner is:

```sh
curl -fsSL https://bun.sh/install | bash      # macOS / Linux
powershell -c "irm bun.sh/install.ps1 | iex"  # Windows
```

Confirm with `bun --version`.

### 2. Install the omp CLI

```sh
bun add -g @oh-my-pi/pi-coding-agent
```

This installs the `omp` binary. omp-deck embeds the SDK in-process, so the
global CLI is optional for running the deck — but installing it gives you the
terminal experience too, and the auth flow is friendlier from a TTY.

### 3. Authenticate

Run `omp` once in any terminal. The first launch prompts you to pick a
provider:

- **Subscription / OAuth** (Claude / GPT) — opens a browser tab.
- **API key** — paste it directly.

The credentials are written to `~/.omp/agent/auth.db`. The deck reads from the
same file.

If you'd rather skip the CLI and configure keys via the deck itself, you can
proceed to step 4 — then go to Settings → Env in the deck UI and paste your
provider API key(s) there. The deck will write them to its managed `.env`.

### 4. Clone and run the deck

```sh
git clone https://github.com/bjb2/omp-deck.git
cd omp-deck
bash Start-OMP-Deck.sh          # Windows: double-click Start-OMP-Deck.cmd
```

Open <http://127.0.0.1:5174>.

You'll see a single "Welcome to omp-deck" task in the kanban. Read it; it
covers the next 10 minutes of orientation.

---

## Verifying the install

A quick smoke list after either path:

1. **Health endpoint**: `curl http://127.0.0.1:8789/api/health` returns `{"ok":true,...}`.
2. **Web**: opening <http://127.0.0.1:5174> shows the chat view (or
   the kanban — there's no auth, so any route works).
3. **First session**: click "+ new session" in the sidebar, send any prompt.
   You should see streaming text within a couple of seconds.
4. **Settings**: navigate to `/settings`. The Env section lists
   `OMP_DECK_HOST`, `OMP_DECK_PORT`, `OMP_MODEL`, provider keys (masked), etc.

If any of those fail, see [troubleshooting](#troubleshooting) below.

---

## Where state lives

- **omp session/auth data**: the SDK's agent dir — `~/.omp/agent/` in the container (prod and dev), or `PI_CODING_AGENT_DIR`; **ephemeral per container recreation**. The host-side bind-mount `./agent` (prod, override `OMP_DECK_AGENT_HOST`) / `./.deck-dev/agent` (dev, seeded copy) is a docker-side hold passed as `OMP_AGENT_DIR` — consumed only by the persisted-session count in the onboarding probe, NOT by the SDK (the SDK resolves its own dir). npm flow keeps `~/.omp/agent/` (no OMP_AGENT_DIR override — that path is probe-only).
- **Knowledge base**: `./kb/` (prod, override `OMP_DECK_KB_HOST`) bind-mounted at the container's KB root `/home/bun/kb`; the dev stack uses a copy under `./.deck-dev/kb/` (seeded once from prod's kb). The `/kb` view and the agent read/write the same markdown.
- **Deck kanban + routines + inbox**: prod `./data/deck.db` (override `OMP_DECK_DATA` / `OMP_DECK_DB_PATH`); dev `./.deck-dev/data/deck.dev.db` (`OMP_DECK_DB_PATH` / `OMP_DECK_DATA_DIR` in `docker-compose.dev.yml`).
- **Deck-managed env file + audit log**: `<dataDir>/.env` and `<dataDir>/env-audit.log` — `<dataDir>` is `./data` in prod and `./.deck-dev/data` in dev (see [configuration.md](./configuration.md) for `dataDir` resolution rules).
- **Telegram bridge mapping DB**: `<dataDir>/telegram-bridge.db` (only created
  when the bridge runs).
- **Marketplace state**: `~/.omp/plugins/installed_plugins.json` and
  `~/.omp/plugins/marketplaces.json` (managed by the SDK).

---

## Uninstall / clean slate

To wipe deck state while preserving omp's own data:

```sh
# Stop the deck (bash Start-OMP-Deck.sh stop in dev; docker compose down in prod)
rm -rf ./data/                    # prod: kanban + routines + inbox + managed env
rm -rf ./.deck-dev/               # dev: kb/data/agent copies + deck.dev.db
```

To also drop omp:

```sh
bun pm ls -g | grep oh-my-pi
bun remove -g @oh-my-pi/pi-coding-agent
rm -rf ~/.omp/                              # sessions + auth
```

---

## Troubleshooting

**`bun install` fails on a network error.** In-container, bun caches packages
in the container (override `BUN_INSTALL_CACHE_DIR` / `HTTPS_PROXY` via
`docker-compose.dev.yml`). Retry usually succeeds; the container preserves
the cache across `up` cycles.

**Port 8789/5174 is already in use.** Edit the host port mapping in `docker-compose.dev.yml` (and the matching `OMP_DECK_PORT` / `OMP_DECK_WEB_PORT`), then recreate the container. The Vite proxy follows `OMP_DECK_PORT`.

**No models appear in the model picker.** Open Settings → Env and confirm
at least one of `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` / etc. is set. If you
authenticated via `omp` CLI, the provider entries surface via the SDK's auth
store rather than env vars — switching to the deck-managed env doesn't break
that.

**Marketplace is empty.** Click "Add" on the suggested
`anthropics/claude-plugins-official` card. The deck shells out to git under
the hood, so git must be installed.

**The kanban is empty and there's no welcome task.** That means `tasks` had
rows once — the welcome seed only fires against a truly empty table. Run
`/task add <title>` in chat, or click + on the Backlog column.
