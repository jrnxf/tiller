// The config that the `gh` calls of the runner read. Each call gets a new
// config folder in the data folder, with only what the runner sets, so no
// setting of the owner's `gh` changes how the runner reaches GitHub. The
// sign-in stays the owner's. It is read again for each call, so a new
// sign-in or an account switch counts at once.
//
// `gh` keeps a login in one of these places, and looks in this order:
// - `GH_TOKEN` or `GITHUB_TOKEN`: the child gets it with the environment.
// - A token in the plain text of `hosts.yml`: the child gets it as
//   `GH_TOKEN`. The runner writes it to no file, argument or log.
// - The keychain of the system, under the host and the account name: the new
//   folder names the account, and `gh` reads its token there itself.
import { mkdirSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

import { readSmallFile } from "../launchd/starts"
import { GitError } from "./git"

type Env = Record<string, string | undefined>

/** The host of the login. */
const HOST = "github.com"

/** The largest `hosts.yml` that the runner reads. A real one is under 1KB. */
const HOSTS_LIMIT_BYTES = 64 * 1024

/**
 * `version` stops an older `gh` from a migration of the folder. With no
 * telemetry setting, `gh` would send some against the choice of the owner.
 */
const CONFIG = "version: 1\ntelemetry: disabled\n"

/** The config folder of the owner's `gh`, found as `gh` finds it. */
export function ownerGhFolder(home = homedir(), env: Env = process.env) {
  return resolve(
    env.GH_CONFIG_DIR ||
      join(env.XDG_CONFIG_HOME || join(home, ".config"), "gh"),
  )
}

/**
 * Makes the config folder of the owner's `gh` when it is missing, as `gh`
 * does at a sign-in. No Claude thread can write there. On Linux its sandbox
 * puts a device in the place of a denied folder that is missing, and `gh`
 * then stops at its start, also with a `GH_TOKEN`.
 */
export function makeOwnerGhFolder() {
  if (process.platform !== "linux") return
  try {
    mkdirSync(ownerGhFolder(), { recursive: true, mode: 0o700 })
  } catch (error) {
    console.error("The config folder of gh could not be made.", error)
  }
}

/** The value at `keys` in parsed YAML, or undefined. */
function at(value: unknown, ...keys: string[]): unknown {
  let found = value
  for (const key of keys) {
    if (typeof found !== "object" || found === null) return undefined
    if (!Object.hasOwn(found, key)) return undefined
    found = (found as Record<string, unknown>)[key]
  }
  return found
}

function textAt(value: unknown, ...keys: string[]): string | null {
  const found = at(value, ...keys)
  return typeof found === "string" && found !== "" ? found : null
}

type Login = { user: string | null; token: string | null }

const NO_LOGIN: Login = { user: null, token: null }

/** The account and the plain-text token of the owner's `hosts.yml`. */
function ownerLogin(env: Env): Login {
  const path = join(ownerGhFolder(env.HOME || homedir(), env), "hosts.yml")
  let hosts: unknown
  try {
    // `follow`: a dotfiles checkout can hold the real file.
    hosts = Bun.YAML.parse(
      readSmallFile(path, HOSTS_LIMIT_BYTES, { follow: true }) ?? "",
    )
  } catch {
    // Not YAML: `gh` cannot read it too, so there is no login. The error can
    // quote the file, so it goes nowhere.
    return NO_LOGIN
  }
  const user = textAt(hosts, HOST, "user")
  return {
    user,
    token:
      textAt(hosts, HOST, "oauth_token") ??
      // A login that expires has its token only here.
      (user === null
        ? null
        : textAt(
            hosts,
            HOST,
            "users",
            user,
            "refreshable_oauth_token",
            "access_token",
          )),
  }
}

/**
 * Makes the config folder `dir`, and gives the environment that makes `gh`
 * read it and sign in as the owner. `env` is the environment of the call.
 * The caller removes the folder after the call. `GH_TOKEN` can be in the
 * result, so the result goes only to a child process. It throws a `GitError`
 * when it cannot write the folder.
 */
export function ghLogin(
  dir: string,
  env: Env = process.env,
): Record<string, string> {
  const own = { GH_CONFIG_DIR: dir }
  const inEnv = Boolean(env.GH_TOKEN || env.GITHUB_TOKEN)
  const { user, token } = inEnv ? NO_LOGIN : ownerLogin(env)
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    writeFileSync(join(dir, "config.yml"), CONFIG, { mode: 0o600 })
    if (token === null && user !== null) {
      // JSON is YAML, with each name quoted.
      const hosts = { [HOST]: { user, users: { [user]: null } } }
      writeFileSync(join(dir, "hosts.yml"), JSON.stringify(hosts), {
        mode: 0o600,
      })
    }
  } catch {
    throw new GitError(
      "The runner could not write the config of `gh` in its data folder.",
    )
  }
  return token === null ? own : { ...own, GH_TOKEN: token }
}
