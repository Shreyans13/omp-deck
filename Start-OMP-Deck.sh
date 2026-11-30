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

# Parse args: subcommand (default: start) + optional --reseed flag.
CMD="${1:-start}"
RESEED=0
for arg in "$@"; do
  case "$arg" in
    --reseed|--seed) RESEED=1 ;;
  esac
done
if [ "$CMD" = "--reseed" ] || [ "$CMD" = "--seed" ]; then CMD=start; fi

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
    cp -a "$src" "$dest"
  }

  seed_subtree "$KB"   "$dest_dir/kb"    "kb"
  seed_subtree "$DATA" "$dest_dir/data"  "data"
  seed_subtree "$AGENT" "$dest_dir/agent" "agent"
}

case "$CMD" in
  start)
    echo "Seeding ./.deck-dev copies from prod subtrees (once)..."
    seed
    "${COMPOSE[@]}" up -d --build
    echo "omp-deck dev stack started."
    echo "  Web:  $DECK_URL (dev server on 127.0.0.1:8789)"
    echo "  Logs: ${COMPOSE[*]} logs -f omp-deck"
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
