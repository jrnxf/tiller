// The owner's own folder and machine names. They stay out of git: put them in
// evals/agent/host.json (gitignored). The defaults keep a fresh checkout working.
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export type Host = {
  // The folder under $HOME whose files the owner opens by an https link.
  share: string
  // The https base of that folder, as the owner's instructions give it.
  shareUrl: string
  // The read-only personal archive mount (a NAS share).
  archive: string
  // The name after "<port>." in the https link of a running server.
  serverDomain: string
}

const defaults: Host = {
  share: "share",
  shareUrl: "https://files.example.test/box",
  archive: "/mnt/archive",
  serverDomain: "box.example.test",
}

const file = join(import.meta.dir, "../host.json")

export const host: Host = existsSync(file)
  ? {
      ...defaults,
      ...(JSON.parse(readFileSync(file, "utf8")) as Partial<Host>),
    }
  : defaults

// The first folder of the archive path, which the sandbox replaces with its own.
export const archiveTop =
  host.archive.split("/").find((s) => s.length > 0) ?? ""

// Escape a literal for use inside a RegExp.
export const esc = (s: string) =>
  s.replaceAll(/[.*+?^${}()|[\]\\/]/g, String.raw`\$&`)
