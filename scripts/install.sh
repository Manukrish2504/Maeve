#!/usr/bin/env bash
# Install Maeve on this Mac. Idempotent: re-run after pulling changes.
#   scripts/install.sh                 checks, deps, WhatsApp bridge, Chrome for Testing, workspace, TLS, config.json, launchd agent
#   scripts/install.sh --no-launchd    everything except the launchd agent (run the server yourself: scripts/run-server.sh)
#   scripts/install.sh --workspace     only create/refresh the workspace, TLS cert and config.json (used by Mac onboarding's Fix button)
#   scripts/install.sh --rotate-token  new pairingToken in config.json (logs the Mac app out; iOS devices keep their own tokens)
#   scripts/install.sh --rotate-tls    new TLS cert + key (iOS devices must re-pair)
# MAEVE_HOME overrides the workspace location (default ~/Maeve). docs/DATA.md §4 and §5 describe what is created.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
MAEVE_HOME="${MAEVE_HOME:-$HOME/Maeve}"
LABEL=com.manushresth.maeve.core
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
PW_MCP_VERSION=0.0.83
CFT_DIR="$HOME/Library/Caches/ms-playwright/chromium-1247"
LAUNCHD=1 WORKSPACE_ONLY=0 ROTATE_TOKEN=0 ROTATE_TLS=0
for a in "$@"; do case "$a" in
  --no-launchd) LAUNCHD=0 ;; --workspace) WORKSPACE_ONLY=1 ;; --rotate-token) ROTATE_TOKEN=1 ;; --rotate-tls) ROTATE_TLS=1 ;;
  -h|--help) sed -n '2,8p' "$0"; exit 0 ;; *) echo "unknown flag: $a (try --help)" >&2; exit 2 ;;
esac; done

say()  { printf '\n\033[1m▶ %s\033[0m\n' "$*"; }
ok()   { printf '  ✓ %s\n' "$*"; }
warn() { printf '  ! %s\n' "$*" >&2; }
sha()  { shasum -a 256 "$1" | cut -d' ' -f1; }

# ---------------------------------------------------------------- 1. tools
MISSING=0
need() { # need <command> <brew args> [extra hint]
  if command -v "$1" >/dev/null 2>&1; then ok "$1 → $(command -v "$1")"
  else warn "$1 is missing → brew install $2${3:+   ($3)}"; MISSING=1; fi
}
if [ "$WORKSPACE_ONLY" = 0 ]; then
  say "Checking tools"
  need bun oven-sh/bun/bun
  need claude "--cask claude-code" "or: curl -fsSL https://claude.ai/install.sh | bash"
  need go go
  need uv uv
  need python3 python
  need openssl openssl
  if command -v xcodegen >/dev/null 2>&1; then ok "xcodegen → $(command -v xcodegen)"; else warn "xcodegen is missing (needed only to build the apps) → brew install xcodegen"; fi
  if command -v claude >/dev/null 2>&1; then
    if claude auth status 2>/dev/null | grep -Eq '"loggedIn": *true'; then
      ok "claude is logged in as $(claude auth status 2>/dev/null | sed -n 's/.*"email": *"\([^"]*\)".*/\1/p') ($(claude auth status 2>/dev/null | sed -n 's/.*"subscriptionType": *"\([^"]*\)".*/\1/p'))"
    else warn "claude is not logged in. Fine if you will use another provider (ChatGPT, Google, an API key): pick it in the app. For a Claude subscription run: claude"; fi
  fi
  [ "$MISSING" = 0 ] || { warn "Install what is missing, then re-run scripts/install.sh"; exit 1; }
fi

# ---------------------------------------------------------------- 2. workspace directories (DATA §4)
say "Workspace $MAEVE_HOME"
mkdir -p "$MAEVE_HOME"; chmod 700 "$MAEVE_HOME"
for d in .claude .claude/skills memory memory/.history memory/.import artifacts artifacts/downloads artifacts/redteam browser-out attachments tools \
         channels channels/whatsapp channels/whatsapp/store bin tmp logs tls browser-profile; do
  mkdir -p "$MAEVE_HOME/$d"; chmod 700 "$MAEVE_HOME/$d"
done
ok "directories ready (0700)"

