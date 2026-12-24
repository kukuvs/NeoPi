[Documentation](README.md) / Teams | [Русский](../teams.md)

# From a question to a team

## Try it without files

After signing in, paste the text below into chat. The data is fictional; the prompt alone is enough.

> Compare two 12-month offers. Supplier one charges 12,000 rubles setup and 3,000 per month. Supplier two has no setup fee and charges 4,200 per month. Supplier two offers 10% off for the first three months. Check the calculation independently and name one condition to clarify before payment. No file access is needed.

<details><summary>Check the result</summary>

Option one costs 12,000 + 12 × 3,000 = **48,000 ₽**. Option two costs 3 × 3,780 + 9 × 4,200 = **49,140 ₽**. Option one is cheaper by **1,140 ₽**. It is worth clarifying whether both prices include taxes.

Matching numbers alone do not prove an independent check. See whether Swarm shows a separate reviewer result.

</details>

## Choose a mode

In chat open `/mode`. From a terminal, after closing the session, you can run `pi mode research`.

| Mode | Use it when |
|---|---|
| `balanced` | The coordinator chooses whether a specialist is needed |
| `personal` | Work in one role without launching other agents |
| `swarm` | The task has independent parts that can run in parallel |
| `research` | Sources, claim checking, and uncertainty matter |
| `engineering` | You need to diagnose an error and verify a fix |
| `custom` | You have your own method in profile rules |

The mode sets an approach. Worker count depends on the task, available roles, permissions, and budget. Changing mode does not grant tool permissions.

## Create a team

> Suggest two roles for comparing estimates. An analyst calculates the full cost; a reviewer independently recalculates and looks for missing expenses. Both use only the supplied text. Show the instructions before saving.

1. Read the proposed duties and acceptance criteria. Confirm only the changes you choose.
2. Restart NeoPi. Check model assignments and permissions for new roles in `/permissions`.
3. Repeat the estimate example. Compare the result and review in the task graph.

`RUNNING` means execution was registered; the worker's result still needs review. If writing fails, check what was already saved before retrying.

## Give reader one file

After granting consent, run this from a working directory containing a test file:

```powershell
pi --reader-file report.csv -p "Ask reader to read report.csv, check the data, and summarize it"
```

This run permits one relative text-file path, up to 32 KiB. Links, hidden paths, and paths outside the working directory are rejected. Inspect the content before sending it to the model. `-p` does not display an interactive consent prompt.

[Role administration](../../ADMIN.en.md) · [Customize rules](customization.md)


## The Swarm sidebar

The images use NeoPi’s sidebar, chat and footer renderers with local demo events, a sample transcript and illustrative timestamps. No remote model was used.

![Parallel tasks on the left](../../assets/tasks.png)

**While running.** Read worker status on the left. The two annual totals are computed independently. The third task waits for both. The footer shows that automatic memory is off in this example.

![Completed comparison](../../assets/detail.png)

**After verification.** The sidebar shows three accepted tasks. The chat contains the checked annual difference.

## Single-use assignment in 3.1.0-rc.5

Open a trusted project folder in Autonomous mode. Replace ROLE with a role from `pi agent list` that requests `workspace.write` and has valid tool data consent.

```text
pi start -- --assign-once ROLE example.test.mjs -p "Have the assigned role create a self-contained numeric sorting check defining test() that returns true on success"
```

The grant expires on first write, session exit or after 15 minutes. It allows creation of one new file up to 64 KiB at the exact relative path in an existing folder. Before closing the file, NeoPi compares the bytes read back with the supplied content and returns the SHA-256 digest and size. This receipt confirms the write at that point in time. Validate the algorithm separately. The grant provides no edit or shell access.

- Node checks syntax for every new `.mjs` without executing it.
- A `.test.mjs` also runs synchronously in QuickJS without imports, exports or host functions. The time limit is 500 ms. An exception or a result other than `true` prevents creation. Review test quality separately.
- In print mode BLOCKED, PARTIAL or FAILED returns a nonzero exit code. Inspect the reported reason before proceeding. Never automatically repeat a denied operation.
