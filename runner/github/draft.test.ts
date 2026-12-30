// The test of the draft (owner git issue 04): a draft of a patch over the
// cap, in a git repository of its own in a temp folder.

import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { CUT_MARK, DRAFT_CAPS, draftGit } from "./draft"

const folders: string[] = []

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

function git(cwd: string, ...args: string[]) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  if (run.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${run.stderr.toString()}`)
  }
}

// Bug: a large lock file sent a prompt past the cap, a slow and costly
// call, or the cut was silent, and the owner did not know which file the
// model never read.
test("the draft prompt passes the cap or hides the cut", async () => {
  const folder = mkdtempSync(join(tmpdir(), "runner-draft-"))
  folders.push(folder)
  git(folder, "init", "-q", "-b", "main")
  writeFileSync(join(folder, "a.txt"), "a\n")
  git(folder, "add", ".")
  git(folder, "commit", "-q", "-m", "First")
  git(folder, "switch", "-q", "-c", "feat")
  writeFileSync(join(folder, "a.txt"), "a, fixed\n")
  // Over the cap of a commit patch, in a new file: it is read with no blob.
  writeFileSync(join(folder, "lock.json"), "x\n".repeat(40_000))

  const prompts: string[] = []
  const draft = await draftGit(
    {
      id: crypto.randomUUID(),
      thread: crypto.randomUUID(),
      type: "git.draft",
      kind: "commit",
      paths: ["a.txt", "lock.json"],
    },
    { folder },
    async ({ prompt }) => {
      prompts.push(prompt)
      return { subject: "Fix a", body: "" }
    },
  )

  const patch = prompts[0]
    ?.split("Patch:\n")[1]
    ?.split("\n</repository-data>")[0]
  expect(patch).toContain("a, fixed")
  expect(patch).toEndWith(CUT_MARK)
  expect(patch?.length).toBeLessThanOrEqual(DRAFT_CAPS.commit.patch)
  expect(draft).toMatchObject({
    state: "ready",
    subject: "Fix a",
    cut: ["lock.json"],
  })
})
