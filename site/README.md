# NeoPi documentation

Node 24 and npm are required. Run the following in a fresh checkout. The default destination is `.qa/pages`. The generated site works from disk without a server or third-party search provider.

```powershell
npm ci --prefix site --ignore-scripts
node site/build.mjs
```

Open `.qa/pages/index.html` or `.qa/pages/en.html`. NeoPi CI deploys the generated site after successful checks on master. Use Run workflow on master to redeploy. Select GitHub Actions as the Pages source. The CLI is distributed separately through GitHub Releases.

## Rebuild the demo

Use an isolated NeoPi release for Pi TUI and TypeBox dependencies. Set `NEOPI_TEST_NODE_MODULES` to that release's absolute node_modules directory. Run from the checkout root on Windows.

```powershell
npm install --prefix .qa/demo-deps --ignore-scripts @napi-rs/canvas@0.1.80 gifenc@1.0.3
$env:NODE_PATH = (Resolve-Path .qa/demo-deps/node_modules).Path
node scripts/demo-swarm.mjs
node scripts/demo-gif.mjs
```

The Swarm pump schedules two local Node processes and a dependent comparison. The graph adapter, input and transcripts are synthetic. The animation replays the resulting trace over a longer interval. Inspect `.qa/swarm-demo/swarm.gif` before updating the tracked asset and its reviewed digest in `scripts/audit.mjs`.
