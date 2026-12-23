<div align="center">

![NeoPi](assets/banner.svg)

**An AI agent team in your terminal**

Describe a task in one chat. The coordinator assigns work to agents,<br>
collects results, and shows what could be checked.

<kbd>Windows</kbd> &nbsp; <kbd>Node.js 24+</kbd> &nbsp; <kbd>Pi 1.10.0</kbd> &nbsp; <kbd>MIT</kbd>

[Quick start](#start) · [Documentation](DOC/en/README.md) · [Common issues](DOC/en/troubleshooting.md) · [Releases](https://github.com/kukuvs/NeoPi/releases) · [Русский](README.md)

</div>

---

## One task, several roles

> Compare two contractor offers. Highlight differences in price and schedule, check the calculations, and prepare questions to ask before choosing.

| Role | Work |
|---|---|
| **Reader** | Extracts amounts, dates, and terms from supplied text |
| **Mini-analyst** | Compares offers and flags expenses that may be missing |
| **Writer** | Prepares a table and questions for contractors |
| **Coordinator** | Checks findings against the source and returns a combined answer |

This is an example of task distribution. For a simple question the coordinator may answer alone. For recurring work, you can [create a team in chat](DOC/en/teams.md).

![Swarm · Alpha & Beta](assets/swarm.gif)

Two local workers calculate annual costs in parallel. The last job verifies the difference. This JavaScript animation replays scheduler events at a slower pace, without model calls. [See the sidebar and final result](DOC/en/teams.md)

<a id="start"></a>

## Quick start

Download [NeoPi 2.5.2 for Windows](https://github.com/kukuvs/NeoPi/releases/download/v2.5.2/NeoPi-2.5.2.zip). Choose the packaged ZIP under Assets.

1. Install [Node.js 24+](https://nodejs.org/) with npm. Unpack the package and open the folder containing `Setup.cmd`.
2. Run `Setup.cmd`. Complete setup and choose `Y` if you want to run NeoPi with the `pi` command.
3. Open a **new terminal** in your working project and run `pi`.
4. In chat, sign in with `/login`, choose a model with `/model`, and check access with `/permissions`.

If another command already uses `pi`, choose `N` and run `node neopi.mjs start` from the package folder. [Installation details and separate profile →](DOC/en/install.md)

## Set it up for your work

| I want to | Start here |
|---|---|
| Work alone or involve a team | [Modes and Swarm](DOC/en/teams.md) |
| Keep my rules across updates | [Rules and memory](DOC/en/customization.md) |
| Control access to files and models | [Data and permissions](DOC/en/privacy.md) |
| Migrate agents from standard Pi | [Migration](DOC/en/migration.md) |
| Update the engine or restore the previous version | [Update and rollback](DOC/en/updates.md) |
| Read about agent packages and the NeoPi 3.0 RC | [Russian guide](DOC/agent-packages.md) |
| Understand the code and make changes | [Architecture](DOC/en/architecture.md) · [Development](DOC/en/development.md) |

---

[All guides](DOC/en/README.md) · [Commands](DOC/en/commands.md) · [Report an issue](https://github.com/kukuvs/NeoPi/issues) · [MIT](LICENSE) · [Swarm](engine/swarm/LICENSE) · [Third-party components](THIRD_PARTY_NOTICES.md)


[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)
