# Run the hub on your own server

This page takes an empty Linux server to a running hub, and then covers the update, the backups and the logs. The page calls the server the host. It names no machine.

The hub is the service `tiller`. It keeps a copy of your threads for the browser and the phone, sends the pushes and keeps the clock of the [automations](automations.md). It runs no agent: the runner on your Mac does ([The Mac app](desktop.md)). So the host holds no credential of a model and no repository.

Contents:

- [What the host must provide](#what-the-host-must-provide)
- [Install](#install)
- [Settings](#settings)
- [Access to the console](#access-to-the-console)
- [Update](#update)
- [Backups](#backups)
- [Logs](#logs)
- [Files of the threads](#files-of-the-threads)
- [Reset the database](#reset-the-database)
- [Webhooks](#webhooks)
- [Not in this repository](#not-in-this-repository)

## What the host must provide

| Item | Requirement |
|---|---|
| Operating system | Linux on x86_64, with systemd. Debian 13 is the tested family |
| Bun | 1.4.5 or later. The tests run on 1.4.5 |
| Postgres | PostgreSQL 17, with a database and a role for the service. It needs no extension |
| Memory | The service took about 100 MiB at rest (measured on 2026-12-27, with no thread). Postgres comes on top. No measurement gives a minimum |
| Disk | About 650 MB for the app with its `node_modules`, plus the database and the files of the threads |
| Time | A clock kept in sync, for example with `systemd-timesyncd`. The automations depend on it |
| Network in | The private network only. The browser, the phone and the Mac reach the service there. No public path |
| HTTPS | A certificate that the phone trusts, on the origin of `PUBLIC_ORIGIN`. A reverse proxy on the host can end TLS. It must keep the `Host` header, pass a WebSocket through and not buffer a stream. Serve it over HTTP/2 if you can: over HTTP/1.1 a browser opens at most 6 connections to one origin, for all its tabs |
| Network out | HTTPS to the push services of the browser vendors. For an install or an update: HTTPS to `github.com` and to the npm registry |
| User account | One account with no login shell and no sudo. It owns the app, the data folder and the process |
| Backup | A copy of the database, the env file and the data folder on another machine. See [Backups](#backups) |

## Install

The commands are for Debian 13. Run each one from an account with `sudo`.

1. Install PostgreSQL 17 and the tools of the next steps.

   ```
   sudo apt-get update
   sudo apt-get install -y postgresql curl unzip openssl
   ```

   Debian 13 gives version 17. On another system, check it with `psql --version`.

2. Install Bun into `/usr/local/bin`.

   ```
   curl -fsSL https://bun.sh/install | sudo env BUN_INSTALL=/usr/local bash -s bun-v1.4.5
   /usr/local/bin/bun --version
   ```

3. Create the account and its folders.

   ```
   sudo useradd --system --create-home --home-dir /srv/tiller --shell /usr/sbin/nologin tiller
   sudo install -d -o tiller -g tiller -m 0750 /srv/tiller/data /srv/tiller/tiller
   ```

4. Create the database and the role. The second command asks for a password. Use letters and digits only, because the password goes into a URL. The first command prints one that you can use.

   ```
   openssl rand -hex 24
   sudo -u postgres createuser tiller --pwprompt
   sudo -u postgres createdb tiller --owner tiller
   ```

5. Install the app, with the version of the newest [GitHub release](https://github.com/jrnxf/tiller/releases) in both places of the URL. The app is not on npm. The package holds the built web UI, so there is no build step.

   ```
   cd /srv/tiller/tiller
   sudo -u tiller -H /usr/local/bin/bun add https://github.com/jrnxf/tiller/releases/download/v<version>/jrnxf-tiller-<version>.tgz
   ```

6. Make the env file from the example in the package. Only the account can read it.

   ```
   sudo install -o tiller -g tiller -m 0600 /srv/tiller/tiller/node_modules/@jrnxf/tiller/.env.example /srv/tiller/tiller.env
   sudoedit /srv/tiller/tiller.env
   ```

   Set these three keys, with the password of step 4. The others can stay empty. [Settings](#settings) explains them.

   ```
   DATABASE_URL=postgres://tiller:<password>@127.0.0.1:5432/tiller
   DATA_DIR=/srv/tiller/data
   PUBLIC_ORIGIN=https://tiller.example.com
   ```

   `PUBLIC_ORIGIN` is the address that your browser opens. To try the hub before you have a proxy and a certificate, set it to `http://127.0.0.1:3000` and open the port from your own machine with `ssh -L 3000:127.0.0.1:3000 <host>`. That works in Chromium. Safari drops the sign-in cookie there.

7. Apply the migrations. This also proves that the service reaches the database.

   ```
   cd /srv/tiller/tiller
   sudo -u tiller -H /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller migrate
   ```

   Do not `source` the env file in a shell: the shell runs any command in it, and the secrets stay in the shell after the step.

8. Create `/etc/systemd/system/tiller.service`.

   ```
   [Unit]
   Description=tiller hub
   After=network-online.target postgresql.service
   Wants=network-online.target

   [Service]
   User=tiller
   WorkingDirectory=/srv/tiller/tiller
   EnvironmentFile=/srv/tiller/tiller.env
   ExecStart=/usr/local/bin/bun ./node_modules/.bin/tiller start
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```

   Do not use `bun x tiller start`: if the install is missing, it fetches the npm package `tiller`, a MongoDB library that is not this app, and runs it with the secrets of the service.

9. Start it, and check that it answers.

   ```
   sudo systemctl daemon-reload
   sudo systemctl enable --now tiller
   curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/v1/info
   ```

   The last command prints one line of JSON with `"kind":"hub"`, the id and the name of the hub. This is the health check of the service. It needs no credential. Every `/api/` route needs one. If it fails, read the [logs](#logs).

10. Set up the reverse proxy for `PUBLIC_ORIGIN`, to `http://127.0.0.1:3000`. Then run the same check from another machine of the private network: `curl -fsS https://tiller.example.com/v1/info`.

11. Pair your first device. Open the link that the command prints on that device.

    ```
    cd /srv/tiller/tiller
    sudo -u tiller -H /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller pair
    ```

    To pair the Mac app, run the command again and paste the link in Settings, under Hub. That pairs the Mac and its runner in one step, and then its threads show on each device.

## Settings

The service reads all settings from its environment, and nothing else. `.env.example` of the package lists each key with its default. An empty value counts as not set, and the service ignores a key that it does not know.

| Key | What it is |
|---|---|
| `DATABASE_URL`, `PUBLIC_ORIGIN` | Required. See step 6 of the install |
| `DATA_DIR` | The folder of the files of the threads. The default is `./data` |
| `LISTEN_HOST`, `LISTEN_PORT` | The address of the service. The default is `127.0.0.1` and `3000` |
| `TRUSTED_PEERS`, `RUNS_API_TOKEN` | See [The runs token and trusted peers](#the-runs-token-and-trusted-peers) |
| `SANDBOX_MIN_FREE_DISK_GB` | The free disk that an upload keeps. See [Files of the threads](#files-of-the-threads) |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | The pushes to the phone. Set all three or none |
| The `CLOUDFLARE_*` keys, `RELAY_POLL_SECONDS` | Leave them empty. See [Webhooks](#webhooks) |

For the pushes, make one VAPID key pair with the `web-push` package, which the app installs. Put the two keys in `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY`, and a `mailto:` address in `VAPID_SUBJECT`. Make the pair once: a new pair ends every browser subscription. The command prints the private key, so run it in your own terminal.

```
cd /srv/tiller/tiller
sudo -u tiller -H /usr/local/bin/bun ./node_modules/.bin/web-push generate-vapid-keys
```

After a change of the env file, restart the service: `sudo systemctl restart tiller`.

Deploy tooling can write the env file from an encrypted vault. On such a host, never edit the file by hand, because the next deploy removes the edit. Such tooling can put the file at another path: then use that path in each `--env-file` and `EnvironmentFile` of this page. Never put a secret value in a chat, a commit, a pull request or a log.

## Access to the console

The console has a sign-in. Each browser, phone and Mac app pairs with the service once, then sends its own credential with each request. The service checks the credential of each request, from loopback too, so a process on the host needs a credential as well.

The first pairing comes from the host (step 11 of the install). After that, a signed-in device pairs the next one: in Settings, under Devices, choose "Pair a device". If you removed or lost each device, run `tiller pair` on the host again. `tiller devices list` and `tiller devices remove <id>` show and remove devices from the host.

A code works one time. It ends after 10 minutes. The link uses `PUBLIC_ORIGIN`, which must start with `https://`, or be `http://` on a loopback host (`127.0.0.1`, `[::1]` or `localhost`). The service refuses to start with an `http://` origin on any other host, because no browser would keep its session cookie.

The sign-in is a second wall inside the network gate, not a reason to open the service to the internet. So keep the network gate too:

- Keep `LISTEN_HOST` at its default, `127.0.0.1`. Then only a process on the host reaches the service.
- Put an authenticating reverse proxy in front of it, or a network ACL that lets in only the devices of the owner.
- Never expose the port of the service, or the proxy without its check, to the internet.
- When a machine that you do not trust with the console must reach the port, set `TRUSTED_PEERS`.

### The runs token and trusted peers

A machine that reaches the port of the service can send the listen address of the service as its Host and its Origin. The sign-in stops it unless it holds a credential, and `TRUSTED_PEERS` stops a stolen device credential that comes from another address.

- `TRUSTED_PEERS`: the IP addresses that may call every route, each with its proof, split by commas. Name the reverse proxy here when it runs on another machine. Loopback and `LISTEN_HOST` are always trusted. With no value, every address is trusted.
- `RUNS_API_TOKEN`: the bearer token of `tiller reminders`. Make it with `openssl rand -hex 32`. It must have at least 32 characters. With none, no route takes a token.

An address that is not on the list gets only these routes, and only with `Authorization: Bearer <RUNS_API_TOKEN>`. Every other route refuses the token from any address:

- `GET` and `POST /api/reminders`, `PATCH` and `DELETE /api/reminders/:id`
- `GET /api/machine`, the readings of the host
- `GET /api/push/devices`, the count of the devices with notifications on

The service reads the address from the connection, never from a header.

`tiller reminders` needs the token on the host too, because loopback does not prove the owner. Run it with the env file of the service, so both read the same value:

```
cd /srv/tiller/tiller
sudo -u tiller -H /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller reminders list
```

On another machine, put the token in a file that only its account can read, and name the file in `TILLER_RUNS_TOKEN_FILE`. Name the service in `TILLER_URL`. The value is then never on a command line.

## Update

Take a [backup](#backups) before each update: a migration does not go back. Then install the new release and restart:

```
cd /srv/tiller/tiller
sudo -u tiller cp package.json bun.lock /srv/tiller/data/
sudo -u tiller -H /usr/local/bin/bun add https://github.com/jrnxf/tiller/releases/download/v<new version>/jrnxf-tiller-<new version>.tgz
sudo systemctl restart tiller
curl -fsS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:3000/v1/info
```

The service stays up until the restart. At its start, the new version applies its migrations, then serves. Use the `LISTEN_HOST` and `LISTEN_PORT` of your env file in the check.

If `bun add` fails, or the new version does not answer, put the old version back:

```
cd /srv/tiller/tiller
sudo -u tiller cp /srv/tiller/data/package.json /srv/tiller/data/bun.lock .
sudo -u tiller -H /usr/local/bin/bun install --frozen-lockfile
sudo systemctl restart tiller
```

When the new version already applied a migration that the old one cannot read, also restore the backup.

A deploy tool can do the same steps: install the release in a new folder, switch to it, restart, and go back when `GET /v1/info` does not answer.

SIGTERM stops the service in about 10 seconds at most. A kill with no stop is safe too: the next start releases the jobs of the queue.

### From a version with the agents in code

A release after `v0.1.0-pre.38` runs no agents in code. Do these steps once.

1. Before the update, take `tiller check`, `tiller sandbox ensure` and a probe of `GET /api/agents` out of your deploy tooling. The two commands do not exist now. Use `GET /v1/info` as the probe.
2. Update. The service starts with the old env file: it ignores each key that it does not know. With an agents folder or `TILLER_AGENTS`, it logs one line that says that it does not read them.
3. When you do not plan to go back to an older version, remove these keys from the env file, or from the vault that writes it:

   - `TILLER_AGENTS`, `LIVE_RUN_LIMIT`, `PLAN_CEILING`, `AGENT_PLAN_USD_PER_WEEK`, `API_CREDIT_MONTHLY_USD`
   - `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `TICKETS_API_TOKEN`, `CLOUDFLARE_BUILDS_READ_TOKEN`
   - `SANDBOX_MEMORY_TOTAL_MB`, `SANDBOX_KEEP_DAYS`, `SANDBOX_INSTANCE`
   - Each key that starts with `SMTP_`, `MAIL_`, `GITHUB_` or `WEBHOOK_SECRET_`

4. Remove what the runs left in Podman, as the next section shows.

The database keeps the rows of the old runs, and `DATA_DIR` keeps their files. The service does not use a GitHub App now. Keep the App at GitHub when other software reads its webhook.

### Remove the containers, volumes and images of the old runs

The service does not use Podman now, and it does not remove what older versions made. The names start with `tiller-`, or with `agents-` up to `v0.1.0-pre.37`. Do this after step 3 of the last section: an older version needs these things. If a run has work that was not pushed, copy it out first. The work goes with the volume, and nothing brings it back.

1. Open a shell as the account that ran the old version:

   ```
   account='<the account that ran the old version>'
   sudo -u "$account" -H env XDG_RUNTIME_DIR=/run/user/$(id -u "$account") sh -c 'cd /tmp && exec sh'
   ```

2. List what goes. Read the lists before you go on. This step removes nothing.

   ```
   podman ps --all --format '{{.Names}}' | grep -E '^(tiller|agents)-(run|egress)-'
   podman volume ls --format '{{.Name}}' | grep -E '^(tiller|agents)-(run|scratch)-' | grep -vE '^(tiller|agents)-run-bench-'
   podman images --format '{{.Repository}}:{{.Tag}}' | grep -E '^localhost/(tiller|agents)-(sandbox|sandbox-ensure|profile):'
   ```

3. In the same shell, remove them in this order. Podman keeps a volume or an image that a container uses.

   ```
   podman ps --all --format '{{.Names}}' | grep -E '^(tiller|agents)-(run|egress)-' | xargs -r podman rm --force
   podman volume ls --format '{{.Name}}' | grep -E '^(tiller|agents)-(run|scratch)-' | grep -vE '^(tiller|agents)-run-bench-' | xargs -r podman volume rm
   podman images --format '{{.Repository}}:{{.Tag}}' | grep -E '^localhost/(tiller|agents)-(sandbox|sandbox-ensure|profile):' | xargs -r podman rmi
   ```

4. Run the lists of step 2 again. They must print nothing. The volumes with `run-bench-` in their name stay: they are the inputs of a benchmark, not the work of a run. The proxy image `docker.io/envoyproxy/envoy` and images with no tag can stay too. List them with `podman images`.

## Backups

Back up three things, and keep the copies on another machine. A copy on the same disk does not survive a lost disk.

- The database. It holds the copy of the threads, the automations, the paired devices and the phone subscriptions.
- The env file. It holds every secret. Keep its copy encrypted, for example in a password manager.
- The data folder (`DATA_DIR`). It holds the files of the threads.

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

To restore for real, stop the service. Drop the `tiller` database, and create it again with the `createdb` line of install step 4. Restore into it with the same `pg_restore` command and `--dbname=tiller`. Then start the service.

## Logs

The service writes to standard output and standard error. systemd sends both to the journal.

```
journalctl -u tiller --since "1 hour ago"
journalctl -u tiller -f
```

Configuration errors name the variable and never print a value. The history of an automation is on its page and in the database, not in the journal.

## Files of the threads

A paired runner sends the files that its threads name, and a device puts the files of a message for a runner ([hub copy spec](specs/hub-copy/spec.md), section 5.10). The service keeps them in `DATA_DIR/hub-files/<sha256>`, with mode 0600. One image can be 10 MiB, and one other file 50 MiB.

A put keeps `SANDBOX_MIN_FREE_DISK_GB` of the disk free. The default is 4, and 0 turns the check off. Under it, an upload fails with 507. A daily sweep deletes each file that no thread and no waiting or sent message names, 24h after its last put.

The files are part of the data folder, so the backup of the data folder holds them.

## Reset the database

Use this during development. Run each command as the account, in the folder of the app, with the env file. For example:

```
cd /srv/tiller/tiller
sudo -u tiller -H /usr/local/bin/bun --env-file=/srv/tiller/tiller.env ./node_modules/.bin/tiller reset
```

- `tiller reset` shows how many rows a reset deletes. It changes nothing.
- `tiller reset --yes` deletes the samples of the Machines page and the run history of an older version. The threads, the automations and the paired devices stay.
- `tiller reset --all --yes` deletes every table and the job queue, then applies the migrations again. Each device must pair again. Stop the service first. The command refuses while the service runs.

## Webhooks

An automation on a GitHub event needs no webhook: the runner reads GitHub with the GitHub CLI of its machine ([Automations](automations.md)). The repository also holds a receive path for webhooks: the Cloudflare Worker in `relay/`, the reader of its queue and the check of the signature. That path is parked. No part of the service reads it, so it needs no setup, and the `CLOUDFLARE_*` keys and `RELAY_POLL_SECONDS` do nothing. With them set, the service logs one line that says so. A partly set group stops the start.

## Not in this repository

- Provisioning of the host.
- The timer and the off-host copy of the backups.
- The systemd unit as a managed file, and a deploy to the host.
- The reverse proxy and the certificate.
