# Maeve patches to lharries/whatsapp-mcp

Vendored from https://github.com/lharries/whatsapp-mcp (MIT, see `LICENSE`, unchanged). Every deviation from upstream is listed here
(ARCH §WhatsApp, SPEC §4.20). Nothing else in this tree is modified.

## whatsapp-bridge/main.go

1. **Configuration from the environment** (upstream hard-coded `store/` relative to the cwd and port 8080 on every interface):
   | env (SPEC name, Maeve alias) | meaning | default |
   |---|---|---|
   | `WA_STORE_DIR` / `MAEVE_WA_STORE` | whatsmeow session + `messages.db` directory | `~/Maeve/channels/whatsapp/store` |
   | `WA_PORT` / `MAEVE_WA_PORT` | REST port | `8080` |
   | `WA_BIND` / `MAEVE_WA_BIND` | REST bind address | `127.0.0.1` (upstream bound `:8080` on all interfaces) |
   | `WA_API_SECRET` / `MAEVE_WA_SECRET` | required `X-Maeve-Secret` on **every** REST endpoint; unset → every request is `401` | — |
   | `WA_WEBHOOK` / `MAEVE_WA_WEBHOOK` | Maeve Core URL that receives inbound message events | unset → no webhook |
   | `WA_WEBHOOK_SECRET` / `MAEVE_WA_WEBHOOK_SECRET` | `X-Maeve-Secret` sent with webhook POSTs | = `WA_API_SECRET` |
   | `WA_MEDIA_ROOT` / `MAEVE_WA_MEDIA_ROOT` | the only directory `/api/send` may read media from; downloads go to `<root>/downloads/<chat>/` | `~/Maeve/artifacts` |
   Store directories are created `0700`.
2. **REST hardening** (`secured()` wrapper on `/api/send`, `/api/download`, `/api/qr`, `/api/status`): constant-time `X-Maeve-Secret` check
   (401), requests carrying an `Origin` header are refused (403), POSTs must be `application/json` (415).
3. **`GET /api/qr`** → `{"code": "<latest pairing code>"}` (`""` once logged in). **`GET /api/status`** → `{connected, logged_in, jid, phone, qr}`.
   The REST server now starts *before* login so Core can read both while the owner scans.
4. **Login loop**: instead of printing the QR with `qrterminal` and giving up after 3 minutes, the bridge keeps the latest code in memory for
   `/api/qr`, and after a QR timeout/error disconnects, waits 10 s and opens a fresh QR channel. `qrterminal` is no longer imported.
5. **Inbound webhook**: `handleMessage` POSTs every live `events.Message` (not history sync) as JSON to `WA_WEBHOOK` with `X-Maeve-Secret`:
   `{id, chat_jid, sender, sender_jid, push_name, is_from_me, is_group, is_forwarded, content, media_type, filename, timestamp}`.
   The webhook client accepts Core's self-signed loopback certificate (the shared secret authenticates the bridge).
   Message text is no longer printed to stdout (stdout is `~/Maeve/logs/whatsapp.log`).
6. **`/api/send`**: `media_path` must resolve (symlinks followed) inside `WA_MEDIA_ROOT`; the response gains `"id"` (the sent message id) so Core
   can ignore echoes of its own messages. `sendWhatsAppMessage` returns `(ok, message, id)`.
7. **`/api/download`**: files are written to `<WA_MEDIA_ROOT>/downloads/<chat_jid>/<basename>` (DATA §4 `artifacts/downloads/`), never
   into the protected store; the sender-supplied document filename is reduced to its basename.
8. **Logout**: on `events.LoggedOut` (whatsmeow has already deleted the device from the store) the process exits with code **3** so the
   supervisor marks the channel `error` ("link again") instead of looping.
9. **whatsmeow upgrade**: `go.mod`/`go.sum` moved from `whatsmeow v0.0.0-20250318233852` to `v0.0.0-20261017175727-b2b1e71d45e2`
   (and `go 1.26.0`, `go-sqlite3 v1.14.52`). The pinned March-2025 client is rejected by WhatsApp today (`Client outdated (405)`,
   verified 2026-10-25: no QR codes were ever issued). API deltas handled: `sqlstore.New`, `GetFirstDevice`, `GetGroupInfo`,
   `Contacts.GetContact` and `client.Download` take a `context.Context`.

