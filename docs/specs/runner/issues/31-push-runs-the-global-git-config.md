# A push or a fetch of the runner runs commands from the global git config

Status: built in PR 1203. A follow-up of the git config guard of the change counts, which keeps each read of the changes away from the filter drivers of every config scope.

The runner pushes a thread's branch and fetches its base through `network()` in `runner/github/git.ts`. The header of that file says: "The owner's global config still supplies credentials and transport settings." Two keys there run a command at each push and each fetch:

- `credential.helper`: git runs the helper to get a password for an https remote. A value that starts with `!` runs through the shell.
- `core.sshCommand`: git runs this command in place of `ssh` for an ssh remote.

An agent can write `~/.gitconfig` and `~/.config/git/config` (issue 26). Claude Code protects `.gitconfig` and `.config/git` only partly, and only for the folder that the session started in. The Codex and ACP drivers have no deny rule at all (issue 24). So a prompt-injected agent can put a command in the global config. The runner then runs it at the next push or fetch, outside the sandbox and as the runner user.

The guard does not close this gap. `checkFolderConfig` refuses a local or worktree `remote.origin.pushurl` and `url.*.(push)insteadof` only. `PATH=trustedPath()` checks the folder of a bare program name, not a command that the config spells out.

Severity: high. A push runs each time the owner opens or updates a PR from a thread.

## What

1. **Isolate the config of each push and each fetch.** `network()` gives git:
   - `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1`. Git then reads neither `~/.gitconfig` nor `~/.config/git/config` nor the system file. The bare repository of `pushBranch` is a fresh folder from `mkdtemp`, so its local config is the runner's own.
   - The remote as `https://github.com/<owner>/<repo>.git`, built from `repositoryOfRemote` (`runner/github/client.ts:77`). A `git@github.com:` or `ssh://git@github.com/` remote goes over https too.
   - One credential helper: `credential.helper=` (an empty value resets the list, see gitcredentials(7)), then `credential.helper=!'<gh>' auth git-credential`, where `<gh>` is `ownerTool("gh")`. This is the helper that `gh auth setup-git` writes.
   - The values go in `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, after any such entries of the runner's own environment.
2. **Sign-in changes. This was the owner's choice, and the owner said yes on 2026-12-30.** A push signs in with the gh login of the runner user, not with ssh keys, the macOS keychain helper (`osxkeychain`, set in the system file of Apple's git) or the Git Credential Manager. An owner who pushes over ssh today must run `gh auth login` once. The runner says so in the error of a failed push. Keys such as `http.proxy` and `http.sslCAInfo` of the global config stop too. Git still reads `HTTPS_PROXY` from the environment.
3. **Change the test transport** (`runner/tools/pr.test.ts:104-133`). The harness now writes a global gitconfig with `core.sshCommand`, `ssh.variant = simple` and `url "git@github.com:" insteadOf = https://github.com/`, and sets `GIT_CONFIG_GLOBAL` to it. Step 1 ignores that file. Move the transport keys into `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>` of the test process. The runner keeps such entries of its own environment, as step 1 says. An agent cannot set the environment of the runner process. The ssh script and `onFirstSsh` (`pr.test.ts:485-495`) stay as they are. The user and `commit.gpgsign` keys stay in the file, for the test's own commits.
4. Update the header of `runner/github/git.ts` and the spec of the runner.

### Changed from the plan

- **The worktree base is fetched the same way.** `runner/worktrees/place.ts` ran `git fetch origin` in the main checkout, without `network()`. So it also ran the programs of the checkout's own config, such as `remote.origin.uploadpack`. The fetch is now in `runner/github/fetch.ts`: a fresh bare repository, with the objects written into the store of the checkout.
- **Remotes on other hosts** occur only in that fetch. They get no credential helper, and ssh runs as `ssh -F /dev/null`, because `~/.ssh/config` can name a command too. When the fetch fails, the base is the local default branch, as before. That holds only with no named branch: a named branch that is not local is refused, as below.
- **More sources are off:** askpass programs (`GIT_ASKPASS` is empty), `~/.netrc` (git gets another home folder, and `gh` gets the real one back), and remote helpers of a `<name>::` URL (`GIT_ALLOW_PROTOCOL`).
- **A push of a workflow file** needs the `workflow` scope of the `gh` login, which an ssh key does not need. The error names `gh auth refresh -h github.com -s workflow`.
- **The test transport** is as planned. The new test uses `GIT_SSH` for its fake ssh, because `core.sshCommand` in the environment would hide the one of the global config.

- **The bare repository is in the data folder**, not in a folder of `mkdtemp` in the temp folder (`runner/github/scratch.ts`). A loop that wrote the config of the repository in the temp folder won 19 of 20 pushes. The folder has mode `0700`. The runner removes it after use, and at its start when a crash left one.
- **A fetch says why it failed.** Before, a failed fetch looked like an origin with no such branch, so a thread on a teammate's branch started from an old commit under that name. Now the runner refuses a named branch that is not local with `worktree_failed` and the reason. A thread on the default base still starts, and the runner log gets the reason. No note of the app fits it.
- **With no trusted `gh`, a fetch from GitHub runs with no login.** A public repository then works. A push still needs `gh`.
- **The fetch uses the first URL of `origin`**, as `git fetch origin` does.

