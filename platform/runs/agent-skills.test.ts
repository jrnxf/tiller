import { expect, test } from "bun:test"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { placeAgentSkills, readAgentSkill } from "./agent-skills"
import { createFakeSandbox } from "@/platform/sandbox/fake"

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const spec = {
  image: "tiller-sandbox:test",
  limits: { memoryMb: 512, cpus: 1, pids: 64, diskMb: 1024 },
  skills: true,
}

// Bug: a script of a skill lost its executable bit in the sandbox, so the
// command that the skill gives failed with "Permission denied" in the run.
// And `claude` finds the plugin only by its manifest at the root of the set.
test("a skill goes into the set as plugin shared with its executable bit, and a changed set gets a new path", async () => {
  const folder = mkdtempSync(join(tmpdir(), "agent-skills-"))
  try {
    mkdirSync(join(folder, "tdd", "scripts"), { recursive: true })
    writeFileSync(
      join(folder, "tdd", "SKILL.md"),
      "---\nname: tdd\ndescription: x\n---\n",
    )
    writeFileSync(join(folder, "tdd", "scripts", "run.sh"), "echo hi\n")
    chmodSync(join(folder, "tdd", "scripts", "run.sh"), 0o755)
    const tdd = await readAgentSkill(folder, "tdd")

    const sandbox = createFakeSandbox()
    await sandbox.create("run-1", spec)
    const plugin = await placeAgentSkills(sandbox, "run-1", [tdd])
    expect(plugin?.path).toMatch(/^\/run\/skills\/[0-9a-f]{64}$/)
    expect(plugin?.listed).toEqual(["shared:tdd"])
    const set = sandbox.skillSet("run-1")
    expect(set?.path).toBe(plugin?.path)
    expect(
      set?.files.map((file) => [file.path, file.executable, text(file.bytes)]),
    ).toEqual([
      [".claude-plugin/plugin.json", false, '{"name":"shared"}\n'],
      ["skills/tdd/scripts/run.sh", true, "echo hi\n"],
      ["skills/tdd/SKILL.md", false, "---\nname: tdd\ndescription: x\n---\n"],
    ])

    writeFileSync(join(folder, "tdd", "scripts", "run.sh"), "echo bye\n")
    const changed = await readAgentSkill(folder, "tdd")
    const again = await placeAgentSkills(sandbox, "run-1", [changed])
    expect(again?.path).not.toBe(plugin?.path)
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
