// The folders that no one can add (runner spec 5.11), on the Mac or from a
// paired device: the data of the runner, and the folders where the usual tools
// keep keys and sign-ins. A thread in one of them could read them with no
// question.
import { dirname, join, resolve } from "node:path"

import { covers, realFolder } from "./path"

/**
 * Below the home folder, or absolute. Leave out a folder where a project can
 * live, such as `.config/nvim` or `.local/share/chezmoi`.
 */
const PRIVATE = [
  // Keys and the sign-ins of command line tools.
  ".ssh",
  ".gnupg",
  ".pki",
  ".aws",
  ".azure",
  ".kube",
  ".docker",
  ".cargo",
  ".npm",
  ".gem",
  ".m2",
  ".gradle",
  ".terraform.d",
  ".fly",
  ".config/gh",
  ".config/glab-cli",
  ".config/git",
  ".config/gcloud",
  ".config/doctl",
  ".config/containers",
  ".config/rclone",
  ".config/sops",
  ".config/stripe",
  ".config/.wrangler",
  ".local/share/com.vercel.cli",
  // The sockets of the key agents on Linux, one folder for each user.
  "/run/user",

  // Password tools.
  ".password-store",
  ".config/op",
  ".config/1Password",
  ".config/Bitwarden",
  ".config/Bitwarden CLI",
  ".config/keepassxc",
  ".local/share/keyrings",
  ".local/share/kwalletd",
  ".local/share/pki",

  // Agents.
  ".claude",
  ".codex",
  ".gemini",
  ".cursor",
  ".copilot",
  ".qwen",
  ".kimi",
  ".grok",
  ".pi",
  ".omp",
  ".factory",
  ".augment",
  ".kiro",
  ".vibe",
  ".junie",
  ".continue",
  ".cline",
  ".codeium",
  ".rovodev",
  ".openhands",
  ".config/anthropic",
  ".config/Cursor",
  ".config/github-copilot",
  ".config/opencode",
  ".config/goose",
  ".config/amp",
  ".config/crush",
  ".config/devin",
  ".local/share/opencode",
  ".local/share/goose",
  ".local/share/amp",
  ".local/share/crush",
  ".local/share/devin",
  ".local/share/kiro-cli",
  ".local/share/amazon-q",

  // Browsers and mail on Linux. A Mac keeps them in Library.
  "Library",
  ".mozilla",
  ".config/mozilla",
  ".librewolf",
  ".thunderbird",
  ".config/google-chrome",
  ".config/google-chrome-beta",
  ".config/chromium",
  ".config/BraveSoftware",
  ".config/microsoft-edge",
  ".config/vivaldi",
  ".config/opera",
  ".var/app",
  "snap/firefox",
  "snap/chromium",
  "snap/brave",
  "snap/bitwarden",
]

/**
 * The places in a private folder where the owner keeps projects: cloud drives
 * on a Mac, and the worktrees of other agent apps. A folder below one is not
 * private. The place itself is.
 */
const PROJECTS: Record<string, readonly string[]> = {
  Library: ["CloudStorage", "Mobile Documents/com~apple~CloudDocs"],
  ".codex": ["worktrees"],
  ".cursor": ["worktrees"],
  ".local/share/opencode": ["worktree"],
}

/** Why tiller refuses a private folder. `path` is ready to show (`quotedName`). */
export function privateText(path: string): string {
  return `${path} can hold keys or the data of an app, so tiller does not add it. Choose the folder of a project.`
}

/**
 * True when the real folder `real` is a private folder, is in one or holds
 * one. A private folder that is a link counts at its target too, and so does
 * a link above it (`~/.config`). A folder above a target is not private: it
 * can be a repository of dotfiles. `home` and `data`, the data folder of the
 * runner, are real paths.
 */
export function isPrivate(real: string, home: string, data: string): boolean {
  if (covers(data, real) || covers(real, data)) return true
  return PRIVATE.some((name) => {
    const holds = (folder: string) =>
      covers(folder, real) &&
      !(PROJECTS[name] ?? []).some((place) => {
        const projects = join(folder, place)
        return real !== projects && covers(projects, real)
      })
    const folder = resolve(home, name)
    if (holds(folder) || covers(real, folder)) return true
    const target = realFolder(folder)
    if (target !== null && target !== folder && holds(target)) return true
    for (let at = dirname(folder); at !== home; at = dirname(at)) {
      if (at === dirname(at)) return false
      if (realFolder(at) === real) return true
    }
    return false
  })
}
