# Omp settings inventory

## What this repository already manages

- Both profiles install Bun, OMP, `omp-ponytail-caveman`, and [`omp-rex`](https://github.com/trozzelle/omp-rex). They link agent instructions, `/discussion`, and the Explore extension.
- `personal` links `ai/omp/config.yml`; `work` links `ai/work/omp/config.yml`. Without a selected profile, setup leaves local preferences unmanaged.
- Both profiles install the Plannotator CLI with Inbox support and `@plannotator/pi-extension`. The CLI installer runs in binary-only mode; it does not configure other agents. Only `personal` verifies the detached Ponytail/Caveman skills.
- Work setup copies `ai/work/omp/plannotator.json` into the active Plannotator data directory if `config.json` is absent. Later runs preserve local changes. The seed excludes Inbox history, notification permission and browser preferences.
- `bin/update` refreshes Ponytail/Caveman and installs or upgrades the Plannotator extension on both profiles. `DOTFILES_PROFILE` takes precedence over `~/.dotfiles_profile`.
- Repository-local `.omp/*` is ignored. The global `~/.omp` directory is outside this checkout.

Setup preserves differing local `~/.omp/agent/config.yml` files. To adopt managed preferences, merge desired portable settings into the selected profile's tracked file, move the local file to a private backup, and rerun `./bin/setup --profile work` or `./bin/setup --profile personal`. OMP setting changes through the symlink modify the tracked file. Keep credentials and machine-local consent out of it.

Switching profiles retargets the managed config symlink without changing installed plugins. Plannotator installs for the OS user, not for an OMP named profile. Use separate OS users if the plugin must not load in work sessions on the same machine.

On a new work machine, run `./bin/setup --profile work`, then open the Inbox once:

```fish
PLANNOTATOR_INBOX_CONNECT=0 plannotator inbox --open
```

Use `~/.local/bin/plannotator` if the CLI is not on `PATH`. This enables the local Inbox without configuring other agents. Run `/restart` in Oh My Pi to load its Inbox tool. Sign in to model providers separately with `omp login`.

## Smart Brevity and optional Caveman

Both dotfiles profiles use Smart Brevity for everyday answers. The `smart-brevity` skill adds editing guidance for drafts, rewrites and prose reviews, including files and messages. Ask for a different style or more depth for one request without changing settings.

1. On a new machine, run `./bin/setup --profile work` or `./bin/setup --profile personal`. On an existing installation, check that `~/.agents/skills/smart-brevity` and `~/.claude/skills/smart-brevity` are absent or already point to this checkout's `ai/skills/smart-brevity`. Resolve conflicts before running `./bin/envy sync local.symlink`. Envy links the skill; OMP backups exclude it.
2. Start a fresh OMP session. Record `/caveman status` and `/ponytail status`, including global and repository settings. The plugin defaults to Caveman Ultra. Run `/caveman global off` once per OMP profile, then check both statuses in a fresh session. This leaves Ponytail's coding mode unchanged. Work and personal dotfiles share the default OMP profile unless you select a named one.
3. Use `/caveman ultra` for terse private debugging or `/caveman lite` for concise explanations. Run `/caveman off` before drafting for others. These are manual session choices, not automatic switches. Even Lite can affect documents because the plugin filters out the skill's external-writing exception.

Session choices override repository settings, which override global settings. If Caveman is still active, check `/caveman status` in that session and the repository's `.omp/ponytail-caveman.json`. Use a session override rather than changing a shared repository. Restart existing agents to load updated instructions.

**Rollback:** Restore the recorded global choice with `/caveman global <mode>` or `/caveman global off`. If it was unset, remove only the added `caveman` setting from the profile's `ponytail-caveman.json` (remove the file only if newly created and otherwise empty). Leave saved sessions and repository overrides alone. Revert the writing-policy commit and unlink only the two skill links above if `readlink` still points to this checkout's skill directory. Start a fresh session.

## Explore and review a plan

Run the normal Envy setup for your profile, then `/restart` Omp. Both profiles link `ai/omp/extensions/explore.ts` into `~/.omp/agent/extensions/`. Explore requires a saved interactive Omp session and uses the installed Plannotator extension for browser review.

1. Run `/explore` from an idle session to switch to `@plan`. Exit other modes and stop active jobs first. Discuss and collect evidence in regular chat; Omp saves the conversation and tool results in the session.
2. Run `/draft-plan [focus]` when ready. Omp selects `@plan`, saves a new Markdown revision in `.omp/plans/`, and opens Plannotator. Use `/draft-plan reopen` to review the same saved snapshot again.
3. Approve the current review to switch to `@default`, exit Explore, and implement the reviewed snapshot once Omp is idle. If `@default` is unavailable, fix the role and run `/draft-plan` to retry the handoff. Later edits to the file are not part of the approval. Closing the review, giving feedback without approval, or approving a superseded review does not start work.
4. Run `/explore off` to restore normal tool access and return to `@default` if available. Running `/plan` with or without arguments exits Explore before Omp handles the native command. `/explore status` shows whether Explore is active. Resuming an Explore session restores `@plan` and its drafts.

Explore allows built-in reads, searches, web research, and todos. During discussion, Omp can create or update Markdown notes (`.md` or `.markdown`) in the workspace without an Explore prompt. Hidden paths, links, agent instruction files, and non-Markdown writes are blocked. Draft turns still cannot write notes. Omp's regular tool approval settings also apply.

For data that built-in tools can't gather, `explore_experiment` shows a short Bash script and its time limit for approval. The limit defaults to 15 seconds and can be increased to 300 seconds. The script runs in a disposable directory, with `$EXPLORE_REPO` pointing to the workspace. Approve only read-only probes that write disposable files in scratch: the process has your filesystem and network permissions and is not sandboxed. Generic shell and code execution, browser control, integration tools, and delegation stay blocked. User-run commands are not restricted.

## Watch Omp work in Rex

Envy installs `omp-rex` from the `v0.4.0` tag when missing. Run `/restart` inside Rex to load it. The plugin adds its own Rex commands; it does not enable Omp's built-in `/fork window` in Rex.

For the optional Rex Command Palette actions, run `/rex lua minimal --no-env --write` in Omp, then `rex config check` and `rex config reload` in a shell. The managed Rex config loads the generated `omp.lua` when present and keeps its own narrow resume rule. Skip `/rex setup`: it refuses to rewrite Envy's `init.lua` symlink. `/rex doctor` can still flag that symlink.

If Rex reports missing `xterm-rex`, use `rex terminfo setup --dry-run` to preview the user-level terminfo install and SSH compatibility guard before applying `rex terminfo setup`.

Run this from a Rex terminal in the project directory to start a separate Omp session in a named background tab:

```fish
rex window new -s "$REX_BLOCK" -c "$PWD" --focus=false 'Fix login redirect' -- omp
```

Rex calls a tab a window and its terminal pane a block. `-s "$REX_BLOCK"` targets the Rex session that contains the calling terminal. `--focus=false` leaves the current tab active. The new Omp process has its own conversation and does not return results to the calling Omp session automatically. The command does not isolate the checkout.

To inspect native Omp subagents, open Agent Hub with `Alt+A` or `Ctrl+S`. Press `/` to filter by agent name, `Enter` to focus the selected agent, and `Esc` from an empty editor to return to the main conversation without interrupting work. Focusing a parked or killed agent revives it. Both tracked Omp profiles enable live subagent previews.

To bring Rex output into Omp, focus the source pane and press `Ctrl+A`, then `i` to copy its block ID. Run `/rex-read` and paste the ID at the prompt. This avoids Omp's secret detection in the composer. A plain ID also works as an argument: `/rex-read <block-id>`. The preview shows up to 80 lines from the last 16 KiB of captured text. Scroll to review it for secrets. Press `Enter` to save the snapshot as a session file and insert only its `local://` reference, or press `Esc` to cancel. Add a question before sending so Omp knows what to look for in the file. The command does not submit anything or follow new output.

## Backup and restore

`bin/omp-backup` invokes **uv directly** through `#!/usr/bin/env -S uv run --script`. PEP 723 metadata declares Python >=3.11 and no Python package dependencies. Install [uv](https://docs.astral.sh/uv/getting-started/installation/) on both machines and put it on `PATH`; uv selects or downloads a compatible Python. Initial Python provisioning can need network access. Repository setup does not install uv.

On the source machine, from this checkout:

```sh
./bin/omp-backup inventory
./bin/omp-backup backup "$HOME/omp-settings.tar.gz"
```

Transfer the archive privately, along with access to this repository. Keep the archive outside Git and outside the configuration directories being backed up. Archive creation refuses an existing output path. The archive is owner-readable/writable only. No permanent backup archive was created during implementation.

On the destination machine:

```sh
# Install uv separately, then use this repository's setup for omp, Bun, and links.
./bin/setup
./bin/omp-backup restore "$HOME/omp-settings.tar.gz" --dry-run
./bin/omp-backup restore "$HOME/omp-settings.tar.gz"
```

Dry-run lists planned changes and conflicts without changing files. A normal restore refuses differing existing files before changing anything. To replace differing files deliberately:

```sh
./bin/omp-backup restore "$HOME/omp-settings.tar.gz" --replace
```

Replacement moves displaced originals into a private `~/omp-before-restore-*` directory and prints its path. It does not delete unrelated files. Identical files and dotfiles-managed links remain unchanged. Newly restored regular files use mode `0600`; executable support scripts use `0700`. Dotfiles-owned links are skipped so `./bin/setup` retains ownership. A real, nonlinked `.omp/agent/AGENTS.md` is included.

Archives contain only allowlisted home-relative regular files. Restore rejects links, traversal, unexpected archive paths, duplicate entries, and linked destination parents. It validates archive contents and destination conflicts before writing; it does not provide a transaction across every file if a later filesystem operation fails. Original displaced files remain available at the printed recovery path.

Skills and skill-manager metadata are excluded from both backup and restore: `.agents/skills/`, `.agents/personal-skills/`, `.omp/agent/skills/`, `.omp/agent/managed-skills/`, `.agents/.skill-lock.json`, and `.agents/skills.yaml`. Existing destination skills remain untouched. Older archives containing these paths are rejected before any files change; create a fresh backup with the current script.

Use `--home` before the command to select another source or destination home:

```sh
./bin/omp-backup --home "/path/to/target home" restore "$HOME/omp-settings.tar.gz" --dry-run
```

The script covers default locations in this inventory. It reports unsupported named profiles and effective agent/Plannotator directory overrides instead of silently missing them. `PI_CODING_AGENT_DIR` and `PLANNOTATOR_DATA_DIR` may explicitly select their default directories. Inventory and backup refuse an effective XDG Plannotator source location; migrate that source separately. Restore and dry-run allow `XDG_DATA_HOME` on a fresh destination: the restored `~/.plannotator` takes precedence. Existing XDG files remain unchanged, and restore warns when an existing XDG directory is shadowed. Do not unset a source override and assume its alternate configuration was captured.

After restoring, follow [plugin reconstruction](#plugin-reconstruction), reinstall skills using their existing sources, run `omp login`, and complete the [browser preference checklist](#plannotator-browser-preferences). Restore does not execute skill/plugin installers, migrate credentials, rewrite absolute paths, or configure the browser relay.

The installed `hjz-linear-to-pr` metadata records an explicit local-source installation. Its source is outside this repository at `~/.agents/personal-skills/hjz-linear-to-pr/`. Keep that source separately, or obtain it from its original repository on the target, then use the existing local-path installer:

```sh
sq agents skills add "$HOME/.agents/personal-skills/hjz-linear-to-pr"
```

The target needs `sq agents skills` installed and access to the skill source; neither comes from the omp archive. The CLI's `add --help` confirms that local-path installation does not contact GitHub.

For skills already maintained in this dotfiles repository, `envy.lua` links `ai/skills/<name>/` into `~/.agents/skills/` and `~/.claude/skills/` through `./bin/setup` or `./bin/envy sync`. The inspected `ai/skills` directory is empty, so setup currently installs no personal skill sources and cannot repair the dangling links below. No external personal skill source was moved into this checkout.

## Existing configuration outside Git

Paths below are relative to the home directory. Keep repository-owned symlinks managed by `./bin/setup`; do not restore them as regular files. Skills remain inventoried here for reference but are deliberately excluded from the archive.

| Path | Purpose | Backup treatment |
| --- | --- | --- |
| `.omp/agent/config.yml` | Global OMP preferences | Include only if not linked to this checkout |
| `.omp/agent/AGENTS.md` and `.omp/agent/commands/discussion.md` | Managed instructions and `/discussion` | Recreate with `./bin/setup`; include local, unmanaged files |
| `.omp/agent/extensions/explore.ts` | Managed Explore mode | Recreate with `./bin/setup`; include local, unmanaged files |
| `.omp/agent/extensions/rex-read.ts` | Managed `/rex-read` command | Recreate with `./bin/setup`; include local, unmanaged files |
| `.omp/plugins/package.json` | Installed plugin sources | Include |
| `.omp/plugins/bun.lock` | Exact plugin resolutions | Include; rebuild dependencies on the target OS |
| `.omp/plugins/omp-plugins.lock.json` | Plugin enabled state, features, and settings | Include |
| `.agents/skills/` | Shared installed skills used by omp and Ponytail/Caveman | Exclude; reinstall through existing sources |
| `.agents/.skill-lock.json` | Sources for seven public skill installations | Exclude; managed by the skill installer |
| `.agents/skills.yaml` | Legacy skill-manager metadata | Exclude |
| `.agents/personal-skills/hjz-linear-to-pr/` | Original personal skill source | Exclude; retain the existing personal skill installation workflow |
| `.plannotator/config.json` | Server-persisted Plannotator preferences | Include; private, potentially credential-bearing |

Two shared skill links are broken:

- `.agents/skills/checking-ci-jobs` targets `~/.dotfiles/ai/skills/checking-ci-jobs`.
- `.agents/skills/docs-with-mermaid` targets `~/.dotfiles/ai/skills/docs-with-mermaid`.

The target directories are absent. These links are outside backup scope and remain unchanged; the backup does not inspect or migrate them.

## Optional configuration locations

The private backup includes these paths when present (except skill directories):

- `.omp/agent/ponytail-caveman.json`: global plugin mode defaults.
- `.omp/agent/agents/`, `commands/`, `themes/`: user customization directories. Skill directories (`skills/`, `managed-skills/`) are excluded.
- `.pi/agent/plannotator.json`: Plannotator phase behavior, models, tools, and instructions.
- `.plannotator/review-skills.json`: selected review skill names, not skill contents; this Plannotator preference is included.
- `.plannotator/guide-instructions.md`: standing Guided Review instructions.
- `.plannotator/hooks/compound/enterplanmode-improve-hook.txt`: improvement hook. Legacy fallback: `.plannotator/compound/enterplanmode-improve-hook.txt`.

Standalone Pi's settings, extensions, and skills are separate from OMP. The `.pi/agent/plannotator.json` phase override is an exception because the extension explicitly uses that location.

## Plannotator browser preferences

**Copying `.plannotator/config.json` does not preserve every preference.** Installed Plannotator source stores substantial preferences in browser cookies. Keep the backup script file-only. Before migration, record these values in the source browser; after migration, reapply them in the destination Plannotator UI:

- [ ] Vim mode and HUD controls.
- [ ] Review panel layout, viewed controls, automatic viewed marking, staging controls.
- [ ] Token hover trigger and delay.
- [ ] Grid, diagram shadow, experimental edit suggestions.
- [ ] Auto-close, open-in-app, quick labels, annotation scope.
- [ ] AI provider/model selections, agent switch/custom agent.
- [ ] Table of contents, sticky actions, plan width, file browser preferences.

Other preferences mirror between cookies and server configuration. Existing server values take precedence. Cookies are hostname-scoped: a new browser profile or a switch between `localhost` and `127.0.0.1` can change which preferences appear. Browser preferences require this separate manual migration; the file archive does not capture them. Never copy an entire Chrome profile or all browser cookies to solve this.

Actual `localStorage` also holds per-review hidden-artifact state under `plannotator-pr-artifacts:hidden:<identity>`. That is review state, not a global preference. Local storage includes the port in its origin; changing ports can hide previous state. Session storage and optional editor IndexedDB state are also not portable global preferences.

Current browser values were not read: browser relay target discovery timed out. The storage behavior above was verified from the installed plugin source, not inferred from cookie names alone.

## Runtime state and credentials: exclude

Do not recursively copy `.omp`, `.pi`, `.agents`, or `.plannotator` wholesale.

- `agent.db` contains provider credentials together with caches, usage, jobs, and memory/thread metadata. Its `settings` table had **zero rows** during inspection; no preference export from that DB is currently needed.
- Exclude all DB/WAL/SHM files, `auth-broker.token`, standalone Pi `auth.json`, and installation identifiers.
- Exclude sessions, prompt history, memories, blobs, terminal state, plans, drafts, feedback, guides, review progress, and semantic-diff caches.
- Exclude plugin `node_modules`, native binaries/grammars, browser downloads, caches, logs, locks, update state, worktrees, SSH controls, remote-host records, and runtime sockets.
- `.plannotator/guide-schema.json` is generated support data, not standing review instructions.
- Exclude `.agents` telemetry, rollout, upload, and registry bookkeeping.
- Session-only `/ponytail` and `/caveman` choices live in session entries. Use the plugins' `global` scope to persist desired defaults; do not migrate sessions merely to retain a mode.

Configuration is not necessarily secret-free. Plannotator supports a plaintext `bitbucketToken`; custom provider or MCP files can contain credentials or internal material. Keep backups private and outside Git, even when known credential stores are excluded. Authenticate separately with `omp login` on the target. Omp also has `omp auth export/import` for deliberate credential migration; that is a separate sensitive operation.

## Machine and project boundaries

- `omp config path` currently resolves to `~/.omp/agent`. Back up written configuration, not `cfg://` or a dump of effective defaults: those include session-specific overrides.
- `PI_CODING_AGENT_DIR` overrides the agent directory. Named profiles normally use `~/.omp/profiles/<name>/agent`; the current machine has none.
- Ponytail also checks `OMP_PROFILE` or `PI_PROFILE` and repository `.omp/ponytail-caveman.json`.
- Plannotator phase configuration uses `$PI_CODING_AGENT_DIR/plannotator.json` when set, otherwise `~/.pi/agent/plannotator.json`. It does not independently select an omp profile directory.
- Plannotator data uses `PLANNOTATOR_DATA_DIR`, then an existing `~/.plannotator`, then an absolute `$XDG_DATA_HOME/plannotator`, otherwise `~/.plannotator`.
- `PLANNOTATOR_BROWSER`, `PLANNOTATOR_REMOTE`, `PLANNOTATOR_PORT`, `PLANNOTATOR_AGENT_TOOL`, and related environment overrides are separate from files. Reconfigure them on the target; do not export the full environment and its secrets.
- Repository settings, `.pi/plannotator.json`, project MCP files, explicit `--config` overlays, and project skill/command directories travel with their own repositories. They were not found as active overrides in this checkout. A home backup is not a backup of every development repository.
- Existing `symbolPreset: nerd` requires a Nerd Font. `browser.relay: true` requires Chrome and relay setup. `agentTerminalDefaultAgent: codex` requires the Codex executable and its own login.
- Absolute paths inside configuration or scripts need review on Linux. Do not blindly replace every occurrence of the old home directory in code or prose.

## Plugin reconstruction

Run `./bin/setup` before restoring preferences. Both profiles install Ponytail/Caveman and Plannotator. Use the lock files only to restore additional plugins or recover the exact saved versions.

Preserve the plugin manifests and Bun lock together, then reconstruct dependencies on the destination:

```sh
bun install --frozen-lockfile --cwd "$HOME/.omp/plugins"
omp plugin list --json
omp plugin doctor
```

Do not transfer macOS `node_modules` to Linux. Plannotator dependencies include native modules. Plugin installation can execute lifecycle scripts; restore only trusted backups. Personal setup runs the Ponytail/Caveman plugin's skill installer with Bun if either required skill is missing. No skill contents or installer metadata travel in the archive.

The Neovim OMP bridge also needs its companion extension. Run `omp plugin install omp.nvim` on each machine that uses the bridge. Restart Neovim and start a fresh `omp` terminal in the same working directory. Run `:checkhealth omp` from Neovim to check the connection.

## Inspection evidence

The inventory used `omp --help`, `omp config path`, `omp plugin list --json`, `omp config --help`, `omp auth --help`, repository setup files, directory metadata, DB schema/counts, and installed plugin source:

- `omp-ponytail-caveman/index.js`: mode precedence, global/repository files, detached skill lookup.
- `@plannotator/pi-extension/config.ts`: phase override locations.
- `@plannotator/pi-extension/generated/data-dir.ts`: data-directory precedence.
- `@plannotator/pi-extension/generated/config.ts`: server preferences and sensitive fields.
- `@plannotator/pi-extension/plannotator.html`: cookie adapter and preference registry.
- `@plannotator/pi-extension/review-editor.html`: per-review browser storage.

## Verification

Run the standard-library checks through uv:

```sh
uv run --script tests/omp_backup_test.py
```

Eight unit checks passed on macOS: skill/metadata exclusion, permissions and repeat restores, conflict/dry-run/recovery behavior, managed/external links, linked destination parents, unsafe archives (including skill paths from older backups), empty/cyclic configuration sources, and fresh-home XDG restoration. The actual executable backed up six configuration files from the current home and restored them into a disposable home. All restored bytes matched their source. Dry-run made no changes; repeat restore changed zero files. Omp read the restored `tui.vimMode: true` successfully. No skills or skill-manager metadata were archived, and a separately installed destination skill remained unchanged.

The XDG regression check failed before the fix and passed afterward. A direct uv invocation then exercised dry-run and restore into a fresh home with `XDG_DATA_HOME` set; restored Plannotator bytes matched the source, and existing XDG preferences remained unchanged.

Temporary archives and restored homes were removed. No real-home restore, plugin reinstall, or Linux run was performed. CI now runs these checks with uv on macOS and Ubuntu; that is configured coverage, not a claim that CI has run.
