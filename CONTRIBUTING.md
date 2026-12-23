# Contributing

Thanks for wanting to help. Maeve acts on someone's behalf, so changes are held to one rule above all: **nothing may make her do something costly or irreversible without asking.**

## How changes get in

Nobody pushes to this repository directly. Fork it, make your change on a branch, and open a pull request to `main`. The maintainer reviews every pull request and decides what is merged. For anything big, open an issue first. By taking part you agree to the [code of conduct](CODE_OF_CONDUCT.md).

## Before you open a pull request

```sh
(cd server && bunx tsc --noEmit && bun test test/ src/)
scripts/build-apps.sh all      # if you touched the apps
```

All three must pass.

## What a good change looks like

- **Small and focused.** One fix or one feature per pull request.
- **A test for anything in the gate.** If you touch `server/src/gate.ts`, `vault.ts`, `pairing.ts` or the HTTP edge, add a test that fails without your change. See [docs/SECURITY-TESTING.md](docs/SECURITY-TESTING.md).
- **Checked on screen.** For app changes, say which screens you actually looked at, on Mac and iPhone.
- **No new dependencies** unless a few lines of code cannot do the job.
- **No personal data.** No real names, emails, phone numbers, tokens or screenshots of your own chats.

## Security problems

Do not open a public issue. See [SECURITY.md](SECURITY.md#reporting-a-problem).

## Where things are

The [guide](docs/GUIDE.md) explains each feature; `docs/ARCHITECTURE.md` and `docs/SPEC.md` are the reference.
