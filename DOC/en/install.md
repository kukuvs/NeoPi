[Documentation](README.md) / Installation | [Русский](../install.md)

# From unpacking to the first response

You need Windows, Node.js 24 or later, npm, and access to your chosen provider. On first install npm downloads dependencies. Model access is arranged separately.

```powershell
node --version
npm --version
```

## Choose a location

Unpack the package into a permanent folder. Run all commands below from the folder containing `neopi.mjs`. By default NeoPi creates its installation in `%USERPROFILE%\.neopi`.

If you already use Pi or are checking a new build, choose a **new empty folder** outside your project and `.pi`. Set the path in PowerShell before running setup:

```powershell
$env:NEOPI_HOME = Join-Path $env:USERPROFILE 'NeoPiTrial'
.\Setup.cmd
```

The variable applies to this window. Launching Setup by double-clicking in Explorer does not use this window's setting. For the default location, simply run `Setup.cmd`.

## Complete setup

Review the selected roles, models, memory, and auto-update settings. An empty answer keeps the current value. Enter `yes` to apply the reviewed plan.

| PATH prompt | Result |
|---|---|
| `Y` | Setup offers `bin/pi.cmd`. Open a new terminal and check `where.exe pi` |
| `N` | The existing command stays in place. Run `node neopi.mjs start` in this window |

To start a separate installation without changing PATH, call it directly:

```powershell
& "$env:USERPROFILE\NeoPiTrial\bin\pi.cmd"
```

## Sign in and check access

In chat run `/login`, then `/model`. In `/permissions`, verify role, provider, and model. If you plan to use only the coordinator, begin with its permission. You can authorize other roles later.

> Tell me in one sentence what you can help with. Do not run tools.

After the response, close the session with `/quit`. Run `pi doctor` or `node neopi.mjs doctor` for the selected profile. A successful response checks provider connectivity; doctor reports local installation status.

<details>
<summary>Step-by-step install without Setup.cmd</summary>

```powershell
node neopi.mjs install
node neopi.mjs onboard inspect
node neopi.mjs onboard
node neopi.mjs status
node neopi.mjs doctor
node neopi.mjs start
```

After exiting, optionally run `node neopi.mjs path plan`, and only then `node neopi.mjs path enable`. The onboarding wizard is not required for every later session.

</details>

[Give the agents their first task →](teams.md) · [Troubleshooting](troubleshooting.md)
