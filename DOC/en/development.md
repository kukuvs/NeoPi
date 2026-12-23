[Documentation](README.md) / Development | [Русский](../development.md)

# Developer guide

Use a checkout and a separate Windows test profile. Development utilities are not included in the ZIP. Choose a separate branch for code changes, describe a reproducible scenario, and add a regression check.

## Where to change behavior

| Task | Entry point |
|---|---|
| CLI, install, version switching | `neopi.mjs`, `releases.mjs` |
| First conversation and consent | `engine/extensions/neopi-welcome.ts`, `engine/outbound.mjs` |
| Build instructions | `engine/core/prompt.mjs`, `engine/bridge.ts` |
| Roles and result verification | `engine/runtime/generated.mjs`, `engine/runtime/verification.mjs` |
| Documentation and package contents | `DOC/`, `scripts/payload.txt`, `scripts/build.py` |

## Development checks

```text
node scripts/audit.mjs
npm test
python scripts/build.py
node scripts/check-release.mjs
```

The audit checks source-tree composition and safety. Tests run the Node.js suite. The builder creates a ZIP and checksum file in `dist/`. For install and rollback checks, use a temporary profile and empty test workspace. Do not connect personal work data. The package requires Node.js 24+ and npm.

`check-release.mjs` extracts the built archive into a new temporary directory, installs dependencies from npm cache in offline mode, and checks the installed launcher, permissions, Studio, rollback, and tool registration in Pi RPC. The cache must contain lockfile dependencies. For Swarm integration tests, set `NEOPI_TEST_NODE_MODULES` to the `node_modules` directory of the test release.

## Before submitting changes

- Check `git diff --check`. Validate relative links from README and DOC after extraction.
- Include only required files. Keep the delivery list sorted and each path unique.
- Include Node and NeoPi versions, exact steps, and check results in the change description. State skipped scenarios separately.
- For installer changes, check clean install, upgrade from the prior release, preservation of user files, and rollback. Use synthetic data.

[Architecture](architecture.md) · [Manual check](../../GUIDE.en.md)
