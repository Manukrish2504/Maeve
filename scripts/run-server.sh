#!/usr/bin/env bash
# Run Maeve Core in the foreground. Used by the launchd agent (scripts/install.sh) and by hand. Usage: scripts/run-server.sh
set -euo pipefail
export MAEVE_HOME="${MAEVE_HOME:-$HOME/Maeve}"
# launchd starts with a bare PATH; bun, claude and uv live in these directories.
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")/../server"
[ -d node_modules ] || bun install
exec bun run src/index.ts
