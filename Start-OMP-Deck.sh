#!/usr/bin/env bash
# Launcher for the omp-deck dev stack (docker) — sibling of Start-OMP-Deck.cmd
# (Windows). Starts the dev stack, opens the deck in the browser, or manages
# the running stack.
#
# Dev stack only — this never starts anything on the host. See
# docker-compose.dev.yml for the shape.
set -euo pipefail

cd "$(dirname "$0")"

COMPOSE=(docker compose -f docker-compose.yml -f docker-compose.dev.yml)
DECK_URL="http://127.0.0.1:5174"

KB="${OMP_DECK_KB_HOST:-./kb}"
DATA="${OMP_DECK_DATA:-./data}"
AGENT="${OMP_DECK_AGENT_HOST:-./agent}"

# Parse args: subcommand (default: start) + optional --reseed/--seed flag.
# Subcommand wins over flags in any position; a flag-only or flag-first invocation
# starts the stack (as before).
CMD="start"
RESEED=0
for arg in "$@"; do
  case "$arg" in
    --reseed|--seed) RESEED=1 ;;
    start|stop|status|logs|foreground) CMD="$arg" ;;
  esac
done

seed() {
  # Copy prod kb/data/agent subtrees into ./.deck-dev ONCE (never overwrite).
  local dest_dir="./.deck-dev"
  mkdir -p "$dest_dir"

  seed_subtree() {
    local src="$1" dest="$2" name="$3"
    if [ "$RESEED" -eq 1 ]; then
      if [ -e "$dest" ]; then
        echo "  Re-seeding $name (removing existing $dest)..."
        rm -rf "$dest"
      fi
    elif [ -e "$dest" ]; then
      echo "  $name already seeded in ./.deck-dev — skipping (use --reseed to replace)."
      return 0
    fi

    if [ ! -e "$src" ]; then
      echo "  $name: no prod source found at $src — skipping seed."
      mkdir -p "$dest"
      return 0
    fi

    echo "  $name: seeding $dest from $src..."
    mkdir -p "$dest"
    # Never seed .env or .env.* — they carry prod secrets. Everything else copies as-is.
    (cd "$src" && tar --exclude='.env' --exclude='*/.env' --exclude='.env.*' --exclude='*/.env.*' -cf - .) | (cd "$dest" && tar -xf -)
  }

  seed_subtree "$KB"   "$dest_dir/kb"    "kb"
  seed_subtree "$DATA" "$dest_dir/data"  "data"
  seed_subtree "$AGENT" "$dest_dir/agent" "agent"

  # The seeded data dir carries prod's managed .env with live secrets (provider
  # keys, Telegram bot token). Strip every sensitive key so the dev stack
  # cannot pick them up — compose also blanks them, but the file itself must
  # not keep the values either. Values that compose knows are re-blanked
  # there (ANTHROPIC/OPENAI/OPENROUTER/GROQ/GOOGLE/GEMINI/XAI) plus Telegram.
  local seeded_env="$dest_dir/data/.env"
  if [ -f "$seeded_env" ] && command -v python3 >/dev/null 2>&1; then
    python3 - "$seeded_env" <<'PY'       && echo "  scrubbed sensitive keys from ./.deck-dev/data/.env"
import re, sys
p = sys.argv[1]
sensitive = re.compile(
    r"^(ANTHROPIC_API_KEY|OPENAI_API_KEY|OPENROUTER_API_KEY|GROQ_API_KEY|"
    r"GOOGLE_API_KEY|GEMINI_API_KEY|GEMINI_MODEL|XAI_API_KEY|"
    r"TELEGRAM_BOT_TOKEN|TELEGRAM_ALLOWED_USERS)\s*=", re.I)
lines = open(p).read().splitlines()
out = []
for ln in lines:
    if sensitive.match(ln.strip()):
        k = ln.split("=", 1)[0].strip()
        out.append(f'{k}=""')
    else:
        out.append(ln)
open(p, "w").write("\n".join(out) + "\n")
PY
  elif [ -f "$seeded_env" ]; then
    echo "  warning: python3 not found — ./.deck-dev/data/.env kept prod values."
    echo "           Remove or blank its sensitive keys (TELEGRAM_BOT_TOKEN,"
    echo "           ANTHROPIC/OPENAI/OPENROUTER/GROQ/GOOGLE/GEMINI/XAI keys) before use."
  fi

  # The dev container runs as uid 1000; if the host dir belongs to a different
  # uid, it cannot write. Fix ownership when we can, else say so.
  if [ "$(id -u)" -eq 0 ]; then
    chown -R 1000:1000 "$dest_dir" 2>/dev/null || true
  elif [ "$(id -u)" -ne 1000 ]; then
    echo "  note: ./.deck-dev is owned by uid $(id -u); if the container (uid 1000)"
    echo "        cannot write, run: chown -R 1000:1000 ./.deck-dev"
  fi
}

case "$CMD" in
  start)
    echo "Seeding ./.deck-dev copies from prod subtrees (once)..."
    seed
    "${COMPOSE[@]}" up -d --build
    echo "omp-deck dev stack started."
    echo "  Web:  $DECK_URL (dev server on 127.0.0.1:8789)"
    echo "  Logs: ${COMPOSE[*]} logs -f omp-deck"
    # If dev certs exist, Vite switches to HTTPS and the plain http URL breaks.
    if [ -f apps/web/ssl/server.pem ]; then
      echo "  note: apps/web/ssl/ exists — Vite is serving HTTPS; open"
      echo "        https://127.0.0.1:5174 instead of the URL below."
    fi
    sleep 4
    if command -v open >/dev/null 2>&1; then open "$DECK_URL"
    elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$DECK_URL"
    else echo "Open $DECK_URL in your browser."
    fi
    ;;
  stop)
    "${COMPOSE[@]}" down
    echo "omp-deck dev stack stopped"
    ;;
  status)
    "${COMPOSE[@]}" ps
    ;;
  logs)
    "${COMPOSE[@]}" logs -f omp-deck
    ;;
  foreground)
    # Foreground dev loop: Ctrl+C stops the stack.
    exec "${COMPOSE[@]}" up --build
    ;;
  *)
    cat <<'USAGE'
Usage: Start-OMP-Deck.sh [start|stop|status|logs|foreground] [--reseed]

  start      seed ./.deck-dev copies (once) + start the dev stack, detached (default)
  stop       stop and remove the stack (compose down)
  status     show stack status (compose ps)
  logs       stream the dev container logs
  foreground run the dev stack in the foreground (Ctrl+C stops)

Flags:
  --reseed   force re-seeding of ./.deck-dev/kb, data, agent from prod subtrees

Prod defaults (env-overridable):
  OMP_DECK_KB_HOST   default ./kb
  OMP_DECK_DATA      default ./data
  OMP_DECK_AGENT_HOST default ./agent

The dev service runs only in the docker stack; the launcher starts nothing on
the host. Web: http://127.0.0.1:5174 (dev server on 127.0.0.1:8789).
USAGE
    exit 1
    ;;
esac
