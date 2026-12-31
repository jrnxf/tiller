import { afterEach, expect, setSystemTime, test } from "bun:test"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { codexForSettings, codexUpdate, waitForCodexModels } from "./codex"

const folders: string[] = []

afterEach(() => {
  for (const path of folders.splice(0)) rmSync(path, { recursive: true })
})

/** A Codex that is a script. */
function script(text: string) {
  const folder = mkdtempSync(join(tmpdir(), "codex-"))
  folders.push(folder)
  const path = join(folder, "codex")
  writeFileSync(path, text, { mode: 0o755 })
  return { folder, path }
}

/** The status of the row of Codex, once a check ended. */
async function statusOf(path: string) {
  for (;;) {
    const { status } = codexForSettings(path)
    if (status?.checked) return status
    await Bun.sleep(10)
  }
}

// The bug: the runner refuses the interpreter of Codex, and Settings says to
// run `codex` to see why, but in a terminal that Codex starts normally.
test("only a Codex that ends by itself has a command that shows why", async () => {
  const { folder, path } = script("")
  writeFileSync(join(folder, "node"), "#!/bin/sh\nexit 0\n", { mode: 0o755 })
  writeFileSync(path, `#!${join(folder, "node")}\n`)
  const refused = await statusOf(path)
  expect(refused.problem).toContain("does not trust")
  expect(refused.command).toBeUndefined()

  const broken = script("#!/bin/sh\nexit 3\n")
  expect(await statusOf(broken.path)).toMatchObject({
    // It is not the first `codex` of the PATH, so the command names its path.
    command: `${broken.path} app-server`,
    toSee: true,
  })
})

// The bug: a new Codex thread during the check of Settings starts a second
// Codex, about 100 MB each, while the first one can answer both.
test("a new thread and Settings share the check of Codex that runs", async () => {
  const { folder, path } = script("")
  const starts = join(folder, "starts")
  writeFileSync(
    path,
    `#!/bin/sh\necho start >> '${starts}'\nsleep 0.3\nexit 3\n`,
  )
  const count = () => readFileSync(starts, "utf8").trim().split("\n").length
  try {
    await statusOf(path)
    expect(count()).toBe(1)
    // The next check of Settings is due.
    setSystemTime(new Date(Date.now() + 60_000))
    codexForSettings(path)
    await waitForCodexModels(path)
    expect(count()).toBe(2)
  } finally {
    setSystemTime()
  }
})

// The bug: Settings gives the npm command to an owner who installed Codex with
// Homebrew, so the owner gets a second Codex and the old one still runs.
test.each([
  [
    "/opt/homebrew/Caskroom/codex/0.120.0/codex",
    true,
    "brew upgrade --cask codex",
  ],
  [
    "/opt/homebrew/lib/node_modules/@openai/codex/bin/codex.js",
    true,
    "npm install -g --prefix /opt/homebrew @openai/codex@latest",
  ],
  // The command would fail, or the runner does not know how it got there.
  ["/usr/lib/node_modules/@openai/codex/bin/codex.js", false, null],
  ["/home/user/bin/codex", true, null],
])(
  "a Codex at %s has the update command of its installer",
  (file, can, line) => {
    expect(codexUpdate(file, () => can)).toBe(line)
  },
)
