# Game Feedback

记录开发期间确认的 Engine、SDK、模板、构建、资产、运行时或浏览器问题。该文件会和根
`README.md` 一起原样进入 Web ZIP；不要写入 token、密码、私有 URL 或其他敏感信息。

```markdown
### YYYY-MM-DD — Short issue title

- Scope: Engine | SDK | template | build | asset | runtime | browser
- Reproduction: exact command or smallest user-visible sequence
- Expected: what should happen
- Actual: what happened
- Evidence: log, screenshot, URL, or commit path
- Status: open | workaround | fixed | blocked
```

### 2026-11-21 — `forgeax-game install --ide workbuddy` fails to verify on Windows

- Scope: SDK / plugin install
- Reproduction: `npx -y @forgeax/game install --ide workbuddy` on Windows 11 + Node 22.22.2
- Expected: the installer writes the MCP entry after an MCP handshake check
- Actual: `forgeax-game: could not launch "npx" ... spawn npx ENOENT`. The verifier spawns
  `npx` without a shell, while Windows only resolves `npx.cmd`; a second failure mode is that
  npx's temporary cache (`_npx/<hash>`) is left without `.bin` links, so
  `npx -p @forgeax/game@0.4.2 forgeax-game` reports "not recognized as a command".
- Evidence: `%LOCALAPPDATA%\npm-cache\_npx\<hash>\node_modules` without `.bin`
- Workaround: install the package to a stable directory and use the supported local mode:
  `node <dir>/node_modules/@forgeax/game/dist/main.js install --ide workbuddy --local`.
  This writes `~/.codebuddy/.mcp.json` with `command: node.exe` and the absolute `main.js` path;
  handshake reported `forgeax 0.4.2, 4 tools, 2 resources`.
- Status: workaround

### 2026-11-21 — Plugin startup: root plugin self-deadlock and component registration order

- Scope: runtime / plugin assembly
- Reproduction: a game root plugin that both `inject`s `physics` and mounts the physics
  plugin as one of its own children; and a scene instantiated before that child is ACTIVE
- Expected: root plugin activates and the packed scene instantiates
- Actual: two distinct failures
  1. Root plugin never activates: `plugin-startup-failed` →
     `app-execution-deadline-exceeded`, `phase: handshake`, `timeoutMs: 30000`.
     The plugin waits for a service that only its own child can provide.
  2. `asset-package-invalid: unknown component RigidBody` — the scene is instantiated
     while physics has not yet registered its component vocabulary.
- Evidence: instrumented `engine-worker-runtime` checkpoints (`before-root` reached,
  `before-kernels` never); `docs`/`detail.component: RigidBody` in the fatal panel
- Fix: separate assembly from scene ownership. `assets/game.pack.ts` mounts
  physics → world → gameplay as sibling children and awaits each activation;
  `assets/scene-owner.pack.ts` only loads/instantiates the scene and provides `fpsScene`.
- Status: fixed

### 2026-11-21 — WorkBuddy never loads the connector written to `~/.codebuddy/.mcp.json`

- Scope: SDK / host config mapping
- Reproduction: `forgeax-game install --ide workbuddy --local`, then restart WorkBuddy and
  list connectors
- Expected: the `forgeax` MCP server is registered
- Actual: the installer writes `~/.codebuddy/.mcp.json`; WorkBuddy reads
  `~/.workbuddy/mcp.json`, so no connector is registered and no `forgeax_run_current_game`
  tool is available
- Evidence: `list_installed_plugins` → "No connectors installed"; `~/.workbuddy/mcp.json` absent
- Workaround: mirror the same `mcpServers.forgeax` entry into `~/.workbuddy/mcp.json`
- Status: workaround

### 2026-11-21 — `forgeax-game init` requires a byte-empty directory

- Scope: SDK / CLI
- Reproduction: run `init` in a directory that already contains a log file
- Expected: refuse only when author sources exist
- Actual: `project_target_not_empty` for any entry, including the redirect target of the
  command's own stdout
- Evidence: `forgeax-game: project_target_not_empty: <dir>`
- Workaround: keep stdout outside the project root; the directory must be fully empty.
- Status: workaround

### 2026-11-22 — UI plugin using a UiAsset fails intermittently at startup

- Scope: runtime / UI (`forge.json#roots.frontend`)
- Reproduction: a frontend plugin that `inject`s `['assets', 'gameHost']`, loads a
  `.ui.html` UiAsset and mounts it via `mountUi`; cold-start the built preview several times
- Expected: the HUD mounts on every load
- Actual: intermittently `plugin-startup-failed` →
  `INACTIVE_EFFECT: cannot create effect on inactive context` thrown from the plugin `apply`.
  The host replaces the `assets` service while the apply is still in flight, so the fiber is
  reloaded and the pending async work resumes on a dead context. It also requires the config
  reference to be `{ $asset: guid }` (a bare GUID string is not published as a dependency).
- Evidence: `detail.cause.detail.cause.detail.cause: Error INACTIVE_EFFECT: cannot create effect on inactive context`
- Workaround: build the HUD DOM synchronously and depend only on `gameHost`; the markup ships
  in the plugin bundle (`assets/hud-markup.ts`) instead of an asset. Three consecutive cold
  starts were clean afterwards.
- Status: workaround

## 2026-11-25 · Engine 0.5.0 upgrade friction (four separate findings)

- Scope: `@forgeax/engine` 0.4.8 → 0.5.0, pnpm 12.10.1 → 12.23.0, `@forgeax/marker` 0.5.0 on Windows.
- 1. Build fails `plugin-bootstrap-failed` / `missingPlugin: <own pack GUID>` unless every
  `definePack` that emits `kind: 'plugin'` sets `plugins: true`. The new field is documented
  only in `engine-pack/dist/pack-authoring.d.ts` (`PackDefinitionBase.plugins`).
