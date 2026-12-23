# Third-party notices

NeoPi's own source is distributed under the [MIT license](LICENSE).

## Included source

The modified Swarm implementation in `engine/swarm/` is derived from
`pi-subagents` 2.9.2. Copyright (c) 2026 HazAT and edxeth.
Keep [the original MIT license](engine/swarm/LICENSE) with copies of this code.
Changes include routing, role permissions, session handling and integration
with NeoPi's local profile and runtime.

## Packages installed by npm

The installer uses `npm ci` with [the engine lockfile](engine/package-lock.json).
These packages are downloaded separately from the npm registry. They retain
their own terms. The release does not bundle `node_modules`.

| Direct dependency | Version | License declared in the lockfile |
| --- | --- | --- |
| @earendil-works/pi-coding-agent | 1.10.0 | MIT |
| @earendil-works/pi-ai | 1.10.0 | MIT |
| @earendil-works/pi-tui | 1.10.0 | MIT |
| typebox | 1.3.27 | MIT |
| context-fold | 0.7.0 | MIT |
| context-mode | 2.2.21 | Elastic-2.0 |

Context Mode is installed as a dependency during setup. Its integration is
disabled by default. Review the license in the installed `context-mode`
package before enabling, modifying or redistributing it.

The lockfile records transitive package versions, integrity hashes and
declared licenses. Refer to each installed package's license and notice files
for its terms, including when preparing a separate offline distribution.
