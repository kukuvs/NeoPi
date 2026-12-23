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

## Release workflow

[NeoPi CI](https://github.com/kukuvs/NeoPi/actions/workflows/ci.yml) scans history for secrets, runs Windows tests, builds the ZIP and site, and checks a fresh install, upgrade from 2.3.2 and rollback. Branch pushes and pull requests into master run checks. Artifacts include JUnit reports for 7 days and the Windows ZIP with SHA-256 for 14 days. Successful master runs deploy the site, including manual runs.

1. Align package.json, engine/package.json and both root version fields in engine/package-lock.json. Update the changelog and download links in both READMEs.
2. Merge after checks pass and verify master. Tag the tested master commit with `vX.Y.Z` and push that tag alone. The version must advance the latest stable release.
3. Check [GitHub Releases](https://github.com/kukuvs/NeoPi/releases) and `pi update --check`. Only tag pushes publish. CI repeats checks, attests the tested ZIP and verifies both draft assets before publishing. If a draft remains, inspect the failure and assets before retrying. Never move a published tag.

[Architecture](architecture.md) · [Manual check](../../GUIDE.en.md)