10. **Contact names and LIDs** (`contactName`, `refreshChatNames`): a user JID — phone or `<digits>@lid` — resolves through
    `client.Store.LIDs` (`whatsmeow_lid_map`) to both spellings, and its name is the address-book full name of either spelling, else the
    push name, else the business name, else the first name. `GetChatName` treats a stored name that is only the JID's digits (or the
    sender's, or the `Group <id>` fallback) as no name and resolves again, and never names a direct chat after the sender (the owner,
    in chats they started). On `events.Connected` every direct chat still named by its digits is backfilled; `events.Contact`,
    `events.PushName` and `events.BusinessName` re-resolve that person's chats (both spellings). Name lookups are no longer logged.
11. **Content markers** (`describeContent`, used by live messages, history sync and the webhook): text as before; image or video
    without caption → `[image]` / `[video]` (captions are now kept); sticker → `[sticker]`, `[animated sticker]`, or with metadata
    `[sticker: <emojis> <accessibility label>]` (≤ 80 chars); audio → `[voice note, <N>s]` (PTT) or `[audio, <N>s]`; reaction →
    `[reacted <emoji> to: <first 60 chars of the target message, or "a message">]` (stored as its own message id; removed reactions
    are skipped). The webhook body also carries `chat_name` (the resolved name).
12. **Stickers** are stored as `media_type 'sticker'`, filename `sticker.webp`, with url (or `https://mmg.whatsapp.net` + direct path),
    media key and hashes; `/api/download` downloads them as `MediaImage`. Downloads are saved as `<message id>_<filename>` (the generated
    `image_<time>.jpg` names collided across a history sync, returning the wrong cached file). Stickers received before this patch were
    never stored (no text, no media type → skipped), so they cannot be recovered from `messages.db`.
13. **No message text in the log** from history sync either (the `Message content:` / `Stored message:` lines are gone).
14. `main_test.go`: the webhook POST reaches an HTTPS endpoint with a self-signed certificate (`httptest.NewTLSServer`) with the
    secret header and JSON body; the content markers above from synthetic protos.
15. **Media downloads** (`extractDirectPathFromURL`): the direct path keeps the URL's query string. The upgraded whatsmeow downloads from
    `https://<media host><direct path>&hash=…`, and the query (`oh=`, `oe=`) is the CDN's signature: with it stripped, as upstream did,
    every download was a 403 (no image, sticker or voice note had ever been fetched).
16. **Webhook certificate pin** (`pinWebhookSPKI`, env `WA_WEBHOOK_SPKI` / `MAEVE_WA_WEBHOOK_SPKI`): the webhook client accepts only the
    certificate whose SubjectPublicKeyInfo SHA-256 (base64) is the pin Core passes (`config.tlsSpkiHash`), so a program that takes Core's
    port while Core is down never receives messages or the secret; no pin (Core without TLS) checks nothing. `pin_test.go` proves both ways.
17. **Upload log**: `Media uploaded (<type>, <bytes> bytes)` instead of the whole upload response, which carries the media's key.
18. **Toolchain**: `go.mod` names `toolchain go1.26.12` and `golang.org/x/net v0.64.0`; govulncheck finds nothing reachable.

## whatsapp-mcp-server/whatsapp.py

