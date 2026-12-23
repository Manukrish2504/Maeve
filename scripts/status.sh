#!/usr/bin/env bash
# Show Maeve Core status: launchd state, GET /health, server checks, browser and WhatsApp bridge status, pairing hint.
# Usage: scripts/status.sh [--pair]     (--pair asks the server for a fresh 6-digit iPhone pairing code)
set -uo pipefail
MAEVE_HOME="${MAEVE_HOME:-$HOME/Maeve}"
LABEL=com.manushresth.maeve.core
CFG="$MAEVE_HOME/config.json"
PORT=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1])).get("port", 7777))' "$CFG" 2>/dev/null || echo 7777)
BASE="https://127.0.0.1:$PORT"
CURL=(curl -sS --max-time 4 --cacert "$MAEVE_HOME/tls/cert.pem")

printf 'workspace  %s\n' "$MAEVE_HOME$([ -d "$MAEVE_HOME" ] || echo ' (missing — run scripts/install.sh)')"
printf 'launchd    %s\n' "$(launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | awk '/^\tstate =/{s=$3} /^\tpid =/{p=$3} END{print (s==""?"not installed (scripts/install.sh)":s (p==""?"":" pid " p))}')"
printf 'bridge     %s\n' "$([ -x "$MAEVE_HOME/bin/whatsapp-bridge" ] && echo "binary present ($MAEVE_HOME/bin/whatsapp-bridge)" || echo 'binary missing (scripts/install.sh builds it)')"
printf 'browser    %s\n' "$([ -d "$HOME/Library/Caches/ms-playwright/chromium-1247" ] && echo 'Chrome for Testing 1247 installed' || echo 'Chrome for Testing missing (scripts/install.sh installs it)')"

if ! health=$("${CURL[@]}" "$BASE/health" 2>&1); then
  printf 'health     not reachable at %s\n           %s\n' "$BASE" "$health"
  echo "           start it: scripts/run-server.sh   or   launchctl kickstart -k gui/$(id -u)/$LABEL"
  exit 1
fi
JSON="$health" python3 -I - <<'PY'
import json, os
h = json.loads(os.environ["JSON"])
print(f"health     ok={h.get('ok')} {h.get('name')} v{h.get('version')} protocol {h.get('protocol')} host {h.get('host')} pairing_open={h.get('pairing_open')}")
PY

TOKEN=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["pairingToken"])' "$CFG" 2>/dev/null || true)
[ -n "$TOKEN" ] || { echo "status     no pairingToken in $CFG — run scripts/install.sh"; exit 1; }
# the header is read from a pipe, so the token never shows in `ps` as a curl argument
auth() { printf 'Authorization: Bearer %s\n' "$TOKEN"; }
if status=$("${CURL[@]}" -H @<(auth) "$BASE/api/status" 2>/dev/null); then
  JSON="$status" python3 -I - <<'PY'
import json, os
s = json.loads(os.environ["JSON"])
if "error" in s:
    print(f"status     /api/status: {s['error'].get('code')} — {s['error'].get('message')} (is the server using this workspace's config.json?)"); raise SystemExit
acct = s.get("account") or {}; br = s.get("browser") or {}; ch = s.get("channels") or {}; rl = s.get("rate_limit") or {}; th = s.get("threads") or {}
print(f"server     up {s.get('uptime_s', 0) // 60} min · model {s.get('model')} · Claude Code {s.get('claude_code_version')} · api_key_source={s.get('api_key_source')} · {acct.get('email')} ({acct.get('subscription_type')})")
print(f"threads    running {th.get('running')} · waiting {th.get('waiting')} · pending approvals {s.get('pending_approvals')} · pending inputs {s.get('pending_inputs')} · mascot {s.get('mascot')}")
print(f"browser    {br.get('state')}" + (f" · {br.get('host')} — {br.get('title')}" if br.get("host") else "") + (" · owner driving" if br.get("owner_driving") else ""))
print(f"whatsapp   {ch.get('whatsapp')}")
if rl: print(f"usage      {rl.get('status')} · {round((rl.get('utilization') or 0) * 100)}% of window" + (f" · resets {rl.get('resets_at')}" if rl.get("resets_at") else ""))
checks = s.get("checks") or {}
print("checks     " + "  ".join(f"{k}={'ok' if v else 'FAIL'}" for k, v in checks.items()))
PY
else
  echo "status     /api/status not reachable"
fi

if [ "${1:-}" = "--pair" ]; then
  if code=$("${CURL[@]}" -H @<(auth) -X POST -H 'Content-Type: application/json' -d '{}' "$BASE/api/devices/pairing-code" 2>/dev/null); then
    JSON="$code" python3 -I - <<'PY'
import json, os
c = json.loads(os.environ["JSON"])
if "code" in c:
    print(f"\npairing    code {c['code']}  (valid {c.get('ttl_s', 600) // 60} min, single use)")
    print("           iPhone app → Find your Mac → enter the code. Or Mac app → Settings → Devices.")
else:
    print(f"pairing    could not create a code: {c.get('error', c)}")
PY
  else echo "pairing    could not reach $BASE/api/devices/pairing-code"; fi
else
  echo "pairing    iPhone: Mac app → Settings → Devices → Generate pairing code, or: scripts/status.sh --pair"
fi
