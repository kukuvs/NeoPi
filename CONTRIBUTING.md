# Contributing

Thanks for helping improve NeoPi. Please keep contributions focused, explain the user impact, and avoid including credentials, personal profile data, or other private information.

## Before opening a change

- Check the existing documentation and code paths related to your change.
- For behavior changes, describe the expected behavior and relevant limitations.
- Keep generated files and user profile data out of source changes unless the task specifically concerns them.
- Do not add or enable extensions, packages, capabilities, or external operations without an explicit design and owner approval.

## Local checks

From the checkout root, the documented source checks are:

```text
node scripts/audit.mjs
npm test
python scripts/build.py
```

Use a temporary profile and an empty test workspace for installation or rollback checks. Do not use personal working data. Report which checks you ran and any that you could not run.

## Pull requests

Explain the problem, the change, and how you checked it. Update relevant documentation when behavior or supported procedures change. Do not claim a release is available until it has been confirmed in the official repository.