- `MESSAGES_DB_PATH` comes from `WA_STORE_DIR` (alias `MAEVE_WA_STORE`), `WHATSAPP_API_BASE_URL` from `WA_PORT` on `127.0.0.1`, and every
  `requests.post` to the bridge sends `X-Maeve-Secret: $WA_API_SECRET` (`API_HEADERS`). The env variables `MESSAGES_DB_PATH` and
  `WHATSAPP_API_BASE_URL` override both when set (Maeve Core's `channels.whatsapp.connectorEnv()` passes every name). Defaults keep upstream
  behaviour when nothing is set.
- `search_contacts` also searches the phone's address book (`whatsmeow_contacts` in the sibling `whatsapp.db`, opened read-only) by name
  or number and appends contacts that have no chat yet (`_address_book`), so "text Priya" finds people the owner has never messaged from
  this device. Groups are still excluded.

- **LID ↔ phone names** (`Directory`, loaded per call from `whatsapp.db`, read-only): `whatsmeow_lid_map` maps `<lid>@lid` ↔ phone, and
  each person's name is full name → push name → business name → first name across both spellings. `list_chats`, `get_chat`,
  `get_contact_chats`, `get_direct_chat_by_contact`, `list_messages` and `get_last_interaction` show
  `Name (+phone)` for people (a chat name that is only digits is ignored); `list_messages(sender_phone_number | chat_jid)`,
  `get_contact_chats` and `get_last_interaction` match every spelling (bare digits and JIDs, phone and LID). `search_contacts` finds
  people by resolved name or phone (≥ 3 digits) whether their chat is LID- or phone-based, one row per person, returning the JID
  their chat uses (address-book-only people: their phone JID); `get_direct_chat_by_contact` also accepts a name.
- **Recipient** (`resolve_recipient`, in `send_message`, `send_file`, `send_audio_message`): a phone number or phone JID whose only
  direct chat is the person's `@lid` chat is sent to that LID JID; LID and group JIDs pass through.
- **Seeing media** (`media_previews`): `download_media` (main.py) returns an `<external-content source="whatsapp-media">` text line
  (kind, sender, path) plus MCP image content: stills and static stickers as one PNG (`sips -Z 1024`, next to the download in
  `WA_MEDIA_ROOT/downloads/<chat>/`), animated WebP stickers as their first and middle frame (`webp_frames.swift`, ImageIO via
  `/usr/bin/swift`; sips only decodes frame 0). Other media return just the text line with the path.
- **Hearing voice notes** (`transcript`, `transcribe.sh`, new file): `download_media` of audio (`.ogg` voice notes and other audio) adds
  `; it says: <transcript>` to its `<external-content>` line. `transcribe.sh <file>` converts to 16 kHz WAV with ffmpeg and runs
  whisper.cpp's `whisper-cli` (`-l auto`) with `$WHISPER_MODEL` (default `$MAEVE_HOME/models/ggml-large-v3-turbo-q5_0.bin`, fetched by
  `scripts/install.sh`); exit 3 when a piece is missing. Maeve Core runs the same script for voice notes the owner sends Maeve.
- **Diagnostics on stderr**: every `print` in `whatsapp.py` goes to stderr; stdout is the MCP protocol stream, and a database or
  download error printed there broke the tool call it happened in.
- `transcribe.sh` reads `.ogg`/`.opus` voice notes as Ogg only and lets ffmpeg open local files only, so a crafted "voice note" cannot
  act as a playlist that fetches addresses.
- `pyproject.toml` keeps `mcp` below 2 (its 2.0 renamed FastMCP). `uv.lock` keeps mcp 1.6.0: later 1.x releases check tool results against
  their type hints, which `search_contacts` and others do not match (mcp's advisories concern its HTTP transports; this server speaks
  stdio). urllib3 2.8, requests 2.34, python-dotenv 1.2 and pygments 2.21 are current; certifi, h11, httpcore, idna and starlette were
  updated in the lock on 2026-12-23.
- `test_maeve.py` (`uv run python -m unittest test_maeve`): synthetic stores — names, search, chat lookup, recipient choice (mocked
  `requests.post`), static and animated WebP previews, the image content of `download_media`, the transcript line for voice notes.

## Unchanged

`README.md`, `LICENSE`, `example-use.png`, `whatsapp-mcp-server/main.py` except `download_media` (tool list: `search_contacts, list_messages, list_chats, get_chat,
get_direct_chat_by_contact, get_contact_chats, get_last_interaction, get_message_context, send_message, send_file, send_audio_message,
download_media`), `audio.py`.
