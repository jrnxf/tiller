# Spec: the tiller identifiers

Status: draft. The owner answered the questions of section 9 on 2026-12-23 and 2026-12-24. The issue files are in `issues/`. The host steps are closed as not done: the host is gone, because tiller needs no server (decision [0024](../../decisions/0024-tiller-needs-no-server.md)).
Date: 2026-12-22.

Decision [0016](../../decisions/0016-the-app-is-named-tiller.md) names the app tiller. A separate change does the visible brand. This spec plans the rename of each identifier, the move of the running install on the owner's Mac, and the move off npm. It ships no code. The layout is in [the issue tracker note](../../agents/issue-tracker.md).

## 1. Objective

Each name that a machine reads says `tiller`, or stays on purpose with a reason in section 6. No release goes to npm. The owner's install keeps its threads. It loses the browser state of section 5.6 once, by the owner's pick.

The spec is a success when all of these are true:

1. A search of `main` for `@jrnxf/agents`, `agents://`, `com.github.jrnxf`, `Logs/agents`, `agents-source`, `Application Support/agents`, `agents-runner`, `AGENTS_`, `.agents/Containerfile`, `.agents/profile.jsonc`, `__Host-agents_session`, `agents-sandbox`, `agents.instance`, `agents-relay` and `agents-page-layer` finds hits only in this spec and its issues, which name the old values to plan the change, and in the list of old labels that the code keeps on purpose (`OLD_LABELS`) and its test in `runner/launchd/agent.test.ts`, and in the 7 record lines of decisions 0014 and 0016 (section 5.11).
2. The release workflow makes a GitHub release and publishes nothing to npm.
3. On the owner's Mac, `tiller.app` opens the threads that the old app showed, and the runner runs under the label `co.jrnxf.tiller.runner`. No job with the old label is loaded.
4. The owner's private project installs the app by the new path and its host runs it. The old npm package gets no new version.
5. `bun preflight` and `bun run test:desktop` pass.

## 2. Facts

All read on 2026-12-22 unless the row says otherwise. The line refs of this spec and of its issues point at `main` at `42880947` (checked 2026-12-24).

### 2.1 The repositories and the tags