- 2. Facade path flattened: `@forgeax/engine/physics/rapier3d` → `@forgeax/engine/physics-rapier3d`.
  The `./*` export map rewrites to `dist/facades/*.mjs`, so nested subpaths that no longer
  exist fail only at build time with `Engine capability unavailable`.
- 3. `AssetRegistry.loadByGuid` was removed: use `load(guid, 'scene')` → `AssetHandle`, then
  `registry.release(handle)`. Pairing the handle with `world.allocSharedRef` now leaks a ref.
- 4. Camera bloom knobs renamed: `bloomSoftKnee` → `bloomSmoothWidth`, `bloomScatter` → `bloomRadius`.
  Using the old names fails at **runtime** as `asset-package-invalid: unknown component field`
  and takes the whole scene plugin down (`fpsScene` service missing → HUD never mounts),
  while `tsc` and `project build` both stay green.
- Bonus observation: the same scene renders about 3.7x brighter in linear space under 0.5.0
  (wall sRGB 88 → 160 with identical camera exposure). Compensated by exposure 0.92 → 0.5.
- Evidence: `.backup/pre-0.5.0/`, build logs, `.forgeax/smoke/full-050.png`, `docs/ledger.md` G-10.
- Status: open (upgrade landed; brightness compensation is empirical, not authoritative)

## 2026-11-25 · `forgeax-game install/update --ide` cannot spawn npx on Windows

- Scope: `@forgeax/marker@0.5.0` install/update on Windows 11.
- Reproduction: `npx -y @forgeax/marker@0.5.0 install --ide workbuddy` (or `update --ide workbuddy`).
- Expected: writes/refreshes the MCP entry after a handshake.
- Actual: `could not launch "npx" ... spawn npx ENOENT`. The installer spawns `npx` without a
  shell; on Windows `npx` is `npx.cmd`, which `CreateProcess` will not launch directly. The same
  command runs fine from an interactive shell, so the failure is inside the installer.
- Consequence: the installed MCP at `~/.forgeax/game-mcp` stays `@forgeax/game@0.4.2`, which
  pins engine 0.4.8 and rejects a 0.5.0 project (`engine_release_mismatch`), so
  `forgeax_run_current_game` is unusable even though the 0.5.0 build is valid.
- Evidence: `~/.workbuddy/mcp.json`, `forgeax-game doctor` output.
- Status: open


## 2026-11-26 · ForgeAX View is unreachable without the native host (WorkBuddy)

- Scope: `@forgeax/marker@0.5.0 view enable/start/export` against a 0.5.0 project on Windows, WorkBuddy as the host.
- `view status` is clean now (no `engine_release_mismatch` after the 0.4.8 → 0.5.0 upgrade).
- `view enable --ide workbuddy` → `workbuddy_mcp_apps_unavailable: WorkBuddy MCP Apps support is suspended because panel tool calls time out`.
- `view start` → `native_view_engine_failed: executor-threw`, backend log ends in
  `Error: native_view_process_identity_unavailable at bindNativeViewHost (host-root.mjs)`. The
  View backend needs a native host process to bind to; a plain browser session has none.
- `view export --output …` succeeds but emits a 6 KB plugin/agent registration package
  (`.agents/`, `plugins/`), not a viewable page — it is not an offline asset browser.
- Conclusion: asset/scene visualization requires the native ForgeAX Studio host. Host-side MCP Apps
  suspension is not something the project can work around.
- Status: open (blocked by host, not by engine version)


## 2026-12-06 · `addSystems` 在启动晚期静默不生效

- Scope: engine 0.5.0, `registerAdvanceAnimationPlayer(world)` called from the detached
  `apply()` async body (after `host.assets.load` resolved + `worldInstantiateScene`).
- Expected: the animation advance system joins `Update` and the clip drives the joints.
- Actual: `world.addSystems(Update, ...)` returns success (`.unwrap()` does not throw), every later
  write in the same async block succeeds, and the system **never runs** — joints stay at the bind
  pose `(0,0,0,1)` indefinitely. No error, no warning.
- Evidence: `advanceAnimationPlayer(world, 0.5)` called by hand on the same world turns the joint
  from `(0,0,0,1)` to `(0.0510, 0.0810, 0.0437, 0.9944)`, proving clip, skin and target binding are
  all correct and only the scheduler is at fault.
- Workaround: the project drives `advanceAnimationPlayer(world, dt)` itself from the camera system,
  which already runs before `PROPAGATE_TRANSFORMS_SYSTEM`.
- Consequence: "register a system and trust it" is not safe at this point in the boot order. Any
  future late-boot system has to be verified by observable effect, not by the absence of an error.
- Status: open (workaround in place, root cause unconfirmed)


## 2026-12-06 · glTF importer names every skeleton the same

- Scope: `forgeax asset import --path <model>.glb`, engine 0.5.0, a three.js sample soldier with
  two skins (body + visor).
- Expected: both skins import, or at least fail with the offending node named.
- Actual: `ambiguous-source-key` — the importer emits `items.push({ kind: "skeleton", sourceIndex: i })`
  with **no name**, so every skeleton derives the same source key `skeleton`. Any glTF with two or
  more skins fails to import, and the error names neither the file nor the skin.
- Workaround: `scripts/strip-glb-skin.mjs` removes one skin from the GLB (plus its nodes, and rewrites
  `children` / `scene.nodes` / `skin.joints` / animation channel indices) before import.
- Status: open
