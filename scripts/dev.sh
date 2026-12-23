#!/usr/bin/env bash
# Run Maeve Core in the foreground with auto-reload. Usage: scripts/dev.sh
set -euo pipefail
cd "$(dirname "$0")/../server"
[ -d node_modules ] || bun install
exec bun --watch run src/index.ts
