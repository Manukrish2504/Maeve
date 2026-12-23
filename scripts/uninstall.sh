#!/usr/bin/env bash
# Uninstall Maeve: stop and remove the launchd agent; optionally delete the workspace and stored keys.
# Usage: scripts/uninstall.sh [--workspace]     (MAEVE_HOME overrides the workspace, default ~/Maeve)
set -euo pipefail
MAEVE_HOME="${MAEVE_HOME:-$HOME/Maeve}"
LABEL=com.manushresth.maeve.core
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

if launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null; then echo "stopped $LABEL"; else echo "$LABEL was not running"; fi
if [ -f "$PLIST" ]; then rm "$PLIST"; echo "removed $PLIST"; fi

if [ "${1:-}" = "--workspace" ]; then
  echo
  echo "This deletes $MAEVE_HOME — memory, artifacts, goals, chat history, browser logins, the WhatsApp session —"
  echo "and the Keychain items ai.maeve.connector.*, ai.maeve.login.* and ai.maeve.card.* (connector keys, saved logins and cards)."
  read -r -p "Type the full workspace path to confirm: " answer
  if [ "$answer" = "$MAEVE_HOME" ] && [ -n "$MAEVE_HOME" ] && [ "$MAEVE_HOME" != "$HOME" ] && [ "$MAEVE_HOME" != "/" ]; then
    rm -rf "$MAEVE_HOME"; echo "deleted $MAEVE_HOME"
    security dump-keychain 2>/dev/null | sed -n 's/.*"svce"<blob>="\(ai\.maeve\.\(connector\|login\|card\)\.[A-Za-z0-9_.-]*\)".*/\1/p' | sort -u | while read -r svc; do
      security delete-generic-password -s "$svc" -a maeve >/dev/null 2>&1 && echo "deleted Keychain item $svc"
    done
  else echo "Not confirmed; workspace kept."; fi
else
  echo "Workspace kept at $MAEVE_HOME (run with --workspace to delete it)."
fi
echo "If you built the apps, delete Maeve.app from the build folder or the simulator yourself."
