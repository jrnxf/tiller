// The environment of a git call that reaches a remote (runner issue 31). An
// agent can write the global git config, and many of its keys name a program
// that git runs at a push or a fetch: `credential.helper`, `core.sshCommand`,
// `core.askPass`, `url.<base>.insteadOf` with a remote helper, and more in
// later versions of git. So such a call reads no global and no system config.
// It runs in a fresh bare repository, so no config of the folder counts too.
//
// GitHub signs in with the `gh` login of the runner user only: no ssh key, no
// keychain, no askpass program and no `~/.netrc`. This is the owner's choice
// (2026-12-30).
import {
  formatRepository,
  type RepositoryName,
} from "@jrnxf/tiller/chat/protocol"
import { homedir } from "node:os"
import { join } from "node:path"

import { ownerTool } from "../system/tools"
import { ghLogin } from "./login"

/** The https URL of a GitHub repository, for each form of its remote. */
export function githubUrl(repository: RepositoryName): string {
  return `https://github.com/${formatRepository(repository)}.git`
}

/** `text` as one word of the shell, in quotes only when it needs them. */
export function shellWord(text: string): string {
  if (/^[\w./+-]+$/.test(text)) return text
  return `'${text.replaceAll("'", String.raw`'\''`)}'`
}

/**
 * The credential helper that `gh auth setup-git` writes, for the trusted
 * `gh`. Git runs it through the shell. It gets the real home folder back,
 * where the keychain is. The config folder of `gh` comes from `ghLogin`. It
 * throws a `MissingTool` with no trusted `gh`.
 */
function ghHelper(): string {
  const home = process.env.HOME ?? homedir()
  return `!HOME=${shellWord(home)} ${shellWord(ownerTool("gh"))} auth git-credential`
}

/**
 * The environment of git in the fresh bare repository `dir`. For `github`, it
 * makes the config folder of `gh` in `dir`, and the result can hold a token
 * (`ghLogin`), so it goes only to git.
 *
 * - `github`: the remote is a `githubUrl`, and `gh` signs in.
 * - `public`: a `githubUrl` with no login, for a fetch with no trusted `gh`.
 * - `other`: another remote, for a fetch only. It gets no credential helper,
 *   and `ssh` reads no config file: `~/.ssh/config` can name a command too.
 *
 * The config keys come after the `GIT_CONFIG_COUNT` keys of the runner's own
 * environment, which no agent sets. The empty `credential.helper` drops each
 * helper before it (gitcredentials(7)).
 */
export function networkEnv(
  dir: string,
  remote: "github" | "public" | "other",
): Record<string, string | undefined> {
  const helpers = remote === "github" ? ["", ghHelper()] : [""]
  const env: Record<string, string | undefined> = {
    ...(remote === "github" ? ghLogin(join(dir, "gh")) : {}),
    GIT_DIR: dir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    // Libcurl reads `.netrc` in the home folder before git asks a helper.
    HOME: dir,
    // Empty: git runs no askpass program, `SSH_ASKPASS` included.
    GIT_ASKPASS: "",
    ...(remote === "other" ? { GIT_SSH_COMMAND: "ssh -F /dev/null" } : {}),
    // No remote helper (`git-remote-<name>`) of a `<name>::` URL.
    GIT_ALLOW_PROTOCOL:
      process.env.GIT_ALLOW_PROTOCOL ?? "file:git:http:https:ssh",
  }
  let count = Number(process.env.GIT_CONFIG_COUNT) || 0
  for (const helper of helpers) {
    env[`GIT_CONFIG_KEY_${count}`] = "credential.helper"
    env[`GIT_CONFIG_VALUE_${count}`] = helper
    count += 1
  }
  env.GIT_CONFIG_COUNT = String(count)
  return env
}
