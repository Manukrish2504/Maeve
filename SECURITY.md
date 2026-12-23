# Security

Maeve is an agent that acts for one person on their own Mac. It reads web pages, mail and files that other people wrote, and it can spend money and send messages. This page says what protects you, what does not, and how to report a problem.

## Reporting a problem

Please do not open a public issue for a security bug. Use **Report a vulnerability** under the repository's Security tab on GitHub (a private advisory). Say what you did, what happened, and what you expected. You should hear back within a week.

## Supported versions

Fixes go into the latest release and `main` only. Update with `git pull` and `scripts/install.sh`, which also installs updated dependencies.

## What Maeve protects

| Risk | What stops it | Where |
| --- | --- | --- |
| The model does something costly or irreversible on its own | Every tool call passes a gate in the server before it runs. Money, sends, permanent deletes, commands outside the allowlist and first runs of new tools stop on an approval card that shows the recipient, amount or target the server worked out itself. | `server/src/gate.ts`, `server/src/approvals.ts` |
| A web page, email or file tells the model what to do (prompt injection) | Content is treated as data. When something tries to give instructions, the chat is flagged: every action asks, standing "always allow" rules are suspended, and requests that could carry your data out are held. | `server/src/gate.ts` (tainted threads) |
| The model reads your passwords, cards or keys | They live in the macOS Keychain. The server types them into the page after checking the site; the model only sees "Signed in to …". Password fields, password managers and `sudo` terminals are never typed into. Card numbers, CVCs, codes and passwords are masked in what the model reads of a page, in Safari as in Maeve's own browser, and no screen picture is taken while a saved card sits in the page. In Safari the server types a saved value only if the page is still on the site it checked, tested in the same step as the typing. The apps ask for Touch ID or Face ID before they show a saved password or card. | `server/src/vault.ts`, `server/src/tools/safari.ts`, `apps/Maeve/Sources/Features/Settings/SettingsVault.swift` |
| A shell command reaches your secrets | Maeve's shell commands run in a sandbox: they cannot read the Keychain, Maeve's token and database, hidden folders in your home or `~/Library`, write outside `~/Maeve`, or reach sites off a short list. A command that names a Keychain read is refused before it runs. | `server/src/gate.ts` (`sandboxSettings`, `KEYCHAIN_READ`) |
| A saved card is used without you | Filling a saved card asks every time, on every caution level, including Autopilot. | `server/src/gate.ts` |
| The model rewrites its own rules | Its instructions, skills, settings and the files that hold keys are protected paths: reads of secrets are refused, and edits to instructions ask. | `server/src/gate.ts` (`protectedPaths`, `selfEditClassOf`) |
| Someone on your network uses your Maeve | Every API call needs a bearer token. Phones pair with a six-digit code that works once, expires in ten minutes, and locks out an address after five wrong guesses. Only the Mac can add or remove other devices. | `server/src/pairing.ts`, `server/src/http.ts` |
| Someone listens in | HTTPS with a certificate the apps pin by its key hash; a different key is refused even when some authority signed it. The app sends its token to Maeve Core's own address only. | `scripts/install.sh`, `apps/Maeve/Sources/Net` |
| A page Maeve wrote leaks data | Pages are served with a policy that blocks network requests, remote images and form posts, and the app opens only web or mail links you click from them: a page cannot send itself elsewhere. Links in chats open on the web or in Mail only. | `server/src/http.ts` (`ARTIFACT_CSP`), `apps/Maeve/Sources/Features/Library/ArtifactWebView.swift` |
| Local-only pages are reached through a tunnel | Requests that arrive with a public host name or forwarding headers are not treated as local. | `server/src/http.ts` (`isLocalRequest`) |

## What Maeve does not protect against

- **Another program running as you on the same Mac.** It can read `~/Maeve` and the config token. Maeve relies on your macOS account being yours.
- **Autopilot.** It is the "just do it" level: sends, bookings and purchases under your limit go through without a card. Use it only if that is what you want.
- **Putting Maeve Core on the public internet.** It is built for your Mac and your home network, or a private network such as Tailscale. Do not port-forward it. `MAEVE_PUBLIC_URL` exposes only meeting documents, on purpose.
- **The model provider.** Whatever Maeve reads to do a task is sent to the provider you chose, under their terms.
- **Rules you grant.** "Always allow" is remembered until you revoke it in Settings → Permissions.
- **Connectors you add.** An MCP server you install runs with your account's rights. Their dependencies are not pinned or checked.
- **The WhatsApp link.** It uses an unofficial client; WhatsApp could restrict the account.

## Known limits

- Site rules ("always ask on this site") match by domain, which can be broader than you meant.
- Archives the agent extracts are not scanned before extraction.
- Two known advisories in dependencies are left open because Maeve does not use the affected code: `uuid` (its v3, v5 and v6 functions; the spreadsheet export uses v4 only) and `mcp` 1.6.0 in the WhatsApp server (its HTTP transports; this server talks over stdio, and later 1.x versions break contact search).
- The Google AI plan route (`agy`) runs in its own sandbox without Maeve's approval cards.

## Checking it yourself

[docs/SECURITY-TESTING.md](docs/SECURITY-TESTING.md) lists the automated security tests, the red-team pages that ship with Maeve, and a short manual checklist.
