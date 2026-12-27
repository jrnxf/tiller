# 0006: What goes in the base image, and what goes in a run profile

The sandbox image left with the agents in code (decision [0022](0022-settings-open-in-a-dialog-and-the-agents-in-code-go.md)).

Status: proposed on 2026-12-17. The owner set the direction. The wording below waits for the owner's approval. Spec: the run profile spec, section 3.1 (`.tiller/Containerfile`).

## Question

The base image (`sandbox/Containerfile`) is the same for every run. A repository can add layers on top of it in its own `.tiller/Containerfile`, after the owner approves them. Which tools belong in the base, and which belong in a repository's profile?

## Decision

The base holds:

1. What the platform runs, or what its prompts name.
2. Tools that work the same on any repository, whatever its language, where one version serves all.
3. One default runtime set (Bun, Node and python3), with what their installers need to work.

Anything that a repository needs at its own version goes in its `.tiller/Containerfile`.

### The test for a new tool

Ask the questions in this order. The first answer decides.

1. Does the platform call it? Then it goes in the base.
2. Do two repositories need different versions of it? Then it goes in a profile.
3. Does it read or build the sources of one language? Then it goes in a profile.
4. Did a run call it and not find it? Then it goes in the base. If no run did, wait.

Question 4 is the practice that the Containerfile already follows: it added python3, procps and curl because runs called them and did not find them.

## The audit of the base on 2026-12-17

| Item | Why it is in the base |
|---|---|
| `claude`, `live-output` | The platform runs them (question 1). |
| socat | The relay to the egress and model proxies (question 1). |
| chromium-headless-shell, fonts-dejavu-core, agent-browser | The browser tool of the platform (question 1). |
| git, ripgrep | The platform and `claude` call them (question 1). |
| Bun, Node, npm | The default runtime set (clause 3). The platform runs on them. |
| python3 | The default runtime set (clause 3). Runs called it 22 times before it joined the image. |
| build-essential | Clause 3: native npm addons (node-gyp) need a compiler. |
| curl, procps, ca-certificates | Question 4: runs called curl, pgrep and ps and did not find them. |

No item fails the test.

**One gap:** no working Python installer. Debian 13 marks its Python as externally managed, so `pip install` outside a virtual environment fails. Builder runs 36 and 37 tried to install codespell and could not. Clause 3 asks for an installer. The owner picked `uv` on 2026-12-17:

- `uv` is a single binary. `uvx codespell` runs a tool with no virtual environment. It downloads from GitHub releases with a pinned checksum, as Bun and Node do.
- The option that lost: `python3-pip` with `python3-venv` from Debian. A run must make a virtual environment before it installs, and a model can skip that step.

No measured data compared the two.

PyPI (`pypi.org` and `files.pythonhosted.org`) is already open at the `limited` network level, so both work at run time.

**Weak spot:** the Bun pin follows the `packageManager` of this repository. When another repository pins a different Bun, question 2 says that its Bun goes in its own profile, and the base Bun stays the platform's.

## What goes in a profile, from the data

| Tool | Runs that missed it | Where it goes |
|---|---|---|
| Postgres (`initdb`) | 4 | The profile of this repository (the run profile spec, section 3.1). |
| pnpm | 1 | The profile of a repository that pins pnpm. |
| Rust, Go, Ruby | 0 | The profile of a repository in that language. Debian 13 ships Rust 1.85 and Go 1.24, too old for 4 of the owner's 6 Rust and Go repositories. |
| jq, shellcheck, sqlite3 | 0 | Nowhere yet. They pass questions 2 and 3, so they go in the base after a run misses one. |

## Options that lost

- **Nothing language specific in the base.** pip and npm are not toolchains for one repository. They install tools that any repository may use, such as codespell, so the rule would cut tools that serve all repositories.
- **A large image with every toolchain**, as the hosted coding products do. They serve repositories that they do not know. Here, the Debian versions fail most of the owner's repositories, and the image would grow by about 587 MB (49%).
- **"Tools any repository may use"** as the test. Every tool passes it, so it decides nothing.

## Consequences

- A change to `sandbox/Containerfile` cites this test in its pull request.
- A new language repository adds a profile before its first run that needs the toolchain.
