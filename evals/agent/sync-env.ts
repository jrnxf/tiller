#!/usr/bin/env bun
// Copy the owner's live agent setup into an editable eval environment:
//
//   env/global/CLAUDE.md   the global instructions (~/.claude/CLAUDE.md)
//   env/skills/<name>/     every user skill (~/.claude/skills), links resolved
//   env/system/append.md   the T3 Code system prompt addition (from env-template/)
//   env/settings.json      project settings for the run (from env-template/, optional)
//   env/plugins.txt        plugin folders to load with --plugin-dir (optional)
//
//   bun evals/agent/sync-env.ts            make or refresh evals/agent/env
//   bun evals/agent/sync-env.ts env-b      make a second copy to edit and compare
//
// The environment is gitignored: it holds private instructions. Edit it freely,
// run the eval with --env, and port a change that wins back to its source.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"

const root = import.meta.dir
const target = resolve(root, process.argv[2] ?? "env")
const home = homedir()

if (existsSync(target)) Bun.spawnSync(["chmod", "-R", "u+w", target])
rmSync(target, { recursive: true, force: true })
mkdirSync(join(target, "global"), { recursive: true })
mkdirSync(join(target, "skills"), { recursive: true })

const globalMd = join(home, ".claude/CLAUDE.md")
if (existsSync(globalMd))
  cpSync(realpathSync(globalMd), join(target, "global/CLAUDE.md"))

let skills = 0
const skillDir = join(home, ".claude/skills")
for (const name of existsSync(skillDir) ? readdirSync(skillDir) : []) {
  if (name.startsWith(".")) continue
  const src = join(skillDir, name)
  if (!existsSync(join(src, "SKILL.md"))) continue
  cpSync(realpathSync(src), join(target, "skills", name), {
    recursive: true,
    dereference: true,
  })
  skills++
}

// Skills of installed plugins, without their hooks (a hook would reach the
// owner's real stores). The plugin name prefixes the folder: kb-note.
const installed = join(home, ".claude/plugins/installed_plugins.json")
const pluginSkills = (process.env.EVAL_PLUGIN_SKILLS ?? "kb,rally").split(",")
if (existsSync(installed)) {
  const data = (await Bun.file(installed).json()) as {
    plugins?: Record<string, { installPath?: string }[]>
  }
  for (const [key, entries] of Object.entries(data.plugins ?? {})) {
    const plugin = key.split("@")[0] ?? ""
    if (!pluginSkills.includes(plugin)) continue
    const dir = join(entries[0]?.installPath ?? "", "skills")
    if (!existsSync(dir)) continue
    for (const name of readdirSync(dir)) {
      if (!existsSync(join(dir, name, "SKILL.md"))) continue
      if (existsSync(join(target, "skills", name))) continue
      cpSync(join(dir, name), join(target, "skills", `${plugin}-${name}`), {
        recursive: true,
        dereference: true,
      })
      skills++
    }
  }
}

cpSync(join(root, "env-template"), target, { recursive: true })
// Nix store copies are read-only. Make the copy editable.
Bun.spawnSync(["chmod", "-R", "u+w", target])
console.log(
  `env ready at ${target}: global CLAUDE.md, ${skills} skills, system/append.md`,
)