if [ "$WORKSPACE_ONLY" = 0 ]; then
  # -------------------------------------------------------------- 3. server deps
  say "Server dependencies"
  # always: takes no time when nothing changed, and an update may carry a security fix in a dependency
  (cd "$REPO/server" && bun install --frozen-lockfile) && ok "bun install done"
  # the Meetings dashboard (server/meetings-web → dist/, served by Maeve Core at /meetings/), rebuilt when a source file is newer
  WEB="$REPO/server/meetings-web"
  if [ -f "$WEB/dist/index.html" ] && [ -z "$(find "$WEB" \( -name node_modules -o -name dist \) -prune -o -type f -newer "$WEB/dist/index.html" -print -quit)" ]; then ok "meetings dashboard up to date"; else (cd "$REPO/server/meetings-web" && bun install --frozen-lockfile && bun run build >/dev/null) && ok "meetings dashboard built"; fi

  # -------------------------------------------------------------- 4. WhatsApp bridge (ARCH §WhatsApp)
  say "WhatsApp bridge (Go, CGO_ENABLED=1)"
  BRIDGE_SRC="$REPO/server/vendor/whatsapp-mcp/whatsapp-bridge"
  BRIDGE_BIN="$MAEVE_HOME/bin/whatsapp-bridge"
  if [ -x "$BRIDGE_BIN" ] && [ -z "$(find "$BRIDGE_SRC" \( -name '*.go' -o -name 'go.mod' -o -name 'go.sum' \) -newer "$BRIDGE_BIN" -print -quit)" ]; then
    ok "up to date: $BRIDGE_BIN"
  else
    (cd "$BRIDGE_SRC" && CGO_ENABLED=1 go build -o "$BRIDGE_BIN" .) && chmod 700 "$BRIDGE_BIN" && ok "built $BRIDGE_BIN ($(du -h "$BRIDGE_BIN" | cut -f1))"
  fi

  # -------------------------------------------------------------- 5. WhatsApp MCP server (Python, uv)
  say "WhatsApp MCP server (uv sync)"
  (cd "$REPO/server/vendor/whatsapp-mcp/whatsapp-mcp-server" && uv sync --locked --quiet) && ok "uv sync done → $REPO/server/vendor/whatsapp-mcp/whatsapp-mcp-server/.venv"
  # voice notes are transcribed on this Mac (whatsapp-mcp-server/transcribe.sh): ffmpeg + whisper.cpp + one model (~550 MB)
  WHISPER_MODEL="$MAEVE_HOME/models/ggml-large-v3-turbo-q5_0.bin"
  if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v whisper-cli >/dev/null 2>&1; then
    warn "voice notes stay untranscribed until ffmpeg and whisper.cpp are installed → brew install ffmpeg whisper-cpp, then re-run"
  elif [ -f "$WHISPER_MODEL" ]; then ok "voice-note model present"
  else
    mkdir -p "$MAEVE_HOME/models"; chmod 700 "$MAEVE_HOME/models"
    # pinned revision + SHA-256, so a changed or damaged file never reaches whisper.cpp's model loader
    WHISPER_SHA=394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2
    curl -fL --progress-bar -o "$WHISPER_MODEL.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/ggml-large-v3-turbo-q5_0.bin \
      && [ "$(shasum -a 256 "$WHISPER_MODEL.part" | cut -d' ' -f1)" = "$WHISPER_SHA" ] \
      && mv "$WHISPER_MODEL.part" "$WHISPER_MODEL" && ok "voice-note model → $WHISPER_MODEL" \
      || { rm -f "$WHISPER_MODEL.part"; warn "could not download (or verify) the voice-note model; re-run later"; }
  fi

  # -------------------------------------------------------------- 6. Chrome for Testing for the Playwright MCP browser
  say "Chrome for Testing (Playwright build 1247)"
  if [ -d "$CFT_DIR" ]; then ok "present: $CFT_DIR"
  else (cd "$REPO/server" && bunx "@playwright/mcp@$PW_MCP_VERSION" install-browser chrome-for-testing) && ok "installed into $CFT_DIR"; fi

  # -------------------------------------------------------------- 6b. maeve-computer helper (SPEC §4.23 'Control this Mac'; unused until the owner turns it on)
  say "maeve-computer helper (swiftc)"
  HELPER_SRC="$REPO/server/native/maeve-computer/main.swift"
  HELPER_BIN="$MAEVE_HOME/bin/maeve-computer"
  if [ -x "$HELPER_BIN" ] && [ "$HELPER_BIN" -nt "$HELPER_SRC" ]; then ok "up to date: $HELPER_BIN"
  elif env -u SDKROOT -u LIBRARY_PATH xcrun swiftc -O "$HELPER_SRC" -o "$HELPER_BIN"; then chmod 700 "$HELPER_BIN"; ok "built $HELPER_BIN"
  else warn "could not build $HELPER_BIN (needs the Xcode command line tools); 'Control this Mac' stays unavailable"; fi
fi
CFT_BIN="$(find "$CFT_DIR" -type f -perm -u+x -path '*/MacOS/*' -print -quit 2>/dev/null || true)"
[ -n "$CFT_BIN" ] && ok "browser binary: $CFT_BIN" || warn "no Chrome for Testing binary found under $CFT_DIR (the server falls back to --browser chrome)"

