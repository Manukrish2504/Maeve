## What changes, and why

## How it was checked

- [ ] `cd server && bunx tsc --noEmit && bun test test/ src/`
- [ ] `scripts/build-apps.sh all`, if the apps changed, and the screens I looked at:
- [ ] A test that fails without this change, if it touches the approval gate, saved logins, pairing or the network edge
- [ ] No personal data: names, emails, phone numbers, tokens or screenshots of real chats
