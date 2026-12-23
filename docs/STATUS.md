# Status

What has been tested, what has not, and what is missing in version 0.1.1 (December 2026). How each feature works is in the [guide](GUIDE.md).

## Tested for this release

| Area | How |
| --- | --- |
| Maeve Core | `bunx tsc --noEmit` is clean and `bun test test/ src/` passes. It reports skips: some suites run again in a process of their own and skip in the outer one, and the real-screenshot test runs only with `MAEVE_TEST_SCREENSHOT=1`. |
| WhatsApp bridge and MCP server | `go test ./...` and `uv run python -m unittest test_maeve` pass. |
| Mac and iPhone apps | Both build with `scripts/build-apps.sh all` (the iPhone app for the Simulator). |
| Install | `scripts/install.sh` on a clean copy of the release, into an empty workspace. |
| Live run | `server/test/e2e.ts` against that install with a Claude account: chat, approvals, a flagged chat, settings, memory, pages, goals, ideas, pairing, WhatsApp linking, connectors, secrets, audit, data export and diagnostics. Its browser step needs port 7777 and was replaced by opening a public page by hand. Reading a protected file and reaching an outside site from the shell sandbox were both refused. |
| Dependencies | Audited; what is left open is in [SECURITY.md](../SECURITY.md#known-limits). |

## Least tested

- **Google account and Google AI plan** (`gemini`, `agy`). The Google AI plan route has no approval cards.
- **iPhone Mirroring.** It depends on the phone being locked and near the Mac, and reads its status screens by their English text. Face ID and Apple Pay's double-click cannot be done for you.
- **Meetings.** Google Meet turns away guests that are not signed in; see [Meetings](GUIDE.md#meetings).

## Known limits

- The apps are not notarised, so there is no download: you build them yourself.
- WhatsApp works through an unofficial client. WhatsApp could restrict the account.
- Maeve does not split work across sub-agents: each chat and each background run works on its own.
- Each background run has a budget. A long goal can stop at it and carry on in its next run.
- Checkouts with several steps may ask again on a step that is not the last.
- The server log prints `CLAUDE_SDK_CAN_USE_TOOL_SHADOWED` when a session starts. It is expected: an earlier hook checks those tools.

## Not built

One-time virtual cards, live browser video on the iPhone, Telegram and Messenger, Windows and Android.