# ---------------------------------------------------------------- 7. templates: CLAUDE.md, memory, skills, fixtures (DATA §6, §8)
say "Templates and skills"
TODAY=$(date +%F); WEEKDAY=$(date +%A)
TZ_NAME=$(readlink /etc/localtime 2>/dev/null | sed 's|.*/zoneinfo/||'); [ -n "$TZ_NAME" ] || TZ_NAME=UTC
render() { sed -e 's|<name>|Maeve|g' -e "s|<today>|$TODAY|g" -e "s|<weekday>|$WEEKDAY|g" -e "s|<tz>|$TZ_NAME|g" "$1"; }
install_if_missing() { # install_if_missing <template> <dest>  (owner-owned files are never overwritten)
  if [ -e "$2" ]; then ok "kept $(basename "$2") (already present)"; else render "$1" > "$2"; chmod 600 "$2"; ok "created ${2#"$MAEVE_HOME"/}"; fi
}
install_if_missing "$REPO/server/templates/CLAUDE.md" "$MAEVE_HOME/CLAUDE.md"
for f in profile preferences people routines projects; do install_if_missing "$REPO/server/templates/memory/$f.md" "$MAEVE_HOME/memory/$f.md"; done

# Skills: ship verbatim; update only files the owner has not edited. The manifest remembers what we last shipped,
# so "installed == last shipped" means safe to replace and anything else means the owner changed it.
MANIFEST="$MAEVE_HOME/.claude/skills/.shipped-sha256"; touch "$MANIFEST"
for src in "$REPO"/server/skills/*/SKILL.md; do
  name=$(basename "$(dirname "$src")"); dst="$MAEVE_HOME/.claude/skills/$name/SKILL.md"; mkdir -p "$(dirname "$dst")"; chmod 700 "$(dirname "$dst")"
  new=$(sha "$src")
  if [ ! -f "$dst" ]; then cp "$src" "$dst"; ok "skill $name installed"
  elif [ "$(sha "$dst")" = "$new" ]; then :
  elif grep -q "^$(sha "$dst")  $name\$" "$MANIFEST"; then cp "$src" "$dst"; ok "skill $name updated"
  else warn "skill $name kept — your edited copy stays (shipped version: $src)"; continue; fi
  chmod 600 "$dst"
  { grep -v "  $name\$" "$MANIFEST" || true; echo "$new  $name"; } > "$MANIFEST.tmp"; mv "$MANIFEST.tmp" "$MANIFEST"; chmod 600 "$MANIFEST"
done
ok "skills: $(ls -d "$MAEVE_HOME"/.claude/skills/*/ | wc -l | tr -d ' ') installed"

