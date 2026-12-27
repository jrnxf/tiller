# Run it on your own server

This page lists what a Linux server must provide to run agents all the time. The page calls that server the host. It also covers the install, the start, the update, the backups, the logs and the setup for [GitHub events](#github-events).

The host holds two folders. `/srv/tiller/tiller` holds the app, installed from the file of a GitHub release. `/srv/tiller/app` holds your project: your agent files in `agents/`, and `skills/` next to it if you use skills. Start it from [examples/starter](../examples/starter). `TILLER_AGENTS` in the env file names the agents folder, and [Agents](agents.md#the-agents-folder) has the rules of that folder. Your project does not name a version of the app. This page names no machine.

Contents:

- [What the host must provide](#what-the-host-must-provide)
- [Access to the console](#access-to-the-console)
- [Claude credentials](#claude-credentials)
- [Install](#install)
- [The sandbox](#the-sandbox)
- [Attachments](#attachments)
- [How the service stops](#how-the-service-stops)
- [Update](#update)
- [Reset the database](#reset-the-database)
- [Backups](#backups)
- [Logs](#logs)
- [GitHub events](#github-events)
- [Not in this repository](#not-in-this-repository)

## What the host must provide

| Item | Requirement |
|---|---|
| Operating system | Linux on x86_64. Debian 13 is the tested family |
| Supervisor | systemd. It starts the service after a boot and restarts it after a crash |
| Bun | 1.4.5 or later. The tests run on 1.4.5 |
| Postgres | PostgreSQL 17, with a database and a role for the service. V1 needs no extension |
| Git | `git` on the `PATH` of the service. The service keeps one mirror for each agent with a workspace in the data folder. The tests run on 2.54 |
| Memory | 16 GiB. Plan for 1 GiB for each live agent process, plus the service and Postgres |
| Processors | 1 for each live agent process. The default limit is 4 live runs |
| Disk | Room for the app with its `node_modules`, your project, the data folder, the database and the sandbox image with its build cache (about 1.7 GB, with the browser not measured). Run history grows with each run |
| Time | A clock kept in sync, for example with `systemd-timesyncd`. Schedules and signed webhooks depend on it |
| Network in | The private network only. The browser and the phone reach the service there. No public path. A relay takes the GitHub events, and the service pulls them. The console has a sign-in, and it is a second wall inside the network gate, see [Access to the console](#access-to-the-console) |
| HTTPS | A certificate that the phone trusts, on the origin of `PUBLIC_ORIGIN`. A reverse proxy on the host can end TLS. Only a loopback origin may use plain `http://`. Serve it over HTTP/2 if you can: over HTTP/1.1 a browser opens at most 6 connections to one origin, so the thread list of a browser tab follows at most 2 waiting threads of the hub live, and 5 over HTTP/2. The limit of 6 covers every tab of the browser, and each tab counts only its own streams, so two tabs over HTTP/1.1 can fill it |
| Network out | HTTPS to the Anthropic API. HTTPS to the push services of the browser vendors. SMTP to the mail server, if mail is on. For a run with a workspace, HTTPS to the hosts of its network level: the platform list and the egress list of the agent at `limited`, and any public host at `full`. HTTPS to `github.com`, if an agent has a workspace. For GitHub events: HTTPS to the Cloudflare API, to the GitHub API and to the address that GitHub gives for a job log. For the build of the sandbox image, see [The sandbox](#the-sandbox) |
| Sandbox | Rootless Podman for the account, with cgroup v2. See [The sandbox](#the-sandbox) |
| Backup | A copy of the database, the env file and the data folder on another machine. See [Backups](#backups) |
| User account | One account with no login shell and no sudo. It owns the app, the project, the data folder and the process |
| Data folder | A folder that the account owns, for example `/srv/tiller/data`. It is the value of `DATA_DIR` |
| Secrets | In the environment of the service, from a file that only the account can read |

The service reads no file as a secret store. All secrets come from the environment. The `.env.example` of your project lists each variable. The starter has one. [The keys](#the-keys) lists the variables for GitHub events.

Deploy tooling can write the env file from an encrypted vault. On such a host, never edit the file by hand, because the next deploy removes the edit. To set a value, ask the owner to add the key to the deploy vault and to deploy again. Never put a secret value in a chat, a commit, a pull request or a log.

The release that renamed the app reads only the `TILLER_*` names, the `tiller` command and the `.tiller/` folder of a repository. It reads no old name. So in the deploy of that release, rename each old variable key in the deploy vault to its `TILLER_*` name, set the `ExecStart` of the service unit to `tiller`, and move the `.tiller/` folder of each repository with a profile in the same hour ([the tiller identifiers spec](specs/tiller-identifiers/spec.md), section 7, steps 6 and 9).

## Access to the console

The console has a sign-in. Each browser, phone and Mac app pairs with the service once, then sends its own credential with each request. The service checks the credential of each request, from loopback too, so a process on the host needs a credential as well.

The first pairing comes from the command line of the host. Run `tiller pair` as the account, with the env file of the service, as in step 7 of the install. Open the link that it prints on the device:

```
cd /srv/tiller/tiller
sudo -u tiller /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller pair
```

After that, a signed-in device pairs the next one: in Settings, under Devices, choose "Pair a device". The host command still works for each device. If you removed or lost each device, run `tiller pair` on the host again.

The link uses `PUBLIC_ORIGIN`. It must start with `https://`, or be `http://` on a loopback host (`127.0.0.1`, `[::1]` or `localhost`). The service refuses to start with an `http://` origin on any other host. The session cookie is `Secure` and has the `__Host-` prefix, so no browser keeps it from a plain `http://` page on another host. On a loopback host, Chromium and the desktop app keep it, and Safari does not. A code works one time. It ends after 10 minutes. If it ends first, run `tiller pair` again.

The command line of the host (`tiller runs`, `tiller reminders` and `tiller tickets`) does not pair. It sends the runs token. See [The runs token and trusted peers](#the-runs-token-and-trusted-peers).

The sign-in is a second wall inside the network gate, not a reason to open the service to the internet. So keep the network gate too:

- Keep `LISTEN_HOST` at its default, `127.0.0.1`. Then only a process on the host reaches the service.
- Put an authenticating reverse proxy in front of it, or a network ACL that lets in only the devices of the owner. The proxy also ends TLS for `PUBLIC_ORIGIN`.
- Never expose the port of the service, or the proxy without its check, to the internet.
- When a machine that you do not trust with the console must reach the port, set `TRUSTED_PEERS`. Then only those peers get the console. See [The runs token and trusted peers](#the-runs-token-and-trusted-peers).

## Claude credentials

Each agent uses one pool. Each run uses exactly one credential, the one of its pool.

- Plan pool: set `CLAUDE_CODE_OAUTH_TOKEN`. Make it with `claude setup-token` under the plan login of the owner. The example agents use this pool.
- API pool: set `ANTHROPIC_API_KEY`.

A run fails at its start if its pool has no credential.

An agent with no workspace gets the credential in the env of its child process. An agent with a workspace runs `claude` in its [sandbox](#the-sandbox), and the credential stays on the host. The model proxy in the service holds it ([M4 spec](specs/m4-coding-agent.md), section 6.11):

- The service gives each run one Unix socket, `model.sock`, in the socket folder of the run under `DATA_DIR/egress`. The sandbox mounts that folder.
- A relay in the container listens on port 3129 of its loopback. `ANTHROPIC_BASE_URL` names the relay, and `ANTHROPIC_API_KEY` holds the placeholder `proxy-managed`.
- The proxy removes each credential header of the sandbox and adds the credential of the pool. It allows only `POST /v1/messages` and `POST /v1/messages/count_tokens`, for the priced models of the run.
- At the spend cap of the run, `limits.maxUsd` of the agent (default 5 USD), the proxy refuses each new request with status 402. The run then fails with the cap. The proxy also refuses a fifth request at one time.
- The proxy writes one record for each request in the `model_requests` table. These records give the cost of the run.

The router of an agent with `modelPick` runs on the host, not in a sandbox ([model pick spec](specs/model-pick.md), section 5). It makes one `claude` call with the credential of the agent's pool, with no tools and no settings, in the folder `DATA_DIR/.model-pick`. It needs no new variable. Each pick writes one row in the `model_picks` table, and its cost counts in the budget of the agent. `tiller model-picks [--days 30]` prints the picks per model.
- The socket opens with the container of the run and closes with it.

An agent with a workspace also needs the [GitHub App keys](#the-keys), `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. The service clones the repository and opens the pull request with them. No key or token of the App enters the sandbox.

## Install

1. Create the account and the data folder.

   ```
   sudo useradd --system --create-home --home-dir /srv/tiller --shell /usr/sbin/nologin tiller
   sudo install -d -o tiller -g tiller -m 0750 /srv/tiller/data
   ```

2. Install PostgreSQL 17 and Bun 1.4.5 or later.
3. Create the database and the role. Give the role a password.

   ```
   sudo -u postgres createuser tiller --pwprompt
   sudo -u postgres createdb tiller --owner tiller
   ```

4. Put your project into `/srv/tiller/app`, for example with a clone of its repository. The account must own it.
5. Install the app in its own folder, with the version of the newest [GitHub release](https://github.com/jrnxf/tiller/releases) in both places of the URL. The app is not on npm. The package holds the built console, so there is no build step. If your agents need packages of their own, also run `bun install --frozen-lockfile` in `/srv/tiller/app`.

   ```
   sudo install -d -o tiller -g tiller -m 0750 /srv/tiller/tiller
   cd /srv/tiller/tiller
   sudo -u tiller -H /usr/local/bin/bun add https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz
   ```

6. Copy the `.env.example` of your project to `/srv/tiller/tiller.env`. Fill each value. Add `TILLER_AGENTS=/srv/tiller/app/agents`: with none, the service reads `~/.config/tiller/agents` of the account, and it does not start when that folder does not exist. An empty value counts as not set. Set the mode to 0600 and the owner to the account. Skip this step if deploy tooling writes the file. Such tooling can put the file at another path: then use that path in each `--env-file` and `EnvironmentFile` of this guide.

   For phone notifications, make one VAPID key pair with the `web-push` package, which the app installs. Put the two keys in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and a `mailto:` address in `VAPID_SUBJECT`. Make the pair once. A new pair ends every browser subscription.

   ```
   cd /srv/tiller/tiller
   sudo -u tiller -H /usr/local/bin/bun x web-push generate-vapid-keys
   ```
7. Apply the migrations as the account. The service also applies them at each start. Bun reads the environment file with `--env-file`. Do not `source` the file in a shell: the shell runs any command in it, and the secrets stay in the shell after the step.

   ```
   cd /srv/tiller/tiller
   sudo -u tiller /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller migrate
   ```

8. Create `/etc/systemd/system/tiller.service`.

   ```
   [Unit]
   Description=tiller platform
   After=network-online.target postgresql.service user@<uid>.service
   Wants=network-online.target user@<uid>.service

   [Service]
   User=tiller
   WorkingDirectory=/srv/tiller/tiller
   EnvironmentFile=/srv/tiller/tiller.env
   ExecStart=/usr/local/bin/bun ./node_modules/.bin/tiller start
   Restart=on-failure
   KillMode=mixed
   TimeoutStopSec=90
   OOMScoreAdjust=0

   [Install]
   WantedBy=multi-user.target
   ```

   Set `ExecStart` to the real path of `bun` on the host. It runs the `tiller` command of the installed app. The command starts Bun again in the same process with `--no-install`, so the service never installs a package by itself, and the unit needs no flag for it. Do not use `bun x tiller start`: if the install is missing, it fetches the npm package `tiller`, a MongoDB library that is not this app, and runs it with the secrets of the service. Put the id of the account (`id -u tiller`) in place of `<uid>`.

   Keep `OOMScoreAdjust=0`. Each `podman exec` gets the OOM score of the service, so each `claude` gets it too. The service sets each command in a sandbox to 1000, the maximum. `claude` must score under 1000, or the kernel can kill `claude` in place of the command when a sandbox runs out of memory. 0 is the default of a system unit, and the line keeps it there.

   Keep `KillMode=mixed`. A stop then sends SIGTERM to the service only, and the service suspends its live runs, so they resume at the next start. With the default (`control-group`), systemd also sends SIGTERM to the `podman exec` client of each run. Podman exits with code 1 on it and ends the command in the sandbox, so the run fails with "Claude Code process exited with code 1" before the service can suspend it. The order after `user@<uid>.service` starts the service after the user manager of the account (step 3 of [The sandbox](#the-sandbox)). Without it, a Podman call after a boot can find no user session and fall back to cgroupfs, which leaves the process that holds the container in this unit, where a stop kills it.

9. Start it.

   ```
   sudo systemctl daemon-reload
   sudo systemctl enable --now tiller
   ```

10. Open `PUBLIC_ORIGIN` in a browser on the private network. The Agents list must show your agents.

## The sandbox

An agent with a workspace runs its commands in a rootless Podman container, as the account of the service ([M4 spec](specs/m4-coding-agent.md), section 6). Set this up once, after the install.

1. Install the Debian 13 packages `podman` and `uidmap`. The tests run on Podman 5.4.2.

   ```
   sudo apt-get install podman uidmap
   ```

2. Give the account a range of sub-user ids and sub-group ids. No other account can use the same ids. The range must be inside the ids that the machine maps. An unprivileged container often maps only 65536 ids, and the range below fits there. It overlaps the ids that Debian gives to normal accounts (1000 to 60000). So first check that no account or group has an id in the range. These commands must print nothing:

   ```
   getent passwd | awk -F: '$3 >= 10000 && $3 <= 64999'
   getent group | awk -F: '$3 >= 10000 && $3 <= 64999'
   ```

   The sandbox writes files under these ids. An account with the same id would own them on the host.

   ```
   sudo usermod --add-subuids 10000-64999 --add-subgids 10000-64999 tiller
   ```

   If the account ran Podman before it had a range, also run `podman system migrate` as the account.

3. Turn on linger. The user manager of the account then runs with no login. The containers of the runs live under it, not under `tiller.service`, so a restart of the service leaves them up. The unit of step 8 starts after this manager.

   ```
   sudo loginctl enable-linger tiller
   ```

   During a run, check that the service holds no process of a container. The output must list only `bun` and its `podman exec` clients, and no `conmon`:

   ```
   systemd-cgls --no-pager -u tiller.service
   ```

4. Check that the `cpu`, `memory` and `pids` controllers are delegated to the account. The limits of a sandbox need them. The intake of a bundle from `pr.open` needs the `cpu` and `memory` controllers: on Linux, each git command that reads a bundle runs with `systemd-run --user --scope`, with 1 GiB of memory and 1 processor, and fails when the scope cannot start. If one is missing, add a `Delegate=` drop-in for `user@.service`.

   ```
   uid=$(id -u tiller)
   cat /sys/fs/cgroup/user.slice/user-$uid.slice/user@$uid.service/cgroup.controllers
   ```

5. Bring the sandbox image and the proxy image up to date as the account. Podman keeps the images of each account apart, so an image that another account builds does not count.

   ```
   sudo -u tiller -H env XDG_RUNTIME_DIR=/run/user/$(id -u tiller) \
     sh -c 'cd /srv/tiller/tiller && TILLER_AGENTS=/srv/tiller/app/agents ./node_modules/.bin/tiller sandbox ensure'
   ```

   The command builds the sandbox image `tiller-sandbox:2` when it is absent or does not fit the installed package, and pulls the image of the egress proxy (`ENVOY_IMAGE` of the package) when it is absent. It uses the same check as the service at the start of a run. When both images fit, it does no work, prints one line and exits 0. It also checks the custom `workspace.image` of each agent in the agents folder. A custom image keeps the labels of the sandbox image that it is built from, so it goes stale with that image. The command cannot build a custom image. When one does not fit, it prints a warning that names the image and still exits 0: build that image again from `tiller-sandbox:2`. Until then, each run of an agent with it fails at its start. The command pulls the proxy image before it builds, so a failed pull leaves the old sandbox image in place. It builds to a tag of its own (`localhost/tiller-sandbox-ensure:<process>-<random>`, where the process part is its id and its start time) and checks the new image. Only an image that fits gets the tag `tiller-sandbox:2`, so a failed build or check leaves the old image in place. A run that is killed can leave its own tag, as `podman build` goes on after the kill. Each run first removes the tags of runs that no longer run, and keeps the tag of a run that still goes on. A failure exits non-zero and names the failed step. When the build, the check or the tag of the new image fails, fix the cause and run the command again: a plain `tiller sandbox build` moves the tag with no check. Two runs at one time are safe, and so is a run while the service runs sandboxes on the old image.

6. If `tiller sandbox ensure` fails, fix the cause that it names, then run it again. Do not build the image by hand with `tiller sandbox build`: it moves the tag `tiller-sandbox:2` with no check, and a service that runs then refuses each run with a workspace when the new image does not fit. A failed check names the label of the new image that does not fit. The command below reads the labels of the image that the service uses now. The label `tiller.tools` lists each installed tool and its version. The label `tiller.claude` holds the version of the `claude` binary, which must equal the `claude` version that the Agent SDK of the service ships (its `manifest.json`), not the version of the SDK package. The label `tiller.build` holds a hash of the files of `sandbox/` in the package that built the image. `tiller sandbox ensure` and the service compare it with the hash of the installed package.

   ```
   sudo -u tiller -H env XDG_RUNTIME_DIR=/run/user/$(id -u tiller) \
     sh -c 'cd /tmp && podman image inspect --format "{{json .Labels}}" tiller-sandbox:2'
   ```

7. If the pull failed, pull the image of the egress proxy by hand as the account. The service runs Envoy from it for each run at the network level `limited` or `full`. The digest must match `ENVOY_IMAGE` in `/srv/tiller/tiller/node_modules/@jrnxf/tiller/platform/sandbox/egress.ts`.

   ```
   sudo -u tiller -H env XDG_RUNTIME_DIR=/run/user/$(id -u tiller) \
     sh -c 'cd /tmp && podman pull docker.io/envoyproxy/envoy@sha256:8de97e654644827d62afdbf7e1d3dc9fee01a8690d410dd1c63a30dc6b6cecbb'
   ```

The image comes from `sandbox/Containerfile` of the package: Debian 13 with git, ripgrep, Bun, Node, `python3`, `uv` (with `uvx`, for Python tools that need no virtual environment), `procps`, `curl`, `build-essential`, `socat`, a headless Chromium (`chromium-headless-shell` with the font `fonts-dejavu-core`), `agent-browser` and `claude`, each at a pinned version. The env of the image points `agent-browser` at the Debian browser and gives it the flags that the container needs, so a run needs no flag of its own, and the build fails when the browser cannot take a screenshot. The browser adds about 300 MB to the image (not measured). The build copies `claude` from the installed Agent SDK and checks it against the checksum of the SDK manifest, so it downloads nothing for it. The binary adds about 384 MB to the image. The image also holds `live-output`, the command prefix of the Bash tool of `claude`: it puts a link to the output file of a running command in the volume, so the run page shows the output as it comes. The label `tiller.live-output` marks an image that has it, and the service refuses an image without the label: bring it up to date with `tiller sandbox ensure`. The label `tiller.build` holds a hash of each file in `sandbox/`, except hidden files and links. The service also refuses an image whose hash differs from its own build files, so a change of a build file that changes no other label still needs a new build. The build needs HTTPS to Docker Hub, to the release downloads of GitHub and to `nodejs.org`. It downloads `uv` and `agent-browser` from their GitHub releases. It needs HTTP to `snapshot.debian.org`. It uses the network of the host. A sandbox has no network. So the machine needs no `/dev/net/tun`.

The egress proxy uses the network of the host too. It listens only on a Unix socket in a folder for each run, which the sandbox mounts. Keep these folders on a disk, not on a tmpfs, so the folder of a run outlives a reboot. The data folder fits. The skills of the agent project go the same way: the service writes them into `DATA_DIR/skills/<run id>/`, and the sandbox mounts that folder read-only. The service removes the folder with the volume of the run, so a volume that you remove by hand leaves its skill folder behind. The proxy reaches only port 443. At the level `limited` it reaches the platform list and the egress list of the agent. At `full` it reaches any public host name, but no IP address and not the model API host. It never reaches a private, loopback or link-local address. The sandbox tests of this repository need HTTPS to `registry.npmjs.org`.

The env file can set three limits and the instance of the sandboxes. Each has a default.

| Setting | Default | What it does |
|---|---|---|
| `SANDBOX_MEMORY_TOTAL_MB` | 8192 | The memory of all sandboxes that run. A run that does not fit stays queued. A run whose agent needs more than this fails at its start. The pool, the parent control group of all sandboxes, holds it plus 64 MiB as its hard memory limit (see below). |
| `SANDBOX_KEEP_DAYS` | 7 | The days that the volume of an ended run stays, so a retry or a follow-up can copy it. It holds for a succeeded, a failed and a cancelled run. The value is a whole number from 1 to 3650. The sweeper removes the volume after that time. A follow-up of such a run then fails with "the workspace is gone". A run that waits for disk, and each hourly sweep, can remove kept volumes before this time (see `SANDBOX_MIN_FREE_DISK_GB`). |
| `SANDBOX_MIN_FREE_DISK_GB` | 4 | The free disk of the container storage that a new run with a workspace needs. The run also waits while Podman does not answer the read in 5 s. When the free disk is lower, the service removes kept volumes until this much is free, at once when a run waits and again at each hourly sweep: those of succeeded runs first, then those of failed and cancelled runs, the oldest keep time first in each. It never removes the volume of a live run, or one that a follow-up is copying. 0 turns the check off, and then a kept volume goes only at its keep time. The upload store reads the same value for the disk of the data folder (see [Attachments](#attachments)). |
| `SANDBOX_INSTANCE` | `db-` and a hash of the host, port and name of the database | The value of the label `tiller.instance` on each container, volume and egress proxy of this service. |

All sandboxes of the service sit in one pool: a slice of the user manager of the account, `tiller-<instance>.slice`, with `MemoryMax` equal to `SANDBOX_MEMORY_TOTAL_MB` plus 64 MiB and no swap. The 64 MiB is for conmon, the Podman monitor of each sandbox, which also sits in the pool: it takes about 2 MB at peak per sandbox. With it, a run that fills its own limit gets the message of its own limit, not a pool kill. A `-` in the instance shows as `\x2d`, as `systemd-escape` writes it. Admission keeps the sum of the sandbox limits under the pool, and the pool makes the kernel hold it too. When the sandboxes together reach the pool, the kernel kills a process in the pool, never a process of the host. The run then fails with a message that names the pool. The service sets the limit with `systemctl --user set-property --runtime` at its start, before each new container and at each start of a container, and checks `memory.max` of the slice. If the limit does not hold, the service logs why at its start, and each new run with a sandbox fails at its start with the same text. A container from before the pool moves into it at the next start of its run. A lower `SANDBOX_MEMORY_TOTAL_MB` applies at the next start of the service, also to live sandboxes: if they hold more than the new pool, the kernel kills a process in one of them. To see the pool and its kills, as the account:

```
systemctl --user status 'tiller-*.slice'
cat /sys/fs/cgroup/user.slice/user-$(id -u).slice/user@$(id -u).service/tiller.slice/tiller-*.slice/memory.events.local
```

In `memory.events.local`, `oom` counts the times the pool reached its limit. A kill at the limit of one sandbox does not count there.

`/tmp` of a sandbox is a second Podman volume of its run, `tiller-scratch-<run id>`, on the disk of the container storage, not in memory. So a large file in `/tmp` uses disk, not the memory limit of the run, and the disk limit of the run counts it with the workspace volume. Plan the free disk of the container storage for it. The service removes the scratch volume with the container of the run, also when it keeps the workspace volume. Do not mount a tmpfs over the volume folder of Podman: the files in `/tmp` would count as memory of the host again.

The service removes what runs left in Podman at its start and then each hour. It removes each sandbox and egress proxy with its own `tiller.instance` label that its database does not know. It leaves an object with another label or with no label. So two services with their own databases can share one Podman account. They must run the same version of `@jrnxf/tiller`: both use the one tag `tiller-sandbox:2`, and each version refuses an image built from other build files. A sandbox from before the label has none, and the sweeper does not remove it. Remove it by hand with `podman rm` and `podman volume rm` when its run has ended. A container from before the scratch volume has a tmpfs at `/tmp`. A run with `claude` in the sandbox that waits in such a container gets a new container on the same volume when it goes on. Another run keeps the tmpfs until it ends.

After each install of a new version of `@jrnxf/tiller`, and before the restart of the service, run `tiller sandbox ensure` as the account (step 5). A deploy tool must stop when it fails, so the old version keeps running. A build with no change in `sandbox/` reuses its cache. A version that adds the browser to `sandbox/Containerfile` needs this new build before its restart: the hash of the build files changed, so the service refuses the old image. Between the build and the restart, a new run of the old version fails at its start if the new image does not fit the old version. The service reads the hash of its build files and the `claude` version of its SDK at its start. If the deploy updates the files in place and the restart does not come, the error of such a run says to restart the service. If the service cannot read one of them at its start, it logs why one time, and each run with a sandbox fails. An install alone does not fix it: install the dependencies again, then restart the service. A live run keeps the image of its container. While the proxy image is absent, a run at the level `limited` or `full` does not start, and the error gives the command to pull it. While the image is absent or does not fit, no sandbox starts, and the error gives the command to bring it up to date.

A new base image changes the build key of each approved run profile with an image file ([run profile spec](specs/run-profile/spec.md) 3.6), so the next run of each such repository builds its profile image first. `tiller sandbox ensure --profiles` builds them in the deploy instead. It reads the approved profiles from the database, so it needs the env of the service (`DATABASE_URL`). A profile image is `localhost/tiller-profile:<16 hex characters>`. The service builds it with the default network of Podman and an empty build context. The sweeper removes a profile image that no current approved profile needs. Podman keeps an image that a container uses.

On 2026-12-02, `bun run test:sandbox` ran on the host from a system unit, as the account, with no `XDG_RUNTIME_DIR`, as the service runs. 33 of its 34 tests passed. The sweeper test failed because the host has no Postgres programs (`initdb`): its database is on another machine. That test now skips when `initdb` is not on `PATH`.

The suite is in this repository, not in the package. To run it on a host in that context:

1. Clone this repository to a folder that the account owns. Check out the commit of the `@jrnxf/tiller` version that the host installs, so that the suite tests the code and the images that the service runs.
2. Run `bun install` in that folder as the account.
3. Check that the sandbox image and the proxy image are in place, as in setup steps 5 to 7. The suite refuses a sandbox image that does not fit the files and the Agent SDK of the checkout. At the commit of step 1, the image of the service fits.
4. Run the suite from a system unit:

   ```
   sudo systemd-run --wait --pipe --collect --uid=tiller --gid=tiller \
     -p WorkingDirectory=/path/to/tiller-checkout \
     -E HOME=/srv/tiller -E PATH=/usr/local/bin:/usr/bin:/bin \
     bun run test:sandbox
   ```

## Attachments

The owner can attach images and other files to the messages of a run. The service keeps the bytes in the data folder, under `attachments/<id>`. A table in the database describes each file. There is no setting for the store.

| Item | Value |
|---|---|
| Place | `DATA_DIR/attachments/<id>`. An upload in flight is in `DATA_DIR/attachments/tmp` until its row is written |
| One image | 5 MiB, at most 8000 px on a side. PNG, JPEG, GIF or WebP, read from the first bytes |
| One other file | 25 MiB |
| One message | 5 files |
| One thread | 10 images, 16 MiB of images and 100 MiB of other files, over all its runs |
| Uploads that no message names yet | 1 GiB in all |
| Upload request | 26 MiB at most, with a `Content-Length`. Every other route reads at most 64 KiB of body, or 68 KiB for the agent store |

The values are in `platform/attachments/limits.ts`. The page checks them first, and the service checks them again.

### The files of the hub copy

A paired runner sends the files that its threads name, and a device puts the files of a command for a runner ([hub copy spec](specs/hub-copy/spec.md), section 5.10). The service keeps them in `DATA_DIR/hub-files/<sha256>`, with mode 0600, and a put in flight in `DATA_DIR/hub-files/tmp`. One image can be 10 MiB, and one other file 50 MiB. A put keeps `SANDBOX_MIN_FREE_DISK_GB` free. A daily sweep deletes each file that no thread and no waiting or sent command names, 24h after its last put. There is no setting.

- An upload fails with 507 when the unsent uploads would pass 1 GiB, or when the disk of the data folder would fall under `SANDBOX_MIN_FREE_DISK_GB`. At 0, the second check is off.
- The model proxy refuses a request over 32 MiB. A thread with many images can reach it. Its run then fails with a reason, and the owner starts a new thread.

The sweep runs at the start of the service and then each hour. It removes:

- An upload that no message named, 24 hours after its upload. A file that a removed or dropped message gave back counts from that time.
- A sent file when no run of its thread is live and no workspace of the thread is kept. So an attachment lives as long as the kept volume of its thread, and `SANDBOX_KEEP_DAYS` is its keep time. For an agent with no workspace, a sent file goes `SANDBOX_KEEP_DAYS` after the last run of the thread ended.
- A file that no row names, and the temporary file of an upload that was cut. A crash between the write of the bytes and the row leaves such a file.

The page then shows the name of a removed file with "removed". The sweep writes a log line when it removes a file with no row, and when it fails.

The files are part of the data folder, so the backup of the data folder holds them (see [Backups](#backups)). A file that is gone from the folder gives a 404 when the page asks for it.

## How the service stops

SIGTERM stops the queue, then stops the live runs. A live run stays in `running` in the database. The next start resumes it. The service exits in about 10 seconds. systemd waits up to 90 seconds before it kills the process. A kill with no stop is also safe. The next start recovers the runs from the database.

## Update

An update is a new commit of your project, or a new release of the app. Each one ships without the other. The deploy lives in your project, not in this repository. Never deploy a branch that is not merged.

An install that kept its agents in `./agents` of the working folder must set `TILLER_AGENTS` before it takes the first release that reads the agents folder. Without it, the service does not start.

A safe shape for the deploy:

1. CI of your project runs its type check, its tests and `tiller check` on the merged commit. [examples/starter](../examples/starter) has such a workflow.
2. The host gets the commit, for example on a timer with a read-only deploy key. It installs the commit only if it descends from the commit that runs now, so a force push cannot install an older commit.
3. The host puts the commit in a new folder. A new version of the app goes in a new folder too, with `bun add`. If your project has a `package.json`, the host runs `bun install --frozen-lockfile` in its new folder. Then the host runs `tiller check` and `tiller sandbox ensure` with the new folders as the account of the service (see [The sandbox](#the-sandbox), step 5). A failed install or a failed `tiller sandbox ensure` leaves the running version up.
4. The host switches to the new folders and restarts the service. The service applies new migrations at start.
5. The host checks that `GET /v1/info` answers. If it does not, the host goes back to the previous folder, or it logs the command that goes back. That route needs no credential, so the check needs none. Each step writes its result to the journal of the host.

### Update by hand

A host with no automation can update by hand. Take a [backup](#backups) before each update: a migration does not go back.

On your own machine, install the new version and check your project with it. The app is not on npm: install the `.tgz` file of the new [GitHub release](https://github.com/jrnxf/tiller/releases), with its version twice in the URL.

```
bun add --global https://github.com/jrnxf/tiller/releases/download/v<new version>/jrnxf-tiller-<new version>.tgz
bun run typecheck
bun run test
bun run check
```

If an agent needs a change, merge it first. Then on the host, take the new version of the app and of your project:

```
cd /srv/tiller/tiller
sudo -u tiller cp package.json bun.lock /srv/tiller/data/
sudo -u tiller -H /usr/local/bin/bun add https://github.com/jrnxf/tiller/releases/download/v<new version>/jrnxf-tiller-<new version>.tgz
before=$(sudo -u tiller git -C /srv/tiller/app rev-parse HEAD)
sudo -u tiller -H git -C /srv/tiller/app pull --ff-only
sudo -u tiller -H /usr/local/bin/bun install --cwd /srv/tiller/app --frozen-lockfile
sudo -u tiller -H /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller check
sudo -u tiller -H env XDG_RUNTIME_DIR=/run/user/$(id -u tiller) \
  /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller sandbox ensure
sudo systemctl restart tiller
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/v1/info
```

The service stays up until the restart. At its start, the new version applies its migrations, then serves. The last command must print the id, name and protocol versions of the hub. It reads `GET /v1/info`, because that route needs no credential. Every `/api/` route needs one since the sign-in. Use the `LISTEN_HOST` and `LISTEN_PORT` of your env file. Then open the console, and check that live runs resumed.

If `bun add`, `bun install`, `tiller check` or `tiller sandbox ensure` fails, go back to the versions that run. Do it before a restart of the service: a restart loads the files on the disk.

```
sudo -u tiller -H git -C /srv/tiller/app reset --hard "$before"
sudo -u tiller -H /usr/local/bin/bun install --cwd /srv/tiller/app --frozen-lockfile
sudo -u tiller cp /srv/tiller/data/package.json /srv/tiller/data/bun.lock .
sudo -u tiller -H /usr/local/bin/bun install --frozen-lockfile
```

The `tiller sandbox ensure` line keeps the sandbox image and the proxy image up to date. On a host with no sandboxes, leave it out. If your project has no `package.json`, leave out the `bun install --cwd /srv/tiller/app` lines.

### Remove the containers, volumes and images with the old names

A release after `v0.1.0-pre.37` gives each sandbox name the prefix `tiller` in place of `agents`. The service of the new release does not see what an older release made, so remove it once by hand, soon after the update: until then the service counts the kept volumes of old runs as removed, but they still fill the disk. A host that never ran an older release has nothing to remove.

Before the restart of the update:

1. Check that no run is live or waits for an answer. The new release cannot find the sandbox of such a run.
2. Run `tiller sandbox ensure`, as in the update steps. It builds `tiller-sandbox:2`. Without that image, each run with a workspace fails at its start.
3. Build each custom `workspace.image` again from `tiller-sandbox:2`. An image from the old base has the old labels, so the service refuses it.

After the restart, a retry from the failed step or a follow-up of a run from before the update fails with "the workspace is gone". A retry from the start works. Its old volume still holds its files. If a run has work that was not pushed, copy it out before step 6: the work goes with the volume, and nothing brings it back.

4. Open a shell as the account that ran the old release, which is not `tiller` if you made a new account for the new names:

   ```
   account='<the account that ran the old release>'
   sudo -u "$account" -H env XDG_RUNTIME_DIR=/run/user/$(id -u "$account") sh -c 'cd /tmp && exec sh'
   ```

5. In that shell, list what goes. Read the lists before you go on:

   ```
   podman ps --all --filter name=^agents-run- --filter name=^agents-egress-
   podman volume ls --filter name=^agents-run- --filter name=^agents-scratch-
   podman images --filter reference=localhost/agents-sandbox --filter reference=localhost/agents-sandbox-ensure --filter reference=localhost/agents-profile
   ```

6. In the same shell, remove them in this order. Podman keeps a volume or an image that a container uses.

   Remove the sandbox and the egress proxy of each old run, also one that still runs:

   ```
   podman ps --all --quiet --filter name=^agents-run- --filter name=^agents-egress- | xargs -r podman rm --force
   ```

   Remove the workspace (`agents-run-`) and the `/tmp` files (`agents-scratch-`) of each old run:

   ```
   podman volume ls --quiet --filter name=^agents-run- --filter name=^agents-scratch- | grep -v '^agents-run-bench-' | xargs -r podman volume rm
   ```

   Remove the old sandbox image, the tags that a stopped build left, and the old profile images. The service builds a profile image again when a run needs it:

   ```
   podman images --format '{{.Repository}}:{{.Tag}}' --filter reference=localhost/agents-sandbox --filter reference=localhost/agents-sandbox-ensure --filter reference=localhost/agents-profile | grep -E '^localhost/agents-(sandbox|sandbox-ensure|profile):' | xargs -r podman rmi
   ```

   The volumes `agents-run-bench-*` stay: they are the inputs of a benchmark, not the work of a run. Podman prints each tag of an image that a filter matches, so the command keeps only the old tags.

7. Run the lists of step 5 again. Only the volumes `agents-run-bench-*` can be left. Old builds can also leave images with no tag. List them with `podman images --filter dangling=true`.

## Reset the database

Use this during development, for example after test runs that you do not want to keep. Run each command on the host as the account, in the folder of the app, with the service environment from `--env-file`, as in step 7 of the install. For example:

```
cd /srv/tiller/tiller
sudo -u tiller /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller reset
```

- `./node_modules/.bin/tiller reset` shows how many rows a reset deletes. It changes nothing.
- `./node_modules/.bin/tiller reset --yes` deletes the run history: the runs with their steps, events, approvals and tool calls, the transcripts, the run numbers, the missed slots and the machine samples. The next run of each agent is #1. The cost totals start again at zero, because they come from the runs. The agent store, the phone subscriptions and the schedule controls stay. A schedule slot that already ran does not run again.
- `./node_modules/.bin/tiller reset --all --yes` deletes every table and the job queue, then applies the migrations again. Stop the service first. The command refuses while the service runs.

Both forms refuse while a run is queued, running or waiting.

## Backups

Back up three things, and keep the copies on another machine. A copy on the same disk does not survive a lost disk.

- The database. It holds the agents' runs, transcripts, stores, budgets and phone subscriptions.
- The env file. It holds every secret. Keep its copy encrypted, for example in a password manager.
- The data folder (`DATA_DIR`). It holds the files of the Claude CLI, the working folder of each agent, the uploaded attachments and the files of the hub copy.

Dump the database in the custom format of `pg_dump`. The service can keep running. Run it as the `postgres` account over the local socket, so no password goes on the command line.

```
cd /tmp
sudo install -d -o postgres -g postgres -m 0700 /var/backups/tiller
sudo -u postgres pg_dump --format=custom --dbname=tiller \
  --file=/var/backups/tiller/tiller-$(date +%F).dump
```

Run it each day from a systemd timer, and copy the dumps off the host. In a crontab, write each `%` as `\%`: cron reads a bare `%` as a new line.

Test a restore now and then. Restore into a separate database, so the live one stays as it is:

```
cd /tmp
sudo -u postgres createdb tiller_restore --owner tiller
sudo -u postgres pg_restore --no-owner --role=tiller --dbname=tiller_restore \
  /var/backups/tiller/tiller-2026-12-01.dump
sudo -u postgres psql --dbname=tiller_restore -c 'select count(*) from pgmigrations'
sudo -u postgres dropdb tiller_restore
```

The count is the number of migrations of your version.

To restore for real, stop the service. Drop the `tiller` database, and create it again with the `createdb` line of install step 3. Restore into it with the same `pg_restore` command and `--dbname=tiller`. Then start the service.

## Logs

The service writes to standard output and standard error. systemd sends both to the journal.

```
journalctl -u tiller --since "1 hour ago"
journalctl -u tiller -f
```

Configuration errors name the variable and never print a value. The run history, the steps and the events are in the UI and in the database, not in the journal.

A line of the relay puller starts with `Relay:`. A line of a relay notice starts with `Relay notice:`.

Each delivery that reaches the receive steps writes one line that starts with `Delivery:`. This is true for the relay puller and for the route `/hooks/<agent id>`. The line holds the agent id, the delivery id and the outcome, such as `Delivery: agent ci-triage, id 00000000-0000-0000-0000-000000000001, outcome started.` The outcome is `started`, `repeat`, `ignored`, `rejected`, `busy` or `error`. The line shows `(not shown)` in place of an id that is missing, has an unexpected character or has more than 200 characters. A relay message that cannot be read has no ids, so only the `Relay:` line reports it. A `sub_issues` event of the GitHub App also writes one line for the ticket loop, such as `Delivery: tickets, id <id>, propose of owner/repo#12 scheduled.` or `outcome ignored`.

To find a delivery that GitHub shows, search the journal for its GUID.

```
journalctl -u tiller --since "3 days ago" | grep "id 00000000-0000-0000-0000-000000000001,"
```

## GitHub events

**An automation needs nothing from this section.** A GitHub event starts an automation when `gh` is signed in on the machine that runs it (`gh auth login`). The runner there reads GitHub, so the host needs no GitHub App, no relay and no key. See [Automations](automations.md). The App with the relay can become a second source for automations later, as a choice.

The rest of this section is for an agent in code with a webhook trigger, such as `ci-triage`.

The `ci-triage` agent starts a run when a check suite fails. GitHub cannot reach the host, so a relay takes each delivery.

1. The GitHub App sends the event to `https://hooks.example.com/tiller/ci-triage`.
2. The relay, a Cloudflare Worker in `relay/`, checks the signature. Then it puts the delivery in the queue `tiller-relay`.
3. The service pulls the queue over HTTPS. It checks the signature again. Then it starts the run.

`hooks.example.com` is an example. Use your own host name. The [event watcher spec](specs/m2-event-watcher.md) gives the design.

A GitHub App has one webhook URL. When a second agent needs the events of the same App, give each such agent `source: "github"` in its webhook trigger. Then set the App URL to `https://hooks.example.com/tiller/github` and use the key `WEBHOOK_SECRET_GITHUB` in place of `WEBHOOK_SECRET_CI_TRIAGE`. The relay accepts each name under `/tiller/`, so the Worker needs no change, only the new secret.

### The keys

| Key | Value |
|---|---|
| `WEBHOOK_SECRET_CI_TRIAGE` | The webhook secret of the agent. The service, the relay and the GitHub App hold the same value |
| `CLOUDFLARE_ACCOUNT_ID` | The ID of the Cloudflare account of the queue and the builds |
| `CLOUDFLARE_RELAY_QUEUE_ID` | The ID of the queue |
| `CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN` | A Cloudflare API token that can read and write queues |
| `RELAY_POLL_SECONDS` | Optional. The wait after a pull that gave fewer than 10 messages, from 1 to 3600 seconds. The default is 10 |
| `GITHUB_APP_ID` | The App ID of the GitHub App |
| `GITHUB_APP_PRIVATE_KEY` | The whole private key file of the App, in base64. The key must be an RSA key |
| `GITHUB_OWNER_LOGIN` | The owner's GitHub login. The service proposes a ticket list only for a spec whose ready label this login added. An issue label trigger starts a run only for a label from this login, and an agent with one is broken without it. It needs the GitHub App keys |
| `GITHUB_OWNER_NAME` | The owner's name, as the author of each commit of `pr.open`. GitHub then shows the owner, not the App, as the author, and the commit is unsigned. Set it with `GITHUB_OWNER_EMAIL`. It needs the GitHub App keys |
| `GITHUB_OWNER_EMAIL` | The owner's commit email, with `GITHUB_OWNER_NAME`. Use an email that is verified on the owner's GitHub account, or GitHub links the commit to no one |
| `CLOUDFLARE_BUILDS_READ_TOKEN` | A Cloudflare user token that can only read Workers Builds |
| `TICKETS_API_TOKEN` | Optional. The bearer token of an external status app, and of `tiller tickets list` on the host. See [Ticket API token](#ticket-api-token) |
| `TRUSTED_PEERS` | Optional. The addresses that may call every route, each with its proof, split by commas. Any other address reaches only the run routes, with the runs token. See [The runs token and trusted peers](#the-runs-token-and-trusted-peers) |
| `RUNS_API_TOKEN` | Required for the command line, on the host too. The bearer token of `tiller runs`, `tiller reminders` and `tiller tickets propose`. See [The runs token and trusted peers](#the-runs-token-and-trusted-peers) |

Four sets of keys are groups. Set all keys of a group or none. A group that is only partly set stops the start of the service. The relay group and the build log group share `CLOUDFLARE_ACCOUNT_ID`. That key alone turns on neither group.

- `CLOUDFLARE_RELAY_QUEUE_ID` and `CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID`. With none, the service pulls no queue.
- `GITHUB_APP_ID` and `GITHUB_APP_PRIVATE_KEY`. With none, the GitHub tools give the model an error, and an agent with a workspace cannot run.
- `GITHUB_OWNER_LOGIN`, plus the GitHub App keys. With none, the ticket dispatcher does not run, and no ticket is claimed.
- `GITHUB_OWNER_NAME` and `GITHUB_OWNER_EMAIL`, plus the GitHub App keys. With none, GitHub writes the bot user of the App as the author of each commit of `pr.open`.
- `CLOUDFLARE_BUILDS_READ_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID`. With none, the build log tool gives the model an error.

To make the value of `GITHUB_APP_PRIVATE_KEY`, run this command. It prints the secret, so copy the output only to the deploy vault or to the env file.

```
base64 < path/to/key.pem | tr -d '\n'
```

Each value goes into the env of the service, as [What the host must provide](#what-the-host-must-provide) says.

### Ticket API token

An external status app on another host can read ticket lists and blocker cards, and answer them. It sends `Authorization: Bearer <TICKETS_API_TOKEN>` to these four routes, with the host name of `PUBLIC_ORIGIN`:

- `GET /api/ticket-lists`
- `GET /api/ticket-cards`
- `POST /api/ticket-lists/:id/answer`
- `POST /api/ticket-cards/:id/answer`

Every other route refuses the token. With no token set, these four routes answer a request with a bearer token with 404. The console does not use the token. `tiller tickets list` on the host sends it, because its route takes only this token. Without it, the command prints "Set TICKETS_API_TOKEN in the env file of the host. The hub needs it since the sign-in." and exits with 1.

The token is not a network limit. To limit the external host to these four routes, put a proxy between that host and the service.

An approval or a release makes the dispatcher start runs, so keep the token secret. Each answer sends a push. Make the token with `openssl rand -hex 32`. It must have at least 32 characters. A change of the token is a change in the service and in the external app.

### The runs token and trusted peers

The Host and Origin checks stop a browser page. They do not stop a machine that reaches the port of the service: it can send the listen address of the service as its Host and its Origin. The sign-in stops it unless it holds a credential, and `TRUSTED_PEERS` stops a stolen device credential that comes from another address. To let such a machine run `tiller runs` and `tiller reminders`, but not answer an approval, set two keys:

- `TRUSTED_PEERS`: the IP addresses that may call every route, each with its proof (a device credential or a token), split by commas. Any other address reaches only the run routes, and only with the runs token: the service does not check a device credential from there, so it gets 401, as a wrong one does. Name the reverse proxy here. Loopback and `LISTEN_HOST` are always trusted. With no value, every address is trusted, as before.
- `RUNS_API_TOKEN`: the bearer token of the command line. Make it with `openssl rand -hex 32`. It must have at least 32 characters.

The runs token is required for the command line, on the host too. Since the sign-in, loopback no longer proves the owner. So `tiller runs`, `tiller reminders` and `tiller tickets propose` send `RUNS_API_TOKEN` with each request from any machine. The command reads the token from its environment. On the host, run it as the account with the env file of the service, as in step 7 of the install. Then the command and the service read the same value:

```
cd /srv/tiller/tiller
sudo -u tiller /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller runs list
```

With no token, the command calls nothing. It prints "Set RUNS_API_TOKEN in the env file of the host. The hub needs it since the sign-in." and exits with 1. `bun run tape` reads the token in the same way.

The service reads the peer address from the connection, never from a header. A peer that is not on the list gets only these routes, and only with `Authorization: Bearer <RUNS_API_TOKEN>`:

- `GET /api/runs`, `GET /api/runs/:id` and `GET /api/runs/:id/events`
- `POST /api/runs`
- `POST /api/runs/:id/cancel`, `/steer`, `/retry` and `/follow-up`
- `GET` and `POST /api/reminders`, `PATCH` and `DELETE /api/reminders/:id`
- `POST /api/ticket-lists`, a proposal of a ticket list. The list waits for the answer of the owner
- `GET /api/outcomes` and `GET /api/agents/:id/outcomes`
- `GET /api/findings`, `GET` and `PATCH /api/findings/:id`
- `GET /api/machine`, the readings of the host, and `GET /api/push/devices`, the count of the devices with notifications on

A tool of an agent that reads the service sends the same token, from the environment of the service.

Every other route refuses that peer, and every other route refuses the token from any peer. The owner controls stay with the console: an approval answer, a budget override, a ticket answer, a claim retry or release, and the network level of a repository. A trusted peer behind the proxy, such as the external status app, keeps its own token.

On the other machine, put the token in a file that only its account can read, and name the file in `TILLER_RUNS_TOKEN_FILE`. Name the service in `TILLER_URL`, at its listen address and port. The command sends the token with each request. The value is never on a command line. The file comes before `RUNS_API_TOKEN` of the environment.

The token can start runs, which cost money, so keep it secret. The budget of each agent still holds. A change of the token is a change in the service and on the other machine.

### A repository for the ticket loop

Do these steps once for each repository that a `tickets` trigger names (ticket loop spec 9):

1. Make the five triage labels: `needs-triage`, `needs-info`, `ready-for-<agent>` (the `label` of the tickets trigger, such as `ready-for-builder`), `ready-for-human`, `wontfix`. Add `docs/agents/triage-labels.md`, so the mattpocock skills write that label in place of `ready-for-agent`.
2. Turn on sub-issues and issue dependencies in the settings of the repository.
3. Give the GitHub App Contents (write), Pull requests (write), Issues (read) and Checks (read). The dispatcher reads the issues and their blockers with Issues (read). It reads the default branch of the pull request that closed a blocker with Contents (read). It reads the checks of the head commit of each open ticket pull request with Checks (read), and whether GitHub can merge it with Pull requests (read). The home screen colors the pull request mark of the ticket from them. Subscribe the App to the "Sub-issues" event, so a new sub-issue reaches the service within seconds. The App URL must end in `/tiller/github`, and an agent must have a webhook trigger with the source `github` (an `issueLabel` trigger has one). Without the event, the dispatcher still proposes the list after 2 ticks.
4. On the default branch, require a pull request, and turn on "Delete head branches".
5. Check what the workflows and the preview builds of the repository do on an `agent/*` branch. They run before you review.
6. Pick the network level of the repository in the start form: `limited` reaches the package registries and GitHub downloads. A ticket that needs another host ends at "needs you".
7. Name the check commands of the repository in its `CLAUDE.md` or `AGENTS.md`.

Put the ready label on the spec, not on each ticket. Your approval of the list makes its tickets ready. To hold one ticket back, use Pause on its row of the Tickets card. The service does not move the ready label or `ready-for-human`. The Tickets card shows the state of each ticket, and you move a label by hand.

### Relay setup

Do the relay setup first, because the GitHub App needs the URL of the relay. Run the commands in a clone of this repository.

1. Make the webhook secret with `openssl rand -hex 32`. The same value goes to the service, to the Worker and to the GitHub App.
2. Connect `wrangler` to the Cloudflare account with `bunx wrangler login`.
3. Make the queue on the Workers Paid plan. The Free plan keeps a message for only 24h.

   ```
   bunx wrangler queues create tiller-relay
   ```

4. Set the keep time of the queue. The default is 4 days. This command sets the maximum, 14 days.

   ```
   bunx wrangler queues update tiller-relay --message-retention-period-secs 1209600
   ```

5. Add the HTTP pull consumer. Keep 3 retries, because the puller sends its notice on attempt 3.

   ```
   bunx wrangler queues consumer http add tiller-relay --message-retries 3
   ```

6. Connect the Worker to Cloudflare Workers Builds, which then deploys it from `main`. For a new Worker, select Workers & Pages > Create application, connect GitHub and select the repository. For an existing Worker, select Settings > Builds > Connect. Use these settings:

   - Worker name: `tiller-relay`. It must equal the name in `relay/wrangler.jsonc`.
   - Production branch: `main`.
   - Root directory: `relay`.
   - Deploy command: the default.
   - Preview builds: disabled. In Settings > Build > Branch control, clear "Enable Preview Builds".

7. Give the Worker its secret. Paste the value of step 1 at the prompt. The command makes a new version of the Worker and deploys it at once.

   ```
   cd relay
   bunx wrangler secret put WEBHOOK_SECRET_CI_TRIAGE
   ```

8. Make sure that the host name has a proxied DNS record. For a name with no server, the Cloudflare docs use an `A` record to `192.0.2.1` with the status "Proxied". Only the owner changes DNS.
9. Add the route. In the Worker, select Settings > Domains & Routes > Add > Route. Select the zone. Set the pattern to `hooks.example.com/tiller/*`.
10. Make the queue token. Select My Profile > API Tokens > Create Token > Create Custom Token. Give it one permission: Account, Queues, Edit. Name it `tiller-relay-queue-edit`. It is `CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN`.
11. Make a second user token with one permission: Account, "Workers Builds Configuration", Read. Name it `tiller-builds-read`. It is `CLOUDFLARE_BUILDS_READ_TOKEN`.
12. Find the two IDs. The account ID is in Workers & Pages > Account Details > Account ID. The command `bunx wrangler queues info tiller-relay` prints the queue ID.
13. Add the relay keys and the build log keys to the env of the service, and deploy again.
14. Open the Machine screen. The Relay card must show the time of the last good pull, not "Off".

### Move the relay from `agents-relay`

A host set up before the rename has the Worker and the queue `agents-relay` and the route `/agents/*`. The relay of this release has the name `tiller-relay`, writes to the queue `tiller-relay` and takes only `/tiller/`. Do this move once. No delivery is lost: the new queue keeps each message for 14 days until the service pulls it, and GitHub can redeliver an event of the past 3 days.

Before the merge of the release:

1. Rename the Worker in the dashboard: select the Worker > Settings > General > Name, and enter `tiller-relay`. The Worker keeps its secrets, its route, its queue binding and its Builds connection. If Workers Builds opens a pull request about a name conflict, close it.
2. Do steps 3, 4 and 5 of "Relay setup" for the new queue `tiller-relay`. The deploy of the release fails while this queue does not exist.
3. Add the route `hooks.example.com/tiller/*` to the Worker, as in step 9 of "Relay setup". Keep the old route for now.

After the merge:

4. Wait for the Workers Build of `tiller-relay` to pass. From now on, the Worker writes to the new queue and answers 404 on `/agents/`.
5. At once, set the webhook URL of the GitHub App to `https://hooks.example.com/tiller/<agent id or source>`. Redeliver each delivery that failed between steps 4 and 5 (see "Redeliver events").
6. Wait until the Relay card on the Machine screen shows a good pull after step 4. The old queue gets no new message, so the service empties it.
7. Set `CLOUDFLARE_RELAY_QUEUE_ID` in the deploy vault to the ID of the new queue, from `bunx wrangler queues list`, and deploy again. The queue token and the account ID stay.
8. Change the path of the rate limiting rule to `/tiller/`, if the zone has one.
9. Remove the route `hooks.example.com/agents/*` from the Worker. Delete the old queue with `bunx wrangler queues delete agents-relay`.

### GitHub App setup

1. In GitHub, select your profile picture > Settings > Developer settings > GitHub Apps > New GitHub App.
2. Give the App a unique name of 34 characters or less. Give it a homepage URL.
3. Under Webhook, keep "Active" selected. Set the webhook URL to `https://hooks.example.com/tiller/ci-triage`. Set the webhook secret to the value of relay setup step 1. Keep SSL verification enabled.
4. Under Repository permissions, give "Read-only" to Actions, Checks, Issues and Metadata. Give "Read and write" to Contents and Pull requests. Give no other permission, and no Workflows permission: GitHub then refuses a commit of an agent that changes a workflow file.
5. Under "Subscribe to events", select "Check suite". Also select "Issues" if an agent has an issue label trigger. Also select "Sub-issues" if an agent has a tickets trigger: the service then proposes the ticket list 15s after the last sub-issue change, not after 2 dispatcher ticks. Issues (read) is enough for it. That trigger uses the source `github`, so the App URL must end in `/tiller/github`, as "The keys" above says.
6. Select "Only on this account". Then select "Create GitHub App".
7. Copy the App ID. It is `GITHUB_APP_ID`.
8. Make a private key. Select Edit > Credentials > Key pairs > New key. GitHub downloads a PEM file. It is the source of `GITHUB_APP_PRIVATE_KEY`.
9. Install the App. Select Edit > Install App > Install > All repositories. The service can read only a repository that has the App.
10. Make sure that GitHub sends JSON, because the relay answers 415 to a form body. The GitHub pages for the App setup name no content type field. The REST page for the webhook of an App gives `form` as the default. This command sets JSON. `APP_JWT` is a JSON Web Token of the App, made from the App ID and the private key as the GitHub page "Generating a JSON Web Token (JWT) for a GitHub App" shows. Nobody has tested the command.

    ```
    curl -X PATCH https://api.github.com/app/hook/config \
      -H "authorization: Bearer $APP_JWT" \
      -H 'accept: application/vnd.github+json' \
      -d '{"content_type":"json"}'
    ```

11. Add `WEBHOOK_SECRET_CI_TRIAGE` and the two App keys to the env of the service, and deploy again.

One App serves all agents. Each token that the service makes names one repository and lives one hour. A read gets one read permission, such as Contents or Checks. Only the pull request tool of an agent with a workspace gets Contents and Pull requests: write. It creates a blob, a tree, a commit, a branch under `agent/` and a pull request. It moves only the branch of a thread, by a fast-forward from the head that the service wrote last (GraphQL `updateRefs` with `force: false`). It never deletes a branch. A read token can still comment on a commit, so the service reads with `GET` requests only. Before a run of an agent with a workspace starts, the service checks that the App is installed on its repository. The repository picker of the start form lists the repositories of each installation with a token that has only Metadata: read and names no repository. It leaves out an archived repository. The `github.repositories` tool of a coding agent lists with the same token, and checks for a README with a token of each installation that has only Contents: read and names no repository. The `repo.issue`, `repo.pull_request_comments`, `repo.pull_requests` and `repo.pull_request_diff` tools of a coding agent read with Issues: read and Pull requests: read, which the App already has, so they need no new permission.

### Check the path

Run the public path check from outside the private network. It is a one-time script of the event watcher build, kept outside this repository. It reads the webhook secret from `HOOK_SECRET` and takes the public URL of the route, such as `https://hooks.example.com/tiller/ci-triage`. Read the secret with `read -rs HOOK_SECRET && export HOOK_SECRET`, so the shell history does not keep it.

- The five requests must answer 401, 401, 413, 202 and 202.
- The requests are `check_run` events, so they start no run. The Relay card counts 2 messages as ignored.
- Each other request on the route `/tiller/*` must answer 404.
- The route covers only `/tiller/*`, so Cloudflare sends each other path to the address of the DNS record. Such a path must answer 404, 521, 522 or 523. With 521, 522 or 523, no server took the request. The Cloudflare pages that were read do not say which status the address `192.0.2.1` gives.
- The script marks each other answer with `FAIL` and exits with 1.
- The script proves no part of criterion 52. Step 4 of "The public path check" in `docs/release.md` checks it by hand.

Then run the delivery check, also a one-time script kept outside this repository. It reads the deliveries of the past 3 days of the App from GitHub, with the App ID and the private key. Each delivery after the relay setup must show OK. The script needs `curl`, `jq` and `openssl`.

### Relay notices

The service sends each notice on the notification channel. With no channel, a notice goes only to the log.

| Notice | Meaning | Action |
|---|---|---|
| "Relay pull refused" | The queue API has refused the pull for 15m | Check `CLOUDFLARE_RELAY_QUEUE_EDIT_TOKEN` and the queue |
| "Relay acknowledge refused" | No acknowledge has worked for 15m | Check the queue |
| "Relay message not handled" | On the last attempt of a message, the service could not handle it, or its delivery was busy. The queue can delete it | Read the log. Fix the cause. Redeliver the event |
| "Relay messages rejected" | The service rejected 10 messages in a row. A rejected message is gone from the queue | Make sure that the host and the relay have the same secret. Redeliver the events |

"Relay pull works again", "Relay acknowledge works again" and "Relay messages taken again" report that the problem ended.

### Redeliver events

The queue deletes a message that is older than its keep time. GitHub can redeliver only a delivery of the past 3 days. So with a keep time of 3 days or more, no redelivery can bring back a message that the queue deleted for its age. A long keep time is the protection against a long stop. For an older event, look at the failed checks on GitHub.

A redelivery helps in these cases, if the delivery is 3 days old or less:

- The delivery shows as failed at GitHub, for example because the relay answered 503.
- The service rejected the message.
- The service could not handle the message on its last attempt.
- The delivery of the message was busy on its last attempt.
- The keep time of the queue is less than 3 days, and the queue deleted the message.

1. Fix the cause.
2. In GitHub, select Settings > Developer settings > GitHub Apps. Select "Edit" for the App.
3. Select "Advanced". Under "Recent deliveries", select the delivery.
4. Select "Redeliver".
5. Look at the Runs tab of the agent. An event that already started a run starts no second run.

### Rate limit for unsigned requests

A flood of unsigned requests costs Worker requests. No data says how often a URL of this kind gets a flood. The owner can add one rate limiting rule at Cloudflare.

1. In the dashboard of the zone, select Security rules > Create rule > Rate limiting rules.
2. Match a URI path that starts with `/tiller/`. The Free zone plan has no host name field in these rules.
3. Count the requests by IP address.
4. Set the action to "Block".
5. Set the request count, the period and the duration of the block. No measurement gives a threshold. Read your own rate from the delivery list of the App, and set a count well above it.

The Free zone plan allows one rule, with a period of 10s and a block of 10s. A blocked delivery shows as failed at GitHub, so redeliver it within 3 days. The counters can lag a few seconds, and each Cloudflare data center counts alone.

Do not use an allow list of GitHub addresses. GitHub does not recommend it, and a later agent can have another sender.

### Add a webhook agent

A second webhook agent needs no change in `platform/`, `web/` or `relay/`.

1. Add its definition file to `agents/`.
2. Add `WEBHOOK_SECRET_<AGENT_ID>` to the env of the service. `<AGENT_ID>` is the agent ID in capital letters, with `_` for each `-`. An agent with a `source` uses `WEBHOOK_SECRET_<SOURCE>` in its place, and the agents of one source share that secret.
3. Give the Worker a secret with the same name and value.
4. Send its events as JSON of 64 KiB or less to `https://hooks.example.com/tiller/<agent id>`, or to `https://hooks.example.com/tiller/<source>` for an agent with a source.

The relay forwards only these headers: `x-hub-signature-256` or `x-signature-256`, `x-github-delivery` or `x-delivery-id`, `x-github-event`, `x-github-hook-id` and `content-type`. The trigger of the agent must read the signature and the delivery ID from these names.

## Not in this repository

- Your agents and your project.
- Provisioning of the host.
- The timer and the off-host copy of the backups.
- The process supervisor unit as a managed file.
- The deploy of your project to the host.
- The reverse proxy and the certificate.
- The queue, the route, the DNS record and the secrets of the relay at Cloudflare.
- The Cloudflare tokens, the GitHub App and the rate limiting rule.