| Fact | Source |
|---|---|
| The renames are done: the old project has a new name, and this repository is `jrnxf/tiller` | The owner, about 21:50 UTC. The GitHub API answers `full_name: jrnxf/tiller` |
| GitHub redirects the old name. A release file under `jrnxf/agents/releases/download/…` answers 301 to `jrnxf/tiller/…`. A raw file under `jrnxf/agents` answers 200 | `curl` on both URLs |
| The redirect breaks if a new repository takes the name `jrnxf/agents` | [GitHub docs: renaming a repository](https://docs.github.com/en/repositories/creating-and-managing-repositories/renaming-a-repository) |
| The old project has 35 tags, `v0.1.0-pre.1` to `v0.1.0-pre.35`. This repository has 28: `v0.1.0-pre.7` to `v0.1.0-pre.35`, with no `pre.21`. So all 28 tags of this repository have the name of a tag of the old project. The handoff said three. It was wrong | `git ls-remote --tags` of both repositories |
| `codeload.github.com/jrnxf/tiller/tar.gz/refs/tags/v0.1.0-pre.33` answers 200 with the code of this repository. The same URL with `v0.1.0-pre.3` answers 404 | `curl` |
| The old project has no GitHub release, so no pin of a release file of the old project exists | The GitHub API |
| A code search of the owner's repositories for `jrnxf/tiller` finds no dependency pin. It finds notes about the old project in a backup of the owner's notes, which the notes tool files by repository path, and two old-project files that the search index has not moved yet | The GitHub code search API |

### 2.2 npm

| Fact | Source |
|---|---|
| `@jrnxf/agents` has 28 versions on npm. `latest` and `next` are `0.1.0-pre.35` | The npm registry |
| The release workflow publishes the packed `.tgz` file to npm through trusted publishing (OIDC), in the GitHub environment `npm`, then moves `latest` | `.github/workflows/release.yml` lines 1 to 17, 47 to 55, 164 to 211. `docs/release.md` lines 110 to 152 |
| The same workflow already makes a GitHub release that carries the same `.tgz` file, and never replaces a release file | `.github/workflows/release.yml`, `docs/release.md` line 134 |
| The owner's private project pins `@jrnxf/agents` from npm at an exact version, and its host deploys from its `main` | The owner's notes |
| The examples pin `@jrnxf/agents` `0.1.0-pre.35` from npm | `examples/starter/package.json:13`, `examples/daily-digest/package.json:13` |
| Three items of `registry.json` list `@jrnxf/agents` in `dependencies`. The shadcn CLI installs those in the app that adds the item | `registry.json:12`, `:220`, `:334` |
| A git dependency gets the files of the repository. Bun runs its `prepare` script only when the package is in `trustedDependencies`, and does not install its dev dependencies first | [Bun docs: bun add, git dependencies](https://bun.com/docs/pm/cli/add) |
| The package needs `web/dist/` and `dist/types/` at run time. Git holds neither: the pack step builds them | `package.json` `files`, `scripts/pack-check.ts` lines 44 to 52 |
| Bun installs a dependency from a tarball URL | [Bun docs: bun add, tarball](https://bun.com/docs/pm/cli/add) |

### 2.3 The Mac

| Fact | Source |
|---|---|
| `app.setPath("userData", …DATA_FOLDER)` sets the Electron `userData` folder to `~/Library/Application Support/Agents` | `desktop/main/index.ts` lines 27 to 32, `desktop/identity.ts:15` |
| The runner data folder is `~/Library/Application Support/agents/runner` | `chat/protocol/runner.ts` lines 10 to 15 |
| The volume of the owner's Mac does not tell case apart, so `Agents` and `agents` are one folder. It holds the Chromium data of the window (`Local Storage` among it), `theme.json`, `window.json`, `show-in.json` and `runner/` | `diskutil info /`, a listing of the folder |
| The runner store on the owner's Mac holds 6 threads and 509 entries. No entry holds the text `agents://threads/` | A read-only `sqlite3` count |
| The launch agent plist names the label `com.github.jrnxf.agents.runner`, the program `…/agents/runner/bin/agents-runner` and `AssociatedBundleIdentifiers` `com.github.jrnxf.agents`. The job was not loaded | `~/Library/LaunchAgents`, `launchctl print` |
| `~/Library/Logs/agents` holds `runner.log`, `runner.log.1` and `runner.stderr.log` | A listing |
| `/Applications` holds `Agents.app`, and `~/Library/Preferences/com.github.jrnxf.agents.plist` exists | A listing |
| `install()` of the launch agent boots out each label of `OLD_LABELS` and removes its plist. The list is empty | `runner/launchd/plist.ts:18`, `runner/launchd/agent.ts:458-461` |
| The window origin is `app://app`. It does not hold the app name, so `localStorage` stays with the data folder | `desktop/contract.ts:249` |
| Codex uses `clientInfo.name` as the originator for attribution and as the client id in the OpenAI Compliance Logs. `title` is the display name | [Codex app-server docs](https://developers.openai.com/codex/app-server) |
| Codex reads skills from `.agents/skills` in each folder from the working folder up to the repository root | [Codex docs: skills](https://developers.openai.com/codex/skills) |

## 3. What comparable products did

| Product and rename | Package or bundle id | Link scheme | Data folder | Old package | Source |
|---|---|---|---|---|---|
| Element, from Riot (2020) | Kept the bundle id `im.riot.app` | Replaced `riot` with `element` in v1.7.0, with no alias | Uses the old `Riot` folder when the new one does not exist. Never moves it | No npm package | [v1.6.8](https://github.com/element-hq/element-desktop/blob/v1.6.8/package.json), [v1.7.0](https://github.com/element-hq/element-desktop/blob/v1.7.0/package.json), [build.json](https://github.com/element-hq/element-desktop/blob/develop/element.io/release/build.json), [electron-main.ts](https://github.com/element-hq/element-desktop/blob/develop/src/electron-main.ts) |
| Element web | Kept the `localStorage` prefix `mx_` from its first name through two renames | | | | [useLocalStorageState.ts](https://github.com/element-hq/element-web/blob/develop/apps/web/src/hooks/useLocalStorageState.ts) |
| Tabby, from Terminus (2021) | Changed the app id from `org.terminus` to `org.tabby` | `tabby` | Copies `../terminus/config.yaml` into its own folder at start. Leaves the rest | | [v1.0.140](https://github.com/Eugeny/tabby/blob/v1.0.140/electron-builder.yml), [master](https://github.com/Eugeny/tabby/blob/master/electron-builder.yml), [config.ts](https://github.com/Eugeny/tabby/blob/master/app/lib/config.ts) |
| Ferdium, from Ferdi (2022) | | | No move in the app, only scripts to run by hand. The issue "pre-existing users will lose their config" is still open | | [issue 4](https://github.com/ferdium/ferdium-app/issues/4), [scripts/migration](https://github.com/ferdium/ferdium-app/tree/develop/scripts/migration) |
| Vercel CLI, from `now` (2020) | New package `vercel`, with the binaries `vercel` and `vc` and no `now` binary | | | Published `now` next to `vercel` at the same versions from 19.0.0 (2020-05-07) to 21.0.1 (2020-11-22), then deprecated it: "Please use "vercel" instead" | The npm registry |
| `babel-eslint` (2020) | New scoped package `@babel/eslint-parser` | | | Deprecated: "babel-eslint is now @babel/eslint-parser" | The npm registry |
| Biome, from Rome (2023) | New scoped package `@biomejs/biome`, with new version numbers (Rome ended at 12.1.3) | | | `rome` is not deprecated | The npm registry |

No product checked renamed a launchd label or a lint plugin. Those picks rest on the facts of section 2 alone, and the rows say so.

## 4. Leaving npm

The owner's words: "make sure we're not using the npm agents repo anymore. for now we'll just do this all by hand. i may just deprecate agents on npm".

### 4.1 Each place that publishes to npm or installs from it

| Place | What it does today |
|---|---|
| `.github/workflows/release.yml` | `npm publish` and `npm dist-tag`, with `id-token: write` and the environment `npm` |
| The trusted publisher on npmjs.com | Lets that workflow publish `@jrnxf/agents` |
| The GitHub environment `npm` of this repository | Lets in only a run from `main` or a `v*` tag |
| `docs/release.md` lines 110 to 152 | The npm steps, the check of `npm view`, the trusted publisher, a publish by hand |
| `README.md` lines 88, 120 to 129 | "Install the app from npm", `bun add --exact @jrnxf/agents@next` |
| `docs/agents.md:11`, `docs/host.md` lines 5, 322 to 371 | Install and update from npm |
| `docs/decisions/0005-chat-registry-items.md:36` | "Install `@jrnxf/agents` at the version of the checkout" |
| `examples/*/package.json`, `examples/*/README.md`, `examples/starter/.github/workflows/ci.yml:26` | The pin and the install note |
| `registry.json` | Three items list `@jrnxf/agents` in `dependencies` |
| The owner's private project | Its `package.json` and `bun.lock` pin `@jrnxf/agents` from npm |

`scripts/pack-check.ts` packs the app and installs it into copies of the examples by a `file:` path. It does not read npm for the app, so it stays.

### 4.2 The options

The owner picked the config folder on 2026-12-23. The first four rows answer one question: how a project that pins the package gets it. The last row removes the pin: the app installs on its own and reads the agents from a folder (section 4.3).

| Option | Holds the built web UI and types | Cost | Who does this |
|---|---|---|---|
| A GitHub release file: the project pins the `.tgz` URL of a release, `https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz` | Yes: the same bytes that npm got | Drop the npm steps of the workflow. An update changes one URL in the project, with a pin PR for each release | Agent: the workflow, the docs, the pin PR. Owner: the tag, the merge |
| A git dependency on a tag (`github:jrnxf/tiller#v<version>`) | No. Git has no `web/dist/` and no `dist/types/`, and Bun runs no `prepare` of a git dependency unless trusted, with no dev dependencies (section 2.2) | Build output in git, or a trusted build step on each host | Agent |
| A tarball in the private project's git, by `file:` | Yes | Each release adds a binary file to the history of that project. The project did this before `0.1.0-pre.25` and moved to npm | Agent: the pin PR. Owner: the merge |
| A formula in the owner's Homebrew tap | It fits a CLI on a Mac. The private project imports the package as a library, and its host runs Linux | A formula and a library path both | Agent: the formula. Owner: the tap merge |
| **A config folder (picked)**: the app installs on its own from the release file. The agents live in a plain folder that tiller reads at run time, `~/.config/tiller/agents` by default on macOS and Linux, or `$XDG_CONFIG_HOME/tiller/agents` when that variable is set, with an environment variable to name another folder. The folder can be a link from the owner's dotfiles. Tiller resolves `@jrnxf/tiller/*` and `zod` from its own install | Yes: the app install is the release file | A resolve plugin in the loader, a `tiller test` command, types for the editor, a host setting. No project pins the app, so a release needs no pin PR | Agent: the loader, the plugin, the commands, the docs, the private project PR, the dotfiles link. Owner: the folder setting of the host through the deploy vault, the merges |

**Pick: the config folder, with the release file as the install of the app.** The owner picked it on 2026-12-23. Today each host change ships by a version PR, a tag and a pin PR in the private project (the owner's notes). The config folder removes the third step for good, and with it the order risk between the pin and the host. Pi, a coding agent, loads its extensions from a folder in the home folder and maps the imports of its own packages to its own copies (section 4.3). The release file stays the right install of the app itself: the workflow already makes it, it holds the built files, its URL never changes, and it needs no registry and no token, because this repository is public. Bun installs from a tarball URL (section 2.2).

The Mac app data stays in `~/Library/Application Support/tiller` (the Electron `userData` folder, section 5.3). The config folder holds only the agents and the skills.

### 4.3 The config folder option

**How the app loaded agents before issue 05.** The CLI takes `agents/` in the working folder (`platform/cli.ts:43`, `agentsDirOf`). `start`, `check` and the list command pass it to `loadRegistry` (`platform/registry.ts:295`). `loadRegistry` reads each subfolder and loads its `agent.ts` with a dynamic `import()` (`platform/registry.ts:339`). Bun resolves the imports of that file from its own folder upward, so `@jrnxf/agents/define` and `zod` come from the `node_modules` of the project that holds the folder. The skills come from `skills/` next to the agents folder (`platform/runs/agent-skills.ts:44`). The console shows the folder relative to the working folder, and shows no label for a folder outside it (`platform/http/routes/agents.ts:254`, `folderLabel`).

**What the loader changes.**

1. The folder comes from the environment variable `TILLER_AGENTS`, else `$XDG_CONFIG_HOME/tiller/agents`, else `~/.config/tiller/agents`. The order is the same on macOS and Linux. The examples set the variable in their scripts.
2. A Bun runtime plugin, registered before the first `import()`, maps each `@jrnxf/tiller/*` name of the `exports` of the package to the file of the install, and `zod` and its subpaths to the copy of the install (`platform/agent-imports.ts`). It uses `build.module`, one call for each exact name ([Bun docs: plugins](https://bun.com/docs/runtime/plugins)). Measured on Bun 1.4.5, macOS: Bun does not call `onResolve` of a runtime plugin for a static bare import, not from a module and not with `--preload`, so a mapping by pattern is not possible. The agent gets the same module instance as the app, a name loads at its first import, and a package of the app that calls `require("zod")` still works. The mapping holds for the whole process: a package in the folder that needs `zod` 3 gets the `zod` of the app. `react` and `react-dom` are in the map too, because the app renders the mail of an agent, and a hook needs one copy of React.
3. Auto-install goes off. With no `node_modules` above the importing file, Bun installs each unknown import from npm on the fly ([Bun docs: auto-install](https://bun.com/docs/runtime/auto-install)). A folder under `~/.config` has none, so a typo would fetch a package. Only a flag at the start of Bun turns it off, so each host command starts Bun again in the same process with `--no-install` (`process.execve`). The process id stays, and no unit file or script can forget the flag. The client commands (`runs`, `reminders`, `tickets`) load no agent and do not do this. An agent that needs another package gets a `package.json` and a `bun install` in the folder, as pi documents.
4. The skills folder stays next to the agents folder: `~/.config/tiller/skills`. So `~/.config/tiller/` holds two subfolders, `agents/` and `skills/`. The word "agents" stays only as that subfolder name.
5. `folderLabel` shows the folder with `~` in place of the home folder, so the console still names it and still shows no full path.
6. Bun follows a link to its real path by default, so a dotfiles link makes the importer a file in the dotfiles. The plugin answers before the `node_modules` lookup, and before the `paths` of a `tsconfig.json`, so the result is the same. The skills come from next to the link, not next to its target.
7. `tiller test` runs `bun test` in the folder with the plugin as a preload, so `@jrnxf/tiller/testing` resolves. `tiller check` loads the folder as `start` does. A `tiller types` step writes a `tsconfig.json` in the folder whose `paths` name the types of the install, so the editor checks the agents. The types of Bun come from the install too, so `@types/bun` is a dependency of the package.

**What it changes for the owner's private project.**

1. Its `package.json` drops `@jrnxf/agents` (and `zod`, if only the agents use it). A release of tiller no longer needs a PR there.
2. Its `agents/` and `skills/` folders stay in its git. The host points the folder setting at its checkout, or the deploy links `~/.config/tiller/agents` to it.
3. The host installs tiller from the release file, apart from the project. The service unit runs `tiller start` with the folder setting.
4. Its CI and its checks run `tiller check` and `tiller test` from an installed tiller, not from its `node_modules`.
5. The agents no longer name the version of tiller that they were written for. A change of `define` breaks them at load, not at install. `tiller check` before a deploy catches it.

**Comparable products.**

| Product | Folder | Imports of the host | Other packages | Source |
|---|---|---|---|---|
| Pi, a coding agent | `~/.pi/agent/extensions/`, and `.pi/extensions/` in a project | "Pi maps these imports to its own copies, so extensions share Pi's classes and registries": its own packages and `typebox` | A `package.json` next to the extension and `npm install` | [Pi docs: extensions](https://github.com/badlogic/pi-mono/blob/main/packages/coding-agent/docs/extensions.md) |
| opencode | `~/.config/opencode/plugins/`, loaded at start | From a `package.json` in the config folder, which opencode installs with Bun | The same `package.json` | [opencode docs: plugins](https://opencode.ai/docs/plugins/) |

Pi is the closer match: the host gives its own packages, and the user installs nothing for them. That is what the plugin of step 2 does.

### 4.4 The old package

The owner may run `npm deprecate @jrnxf/agents "Moved to https://github.com/jrnxf/tiller. Install from its GitHub releases."`. Vercel and `babel-eslint` both deprecated the old name with a pointer (section 3). This is an owner step. No agent runs it.

## 5. The identifiers

Each row: the value now, the new value, every place that reads it, the pick and who does it. The older specs, the closed issue files and the decisions change too (section 5.11).

### 5.1 The package and its export condition

| | Now | New |
|---|---|---|
| The package | `@jrnxf/agents` | `@jrnxf/tiller`, never published |
| The desktop package | `@jrnxf/agents-desktop` (private) | `@jrnxf/tiller-desktop` |
| The export condition | `agents-source` | `tiller-source` |
| `repository.url` | `git+https://github.com/jrnxf/agents.git` | `git+https://github.com/jrnxf/tiller.git` |

Where: `package.json` (the name, `repository`, 9 entries of `exports`), `tsconfig.json:17` (`customConditions`), `desktop/package.json:2`, `desktop/main/index.ts:21` (a comment), `scripts/lint/agents-plugin.ts:184-185, 465-466`, `scripts/lint/agents-plugin.test.ts`, `scripts/pack-check.ts:35`, `.github/workflows/release.yml:81, 85` (the file name `jrnxf-agents-<v>.tgz`), `registry.json` (the registry name `"name": "agents"` at `registry.json:3`, the homepage `https://github.com/jrnxf/agents` at `registry.json:4`, and the dependencies), `bun.lock` (3 lines), and the imports of 433 files: 165 in `web/`, 109 in `platform/`, 93 in `runner/`, 28 in `tests/`, 19 in `desktop/`, 9 in `examples/`, 3 in `scripts/`, 3 in `e2e/`, 2 in `docs/`, and `SPEC.md`, `README.md`. Docs that name the URL `github.com/jrnxf/agents`: `README.md:81, 123`, `examples/*/README.md`, `web/src/routes/agents.tsx:30`, `platform/profile/schema.ts:17` (the `$schema` URL of a run profile).

Pick: rename all of them in one change. The name stays scoped, because the unscoped `tiller` on npm is a MongoDB library and only the owner can publish under `@jrnxf` (decision 0016). `babel-eslint` and Biome moved to a scoped name (section 3). Only this repository sets the export condition, so its rename breaks no reader. The old `$schema` URL keeps working through the redirect (section 2.1), so a profile in another repository can move when it likes. Who: agent, issue 02.

### 5.2 The CLI

| Now | New |
|---|---|
| The bin `agents` (`package.json:10`), `Usage: agents <command>` (`platform/cli.ts:18`) | The bin `tiller`, with no `agents` alias |

Where: `package.json`, `platform/cli.ts`, `platform/reminders/cli.ts`, `platform/runs/cli.ts`, `platform/tickets/cli.ts`, the error and help text of about 30 files of `platform/` and `scripts/` (a search for `agents start|migrate|check|dev|sandbox|runs|reminders`), `sandbox/Containerfile`, `skills/agents-runs/SKILL.md` (it becomes `skills/tiller-runs/`), `examples/*/package.json` (`agents start`, `agents migrate`, `agents check`), `.env.example` and `examples/*/.env.example`, `README.md`, `SPEC.md`, `docs/agents.md`, `docs/host.md`, `docs/release.md`, `docs/desktop.md`, `docs/replay.md`. Outside this repository: the private project's scripts and deploy, the `ExecStart` of the host's service unit (`docs/host.md:147`), and the owner's installed copy of the `agents-runs` skill.

Pick: the package ships only the bin `tiller` (the owner, 2026-12-24). No `agents` alias ships. The owner is the only user, so the host's service unit, which the owner's deploy tooling writes outside this repository, changes to `tiller` in the same deploy as the release (section 7, step 9). The Claude Agent SDK rename tells users to uninstall the old package and install the new one ([migration guide](https://code.claude.com/docs/en/agent-sdk/migration-guide)). Vercel kept the old name for 7 months (section 3). Who: agent, issue 02. The unit: owner.

### 5.3 The bundle id and the app name

| | Now | New |
|---|---|---|
| `APP_NAME` | `tiller` (on `main` since PR 747) | `tiller` |
| `DATA_FOLDER` | `Agents` | `tiller` |
| `APP_ID` and `APP_BUNDLE_ID` | `com.github.jrnxf.agents` | `co.jrnxf.tiller` |

Where: `desktop/identity.ts:8, 15, 21`, `runner/launchd/plist.ts:25`, `desktop/scripts/package.ts:27, 114, 133, 146` (the identity import, `appBundleId`, the protocol name, the `.app` folder from `APP_NAME`), `desktop/main/index.ts:23, 27-32` (`app.setName` and the data folder), `docs/desktop.md:5, 10, 11`.

`DATA_FOLDER` names the Electron `userData` folder, and `APP_NAME` names the menu and the Dock. `main` already sets `APP_NAME` to `tiller` and keeps the window data in `Agents` until the move (`desktop/main/index.ts:27-32`). The rename sets `DATA_FOLDER` to `tiller`, so the folder becomes `~/Library/Application Support/tiller`. Section 5.5 gives the data folder the same name, so the window data and the runner data stay in one folder on any volume. Today they share one folder only because the owner's volume does not tell case apart.

Pick: change the bundle id to `co.jrnxf.tiller`, and the label of the launch agent to `co.jrnxf.tiller.runner` (the owner, 2026-12-24). The id is the reverse of the owner's domain, as Zed (`dev.zed.Zed`, [Cargo.toml](https://github.com/zed-industries/zed/blob/main/crates/zed/Cargo.toml)) and T3 Code (`com.t3tools.t3code`, [build script](https://github.com/pingdotgg/t3code/blob/main/scripts/build-desktop-artifact.ts)) use the reverse domain of their maker. Apple's page on `CFBundleIdentifier` says: "Typically, you use a reverse-DNS format for bundle ID strings." ([Apple docs](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundleidentifier)). Element kept its id, Tabby changed it (section 3). A new id is a new app to macOS: the alert grant, the Login Items entry and the preferences start again. That cost falls on one Mac here, because no build has left it (desktop shell spec 5.19). Who: agent, issue 03. The alert grant: owner, when macOS asks.

### 5.4 The link scheme

| Now | New |
|---|---|
| `LINK_SCHEME = "agents"` | `"tiller"` |

Where: `chat/protocol/link-scheme.ts:3`, through `desktop/contract.ts:243` to `desktop/identity.ts:27`, `desktop/main/thread-links.ts` (the check and `setAsDefaultProtocolClient`), `desktop/scripts/package.ts:133` (`Info.plist`), `chat/protocol/thread-reference.ts:5` (`threadLinkPrefix`, which the runner tool of references and the title read), `web/src/components/row-menu.tsx:74` ("Copy link"), `web/src/router.tsx:822` (a comment), and the tests `desktop/main/thread-links.test.ts`, `desktop/e2e/thread-links.spec.ts`, `desktop/e2e/thread-scroll.spec.ts`, `chat/protocol/title.test.ts`, `web/src/components/thread/thread-reference.test.ts`, `runner/queue/queue.test.ts:551`. Docs: `docs/desktop.md:11`, desktop shell spec 5.19 and issue 13.

Pick: register only `tiller`, and read no old prefix. Element replaced `riot` with `element` with no alias (section 3). The store on the owner's Mac holds no `agents://threads/` link (section 2.3), so nothing stored breaks. A link that the owner copied out of the app before the switch stops opening. Issue 04 counts the stored links again before the switch. Who: agent, issue 03.

### 5.5 The launch agent, the folders and the binary

| | Now | New |
|---|---|---|
| The label | `com.github.jrnxf.agents.runner` | `co.jrnxf.tiller.runner`, with the old label in `OLD_LABELS` |
| The data folder | `~/Library/Application Support/agents/runner` | `~/Library/Application Support/tiller/runner` |
| The log folder | `~/Library/Logs/agents` | `~/Library/Logs/tiller` |
| The binary | `agents-runner` | `tiller-runner` |
| The temporary folders | `agents-runner-cli-*`, `agents-runner-shells-<user>` | `tiller-runner-cli-*`, `tiller-runner-shells-<user>` |
| The Linux data folder | `$XDG_DATA_HOME/agents/runner` | `$XDG_DATA_HOME/tiller/runner` |
| The Linux log folder | `$XDG_STATE_HOME/agents/logs` | `$XDG_STATE_HOME/tiller/logs` |
| The systemd user unit | `agents-runner.service` | `tiller-runner.service` |
| The systemd scopes | `agents-runner-<id>.scope` | `tiller-runner-<id>.scope` |

Where: `runner/launchd/plist.ts:12, 18`, `runner/launchd/paths.ts:36, 47, 50, 64`, `runner/systemd/unit.ts:36-37, 158, 160`, `runner/system/scope.ts:18`, `runner/service/cli.ts:1, 37`, `runner/launchd/agent.ts:101`, `chat/protocol/runner.ts:13` (the bridge in `desktop/main/bridge.ts` reads it), `desktop/main/runner.ts:38`, `desktop/scripts/package.ts:18, 86-87`, `scripts/build-runner.ts:3, 29, 143, 177` (177 names the release assets `agents-runner-<os>-<cpu>`), `.github/workflows/ci.yml:107, 115`, `docs/release.md:124`, `runner/drivers/claude/extract.ts:41, 143`, `runner/drivers/claude/process.ts:123, 215, 276`, the tests `runner/launchd/launchd.real.test.ts`, `runner/launchd/agent.test.ts`, `desktop/main/runner.test.ts`, `runner/drivers/claude/extract.test.ts`, `runner/drivers/claude/driver.test.ts:230`, and the fixture path in `scripts/record-sdk.ts:616`. Docs: `docs/desktop.md` lines 5 to 139, and the desktop shell spec rows that name the folders.

Pick: rename all of them. The old label goes into `OLD_LABELS`, so each later install boots it out and removes its plist (runner issue 07 built this for a rename). The plist of the old job names a program inside the folder that moves, so the old job must stop before the move (section 7). No product checked renamed a launchd label. The systemd unit gets no list of old names: no release holds a runner binary yet, so no machine runs the old unit from a release. The temporary folders of the old names are left to the OS, which clears its temporary folder. Who: agent, issue 03.

Pick: a move by hand, once, by an agent with the owner's go on the day (issue 04, the owner, 2026-12-24). No migration code ships. One install exists, so a move by hand costs less than code. Element reads the old folder in code, and Tabby copies one file in code (section 3). Ferdium shipped no move in the app, only scripts to run by hand, and its issue on the lost config is still open ([issue 4](https://github.com/ferdium/ferdium-app/issues/4), section 3). So issue 04 moves every file. The renamed app can start before the move and make an empty `tiller` folder, so the steps handle the case where both folders exist (section 7.1).

### 5.6 The localStorage keys

The keys now: `agents:feed-display`, `agents:sidebar-hidden`, `agents:workspace-last`, `agents:sidebar-folds`, `agents:sidebar-child-folds`, and `agents.thread-panel.<id>`, `agents.sent-commands.v1`, `agents.window-settings.v1`, `agents.source.tree-width`, `agents.threads.marks.v1`, `agents.thread.drafts.v1` and `.v2`, `agents.settings.v1`, `agents.trusted-folders.v1`, `agents.last-editor`. Other keys have no prefix (`theme`, `chat-width`, `new-thread-defaults`, `new-thread-last`). The new keys take the prefix `tiller` in the same form, such as `tiller:feed-display` and `tiller.settings.v1`.

Where: `web/src/hooks/use-feed-display.ts:8`, `web/src/components/shell.tsx:109-110`, `web/src/components/thin-sidebar.tsx:85, 91`, `web/src/components/thread/thread-context.tsx:44`, `web/src/components/thread/sent-commands.ts:9`, `web/src/lib/window-settings.ts:26`, `web/src/lib/editor.ts:14`, `web/src/components/agent-source.tsx:234`, `chat/client/threads/marks.ts:30`, `chat/client/drafts.ts:22, 25`, `chat/client/settings.ts:52`, `chat/client/trust.ts:12`.

| Option | Cost | Who does this |
|---|---|---|
| Keep the keys | None. The keys never show, and each origin already scopes them | Nobody |
| Read the old key once, write the new one, remove the old | A read path in each of 15 places. A miss loses drafts or trusted folders | Agent |
| **A new key with no read of the old (picked)** | The owner loses drafts, settings, folds, marks, trusted folders and the last editor once, in the window, in each browser and on the phone | Agent, issue 06 |

Pick: a new key with no read of the old (the owner, 2026-12-24, with the other hidden names of section 5.9). The owner is the only user, so the loss falls on one person, once. Element kept `mx_` through two renames (section 3), so no product checked supports this pick. It rests on the owner's word.

### 5.7 The Codex client name

| Now | New |
|---|---|
| `clientInfo: { name: "agents", title: "Agents", version: "1" }` (`runner/providers/codex.ts:91`) | `{ name: "tiller", title: "tiller", version: "1" }` |
| The ACP `clientInfo: { name: "agents", version: "1" }` (`runner/providers/acp.ts:184`, `runner/drivers/acp/driver.ts:866`) | `{ name: "tiller", version: "1" }` |
| The Codex MCP server names `agents_thread`, `agents_pr` and `agents_chat`. `codexServerName` returns `agents_${name}` for each name of `TOOL_SERVERS` (`runner/drivers/codex/map.ts:49`, `runner/tools/tool.ts:30`). `mcpConfig` makes each one the key `mcp_servers.<name>` (`runner/drivers/codex/driver.ts:325`). The driver puts those keys in the `config` map that it sends with `thread/start` and with `thread/resume` (`runner/drivers/codex/driver.ts:1061, 1063, 1069, 1071`) | `tiller_thread`, `tiller_pr` and `tiller_chat` |

Pick: change. Codex uses the name to attribute the requests and in the Compliance Logs (section 2.3), so it must name the product. The ACP client name follows, because the hidden names change too (section 5.9). The MCP server names follow too: the prefix names the product, as T3 Code names its server `t3-code` (the comment of `codexServerName`, `runner/drivers/codex/map.ts:39-47`). The map takes the prefix off each tool call (`runner/drivers/codex/map.ts:52-54, 207`), so no stored event holds it. The driver sends the names at each `thread/start` and `thread/resume`, so a thread that starts or resumes after the update gets the new names (read from the code). The docs ask for the app version in `version`. That is a separate flaw, with its own commit. Who: agent, issue 02.

### 5.8 The lint rules, the `.agents/` folder and the environment variables

| Name | Pick | Reason | Who does this |
|---|---|---|---|
| The plugin `agents/*` and `scripts/lint/agents-plugin.ts` | Rename to `tiller/*` and `scripts/lint/tiller-plugin.ts` | AGENTS.md calls them "the rules of this repository", so the prefix names the repository. Lint fails on a disable comment that matches no rule, so a missed rename cannot pass. No product checked renamed a lint plugin. Where: `scripts/lint/agents-plugin.ts:532` (`meta: { name: "agents" }` sets the prefix `agents/`), `.oxlintrc.json:4, 125-128`, the disable comments of 9 files and of `AGENTS.md` | Agent, issue 02 |
| The `.agents/` folder | Rename to `.tiller/`, with no read of `.agents/` (the owner's picks, 2026-12-23 and 2026-12-24) | The folder names the product. The service reads only `.tiller/Containerfile` and `.tiller/profile.jsonc` in each repository with a profile, and the PR tool counts only changes under `.tiller/` (`platform/profile/load.ts:15`, `platform/tools/pr.ts:408`). A repository that has only `.agents/` keeps what it had until its own PR moves the folder (section 7, step 6), because a run takes its limits only from the database (`platform/profile/run.ts:91-97`). When `.tiller/` has a profile file, `.agents/` does not count. When `.tiller/` has no file at all, the loader only asks git whether an entry is at a profile path in `.agents/` (a file, a link, a folder or a submodule), and reads none of it: the profile page then shows the reason to move the folder, not "no profile". With an approved profile and no image file, runs keep its limits and check. With an approved image file, each run is refused, because the image file starts with `ARG AGENTS_BASE` and fails the check (`platform/profile/run.ts:56-64`). With no approval, runs use the default sandbox, as a profile that waits for approval does today. With no profile file at all, nothing changes. Codex reads `.agents/skills` (section 2.3), so a repository that wants Codex skills keeps `.agents/skills` for Codex only, and tiller reads none of it | Agent, issue 02 |
| The environment variables `AGENTS_*` (24 full names and the prefix `AGENTS_RUNNER_` in the code on `42880947`) | Rename to `TILLER_*` at once, with no read of `AGENTS_*` (the owner's picks, 2026-12-23 and 2026-12-24) | The names show in the owner's shells, the deploy vault and the docs, so they name the product. A release reads only `TILLER_*`, so the vault keys change in the deploy of that release (section 7, step 9), and the shells change when the owner installs it (step 10). Test-only names (`AGENTS_LAUNCHD_TEST`, `AGENTS_LIVE_*`) rename the same way | Agent, issue 02. Owner: the deploy vault and the shells (steps 9 and 10) |
| `AGENTS.md` | Keep | The file name of agent instructions that many tools read. It is not the product name | Nobody |

### 5.9 The hidden names

These names never show to a person. The owner picked to rename all of them, with no read of the old names (2026-12-24). The `localStorage` keys of section 5.6 are hidden names too.

| Name | Now | New | Where |
|---|---|---|---|
| The sandbox image tag | `agents-sandbox:2` | `tiller-sandbox:2` | `platform/define/agent.ts:135`, `platform/cli.ts:36` |
| The profile image | `localhost/agents-profile` | `localhost/tiller-profile` | `platform/profile/image.ts:8, 33` |
| The temporary folder prefix of a profile image build | `agents-profile-` | `tiller-profile-` | `platform/sandbox/podman-profile-image.ts:47` |
| The temporary folder and file prefixes of the tools and the tests | `agents-pack-check-`, `agents-fake-runner-`, `agents-fake-hub-`, `agents-desktop-`, `agents-host-token-`, `agents-runs-copy-`, `agents-store-`, `agents-bundle-` | `tiller-*`, with the same suffixes | `scripts/pack-check.ts:121`, `desktop/test/fake-runner.ts:743`, `desktop/e2e/hub-list.spec.ts:44`, `desktop/e2e/hub.spec.ts:40`, `desktop/e2e/app.ts:46`, `platform/runs/host-token.test.ts:18`, `platform/runs/no-packages.test.ts:19`, `platform/runtime/session-store.test.ts:113`, `platform/repo/mirror.ts:871` (a bundle file of the service) |
| The test cache folder | `~/.cache/agents-runner-tests` | `~/.cache/tiller-runner-tests` | `runner/repositories/markable-temp.ts:36` |
| The Postgres test cluster prefixes | `agents-pg-<pid>-`, `agents-pg-test-` | `tiller-pg-<pid>-`, `tiller-pg-test-` | `platform/testing/postgres.ts:253`, `platform/testing/postgres.test.ts:15`, and the filter `startsWith("agents-pg-")` at `platform/testing/postgres.test.ts:33` |
| The hub name of the runner tests | `agents-hub` | `tiller-hub` | `runner/hub/check.test.ts:44, 315`, `runner/hub/pairing.test.ts:52, 260, 301` |
| The Podman name prefixes | `agents-run-`, `agents-scratch-`, `agents-egress-`, `agents-ws-` | `tiller-run-`, `tiller-scratch-`, `tiller-egress-`, `tiller-ws-` | `platform/sandbox/types.ts:405, 446`, `platform/sandbox/egress.ts:46`, the tests (`agents-ws-`) |
| The Podman labels | `agents.claude`, `agents.live-output`, `agents.build`, `agents.tools`, `agents.instance`, `agents.image` | `tiller.*`, with the same suffixes | `platform/sandbox/types.ts:67, 73, 79, 388, 414`, `platform/sandbox/podman.ts:103` |
| The slices | `agents.slice`, `agents-*.slice` | `tiller.slice`, `tiller-*.slice` | A comment in `platform/sandbox/pool.ts:34`, `docs/host.md:256` |
| The Postgres `application_name` | `agents-queue`, `agents-queue-lock`, `agents-access-removals`, `agents-ticket-changes` | `tiller-*`, with the same suffixes | `platform/triggers/queue.ts:72-73`, `platform/db/access.ts:312`, `platform/db/ticket-changes.ts:43`, and their tests |
| The Postgres `LISTEN` channels | `agents_access_removals`, `agents_ticket_changes` | `tiller_access_removals`, `tiller_ticket_changes` | `platform/db/access.ts:289`, `platform/db/ticket-changes.ts:18` |
| The session cookie | `__Host-agents_session` | `__Host-tiller_session` | `platform/http/guards.ts:123` |
| The relay Worker and its queue | `agents-relay` | `tiller-relay` | `relay/wrangler.jsonc:5`, `.env.example:52`, `docs/host.md:447` and the relay setup, `docs/release.md:43` |
| The relay route | `/agents/<agent id>` | `/tiller/<agent id>` | `relay/src/index.ts:29`, `relay/src/index.test.ts`, `docs/host.md:446` |
| The page layer names | `agents-page-layer`, `agents-app`, `agents-note`, `agents-note-pending` | `tiller-page-layer`, `tiller-app`, `tiller-note`, `tiller-note-pending` | `web/public/page-layer.js:10, 19, 66, 418`, `web/src/components/notes/page-messages.ts:28, 30`, `web/src/components/notes/text-anchor.ts:355, 357`, `web/src/components/notes/add-note-button.tsx:38`, the e2e tests |
| The Codex MCP server names | `agents_thread`, `agents_pr`, `agents_chat` | `tiller_thread`, `tiller_pr`, `tiller_chat` | `runner/drivers/codex/map.ts:49`. Issue 02 renames them with the client name (section 5.7) |
| The example package names | `agents-starter`, `agents-daily-digest` | `tiller-starter`, `tiller-daily-digest` | `examples/starter/package.json:2`, `examples/daily-digest/package.json:2` |
| The Vite plugin names | `agents-precompress`, `agents-preload-fonts` | `tiller-precompress`, `tiller-preload-fonts` | `web/precompress.ts:20`, `web/preload-fonts.ts:20` |

What the pick costs:

1. The sweeper removes a container by its own `instance` label (`docs/host.md:263`). A container with the old label stays after the deploy. The owner removes the old containers, volumes and images once (section 7, step 11).
2. The host has no `tiller-sandbox:2` image before the deploy. `tiller sandbox ensure` builds it.
3. The new cookie name signs out each paired device once. Each one signs in again.
4. The relay is a new Worker with a new queue, and the GitHub App gets the new route (section 7, step 12).
5. The temporary folder and file prefixes, the test cache folder, the Postgres test cluster prefixes and the test hub name hold no state that a run needs. `platform/testing/postgres.test.ts:33` finds the clusters by the prefix that `platform/testing/postgres.ts:253` sets, so both change in one commit, or the test "a killed test run leaves no cluster" (`platform/testing/postgres.test.ts:78`) finds no cluster. The old `~/.cache/agents-runner-tests` folder stays on a machine that ran the tests.
6. `application_name`, the `LISTEN` channels, the page layer names, the example package names and the Vite plugin names hold no state, so they cost nothing. A channel carries only notes that the service hears while it runs (`platform/db/access.ts:285-288`, `platform/db/ticket-changes.ts:1-6`).

No product checked renamed such names (section 3). The pick rests on the owner's word. Who: agent, issue 06. The owner: steps 11 and 12.

### 5.10 The host names

The owner picked to rename the names on the host too (2026-12-24). `docs/host.md` names them. The owner's deploy tooling, outside this repository, writes them.

| Name | Now | New | Where in `docs/host.md` |
|---|---|---|---|
| The system account and the Postgres role | `agents` | `tiller` | Lines 100, 108 |
| The database | `agents` | `tiller` | Line 109 |
| The home and data folders | `/srv/agents`, `/srv/agents/data` | `/srv/tiller`, `/srv/tiller/data` | Lines 42, 100 |
| The env file | `/srv/agents/agents.env` | `/srv/tiller/tiller.env` | Lines 120, 146 |
| The service unit | `/etc/systemd/system/agents.service` | `/etc/systemd/system/tiller.service` | Lines 135, 144 to 146 |
| The backups | `/var/backups/agents`, `agents-<date>.dump`, `agents_restore` | `/var/backups/tiller`, `tiller-<date>.dump`, `tiller_restore` | The backups section |

The account runs rootless Podman, with subuids and linger (lines 192 to 200). So a rename of the account touches the Podman store of that account too. Open: the owner picks at the deploy. A rename in place keeps one account, and its Podman store, its subuid range and its linger must follow the new name. A new account leaves the old account and its Podman store in place until the owner removes them, and the new account needs its own subuid range, linger and sandbox image. No source was read on either way.

Who: agent, issue 06, for the docs. The owner: the host, in the deploy of section 7, step 9.

### 5.11 The specs and the decisions

The older specs, the closed issue files and the decisions get the new names too (the owner, 2026-12-24). This replaces the rule of decision 0016 that the older specs keep "agents" as a record of their time. Decision 0016, lines 42 and 43, says so too. Each issue changes the doc lines that name its own identifiers, and issue 02 also changes the lines that name the product in prose. This spec and its issues keep the old values in their "Now" columns, because they plan the change.

The pattern in `sweep.pattern` of this folder finds each such line, with `git grep -n -P -f docs/specs/tiller-identifiers/sweep.pattern -- docs/specs docs/decisions ':(exclude)docs/specs/tiller-identifiers'`. On 2026-12-24 it printed 228 lines in 64 files on `main` at `42880947`, and 227 lines in 64 files after this spec's change of decision 0016 line 43 (measured). Seven lines stay: 0014:19, and 0016:7, 17, 19, 28, 37 and 45. Each one names the old name as the thing that was renamed, so a new name would make it false. Issues 02 and 06 list them.

"agents" also stays where it is the plural of agent, a folder of agent files, or a name of another tool: the "Agents" screen, `/api/agents`, the `agents/` folder of a project, `AGENTS.md`, `~/Library/LaunchAgents` and `.agents/skills` (section 6). It changes only where it names the product, the package, a binary, an environment variable, the repository or a machine id.

Who: agent, issues 02, 03 and 06.

## 6. Names that stay

| Name | Where | Reason |
|---|---|---|
| "Agents", the screen and the plural of agent | `web/src/components/nav.ts`, `platform/notify/budget-push.ts:141, 147` | Not the product name |
| The `agents/` folder of a project | `docs/agents.md`, the examples, the loader | The folder of the agents of a project. The owner's layout keeps `agents/` as the subfolder name |

## 7. The migration plan

In this order. Steps 1 and 2 are done.

| # | Step | Who does this |
|---|---|---|
| 1 | Rename the old project to a new name | Done by the owner, 2026-12-22 |
| 2 | Rename this repository to `jrnxf/tiller`. GitHub redirects `jrnxf/agents` | Done by the owner, 2026-12-22 |
| 3 | Never make a new repository named `jrnxf/agents`: it would break the redirect (section 2.1) | Owner |
| 4 | Pick the install path of section 4.2 | Done by the owner, 2026-12-23: the config folder |
| 5 | Merge issue 01 (off npm), issue 02 (the package, the CLI, the client name, the lint rules, `.tiller/`, `TILLER_*`), issue 03 (the Mac identifiers), issue 05 (the config folder) and issue 06 (the hidden names and the host names). No tag between them | Agent: the PRs. Owner: the merges |
| 6 | Move `.agents/` to `.tiller/` in each repository with a profile, this repository and the private project among them, each in its own PR (section 5.8). The release of step 7 reads no `.agents/`, and the release before it reads no `.tiller/`. So the order of these PRs and the deploy of step 9 decides whether a repository runs for a while with no profile. Each such PR merges in the same hour as the deploy, so the gap stays short | Agent: the PRs. Owner: the merges |
| 7 | Tag `v0.1.0-pre.36` on `main`. Done, with issues 01, 02 and 03 in it. Issue 06 lands after `v0.1.0-pre.37`, so its names go out with a later tag. The workflow makes the GitHub release with `jrnxf-tiller-0.1.0-pre.36.tgz` and publishes nothing to npm | Owner (a tag waits for the owner's word) |
| 8 | Open the PR of the owner's private project, and run its checks: drop the pin, install tiller on the host from the release file of step 7, and point the folder setting at the project's `agents/` (section 4.3). `agents` becomes `tiller` in its scripts and deploy | Agent |
| 9 | Check that no run is live. Then, in one deploy: merge the PR of step 8, rename the `AGENTS_*` keys to `TILLER_*` in the deploy vault, change the `ExecStart` of the host's service unit to `tiller`, and rename the host names of section 5.10. The release reads no old name, so these changes go out together | Owner |
| 10 | Rename the `AGENTS_*` keys to `TILLER_*` in the owner's shells | Owner |
| 11 | Remove the containers, volumes and images with the old names on the host, once (section 5.9). The sweeper does not see them | Owner |
| 12 | Make the Worker `tiller-relay` and its queue, set the new queue in the deploy vault, and point the GitHub App at the new route (section 5.9). Then remove the old Worker and queue | Owner |
| 13 | Move the install on the owner's Mac by hand (issue 04) | Agent, with the owner's go on the day. Owner: the alert grant |
| 14 | Deprecate `@jrnxf/agents` on npm (section 4.4). Remove the trusted publisher on npmjs.com | Owner |
| 15 | Delete the GitHub environment `npm` of this repository | Owner, or an agent with the owner's word |
| 16 | File the notes about the old project under its new repository path, and the notes of this repository under `jrnxf/tiller`. The notes tool files them by repository path, so notes about the old project now load in sessions of this repository | Agent. The owner gave the word on 2026-12-23 |
| 17 | Update the owner's installed copy of the `agents-runs` skill to `tiller-runs` | Agent, through the owner's dotfiles |
| 18 | Archive the old project on GitHub, so its tags stay read-only | An agent, with the owner's word at this step |

### 7.1 The running install on the owner's Mac

The owner picked the move by hand (section 5.5). Issue 04 holds these steps, and the order matters:

1. Quit `Agents.app`, and quit `tiller.app` if it runs. Boot out `com.github.jrnxf.agents.runner` and `co.jrnxf.tiller.runner` if they are loaded. Check that no `agents-runner` process and no `tiller-runner` process runs (`pgrep -x`). The old plist names a program inside the folder that moves.
2. With the runner stopped, count the stored links with the old scheme in `~/Library/Application Support/agents/runner/store.db` (`agents://threads/` in the entry bodies). If the count is not 0, stop and ask the owner. Write down the row count of `threads`.
3. Check whether `~/Library/Application Support/tiller` or `~/Library/Logs/tiller` exists. If neither exists, go to step 6. If one exists, the renamed app started before the move.
4. Check that the `tiller` folder holds only what a first start makes: `select count(*) from threads` in its `runner/store.db`, opened read-only, prints 0, or the store does not exist. If the count is not 0, stop and ask the owner.
5. Keep a copy: rename each `tiller` folder that exists to `tiller.first-start-<YYYYMMDD>` in the same parent folder, with `test ! -e "<target>" && mv`. If the target already exists, stop and ask the owner: never overwrite it, and never move a second folder into it. Check that `~/Library/Application Support/tiller` and `~/Library/Logs/tiller` no longer exist.
6. Write down the file count and the size of each `agents` folder. Right before each move, check that the `tiller` target does not exist: `mv` puts the source inside a target folder that exists. Move `"$HOME/Library/Application Support/agents"` to `"$HOME/Library/Application Support/tiller"`, and `"$HOME/Library/Logs/agents"` to `"$HOME/Library/Logs/tiller"`. Quote each path: `Application Support` holds a space, and `~` does not expand inside quotes. A rename on one volume keeps each file as it is, `Local Storage`, `store.db`, and `store.db-wal` and `store.db-shm` if present, among them. The file count and size of each `tiller` folder match the notes. If not, stop and ask the owner.
7. Install the `tiller.app` of issue 03 and open it. Its `install()` copies `tiller-runner` into the moved folder, writes the new plist, and boots out the old label and removes its plist through `OLD_LABELS`.
8. Remove `runner/bin/agents-runner` from the moved folder, `Agents.app`, and `~/Library/Preferences/com.github.jrnxf.agents.plist`. Move the `tiller.first-start-*` folders to the Trash only after the check of step 9 passes.
9. Check: the window shows the same threads and the theme of before, the `threads` count in the new store equals the count of step 2, and `launchctl print "gui/$(id -u)/co.jrnxf.tiller.runner"` shows the job running. The settings of section 5.6 start fresh.

The old links with the old scheme: section 5.4. The `localStorage` keys: section 5.6.

### 7.2 The tag collision

After the renames, `jrnxf/tiller` is this repository. An old pin such as `github:jrnxf/tiller#v0.1.0-pre.33`, written for the old project, now gets the code of this repository. The 28 shared tags (`pre.7` to `pre.35`, no `pre.21`) give different code. The 7 tags of the old project only (`pre.1` to `pre.6`, `pre.21`) give a 404. A lock file that holds a commit of the old project probably fails, because this repository has no such commit. A fresh resolve takes the wrong code with no error.

The search of section 2.1 found no such pin, and the old project has no release file to pin.

| Option | Who does this |
|---|---|
| **Keep the tags. The rename ships as `v0.1.0-pre.36` (picked)** | Owner: the tag. Agent: the version in `package.json` and the examples |
| Delete the 28 tags of this repository | Owner. It removes the GitHub release files of 28 versions, which the release file and the config folder of section 4.2 read |
| Delete the tags of the old project | Owner. It fixes nothing: a pin on `jrnxf/tiller` reads this repository |

Pick: keep the tags, and ship the rename as `v0.1.0-pre.36` (the owner, 2026-12-24). A tag of this repository is a release with a file that a project can pin, so no tag is deleted. No old tag has the name `v0.1.0-pre.36`, because the old project ends at `pre.35` (section 2.1). From `v0.1.0-pre.36` on, a version of tiller names one code. Vercel kept its version line, and Biome started a new one (section 3). A pin of the old project, if one shows later, must name the new name of the old project.

## 8. Who does what

The owner only:

1. In one deploy (step 9): rename the `AGENTS_*` keys to `TILLER_*` in the deploy vault, change the host's service unit to `tiller`, and rename the host names of section 5.10. Then rename the keys in the shells (step 10).
2. Merge the PRs of issues 01, 02, 03, 05 and 06, the `.tiller/` PRs, and the PR of the private project.
3. Tag `v0.1.0-pre.36`.
4. Remove the old containers, volumes and images on the host (step 11), and move the relay (step 12).
5. Give the go for issue 04 on the day, and grant alerts to the new app when macOS asks.
6. `npm deprecate @jrnxf/agents`, and remove the trusted publisher on npmjs.com.
7. Delete the environment `npm`, or give an agent the word to do it.

An agent:

1. The PRs of issues 01, 02, 03, 05 and 06, and the `.tiller/` PRs.
2. The PR of the private project, with its checks.
3. Issue 04 on the Mac, after the owner's go.
4. The refile of the notes (step 16, the owner gave the word on 2026-12-23), and the update of the installed skill (step 17).
5. The archive of the old project (step 18).

## 9. The owner's answers

1. **The install path.** Answered on 2026-12-23: the config folder (`~/.config/tiller`, or `$XDG_CONFIG_HOME/tiller`, on macOS and Linux), with the app installed from the release file (section 4.2). The project folder is `.tiller/` (section 5.8).
2. **The bundle id.** Answered on 2026-12-23: `com.github.jrnxf.tiller`. Changed on 2026-12-24: `co.jrnxf.tiller`, and the label `co.jrnxf.tiller.runner` (section 5.3).
3. **The environment variables.** Answered on 2026-12-23: rename `AGENTS_*` to `TILLER_*`. Changed on 2026-12-24: at once, with no read of the old names (section 5.8).
4. **The `registry.json` items.** Answered on 2026-12-23: with no npm, the shadcn CLI cannot install `@jrnxf/agents` for an app that adds a chat item. Issue 01 checks whether the CLI takes a tarball URL in `dependencies`. If not, the items drop the entry and the docs say to install the package first.
5. **The old project.** Answered on 2026-12-23: archive it on GitHub, so its tags stay read-only. The archive waits for step 18 of section 7.
6. **The notes of the old project.** Answered on 2026-12-23: an agent moves them in the notes store (step 16 of section 7).
7. **The CLI.** Answered on 2026-12-24: the bin `tiller` only, with no `agents` alias (section 5.2).
8. **The project folder.** Answered on 2026-12-24: `.tiller/` only, with no read of `.agents/` (section 5.8).
9. **The hidden names.** Answered on 2026-12-24: rename all of them, with no read of the old names: the Podman names, the `localStorage` keys, the Postgres `application_name`, the cookie, the relay and the page layer names (sections 5.6 and 5.9).
10. **The host names.** Answered on 2026-12-24: rename all of them (section 5.10).
11. **The specs.** Answered on 2026-12-24: the older specs, the closed issue files and the decisions get the new names (section 5.11).
12. **The version.** Answered on 2026-12-24: `v0.1.0-pre.36`, not `v0.2.0-pre.1` (section 7.2). The tag waits for the owner's word.
13. **The other names.** Confirmed on 2026-12-24 with no change: the runner binary `tiller-runner`, the data folders `tiller`, the package `@jrnxf/tiller`, the lint plugin `tiller` and the link scheme `tiller://` only.
14. **How the data on the Mac moves.** Answered on 2026-12-24: a move by hand, once, by an agent with the owner's go on the day (section 5.5, issue 04).
15. **The older specs.** Answered on 2026-12-24: all of them change, and 7 record lines of decisions 0014 and 0016 stay (section 5.11).

## 10. The issues

| # | Issue | Depends on |
|---|---|---|
| 01 | [Leave npm](issues/01-leave-npm.md) | The owner's pick of section 4.2, and issue 05 (the config folder) |
| 02 | [The package, the CLI, the client name and the lint rules](issues/02-package-and-cli.md) | None. Landed before the tag `v0.1.0-pre.36` |
| 03 | [The Mac identifiers](issues/03-mac-identifiers.md) | None. Landed before the tag `v0.1.0-pre.36` |
| 04 | [Move the install on the owner's Mac](issues/04-move-the-mac-install.md) | 03, and the owner's go on the day |
| 05 | [Load agents from a config folder](issues/05-config-folder.md) | 02. Not in `v0.1.0-pre.37` |
| 06 | [The hidden names and the host names](issues/06-hidden-and-host-names.md) | None. Lands after `v0.1.0-pre.37` |