### Left open

- **A driver that can write the data folder can still win the race.** The deny rule of the Claude driver covers the folder in each mode, except for a Bash command that runs outside the Bash sandbox in a form that Claude Code cannot read. Codex cannot write it in its workspace mode, and can with full access. An ACP agent has only its own sandbox (issue 24).
- **A config hook at the last write of a fetch.** The fetch writes `refs/remotes/origin/<branch>` in the checkout. Git 2.54 runs a `reference-transaction` hook of the checkout's config at that write. The runner turns off each hook that it lists, but an agent can add one between the list and the write: a loop won 8 of 40 fetches. This is not a small fix:
  - No git key turns off all config hooks. `hook.enabled=false` and `hook.reference-transaction.enabled=false` do not stop one (measured on git 2.54.0).
  - With no ref written, the changes view counts the commits of teammates as the thread's own, because it reads the merge base with that ref. The upstream of a teammate's branch needs the ref too.
  - A ref file that the runner writes itself breaks a repository that uses reftable.

### Rejected: a check of the config values

The runner could read `credential.helper` and `core.sshCommand` and refuse a value that is not a trusted program. This cannot be made safe:

- Git runs a helper value through the shell. A value that starts with `!` is shell code. A value with an absolute path can still carry arguments, such as `/bin/sh -c '...'`.
- `core.sshCommand` runs through the shell too, with the same problem.
- Other keys, such as `core.askPass`, run a command at a push too, and a new git version can add more.
- The test harness itself uses a temporary `core.sshCommand`, which such a check would refuse.

Only isolation removes the whole class.

## Who does this

Sources read on 2026-12-23.

| Product | How a push signs in | Reads the user's global git config |
| --- | --- | --- |
| VS Code (git extension) | The user's git, with its credential helpers first. The extension sets `GIT_ASKPASS` and `SSH_ASKPASS` (`SSH_ASKPASS_REQUIRE=force`) as the fallback, when `git.useIntegratedAskPass` is on. The askpass asks the registered credential providers, such as the GitHub sign-in. [microsoft/vscode@002aecd5 `extensions/git/src/askpass.ts` lines 35-48, 88-101, 161-163](https://github.com/microsoft/vscode/blob/002aecd5bc3f324bce031159354771df65489185/extensions/git/src/askpass.ts#L35-L48) | Yes. `extensions/git/src/git.ts` sets no `credential.helper`, `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_NOSYSTEM` |
| GitHub Desktop | Its own helper. It sets `GIT_CONFIG_PARAMETERS` to `'credential.helper=' 'credential.helper=desktop'`, which resets the user's helpers, and sets `GIT_ASKPASS` to empty. It uses the environment, not `-c`, so that commands that git starts, such as Git LFS, keep the helper. Ssh goes through its own ssh environment. [desktop/desktop@0ba53b19 `app/src/lib/trampoline/trampoline-environment.ts` lines 138, 168-191](https://github.com/desktop/desktop/blob/0ba53b19e134f3e7f459c33b7f43199489a94da5/app/src/lib/trampoline/trampoline-environment.ts#L168-L191) | Yes, except the helper list. This file sets no `GIT_CONFIG_GLOBAL` or `GIT_CONFIG_NOSYSTEM`, so other keys, such as `core.sshCommand`, still apply as far as this file shows |
| Codex cloud | The docs say: "In the cloud terminal, `git` and the GitHub CLI (`gh`) can access only the selected GitHub repositories." They do not say which credential the container holds, or whether the container or the service opens the PR. Codex checks out the repository before the setup script and the agent phase. Secrets "are removed before the agent phase starts", and "Agent internet access is off by default". [Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environment), [Codex cloud](https://learn.chatgpt.com/docs/cloud) | Not stated. The container is Codex's own, so no user global config is present unless the setup script writes one |

GitHub Desktop is the closest match: it resets the user's helpers and uses one helper of its own. Step 1 goes one step further and drops the global and system config for the network call, because an agent can write the global config here. In VS Code and GitHub Desktop, only the user writes it.

## Acceptance check

- A `credential.helper` and a `core.sshCommand` in the global config, each of which writes a marker file, run at no push and no fetch of the runner.
- A push to a github.com remote, given as https, as `git@github.com:` or as `ssh://`, signs in through the trusted gh, on macOS and on a Linux host.
- A push with no gh login fails with an error that names `gh auth login`.
- The tests of `runner/tools/pr.test.ts` pass with the new transport.

## Tests

1. "a push and a fetch run no command of the global git config": a global gitconfig with a marker helper and a marker `core.sshCommand`, then a push and a fetch. No marker may appear.
2. "the fetch of a worktree base runs a program of the git config": an `uploadpack` of the checkout's config with a marker, then the plan of a worktree. No marker may appear, and the base is the fetched commit.
3. "a thread on a teammate's branch starts from an old commit when the fetch fails": a branch that only origin holds, and an origin that does not answer. The plan is refused. With an origin that answers, the plan takes its commit, and a name that origin lacks gets a new branch.

## Dependencies

The git config guard of the change counts. Issue 26 (the agent can write the global git config). Issue 24 (the Codex and ACP drivers).
