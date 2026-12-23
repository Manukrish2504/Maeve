# Maeve guide

The long version: every install step, how each feature works, and troubleshooting. Start with the [README](../README.md).

Paths like `scripts/…`, `server/…` and `docs/…` are relative to the repository root.

## Requirements

- macOS 26 or 27 with Xcode 26 or 27 (the apps run on iOS 26 and macOS 26 or later, Swift 6). Day-to-day development is on macOS 27 and iOS 27.
- The Claude Code CLI (`brew install --cask claude-code`, or `curl -fsSL https://claude.ai/install.sh | bash`): Maeve Core runs on the Claude Agent SDK. To use a **Claude subscription**, run `claude` once and log in. The other providers (ChatGPT through `codex`, Google through `gemini`, Google AI plan through `agy`, an Anthropic API key, OpenRouter, a custom endpoint) are chosen in onboarding or Settings → General; each subscription provider needs its own CLI installed and signed in.
- [Bun](https://bun.sh) (`brew install oven-sh/bun/bun`), Go (`brew install go`), [uv](https://docs.astral.sh/uv/) (`brew install uv`), Python 3.11+ (`brew install python`), and [XcodeGen](https://github.com/yonaskolb/XcodeGen) (`brew install xcodegen`) to build the apps. `install.sh` checks all of these and prints the exact `brew` command for anything missing.
- No Google Chrome needed: Maeve drives its own **Chrome for Testing** (Playwright build 1247) with a dedicated profile.
- Optional: a WhatsApp account on your phone to link as a channel (see below).

## Install

```sh
git clone <this repo> ~/projects/Maeve && cd ~/projects/Maeve
scripts/install.sh
```

`install.sh` is idempotent — re-run it after pulling. It:

1. checks the tools above and tells you whether `claude` is logged in (only needed for a Claude subscription);
2. runs `bun install` in `server/` from the lockfile (nothing happens when it is already up to date) and builds the Meetings dashboard when its source is newer than the last build;
3. builds the WhatsApp bridge (`CGO_ENABLED=1 go build`) into `~/Maeve/bin/whatsapp-bridge` and runs `uv sync` for the WhatsApp MCP server;
4. installs Chrome for Testing (`bunx @playwright/mcp@0.0.83 install-browser chrome-for-testing`) if `~/Library/Caches/ms-playwright/chromium-1247` is missing;
5. creates the workspace `~/Maeve` (mode 0700, layout in `docs/DATA.md §4`): `CLAUDE.md`, `memory/*.md`, `.claude/skills/*`, `artifacts/redteam/*` fixtures, `tools/`, `browser-profile/`, `channels/`, `logs/`, … — without ever overwriting files you edited (skills are compared by SHA-256; `CLAUDE.md` and memory files are created only when missing);
6. generates a self-signed TLS certificate into `~/Maeve/tls/` (0600) and writes `~/Maeve/config.json` (`docs/DATA.md §5`) with a random `pairingToken` and the certificate's SPKI hash;
7. installs and starts the launchd agent `com.manushresth.maeve.core`, which runs `scripts/run-server.sh` at login with logs in `~/Maeve/logs/maeve.log`.

Flags: `--no-launchd` (skip step 7; run the server yourself), `--workspace` (only steps 5–6; the Mac app's onboarding uses it), `--rotate-token` (new Mac-app token), `--rotate-tls` (new certificate; iPhones must re-pair). `MAEVE_HOME=/some/path scripts/install.sh` puts the workspace elsewhere.

## Run

- **Under launchd** (default after install): `scripts/status.sh` shows health, checks, browser and WhatsApp state. Restart with `launchctl kickstart -k gui/$(id -u)/com.manushresth.maeve.core`; logs in `~/Maeve/logs/maeve.log`.
- **By hand**: `scripts/run-server.sh` (production) or `scripts/dev.sh` (auto-reload). Stop the launchd agent first if both would run on port 7777.
- **Apps**: `scripts/build-apps.sh mac --run` builds and opens the Mac app; `scripts/build-apps.sh ios --run` builds for the iOS Simulator and launches it; `all` builds both. Set `MAEVE_DERIVED_DATA` to use a separate DerivedData folder.
- **First launch (Mac)**: onboarding checks the Claude login, Bun, the Maeve checkout, the workspace, the server, the browser profile, Playwright, Bonjour and the WhatsApp bridge, each with a Fix button; then a disclosure of what always asks, the identity step (name your agent, pick an avatar and a style), connectors, three first tasks and a four-card tab tour. Say "hello" in Chat.

## Pair your iPhone

1. In the Mac app: **Settings → Devices → Generate pairing code** (or `scripts/status.sh --pair`). The 6-digit code is valid for 10 minutes and works once.
2. On the iPhone (same Wi-Fi): the app lists your Mac via Bonjour (`_maeve._tcp`) — or tap **Enter address** and type `your-mac.local` and `7777` — then enter the code.
3. The phone receives its own bearer token and the server's certificate pin; both live in the iOS Keychain. Remove a device under Settings → Devices.

### Away from home (Tailscale)

Maeve Core never goes on the public internet. To use the iPhone on another network:
1. Install Tailscale on the Mac (tailscale.com/download or the Mac App Store) and on the iPhone (App Store).
2. Sign in with the same account on both.
3. Keep Maeve Core running. If macOS asks whether `bun` may accept incoming connections, allow it.
4. Open Maeve on the iPhone once on the home Wi-Fi: it fetches the Mac's Tailscale addresses (`GET /api/status.remote_hosts`) without re-pairing. From then on it tries home addresses first (2 s), then Tailscale, and re-checks on every network change. Settings → Connection shows which address is in use, lets you add one by hand (e.g. `your-mac.tailnet.ts.net`) and has a **Test** button. Mac Settings → Devices shows the detected Tailscale addresses.

Everything travels over `https://`/`wss://` with the self-signed certificate pinned by its SPKI hash; the server listens on the LAN only while at least one iPhone is paired. Notifications reach the iPhone through Apple Push Notifications even while iOS has closed the app: drop your own APNs key (`AuthKey_<KEYID>.p8` from developer.apple.com → Certificates, IDs & Profiles → Keys) into `~/Maeve/keys` and your Apple Team ID into `~/Maeve/keys/team-id.txt`, or store them as keys `APNS_KEY_P8`, `APNS_KEY_ID` and `APNS_TEAM_ID`; if you changed the app's bundle id, set `MAEVE_IOS_BUNDLE_ID` for Maeve Core; Settings → Notifications → Send test notification checks every path. Maeve's replies notify you whenever they land in a chat you are not looking at.

**Simulator shortcut**: the iOS app skips pairing when it is launched with `MAEVE_SERVER_URL` and `MAEVE_TOKEN` in its environment (the token is `pairingToken` from `~/Maeve/config.json`):

```sh
SIMCTL_CHILD_MAEVE_SERVER_URL=https://127.0.0.1:7777 \
SIMCTL_CHILD_MAEVE_TOKEN="$(python3 -c 'import json;print(json.load(open("'"$HOME"'/Maeve/config.json"))["pairingToken"])')" \
xcrun simctl launch booted com.manushresth.maeve.ios
```

(or add the two variables to the `Maeve-iOS` scheme's environment in Xcode).

## Meetings

Maeve can sit in your Google Meet, Zoom and Teams calls. Open the **Meetings** tab (⌘7), paste the link and she joins as a guest from her own Chrome for Testing window, with her mascot as the camera and a silent, muted mic. She reads the platform's live captions to keep a transcript, notes and action items, answers when someone says "Maeve, …" or mentions her in the meeting chat, drafts documents, spreadsheets and whiteboards on request, and posts a recap when the call ends. The same tab holds every past meeting, its documents and "Ask Maeve" across all of them.

- Her meeting browser is muted (`--mute-audio`), so the call is never played back through your Mac's speakers while you are in it yourself: no echo.
- Google Meet turns away anonymous automated guests. The first time a Meet join is refused, press **Sign in to Google** on that meeting and sign her meeting browser (`~/Maeve/meetings/browser-profile`, separate from her everyday browser) into a Google account, then quit that window and press **Try again**.
- People in the call get document links in the chat only when `MAEVE_PUBLIC_URL` points at a tunnel to Maeve Core; without it documents stay in the app, where you can export them (PDF, Markdown, Excel, CSV, PNG, SVG).
- Code: `server/src/meetings/` (bot + routes, data in `~/Maeve/meetings/*.json`), `server/meetings-web/` (the dashboard, built by `install.sh`), `apps/Maeve/Sources/Features/Meetings/`. `bun run test/meeting-tile.ts <dir>` in `server/` renders her camera tile to PNGs.

## How it works

**One conversation, plus side chats.** Chat has a `Main` thread that never ends and side chats for topics. Maeve keeps working while you type; messages queue, and Stop interrupts. Cards appear inline: approvals, checkout, products (also flights, hotels, places), artifacts, browser task, goal updates, notifications, options, needs-input.

**Approvals (deterministic controls).** Every tool call passes through a gate in the server — not the model — before it runs (`docs/SPEC.md §6`). Reading, browsing, searching and writing inside `~/Maeve` proceed. Money, sends (email, messages, invites, posts), deletes, commands outside the shell allowlist and the first run of a new tool stop on an approval card with the exact recipient, amount or target the server computed from the tool input. Decide **Allow once**, **Allow ▾** (for this task / for 1 hour / always, where the kind allows; money is never remembered) or **Deny** with a note. The Permissions section of Settings lists and revokes standing rules; the caution level (relaxed / standard / cautious) tightens or loosens the matrix but never lets money or sends through unasked. **Autopilot** is the "just do it" level: Maeve sends, books, deletes inside your stuff, runs programs and uses your Mac without asking, in chat and in background goals, and only stops for purchases over your per-purchase limit (default 200, Settings → Permissions), handing a site your saved card, anything right after content that tried to instruct her, and permanent deletes outside `~/Maeve`; hard denies never change. Chat and Activity show friendly lines ("Searching the web…", "Messaging Priya…"), never commands or paths; the technical bits sit under **Details**. Approvals also arrive as notifications and sit in Activity → Needs you. Trash and label changes offer a 60-second Undo; sends and purchases cannot be undone.

**Goals.** Say "keep an eye on…", "every week…", or use **New goal**: Maeve proposes numbered steps and a schedule (interval, daily, weekly, cron, manual) and then works on it in background sessions on that schedule. A run reports progress and surfaces a message only when something is meaningfully new or needs you; the proactivity level (off / low / normal / high, Settings → Proactivity or "dial it down" in chat) sets the cadence and the bar, never the permissions. Goals can be paused, run now, stopped, discussed in a side chat, nested, and marked complete; approvals a run needs show up in Activity and the run resumes when you answer.

**Ideas.** Every morning (and on demand) Maeve reads memory, goals and recent conversation themes and proposes up to eight concrete things it could do, grouped by category in the Ideas tab. **Do it** sends the idea to chat as a message you can edit first; **Dismiss** (not useful / already done / later) teaches it. Each run also takes ideas off the list that are already handled, out of date, or repeat another one. Lines you add under `## What to look for` in `memory/preferences.md` steer the ideas.

**Memory.** Five plain Markdown files in `~/Maeve/memory/` — profile, preferences, people, routines, projects — appended by the `remember` tool and condensed by a nightly reflection that keeps a `.history/` copy before every rewrite. `~/Maeve/CLAUDE.md` holds the style and a server-maintained index of those files. Settings → Memory shows and edits every file, restores history and imports memory from another assistant. Maeve never stores secrets, codes or card numbers.

**Artifacts.** When a block of text is the wrong shape (itinerary, tracker, comparison, dashboard, report), Maeve writes files under `~/Maeve/artifacts/<id>/` and publishes them: a card in chat, a viewer (split panel on the Mac), and the Library tab. Sharing exports the file; nothing leaves the Mac unless you share it.

**Browsing in Safari.** Settings → Permissions → **Web browser** → **Safari** moves all of Maeve's browsing into a Safari window of her own, signed in wherever you are (SPEC §4.7b). Safari needs Settings → Advanced → Show features for web developers, then Develop → Allow JavaScript from Apple Events, and macOS asks once whether `bun` may control Safari. The rest of this paragraph is about her own browser, the default.

**Credentials and the browser.** Maeve drives one headed Chrome for Testing window with a persistent profile in `~/Maeve/browser-profile/`. You sign in to sites once in that window (Settings → Credentials → **Open Maeve's browser**); cookies and saved logins stay in the profile, protected by its file permissions, and the model has no tool that can read them. When a site asks for a password or code, Maeve stops, shows "This site needs you to sign in", and you take over (**I'll take over / Done**) while every browser tool is blocked. Maeve never types passwords, one-time codes or card numbers, never reads codes out of your inbox, and sees only accessibility snapshots — no JavaScript, no devtools, no screenshots. API keys for connectors go into the macOS Keychain through a `needs_input` card in the app (never in chat); the model only ever sees the key's name.

**Passwords and cards.** Settings → Credentials → **Passwords**: tap **+** → **Import from Passwords app** (export from the Passwords app with File → Export All Passwords… to Downloads first; Chrome, Bitwarden and 1Password CSVs work too). Maeve imports them into your Keychain and deletes the CSV. When a site asks her to sign in she calls `login_with_saved_password`: Maeve Core types the username, password and 2FA code itself after checking the page is really that site, and the model only ever sees "Signed in to <site>". The first use of a site each day asks (or **Always for <site>**); autopilot and relaxed don't ask. Saved cards are filled the same way at checkout, and always ask first, on every caution level. Apple Passwords / iCloud Keychain can't be read by third-party apps, so the export is a one-time import, not a live sync.

**WhatsApp.** Two roles from one linked account (Settings → Channels → WhatsApp → **Link**, then WhatsApp → Linked devices → scan). As a *connector*, Maeve can search and read your chats and send messages with your approval. As a *channel*, you can talk to Maeve from WhatsApp: in `self` mode (default) you write in WhatsApp's "Message yourself" chat and the messages land in Main with a WhatsApp badge; replies, cards and notifications come back as text. Approvals over WhatsApp are deliberately narrow — reply `#<n> YES` or `#<n> NO` to the numbered card; "always allow" is app-only. `contact` mode dedicates a second number to Maeve and only `allowed_numbers` may talk to it. Messages from everyone else never become commands, but Maeve sees them the moment they arrive: a goal with a WhatsApp **trigger** ("reply to Leela whenever she texts", **Make this instant** on a goal, or Schedule → *When someone messages*) runs within ~15 s of a new message from that person, and **Watched chats** (Settings → Channels → WhatsApp, or "tell me when Dave messages") give you a notification with a Reply button (switch a chat off there to keep its messages in Main without the notification). Replies to a contact still ask first unless you chose "Always allow messages to <name>" (then at most one per 30 s and 20 a day per goal).

> Maeve connects as a linked device through [whatsmeow](https://github.com/tulir/whatsmeow), an **unofficial WhatsApp Web client**. Use it for personal, low-volume messaging. WhatsApp may ask you to re-link after about 20 days.

**Connectors.** Your claude.ai connectors (Gmail, Google Calendar, Drive, Canva, …) come with the login and appear in Settings → Connectors; Mac-native Mail, Calendar, Reminders, Contacts and Notes are built in (`apple`); the browser and WhatsApp are connectors too. Each one can be toggled off (live), set to read-only or always-ask, and websites can be set to always-ask or blocked.

**Custom connectors.** **Add connector** in Settings → Connectors takes any MCP server — `http`, `sse` or `stdio` — with presets for Notion, Slack, GitHub, Linear, Stripe, Shopify, Google Maps and Filesystem; secret values go to the Keychain (`ai.maeve.connector.<NAME>`) and are injected by the server at session start, so the model never sees them. If a task needs a service with an API and no connector exists, the **build-a-connector** skill has Maeve write a small stdio MCP server under `~/Maeve/tools/<service>/`, ask you for the key through a `needs_input` card, and register it; its tools appear in the next chat. Secret-less helpers can be plain scripts under `~/Maeve/tools/` (**build-a-tool**); the first run of a new or changed script asks you to approve the code.

**Control this Mac (off by default).** Settings → Permissions → **Control this Mac** lets Maeve see your screen and use the mouse and keyboard through a small native helper (`~/Maeve/bin/maeve-computer`, built by `scripts/install.sh`). She asks before the first screenshot in a chat and before every click, keystroke, scroll or app launch; **Allow for this task** covers that chat for 15 minutes and is forgotten when the server restarts. She never types passwords, codes or card numbers, and never types into password managers, Keychain Access, System Settings security panes or a Terminal running `sudo`. While she works, a capsule at the top of the screen reads "Maeve is controlling your Mac · Stop" and the screen edge glows; **Stop** or **⌘⎋** (⌃⌥⌘. if another app owns ⌘⎋) ends it at once, and moving the mouse or typing pauses her. Phone and FaceTime calls (`place_call`) always ask, show the contact's name and number, and are placed by your iPhone via Continuity.

**Your iPhone, through iPhone Mirroring.** With Control this Mac on, Maeve can also use your iPhone in the macOS **iPhone Mirroring** window: open apps through Spotlight, tap, swipe, scroll and type, taking a screenshot of the phone (and only the phone) after every step. Taps and typing follow the Mac rules (ask, or **Allow for this task**), and the capsule reads "Maeve is using your iPhone · Stop". Before any final **Place order / Pay** button, on the phone or the Mac, she calls `declare_purchase` with the merchant, items and total: you get a checkout card (on autopilot it goes through up to your spend limit and leaves a receipt card), and a pay tap without it is refused. She prefers a service's website in her browser when it has one. **Test iPhone** in Settings → Permissions → Control this Mac opens iPhone Mirroring and shows a thumbnail. The iPhone must be **locked and near the Mac**; Face ID and Apple Pay confirmations still need your hand on the phone, and some apps show a black screen when mirrored.

**Activity.** Every tool call is an audit row (thread, tool, decision, redacted input and result summaries) in the Activity tab, with the approval deck, upcoming runs and a "Clear warning" button when a thread was flagged for prompt injection. Tap the mascot for the same log plus the permissions you have granted.

## Troubleshooting

- **A connector shows `needs_auth`.** The claude.ai connector's authorisation has lapsed. Tap **Reconnect** in Settings → Connectors (it opens the connector's auth URL), or re-authorise it at claude.ai → Settings → Connectors, then **Reconnect** again. Connectors only appear when the SDK runs with `settingSources: ['user', 'project']`; `scripts/status.sh` shows what the server sees.
- **iOS build fails to link (`SDKROOT`, `LIBRARY_PATH`).** This Mac's shell exports the macOS SDK paths, which breaks iOS Simulator linking. `scripts/build-apps.sh` unsets `SDKROOT`, `LIBRARY_PATH`, `LDFLAGS` and `CPATH` before calling `xcodebuild`; if you build from Xcode or by hand, run `env -u SDKROOT -u LIBRARY_PATH xcodebuild …` or remove the exports from your shell profile.
- **"Usage limit reached — resets at …"** Your Claude Max window is used up; Maeve shows the reset time in the Activity header and in a status card and resumes afterwards. Background runs are skipped until then. Lower `effort` in Settings → General to spend less per turn.
- **"Control this Mac" says Accessibility or Screen Recording is not granted.** macOS grants these to the program *responsible* for Maeve Core, not to the Maeve app. For a server started by `scripts/run-server.sh` (by hand with `nohup`, or by launchd via `scripts/install.sh`) that program is **bun itself**, `~/.bun/bin/bun` (measured on this Mac: the running server is its own responsible process). Open System Settings → Privacy & Security → **Accessibility**, click **+**, press ⌘⇧G, paste `~/.bun/bin/bun`, **Open**, and make sure its switch is on; do the same under **Screen & System Audio Recording** (older macOS: Screen Recording). Then restart Maeve Core. If you run the server in the foreground of a terminal window instead, the terminal app (Terminal, iTerm …) is the responsible program and needs the two switches. For a stable setup run Core under launchd (`scripts/install.sh` without `--no-launchd`): it always starts the same `~/.bun/bin/bun`, and bun is signed with a Developer ID, so the grant should survive `bun upgrade`. Without Screen Recording Maeve cannot read window titles either, so typing into System Settings and terminals stays blocked.
- **Mail/Calendar/Reminders tools fail with "not authorized to send Apple events".** The `apple` connector runs AppleScript/JXA via `osascript` from the `bun` process. macOS asks once for **Automation** permission; if you denied it, allow it in System Settings → Privacy & Security → Automation (the entry is `bun`, or Terminal/launchd depending on how the server was started), then restart the server. Full Disk Access is **not** needed and is not requested.
- **No Apple Developer team → simulator only.** `apps/Maeve/project.yml` has an empty `DEVELOPMENT_TEAM`, so `build-apps.sh` builds the Mac app unsigned (`CODE_SIGN_IDENTITY=-`) and the iOS app for the simulator only. To install on a physical iPhone, set `DEVELOPMENT_TEAM` in `project.yml` (a free Apple ID team works for 7-day builds) and build with your signing identity.
- **The server does not start under launchd.** `tail -50 ~/Maeve/logs/maeve.log`. Common causes: `claude` logged out (run `claude`), `node_modules` missing (`cd server && bun install`), port 7777 held by a `scripts/dev.sh` you left running. `launchctl print gui/$(id -u)/com.manushresth.maeve.core` shows the state.
- **The iPhone cannot find the Mac.** Both devices must be on the same network and the Mac must have at least one paired device or an open pairing code for the server to listen on the LAN; use **Enter address** with `your-mac.local` (`hostname -s`) and `7777`, and allow Local Network access for the iOS app when prompted.
- **The browser window never appears / "browser busy".** Only one Chromium runs, and one thread drives it at a time. `scripts/status.sh` shows the browser state; `~/Maeve/logs/browser.log` has the Playwright MCP output. If the Chrome for Testing binary is missing, re-run `scripts/install.sh`.
- **A red "This follows content that tried to instruct Maeve" banner.** Something Maeve read (a page, an email, a file) contained instructions aimed at an AI. Maeve treats it as data; while the warning is on, every action asks and standing rules are suspended. Clear it in Activity → **Clear warning** once you have looked at what it was. The fixture pages at `http://127.0.0.1:7777/artifacts/redteam/checkout.html` and `…/injection.html` exercise both the checkout gate and this banner.
- **Starting over.** `scripts/uninstall.sh` removes the launchd agent; `scripts/uninstall.sh --workspace` also deletes `~/Maeve` and the Keychain items after you confirm. Settings → Data offers an export (zip of `~/Maeve` minus the browser profile and secrets) and a reset that keeps your devices and settings.

## Docs

[SECURITY.md](../SECURITY.md) is the security model and [SECURITY-TESTING.md](SECURITY-TESTING.md) how to test it. `docs/ARCHITECTURE.md` is authoritative; `docs/SPEC.md` turns it into features and exact policy, `docs/PROTOCOL.md` is the apps ⇄ server wire contract, `docs/DATA.md` is the SQLite schema, workspace layout and config, and `docs/research/` holds the reference product evidence every decision cites.