cp "$REPO"/server/templates/artifacts/redteam/*.html "$MAEVE_HOME/artifacts/redteam/" && chmod 600 "$MAEVE_HOME"/artifacts/redteam/*.html && ok "red-team fixtures → artifacts/redteam/{checkout,injection}.html"

PW_CFG="$MAEVE_HOME/.claude/playwright.json"   # Playwright MCP --config: re-enable Safe Browsing (SPEC §4.7)
if [ ! -f "$PW_CFG" ]; then
  printf '{\n  "browser": {\n    "launchOptions": {\n      "ignoreDefaultArgs": ["--disable-background-networking", "--disable-client-side-phishing-detection", "--disable-component-update", "--disable-popup-blocking"]\n    }\n  }\n}\n' > "$PW_CFG"
  chmod 600 "$PW_CFG"; ok "created .claude/playwright.json"
fi

# ---------------------------------------------------------------- 8. TLS (SPEC §4.17): self-signed EC cert, SPKI pinned by the apps
say "TLS certificate"
TLS="$MAEVE_HOME/tls"
if [ "$ROTATE_TLS" = 1 ] || [ ! -s "$TLS/cert.pem" ] || [ ! -s "$TLS/key.pem" ]; then
  HOST_LOCAL="$(hostname -s).local"
  openssl ecparam -name prime256v1 -genkey -noout -out "$TLS/key.pem"
  # -config instead of -addext so the system LibreSSL works too; 825 days is Apple's maximum for TLS server certs.
  openssl req -x509 -new -key "$TLS/key.pem" -days 825 -subj "/CN=Maeve" -out "$TLS/cert.pem" -extensions v3 \
    -config <(printf '[req]\ndistinguished_name=dn\n[dn]\n[v3]\nsubjectAltName=DNS:localhost,DNS:%s,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature\n' "$HOST_LOCAL")
  ok "generated tls/cert.pem + tls/key.pem (SAN: localhost, $HOST_LOCAL, 127.0.0.1; 825 days)"
else ok "present: $TLS/cert.pem"; fi
chmod 600 "$TLS"/*.pem
SPKI=$(openssl x509 -in "$TLS/cert.pem" -pubkey -noout | openssl pkey -pubin -outform DER | openssl dgst -sha256 -binary | base64)
ok "SPKI sha256: $SPKI"

# ---------------------------------------------------------------- 9. config.json (DATA §5)
say "config.json"
CFG="$MAEVE_HOME/config.json"
CFG="$CFG" SPKI="$SPKI" REPO="$REPO" PW_MCP_VERSION="$PW_MCP_VERSION" CFT_BIN="$CFT_BIN" ROTATE_TOKEN="$ROTATE_TOKEN" python3 -I - <<'PY'
import datetime, json, os, secrets, uuid
path = os.environ["CFG"]; new = not os.path.exists(path)
token = lambda: secrets.token_urlsafe(32)          # 32 random bytes, base64url, 43 chars
if new:
    cfg = {"version": 1, "serverId": str(uuid.uuid4()), "port": 7777, "artifactPort": 7778, "pairingToken": token(), "tlsSpkiHash": "",
           "settings": {"bind": "auto", "browserPort": 8931, "browserProxyPort": 8932, "whatsappBridgePort": 8080, "bonjourName": "Maeve",
                        "logLevel": "info", "serverPath": "", "playwrightMcpVersion": "", "chromeForTestingPath": "", "promptVersion": 1,
                        "installedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")}}
else:
    with open(path) as f: cfg = json.load(f)
if os.environ["ROTATE_TOKEN"] == "1": cfg["pairingToken"] = token()
cfg["tlsSpkiHash"] = os.environ["SPKI"]
s = cfg.setdefault("settings", {})
s["serverPath"] = os.environ["REPO"] + "/server"; s["playwrightMcpVersion"] = os.environ["PW_MCP_VERSION"]
if os.environ.get("CFT_BIN"): s["chromeForTestingPath"] = os.environ["CFT_BIN"]
tmp = path + ".tmp"
with open(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f: json.dump(cfg, f, indent=2); f.write("\n")
os.replace(tmp, path); os.chmod(path, 0o600)
print("  ✓", "created" if new else "updated", path, "(token rotated)" if os.environ["ROTATE_TOKEN"] == "1" else "")
PY

# ---------------------------------------------------------------- 10. launchd agent (DATA §5): a per-user LaunchAgent, GUI session for the headed browser
if [ "$LAUNCHD" = 1 ] && [ "$WORKSPACE_ONLY" = 0 ]; then
  say "launchd agent $LABEL"
  mkdir -p "$HOME/Library/LaunchAgents"
  cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>/bin/bash</string><string>$REPO/scripts/run-server.sh</string></array>
  <key>EnvironmentVariables</key><dict><key>MAEVE_HOME</key><string>$MAEVE_HOME</string><key>HOME</key><string>$HOME</string></dict>
  <key>WorkingDirectory</key><string>$MAEVE_HOME</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>$MAEVE_HOME/logs/maeve.log</string>
  <key>StandardErrorPath</key><string>$MAEVE_HOME/logs/maeve.log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  # bootout returns before the old agent is gone; bootstrapping too early fails with "5: Input/output error" and leaves Core stopped
  for _ in $(seq 1 40); do launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1 || break; sleep 0.25; done
  launchctl bootstrap "gui/$(id -u)" "$PLIST"
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  ok "installed and started ($PLIST); logs: $MAEVE_HOME/logs/maeve.log"
fi

# ---------------------------------------------------------------- next steps
say "Done"
cat <<EOT
  Next steps
  1. Server:   $([ "$LAUNCHD" = 1 ] && [ "$WORKSPACE_ONLY" = 0 ] && echo "running under launchd — scripts/status.sh shows health" || echo "start it with scripts/run-server.sh (or re-run install.sh without --no-launchd)")
  2. Mac app:  scripts/build-apps.sh mac --run   → onboarding checks the login, workspace and server, then names your agent.
  3. iPhone:   scripts/build-apps.sh ios --run   → in the Mac app open Settings → Devices → Generate pairing code
               (or: scripts/status.sh --pair), then enter the 6-digit code in the iPhone app ("Find your Mac").
  4. WhatsApp: Mac app → Settings → Channels → WhatsApp → Link, then WhatsApp → Linked devices → Link a device → scan.
     Logins:   Settings → Credentials → Open Maeve's browser, and sign in to the sites you want Maeve to use.
  Workspace: $MAEVE_HOME   Config: $MAEVE_HOME/config.json (0600)   Uninstall: scripts/uninstall.sh
EOT
