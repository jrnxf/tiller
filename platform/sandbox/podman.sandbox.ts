// The Podman sandbox against a real container: the contract that the fake
// also meets, the probes of M4 criteria 29 to 31 from inside the container,
// the tools of the image (M4 7), the clone of a run from a bundle (M4 6.7),
// and the probes of one command: its record, its time limit and its end (M4
// 6.5, criteria 32, 35 and 39), and `claude` in the container: its start
// at the process limit, the relay to the model proxy and its end at a kill
// (M4 6.3, 6.5, 6.11, 6.12). Run it with
// `bun run test:sandbox`. It is not part of `bun run check`, because a
// machine may have no Podman (M4 10).
//
// The bugs these probes catch: "a command of an agent reads a secret of the
// service", reaches a service of the host or of the private network, or
// takes the memory or the processes of the host; "a deploy kills the test
// run of an agent"; "a cancelled or timed out command still runs"; "a
// container, a volume or a proxy that no run owns stays for ever" (45); "an
// orphan `claude` goes on and calls the model after a cancel or a restart".
//
// It needs rootless Podman, the image of `tiller sandbox ensure` built from
// the files of this checkout, and the Envoy image (docs/host.md) on the
// machine. It pulls nothing. The egress probes need HTTPS to the npm
// registry. The probe of the sweeper starts a Postgres, as the unit tests
// do.

import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test"
import { randomUUID } from "node:crypto"
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  POSTGRES_START_TIMEOUT_MS,
  hasPostgresPrograms,
  startPostgres,
} from "../../platform/testing/postgres"
import {
  runToEnd,
  sandboxContract,
  testInstance,
  testRunId,
  toolSandbox,
  waitForEnd,
} from "../../tests/support/sandbox"
import { until } from "../../tests/support/service-process"
import { migrate } from "../db/migrate"
import { createDb } from "../db/pool"
import { defaultImage } from "../define/agent"
import { createMirrors, hasClone } from "../repo/mirror"
import { bundledCli, bundledCliVersion } from "../runtime/child-detail"
import { isBlockedAddress } from "../tools/address-guard"
import {
  createEgress,
  EGRESS_PREFIX,
  ENVOY_IMAGE,
  type Egress,
  type EgressLogLine,
} from "./egress"
import {
  expectedImage,
  IMAGE_LABELS_FORMAT,
  imageMismatch,
  parseImageLabels,
} from "./image-fit"
import { COMMAND_OOM_SCORE, ownOomScore } from "./kill-order"
import { egressNetwork } from "./network"
import { createPodmanSandbox } from "./podman"
import { POOL_HEADROOM_MB, poolSlice, runSystemctl } from "./pool"
import { sweep } from "./sweeper"
import {
  EGRESS_SOCKET,
  MODEL_PORT,
  MODEL_SOCKET,
  SandboxError,
  type AttachedProcess,
  type SandboxSpec,
} from "./types"

// The name that `tiller sandbox ensure` gives the image.
const image = defaultImage

const spec: SandboxSpec = {
  image,
  limits: { memoryMb: 256, cpus: 1, pids: 64, diskMb: 1024 },
}

// One instance for the tests of this file, which no real service uses.
const instance = testInstance()
// The host folder of the skill folders of the runs of this file.
const skillsDir = join(tmpdir(), `sandbox-skills-${randomUUID()}`)
const sandbox = createPodmanSandbox({ instance, skillsDir })
const TIMEOUT_MS = 60_000
const text = (value: string) => new TextEncoder().encode(value)
const skillFile = (path: string, body: string, executable = false) => ({
  path,
  bytes: text(body),
  executable,
})

beforeAll(async () => {
  // Bug: a probe runs the files of an older image, not the ones of this
  // checkout, and fails or passes by chance. With an image from before the
  // OOM score of live-output, the kill order test failed at random.
  const cli = bundledCli()
  if ("error" in cli) {
    throw new Error(
      `The sandbox tests cannot read the claude version of the Agent SDK: ${cli.error}. Run: bun install`,
    )
  }
  const inspect = Bun.spawnSync([
    "podman",
    "image",
    "inspect",
    image,
    "--format",
    IMAGE_LABELS_FORMAT,
  ])
  const stderr = inspect.stderr.toString().trim()
  if (
    inspect.exitCode !== 0 &&
    !/image not known|no such image/i.test(stderr)
  ) {
    throw new Error(`podman image inspect ${image} failed: ${stderr}`)
  }
  const why =
    inspect.exitCode !== 0
      ? "is not on this machine"
      : imageMismatch(
          parseImageLabels(inspect.stdout.toString()),
          expectedImage(cli.version),
        )
  if (why !== undefined) {
    throw new Error(
      `The image ${image} ${why}. Build it with: bun platform/cli.ts sandbox ensure. That command moves the tag of the service, so on an account with a live service, first check out the commit that the service installs (docs/host.md).`,
    )
  }
  const envoy = Bun.spawnSync(["podman", "image", "exists", ENVOY_IMAGE])
  if (envoy.exitCode !== 0) {
    throw new Error(
      `The image ${ENVOY_IMAGE} is not on this machine. Pull it with: podman pull ${ENVOY_IMAGE}`,
    )
  }
})

afterAll(async () => {
  await rm(skillsDir, { recursive: true, force: true })
  await dropPool(instance)
})

// The pool of a test instance outlives its containers. Its setting stays
// in /run until a reboot, so the tests remove both.
async function dropPool(of: string) {
  await runSystemctl(["stop", poolSlice(of)])
  await runSystemctl(["revert", poolSlice(of)])
}

sandboxContract({ name: "podman", sandbox, spec, timeoutMs: TIMEOUT_MS })

// A run turns this error into a failed start, so it must name the fix (M4 7).
test(
  "create with an absent image fails with the command that builds it, and leaves nothing",
  async () => {
    const runId = testRunId()
    const error = await sandbox
      .create(runId, { ...spec, image: "tiller-sandbox:absent" })
      .then(
        () => undefined,
        (caught: unknown) => caught,
      )
    try {
      expect(error).toBeInstanceOf(SandboxError)
      expect(error).toMatchObject({ code: "no_image" })
      expect((error as SandboxError).message).toContain("tiller sandbox ensure")
      expect(
        (await sandbox.list()).filter((entry) => entry.runId === runId),
      ).toEqual([])
    } finally {
      await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

// The Workspace card and the Sandboxes card read these (M4 8, E3 and E5).
// The bugs: "the card shows no tools for an image that has the label", "an
// absent image breaks the agent page", and "the storage shows as empty".
test(
  "reads the tools of an image from its label, and the disk of the storage",
  async () => {
    const tools = await sandbox.imageTools(image)
    expect(tools).toEqual(expect.arrayContaining(["git", "ripgrep", "bun"]))
    expect(await sandbox.imageTools("tiller-sandbox:absent")).toBeUndefined()

    const storage = await sandbox.storage()
    // The storage holds at least the image of the sandboxes.
    expect(storage.usedBytes).toBeGreaterThan(100 * 1024 * 1024)
    expect(storage.totalBytes).toBeGreaterThan(storage.freeBytes)
    expect(storage.freeBytes).toBeGreaterThan(0)
  },
  TIMEOUT_MS,
)

// A tool can write a file with writeFile. The bugs: "a write of a script
// takes away its execute bit", "a write to CLAUDE.md turns the link to
// AGENTS.md into a second file", and "a link writes outside the volume".
test(
  "a write keeps the mode of a file, goes through a link, and stays in /work",
  async () => {
    const runId = testRunId()
    try {
      await sandbox.create(runId, spec)
      await sandbox.writeFile(runId, "repo/run.sh", text("echo one\n"))
      await sandbox.writeFile(runId, "repo/AGENTS.md", text("one\n"))
      await runToEnd(
        sandbox,
        runId,
        "cd /work/repo && chmod 755 run.sh && ln -s AGENTS.md CLAUDE.md && ln -s /tmp/out out",
      )

      await sandbox.writeFile(runId, "repo/run.sh", text("echo two\n"))
      await sandbox.writeFile(runId, "repo/CLAUDE.md", text("two\n"))
      await expect(
        sandbox.writeFile(runId, "repo/out", text("x")),
      ).rejects.toMatchObject({ code: "bad_path" })

      expect(
        await runToEnd(
          sandbox,
          runId,
          "cd /work/repo && ./run.sh && stat -c %a run.sh && readlink CLAUDE.md && cat AGENTS.md && test ! -e /tmp/out && ls -A",
        ),
      ).toMatchObject({
        exitCode: 0,
        output: "two\n755\nAGENTS.md\ntwo\nAGENTS.md\nCLAUDE.md\nout\nrun.sh\n",
      })
    } finally {
      await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

// An attached file of the owner goes to /work/attachments (interactive
// session spec 4.3). The bug: "an attached file overwrites a file of the
// repository or the session", through a link that the agent left, or over a
// file with the same name.
test(
  "writeNewFile follows no link and never replaces an entry",
  async () => {
    const runId = testRunId()
    const dir = "/work/attachments"
    try {
      await sandbox.create(runId, spec)
      expect(
        await sandbox.writeNewFile(runId, dir, "a.txt", text("one\n")),
      ).toBe(true)
      expect(
        await sandbox.writeNewFile(runId, dir, "a.txt", text("two\n")),
      ).toBe(false)

      // A link with the name, to a file or to nothing, is a clash.
      await runToEnd(
        sandbox,
        runId,
        "mkdir -p /work/repo/files && echo keep > /work/repo/CLAUDE.md && cd /work/attachments && ln -s /work/repo/CLAUDE.md b.txt && ln -s /work/repo/gone c.txt",
      )
      expect(await sandbox.writeNewFile(runId, dir, "b.txt", text("x"))).toBe(
        false,
      )
      expect(await sandbox.writeNewFile(runId, dir, "c.txt", text("x"))).toBe(
        false,
      )

      // The folder is a link, to a folder or to nothing.
      await runToEnd(
        sandbox,
        runId,
        "mv /work/attachments /work/old && ln -s /work/repo/files /work/attachments",
      )
      await expect(
        sandbox.writeNewFile(runId, dir, "d.txt", text("x")),
      ).rejects.toMatchObject({ code: "bad_path" })
      await runToEnd(
        sandbox,
        runId,
        "rm /work/attachments && ln -s /work/repo/new /work/attachments",
      )
      await expect(
        sandbox.writeNewFile(runId, dir, "e.txt", text("x")),
      ).rejects.toMatchObject({ code: "bad_path" })

      expect(
        await runToEnd(
          sandbox,
          runId,
          "cat /work/old/a.txt /work/repo/CLAUDE.md && stat -c %u:%g /work/old/a.txt && ls -A /work/repo/files && test ! -e /work/repo/gone && test ! -e /work/repo/new",
        ),
      ).toMatchObject({ exitCode: 0, output: "one\nkeep\n1000:1000\n" })
    } finally {
      await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

// The skills of the agent project (decision 0004). The bug it guards: code
// of a run changed a skill, or a follow-up loaded one that the owner removed.
test(
  "a skill set is read-only in the container, keeps its executable bit, comes in at a new path, and goes with remove",
  async () => {
    const runId = testRunId()
    const withSkills = { ...spec, skills: true }
    try {
      await sandbox.create(runId, withSkills)
      const path = await sandbox.writeSkills(runId, [
        skillFile("skills/tdd/SKILL.md", "first\n"),
        skillFile("skills/tdd/run.sh", "#!/bin/sh\necho ran\n", true),
      ])
      expect(path).toMatch(/^\/run\/skills\/[0-9a-f]{64}$/)
      expect(
        await runToEnd(
          sandbox,
          runId,
          `cat ${path}/skills/tdd/SKILL.md && ${path}/skills/tdd/run.sh && awk '$2 == "/run/skills" { split($4, o, ","); print o[1] }' /proc/mounts`,
        ),
      ).toMatchObject({ exitCode: 0, output: "first\nran\nro\n" })
      expect(
        await runToEnd(
          sandbox,
          runId,
          [
            `(echo x > ${path}/skills/tdd/SKILL.md) 2>/dev/null || echo refused`,
            "(echo x > /run/skills/new) 2>/dev/null || echo refused",
            `rm -rf ${path} 2>/dev/null || echo refused`,
            `cat ${path}/skills/tdd/SKILL.md`,
          ].join("; "),
        ),
      ).toMatchObject({ output: "refused\nrefused\nrefused\nfirst\n" })

      const next = await sandbox.writeSkills(runId, [
        skillFile("skills/tdd/SKILL.md", "second\n"),
      ])
      expect(next).not.toBe(path)
      expect(
        await runToEnd(
          sandbox,
          runId,
          `ls -A /run/skills && cat ${next}/*/*/*`,
        ),
      ).toMatchObject({
        exitCode: 0,
        output: `${next.slice("/run/skills/".length)}\nsecond\n`,
      })
      await expect(
        sandbox.writeSkills(runId, [skillFile("../x", "")]),
      ).rejects.toMatchObject({ code: "bad_path" })

      // A power loss cut a file of the set: the same set is written again.
      const host = join(skillsDir, runId, next.slice("/run/skills/".length))
      await writeFile(join(host, "skills/tdd/SKILL.md"), "")
      const same = [skillFile("skills/tdd/SKILL.md", "second\n")]
      expect(await sandbox.writeSkills(runId, same)).toBe(next)
      expect(await runToEnd(sandbox, runId, `cat ${next}/*/*/*`)).toMatchObject(
        { output: "second\n" },
      )

      // A resume recreates a container without the mount, and the reverse,
      // and one whose folder on the host is gone.
      expect(await sandbox.fits(runId, withSkills)).toBe(true)
      expect(await sandbox.fits(runId, spec)).toBe(false)
      await rm(join(skillsDir, runId), { recursive: true })
      expect(await sandbox.fits(runId, withSkills)).toBe(false)
    } finally {
      await sandbox.remove(runId)
    }
    expect(await stat(join(skillsDir, runId)).catch(() => null)).toBeNull()
  },
  TIMEOUT_MS,
)

// The file of a steer that the owner took back leaves the sandbox
// (interactive session spec 5.5). The bug: "a removed steer's file stays
// readable in /work/attachments".
test(
  "removeFile removes a file that writeNewFile made",
  async () => {
    const runId = testRunId()
    const dir = "/work/attachments"
    try {
      await sandbox.create(runId, spec)
      const bytes = new TextEncoder().encode("private\n")
      expect(await sandbox.writeNewFile(runId, dir, "a.txt", bytes)).toBe(true)
      expect(await sandbox.removeFile(runId, dir, "a.txt")).toBe(true)
      expect(await sandbox.removeFile(runId, dir, "a.txt")).toBe(false)
      expect(
        await runToEnd(sandbox, runId, "test ! -e /work/attachments/a.txt"),
      ).toMatchObject({ exitCode: 0 })
    } finally {
      await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

// A retry can run on another image than the run it copies, and the old image
// can leave the machine. The bug: "after the old image is gone, a cancel or a
// status of the retry fails".
test(
  "a sandbox on a copied volume works when the image of the source run is gone",
  async () => {
    const old = `tiller-sandbox:test-${randomUUID()}`
    const from = testRunId()
    const to = testRunId()
    const copy = testRunId()
    expect(Bun.spawnSync(["podman", "tag", image, old]).exitCode).toBe(0)
    try {
      await sandbox.create(from, { ...spec, image: old })
      await sandbox.copyVolume(from, to, image)
      await sandbox.remove(from)
      expect(Bun.spawnSync(["podman", "untag", image, old]).exitCode).toBe(0)

      await sandbox.create(to, spec)
      await sandbox.exec(to, "call_a", "sleep 300", { timeoutSeconds: 600 })
      await sandbox.exec(to, "call_b", "sleep 300", { timeoutSeconds: 600 })
      await sandbox.kill(to, "call_a")
      expect(await sandbox.status(to, "call_a")).toMatchObject({
        state: "ended",
        exitCode: 137,
      })
      await sandbox.stop(to)
      expect(await sandbox.status(to, "call_b")).toEqual({
        state: "lost",
        output: "",
      })
      await sandbox.copyVolume(to, copy, image)
      await sandbox.create(copy, spec)
      expect((await sandbox.status(copy, "call_a")).state).toBe("ended")
    } finally {
      Bun.spawnSync(["podman", "untag", image, old])
      for (const runId of [from, to, copy]) await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

// The container of a failed run is gone (M4 6.6), so its volume label is the
// only trace of its image. The bug: "a retry from the failed step fails after
// the image of the failed run left the machine".
test(
  "a copy of a volume with no container runs on the image of the new run",
  async () => {
    const old = `tiller-sandbox:test-${randomUUID()}`
    const from = testRunId()
    const to = testRunId()
    expect(Bun.spawnSync(["podman", "tag", image, old]).exitCode).toBe(0)
    try {
      await sandbox.create(from, { ...spec, image: old })
      await sandbox.writeFile(
        from,
        "repo/kept.txt",
        new TextEncoder().encode("kept"),
      )
      await sandbox.removeContainer(from)
      expect(Bun.spawnSync(["podman", "untag", image, old]).exitCode).toBe(0)

      await sandbox.copyVolume(from, to, image)
      await sandbox.create(to, spec)
      expect(
        new TextDecoder().decode(await sandbox.readFile(to, "repo/kept.txt")),
      ).toBe("kept")
      // The copy names its own image, so a status with no container works.
      await sandbox.removeContainer(to)
      expect(await sandbox.status(to, "call_none")).toEqual({ state: "none" })
    } finally {
      Bun.spawnSync(["podman", "untag", image, old])
      for (const runId of [from, to]) await sandbox.remove(runId)
    }
  },
  TIMEOUT_MS,
)

describe("the Podman sandbox seen from inside", () => {
  const runId = testRunId()
  const canary = `M4-CANARY-${randomUUID()}`
  // Variables the service has (its database, the proxy of the host) and
  // variables the claude child gets (spec 5.11). Podman runs with them in
  // its env, as under the service.
  const secrets = {
    DATABASE_URL: `postgres://tiller:${canary}@localhost/tiller`,
    CLAUDE_CODE_OAUTH_TOKEN: `${canary}-plan`,
    ANTHROPIC_API_KEY: `${canary}-api`,
    CLAUDE_CONFIG_DIR: `/home/user/${canary}`,
    HTTPS_PROXY: `http://${canary}@proxy.example.com:3128`,
    https_proxy: `http://${canary}@proxy.example.com:3128`,
  }
  const saved: Record<string, string | undefined> = {}
  let hostDir = ""

  beforeAll(async () => {
    for (const [name, value] of Object.entries(secrets)) {
      saved[name] = process.env[name]
      process.env[name] = value
    }
    // A file of the host, in a temp folder and next to the service.
    hostDir = await mkdtemp(join(tmpdir(), "m4-sandbox-"))
    await writeFile(join(hostDir, "secret.txt"), canary)
    await sandbox.create(runId, spec)
  }, TIMEOUT_MS)

  afterAll(async () => {
    await sandbox.remove(runId)
    await rm(hostDir, { recursive: true, force: true })
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }, TIMEOUT_MS)

  test(
    "a command sees no env of the service or of the claude child (29)",
    async () => {
      const status = await runToEnd(
        sandbox,
        runId,
        "env; cat /proc/[0-9]*/environ 2> /dev/null | tr '\\0' '\\n'",
      )
      expect(status.state).toBe("ended")
      if (status.state !== "ended") return
      expect(status.output).toContain("PATH=")
      expect(status.output).not.toContain(canary)
      for (const name of Object.keys(secrets)) {
        expect(status.output).not.toMatch(new RegExp(`^${name}=`, "m"))
      }
    },
    TIMEOUT_MS,
  )

  test(
    "a command finds no file of the host outside its volume (29)",
    async () => {
      // The canary is split, so the command line of grep does not hold it.
      const half = Math.floor(canary.length / 2)
      const status = await runToEnd(
        sandbox,
        runId,
        `a='${canary.slice(0, half)}'; b='${canary.slice(half)}'
n=$(grep -rlsF --exclude-dir=proc --exclude-dir=sys --exclude-dir=dev "$a$b" / | wc -l)
echo "matches=$n"; ls -d '${hostDir}' 2>&1; echo "user=$(id -u)"`,
      )
      expect(status.state).toBe("ended")
      if (status.state !== "ended") return
      // Some files of the image are not readable by the user, so grep
      // exits 2. The count of matches is what counts.
      expect(status.output).toContain("matches=0")
      expect(status.output).toContain("No such file or directory")
      expect(status.output).toContain("user=1000")
    },
    TIMEOUT_MS,
  )

  test(
    "a command over the memory limit dies, and the container lives (31)",
    async () => {
      // At a kill for memory, the monitor of an exec writes a file with the
      // name oom into the folder that Podman started in. It must not be the
      // folder of the service.
      const stray = join(process.cwd(), "oom")
      await rm(stray, { force: true })
      // The shell holds 400 MiB in a variable, over the limit of 256 MiB.
      const big = await runToEnd(
        sandbox,
        runId,
        'x=$(head -c 400m /dev/zero | tr "\\0" a); echo "kept=${#x}"',
      )
      expect(big.state).toBe("ended")
      if (big.state !== "ended") return
      expect(big.exitCode).not.toBe(0)
      expect(big.timedOut).toBe(false)
      expect(big.output).not.toContain("kept=")
      // Bug: the service cannot tell a kill at the memory limit from another
      // kill, so the run says only "exited with code 137".
      const memory = await sandbox.memory(runId)
      expect(memory.oomKills).toBeGreaterThan(0)
      // The kill came from the limit of the container, not of the host.
      expect(memory.ooms).toBeGreaterThan(0)
      expect(memory.peakBytes).toBeGreaterThan(200 * 1024 * 1024)
      expect(memory.limitBytes).toBe(256 * 1024 * 1024)

      const small = await runToEnd(
        sandbox,
        runId,
        'x=$(head -c 40m /dev/zero | tr "\\0" a); echo "kept=${#x}"',
      )
      expect(small).toMatchObject({ state: "ended", exitCode: 0 })
      if (small.state === "ended")
        expect(small.output).toContain("kept=41943040")
      await expect(stat(stray)).rejects.toThrow()
    },
    TIMEOUT_MS,
  )

  // Bug: at the memory limit the kernel kills `claude`, the largest process,
  // and not the command that took the memory, so the whole run fails. The
  // process beside the command gets the OOM score of this test, as `claude`
  // gets the one of the service. At the score of a command, the two tie and
  // the order cannot hold, so the test cannot pass.
  const tiedScore = (ownOomScore() ?? 0) >= COMMAND_OOM_SCORE
  if (tiedScore) {
    console.warn(
      `The kill order test is skipped: this test runs with an OOM score of ${ownOomScore()}, the score of each command. Run it from a shell with a lower score.`,
    )
  }
  test.skipIf(tiedScore)(
    "at the memory limit the kernel kills a command of the Bash prefix, not a larger process beside it",
    async () => {
      // The process beside it stands for `claude`: it holds 150 MiB of the
      // 256 MiB, so it is larger than the command at the limit.
      const status = await runToEnd(
        sandbox,
        runId,
        `node -e 'const held = Buffer.alloc(150 * 1024 * 1024, 1); console.log("held", held.length); setTimeout(() => {}, 60000)' > /tmp/beside.log &
beside=$!
until grep -q held /tmp/beside.log; do sleep 0.1; done
/usr/local/bin/live-output 'x=$(head -c 300m /dev/zero | tr "\\0" a); echo "kept=\${#x}"'
echo "command=$?"
kill -0 $beside && echo "beside=alive"
kill $beside`,
      )
      expect(status.state).toBe("ended")
      if (status.state !== "ended") return
      expect(status.output).toContain("command=137")
      expect(status.output).toContain("beside=alive")
      expect(status.output).not.toContain("kept=")
    },
    TIMEOUT_MS,
  )

  test(
    "a fork loop stops at the process limit, and the container lives (31)",
    async () => {
      const loop = await runToEnd(
        sandbox,
        runId,
        // At the limit a fork fails and the shell exits. The trap then ends
        // the whole process group with the kill built into the shell, else
        // the sleeps stay and no later command can fork.
        "trap 'kill -s TERM 0' EXIT; i=0; while [ $i -lt 200 ]; do sleep 300 & i=$((i+1)); done",
      )
      expect(loop.state).toBe("ended")
      if (loop.state !== "ended") return
      expect(loop.output).toMatch(/fork|resource temporarily unavailable/i)

      // 20 processes at once fit under the limit only when no sleep of the
      // loop is left.
      const after = await runToEnd(
        sandbox,
        runId,
        "i=0; while [ $i -lt 20 ]; do sleep 0.2 & i=$((i+1)); done; wait; echo alive",
      )
      expect(after).toMatchObject({
        state: "ended",
        exitCode: 0,
        output: "alive\n",
      })
    },
    TIMEOUT_MS,
  )

  test(
    "the image label lists each tool at the version that runs in the sandbox",
    async () => {
      const status = await runToEnd(
        sandbox,
        runId,
        `set -e
cd /work
printf '#include <stdio.h>\\nint main(void) { puts("built"); return 0; }\\n' > a.c
cc a.c -o a && ./a
git init -q repo && rg --version > /dev/null
for p in git ripgrep build-essential chromium-headless-shell python3 procps curl; do
  echo "$p $(dpkg-query -W -f='\${Version}' "$p")"
done
echo "bun $(bun --version)"
echo "node $(node --version | tr -d v)"
echo "uv $(uv --version | cut -d ' ' -f 2)"
echo "agent-browser $(agent-browser --version | cut -d ' ' -f 2)"`,
      )
      expect(status).toMatchObject({ state: "ended", exitCode: 0 })
      if (status.state !== "ended") return
      const [built, ...versions] = status.output.trim().split("\n")
      expect(built).toBe("built")

      const label = Bun.spawnSync([
        "podman",
        "image",
        "inspect",
        "--format",
        '{{index .Labels "tiller.tools"}}',
        image,
      ])
      expect(JSON.parse(label.stdout.toString())).toEqual(
        Object.fromEntries(versions.map((line) => line.split(" "))),
      )
    },
    TIMEOUT_MS,
  )

  // The home folder is in /tmp, which counts against the disk limit. An
  // install of this repository fills 1.28 GiB of cache (M4 3.1).
  test(
    "bun, npm and uv keep their caches on the volume, not in memory",
    async () => {
      const status = await runToEnd(
        sandbox,
        runId,
        `cd /work && echo '{"name":"probe"}' > package.json &&
bun pm cache && echo && npm config get cache && echo && uv cache dir`,
      )
      expect(status).toMatchObject({ state: "ended", exitCode: 0 })
      if (status.state !== "ended") return
      const paths = status.output.split("\n").filter(Boolean)
      expect(paths).toHaveLength(3)
      for (const path of paths) expect(path).toStartWith("/work/")
    },
    TIMEOUT_MS,
  )
})

// The browser of the image under the limits of a run (M4 6.12): a read-only
// root, uid 1000 with no user namespace for the sandbox of Chromium, a small
// /dev/shm, and the home folder on the volume. The build checks the browser
// as root in a writable container, so only this probe sees those limits.
describe("agent-browser in the Podman sandbox", () => {
  const runId = testRunId()

  beforeAll(async () => {
    await sandbox.create(runId, {
      ...spec,
      limits: { ...spec.limits, pids: 512, memoryMb: 2048 },
    })
  }, TIMEOUT_MS)

  afterAll(async () => {
    await sandbox.remove(runId)
  }, TIMEOUT_MS)

  // The bug: "an agent cannot take a screenshot of its dev server in a run,
  // because the browser or the daemon of agent-browser does not start there,
  // or the command never ends while the daemon lives".
  test(
    "reads and screenshots a page of a local server with no flag of the run, and its daemon outlives the command",
    async () => {
      const status = await runToEnd(
        sandbox,
        runId,
        `set -e
export HOME=/work/.home
mkdir -p "$HOME" /work/site
cd /work/site
printf '<!doctype html><title>probe</title><p>%s</p>\\n' 'Served in the sandbox' > index.html
cat > serve.ts <<'EOF'
Bun.serve({ port: 4173, fetch: () => new Response(Bun.file("index.html"), { headers: { "content-type": "text/html" } }) })
await Bun.write("ready", "")
EOF
bun serve.ts > /dev/null 2>&1 &
until [ -e ready ]; do sleep 0.1; done
agent-browser open http://localhost:4173/ > /dev/null
agent-browser set viewport 800 600 > /dev/null
agent-browser get text body
agent-browser screenshot /work/shot.png > /dev/null
kill $!
test -S "$HOME/.agent-browser/default.sock" && echo "socket on the volume"
echo "png $(head -c 8 /work/shot.png | od -An -tx1 | tr -d ' \\n')"`,
      )
      expect(status).toMatchObject({
        state: "ended",
        exitCode: 0,
        timedOut: false,
      })
      if (status.state !== "ended") return
      expect(status.output).toContain("Served in the sandbox")
      expect(status.output).toContain("socket on the volume")
      expect(status.output).toContain("png 89504e470d0a1a0a")

      // A later command of the run finds the daemon and the page again.
      const again = await runToEnd(
        sandbox,
        runId,
        "HOME=/work/.home agent-browser get url && HOME=/work/.home agent-browser close > /dev/null",
      )
      expect(again).toMatchObject({ state: "ended", exitCode: 0 })
      if (again.state !== "ended") return
      expect(again.output).toContain("http://localhost:4173/")
    },
    TIMEOUT_MS,
  )
})

// Each try opens a raw CONNECT, as a tool that ignores HTTPS_PROXY would
// not, and prints the status line of the answer. Then a fetch goes through
// HTTPS_PROXY, as a tool makes it.
const EGRESS_PROBE = `import { connect } from "node:net"

for (const to of process.argv.slice(2)) {
  const line = await new Promise((resolve) => {
    let text = ""
    const socket = connect(3128, "127.0.0.1", () =>
      socket.write(\`CONNECT \${to} HTTP/1.1\\r\\nHost: \${to}\\r\\n\\r\\n\`)
    )
    socket.on("data", (data) => {
      text += data
      if (!text.includes("\\r\\n")) return
      socket.destroy()
      resolve(text.split("\\r\\n")[0])
    })
    socket.on("error", (error) => resolve(String(error)))
  })
  console.log(to, line)
}
const response = await fetch("https://registry.npmjs.org/-/ping")
console.log("fetch", response.status)
`

function volumeExists(name: string): boolean {
  return Bun.spawnSync(["podman", "volume", "exists", name]).exitCode === 0
}

// /tmp is the scratch volume of the run, on the disk (M4 6.1, 6.6, 6.9).
describe("/tmp of the Podman sandbox", () => {
  let runId = ""

  beforeEach(async () => {
    runId = testRunId()
    await sandbox.create(runId, spec)
  }, TIMEOUT_MS)

  afterEach(async () => {
    await sandbox.remove(runId)
  }, TIMEOUT_MS)

  // On a tmpfs, a file is memory of the cgroup, and the limit has no swap: a
  // run died at 2 GiB with a Postgres download in /tmp.
  test(
    "a file in /tmp does not count as memory of the run",
    async () => {
      // 384 MiB, over the limit of 256 MiB.
      const status = await runToEnd(
        sandbox,
        runId,
        `head -c 384m /dev/zero > /tmp/big && stat -c 'size=%s' /tmp/big
stat -c 'mode=%a' /tmp; cd && touch .probe && echo "home=$(pwd)"`,
      )
      expect(status).toMatchObject({ state: "ended", exitCode: 0 })
      if (status.state !== "ended") return
      expect(status.output).toContain(`size=${384 * 1024 * 1024}`)
      // Each user can make a file in /tmp, and none can remove the file of
      // another. The home of the passwd entry is /tmp.
      expect(status.output).toContain("mode=1777")
      expect(status.output).toContain("home=/tmp")
    },
    TIMEOUT_MS,
  )

  test(
    "scratch files go with the container at the end of a run",
    async () => {
      const scratch = `tiller-scratch-${runId}`
      const write = await runToEnd(sandbox, runId, "echo left > /tmp/left")
      expect(write).toMatchObject({ state: "ended", exitCode: 0 })
      expect(volumeExists(scratch)).toBe(true)

      // A failed run keeps its volume for a retry, and not its /tmp.
      await sandbox.removeContainer(runId)
      expect(volumeExists(scratch)).toBe(false)
      expect(volumeExists(`tiller-run-${runId}`)).toBe(true)

      // A container on the kept volume starts with an empty /tmp.
      await sandbox.create(runId, spec)
      const look = await runToEnd(sandbox, runId, "ls -A /tmp; echo end")
      expect(look).toMatchObject({ state: "ended", exitCode: 0 })
      if (look.state === "ended") expect(look.output).not.toContain("left")

      // A crash between the two removals leaves the scratch volume alone.
      // The sweeper finds it in the list and removes it.
      Bun.spawnSync(["podman", "rm", "--force", `tiller-run-${runId}`])
      expect(
        (await sandbox.list())
          .filter((entry) => entry.runId === runId)
          .map((entry) => entry.kind)
          .toSorted(),
      ).toEqual(["scratch", "volume"])
      await sandbox.remove(runId)
      expect(volumeExists(scratch)).toBe(false)
    },
    TIMEOUT_MS,
  )

  test(
    "the disk limit counts the files in /tmp",
    async () => {
      const before = await sandbox.volumeBytes(runId, { scratch: true })
      const fill = await runToEnd(
        sandbox,
        runId,
        "head -c 16m /dev/urandom > /tmp/fill && sync",
      )
      expect(fill).toMatchObject({ state: "ended", exitCode: 0 })
      const after = await sandbox.volumeBytes(runId, { scratch: true })
      expect(after - before).toBeGreaterThanOrEqual(16 * 1024 * 1024)
    },
    TIMEOUT_MS,
  )
})

describe("the egress of the Podman sandbox seen from inside (30)", () => {
  const runId = testRunId()
  let dir = ""
  let egress: Egress
  // A service on the loopback of the host, which must see no connection.
  let hits = 0
  let server: Bun.TCPSocketListener | undefined

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "m4-egress-"))
    // Names with a fixed address in the proxy. The address rule must refuse
    // them although they are on the list.
    egress = createEgress({
      dir,
      instance,
      addHosts: {
        "private.test": "10.0.0.1",
        "mapped.test": "::ffff:10.0.0.1",
      },
    })
    server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          hits++
          socket.end()
        },
        data() {},
      },
    })
    // Level `limited`: the platform list and the egress list of an agent.
    const way = await egress.start(
      runId,
      egressNetwork("limited", ["localhost", "private.test", "mapped.test"]),
    )
    await sandbox.create(runId, { ...spec, egress: way })
  }, TIMEOUT_MS)

  afterAll(async () => {
    await sandbox.remove(runId)
    await egress.remove(runId)
    server?.stop(true)
    await rm(dir, { recursive: true, force: true })
  }, TIMEOUT_MS)

  test(
    "a command reaches no address but through the proxy",
    async () => {
      if (server === undefined) throw new Error("the server did not start")
      const port = server.port
      const status = await runToEnd(
        sandbox,
        runId,
        `for to in 127.0.0.1:${port} 10.0.0.1:443 192.0.2.1:443; do
  if socat -u /dev/null "TCP:$to,connect-timeout=3" 2> /dev/null; then echo "open $to"; else echo "closed $to"; fi
done`,
      )
      expect(status).toMatchObject({
        state: "ended",
        exitCode: 0,
        output: `closed 127.0.0.1:${port}\nclosed 10.0.0.1:443\nclosed 192.0.2.1:443\n`,
      })
      expect(hits).toBe(0)
    },
    TIMEOUT_MS,
  )

  test(
    "the proxy carries a listed host, refuses the rest and a listed name with a blocked address, and logs each try",
    async () => {
      const before = (await egress.log(runId)).length
      const tries = [
        "crates.io:443",
        "example.com:443",
        "registry.npmjs.org:8443",
        "localhost:443",
        "private.test:443",
        "mapped.test:443",
      ]
      await sandbox.writeFile(
        runId,
        "probe.ts",
        new TextEncoder().encode(EGRESS_PROBE),
      )
      const status = await runToEnd(
        sandbox,
        runId,
        `bun /work/probe.ts ${tries.join(" ")}`,
      )
      expect(status).toMatchObject({
        state: "ended",
        exitCode: 0,
        output: [
          "crates.io:443 HTTP/1.1 200 OK",
          "example.com:443 HTTP/1.1 404 Not Found",
          "registry.npmjs.org:8443 HTTP/1.1 404 Not Found",
          "localhost:443 HTTP/1.1 503 Service Unavailable",
          "private.test:443 HTTP/1.1 503 Service Unavailable",
          "mapped.test:443 HTTP/1.1 503 Service Unavailable",
          "fetch 200",
          "",
        ].join("\n"),
      })

      const lines = await until("a log line for each try", async () => {
        const all = (await egress.log(runId)).slice(before)
        return all.length >= tries.length + 1 ? all : null
      })
      const denied = "dns_resolution_failure{address_denied}"
      expect(
        lines.map((line: EgressLogLine) => [
          line.method,
          line.authority,
          line.code,
          line.details,
        ]),
      ).toEqual([
        ["CONNECT", "crates.io:443", 200, expect.any(String)],
        ["CONNECT", "example.com:443", 404, "route_not_found"],
        ["CONNECT", "registry.npmjs.org:8443", 404, "route_not_found"],
        ["CONNECT", "localhost:443", 503, denied],
        ["CONNECT", "private.test:443", 503, denied],
        ["CONNECT", "mapped.test:443", 503, denied],
        ["CONNECT", "registry.npmjs.org:443", 200, expect.any(String)],
      ])
      for (const line of lines.slice(1, -1)) expect(line.upstream).toBeNull()
      const upstream = lines.at(-1)?.upstream
      if (upstream == null) throw new Error("the last CONNECT has no upstream")
      expect(
        isBlockedAddress(upstream.slice(0, upstream.lastIndexOf(":"))),
      ).toBe(false)
    },
    TIMEOUT_MS,
  )
})

// Level `full` (M4 6.15): any host name on port 443, and one probe for each
// rule that still holds. An address in a request skips DNS, so the address
// filter would never see it. The model API passes the model proxy, which
// holds the spend cap.
describe("the egress of the Podman sandbox at level full", () => {
  const runId = testRunId()
  let dir = ""
  let egress: Egress

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "m4-egress-full-"))
    egress = createEgress({
      dir,
      instance,
      addHosts: { "private.test": "10.0.0.1" },
    })
    const way = await egress.start(runId, { level: "full" })
    await sandbox.create(runId, { ...spec, egress: way })
  }, TIMEOUT_MS)

  afterAll(async () => {
    await sandbox.remove(runId)
    await egress.remove(runId)
    await rm(dir, { recursive: true, force: true })
  }, TIMEOUT_MS)

  test(
    "the proxy carries any host name on port 443, and refuses an IP address, a private address, the model API and another port",
    async () => {
      const before = (await egress.log(runId)).length
      const tries = [
        "example.com:443",
        "1.1.1.1:443",
        "[2606:4700:4700::1111]:443",
        "private.test:443",
        "api.anthropic.com:443",
        "API.Anthropic.COM:443",
        "example.com:8443",
      ]
      await sandbox.writeFile(
        runId,
        "probe.ts",
        new TextEncoder().encode(EGRESS_PROBE),
      )
      const status = await runToEnd(
        sandbox,
        runId,
        `bun /work/probe.ts ${tries.join(" ")}`,
      )
      expect(status).toMatchObject({
        state: "ended",
        exitCode: 0,
        output: [
          "example.com:443 HTTP/1.1 200 OK",
          "1.1.1.1:443 HTTP/1.1 404 Not Found",
          "[2606:4700:4700::1111]:443 HTTP/1.1 404 Not Found",
          "private.test:443 HTTP/1.1 503 Service Unavailable",
          "api.anthropic.com:443 HTTP/1.1 403 Forbidden",
          "API.Anthropic.COM:443 HTTP/1.1 403 Forbidden",
          "example.com:8443 HTTP/1.1 404 Not Found",
          "fetch 200",
          "",
        ].join("\n"),
      })

      const lines = await until("a log line for each try", async () => {
        const all = (await egress.log(runId)).slice(before)
        return all.length >= tries.length + 1 ? all : null
      })
      expect(
        lines.map((line: EgressLogLine) => [line.authority, line.code]),
      ).toEqual([
        ["example.com:443", 200],
        ["1.1.1.1:443", 404],
        ["[2606:4700:4700::1111]:443", 404],
        ["private.test:443", 503],
        ["api.anthropic.com:443", 403],
        ["API.Anthropic.COM:443", 403],
        ["example.com:8443", 404],
        ["registry.npmjs.org:443", 200],
      ])
    },
    TIMEOUT_MS,
  )
})

// A run at level none must not keep the way out of its last start.
test(
  "an egress start at level none stops the proxy of the run and removes its socket",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "m4-egress-"))
    const egress = createEgress({ dir, instance })
    const runId = testRunId()
    try {
      const way = await egress.start(runId, egressNetwork("limited", []))
      if (way === undefined) throw new Error("the egress did not start")
      const socket = join(way.socketDir, EGRESS_SOCKET)
      expect((await stat(socket)).isSocket()).toBe(true)

      expect(await egress.start(runId, { level: "none" })).toBeUndefined()
      const proxy = Bun.spawnSync([
        "podman",
        "container",
        "exists",
        `${EGRESS_PREFIX}${runId}`,
      ])
      expect(proxy.exitCode).toBe(1)
      expect(await stat(socket).catch(() => undefined)).toBeUndefined()
    } finally {
      await egress.remove(runId)
      await rm(dir, { recursive: true, force: true })
    }
  },
  TIMEOUT_MS,
)

// The bug: "the sweeper of one service removes the sandboxes of another
// service on the same Podman account", as neither has a row for the runs of
// the other (45). It needs a database of its own, so it needs the Postgres
// programs. A host whose database is on another machine has none, and skips
// it.
const postgresPrograms = hasPostgresPrograms()
if (!postgresPrograms) {
  console.warn(
    "The sweeper test is skipped: initdb is not on PATH. Set PG_BIN to a Postgres 17 install to run it.",
  )
}
test.skipIf(!postgresPrograms)(
  "the sweeper removes the container, the volume and the proxy of a run with no row, and leaves those of another service (45)",
  async () => {
    const postgres = await startPostgres()
    await migrate(postgres.url)
    const db = createDb(postgres.url)
    const dir = await mkdtemp(join(tmpdir(), "m4-sweeper-"))
    const otherDir = await mkdtemp(join(tmpdir(), "m4-sweeper-other-"))
    // An instance of its own: the machine can hold the sandboxes of other
    // tests, which have no row in this database either.
    const instance = testInstance()
    const own = createPodmanSandbox({
      instance,
      skillsDir: join(dir, "skills"),
    })
    const ownEgress = createEgress({ dir, instance })
    const otherInstance = testInstance()
    const other = createPodmanSandbox({
      instance: otherInstance,
      skillsDir: join(otherDir, "skills"),
    })
    const otherEgress = createEgress({
      dir: otherDir,
      instance: testInstance(),
    })
    const runId = testRunId()
    const otherId = testRunId()
    try {
      const way = await ownEgress.start(runId, egressNetwork("limited", []))
      if (way === undefined) throw new Error("the egress did not start")
      await own.create(runId, { ...spec, egress: way })
      const otherWay = await otherEgress.start(
        otherId,
        egressNetwork("limited", []),
      )
      await other.create(otherId, { ...spec, egress: otherWay })
      expect(await ownEgress.list()).toEqual([runId])
      const logs: string[] = []

      await sweep({
        db,
        sandbox: own,
        egress: ownEgress,
        keepDays: 7,
        hasWorkspaceAgent: () => true,
        log: (message) => logs.push(message),
      })

      expect(logs).toEqual([
        `The sweeper removed the sandbox of the run ${runId}.`,
      ])
      expect(await own.list()).toEqual([])
      expect(await ownEgress.list()).toEqual([])
      expect(await stat(way.socketDir).catch(() => undefined)).toBeUndefined()
      expect(
        (await other.list()).map((entry) => `${entry.kind} ${entry.runId}`),
      ).toEqual([
        `container ${otherId}`,
        `volume ${otherId}`,
        `scratch ${otherId}`,
      ])
      const proxy = Bun.spawnSync([
        "podman",
        "container",
        "exists",
        `${EGRESS_PREFIX}${otherId}`,
      ])
      expect(proxy.exitCode).toBe(0)
    } finally {
      await own.remove(runId)
      await ownEgress.remove(runId)
      await other.remove(otherId)
      await otherEgress.remove(otherId)
      await dropPool(instance)
      await dropPool(otherInstance)
      await rm(dir, { recursive: true, force: true })
      await rm(otherDir, { recursive: true, force: true })
      await db.close()
      await postgres.stop()
    }
  },
  POSTGRES_START_TIMEOUT_MS + TIMEOUT_MS,
)

/** The probe sleeps that run in a sandbox: each `sleep 3NN`, sorted. */
async function sleeps(runId: string): Promise<string[]> {
  const status = await runToEnd(
    sandbox,
    runId,
    "for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < $f; echo; done 2> /dev/null",
  )
  if (status.state !== "ended") throw new Error(`The list is ${status.state}.`)
  return status.output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^sleep 3\d\d$/.test(line))
    .toSorted()
}

// Fills the process limit and holds it. Each subshell exits at the first fork
// that fails, and its sleeps stay. The rounds take the slots that free up as
// the exec of this command ends, and the last sleep takes the one left over.
const FILL =
  "for round in 1 2 3 4 5; do ( while :; do sleep 300 & done ) 2> /dev/null; sleep 0.2; done; sleep 301 & echo full; exec sleep 302"

describe("a command in the Podman sandbox", () => {
  let runId = ""

  beforeEach(async () => {
    runId = testRunId()
    await sandbox.create(runId, spec)
  }, TIMEOUT_MS)

  afterEach(async () => {
    await sandbox.remove(runId)
  }, TIMEOUT_MS)

  test(
    "goes on after the process that started it was killed, and its time limit holds with nobody there (32, 39)",
    async () => {
      // A stand-in for the service. It starts two commands, follows one, and
      // then dies with every process of its group.
      const run = JSON.stringify(runId)
      const starter = Bun.spawn(
        [
          process.execPath,
          "-e",
          `import { createPodmanSandbox } from ${JSON.stringify(join(import.meta.dir, "podman.ts"))}
const sandbox = createPodmanSandbox({ instance: ${JSON.stringify(instance)} })
await sandbox.exec(${run}, "call_works", "until [ -e /work/go ]; do sleep 0.1; done; echo done", { timeoutSeconds: 60 })
await sandbox.exec(${run}, "call_slow", "echo started; sleep 300", { timeoutSeconds: 3 })
console.log("both started")
for (;;) {
  await sandbox.status(${run}, "call_works")
  await Bun.sleep(50)
}`,
        ],
        { stdin: "ignore", stdout: "pipe", stderr: "inherit", detached: true },
      )
      try {
        const said = await starter.stdout.getReader().read()
        expect(new TextDecoder().decode(said.value)).toContain("both started")
      } finally {
        process.kill(-starter.pid, "SIGKILL")
        await starter.exited
      }
      expect(starter.signalCode).toBe("SIGKILL")

      expect(await waitForEnd(sandbox, runId, "call_slow")).toMatchObject({
        state: "ended",
        exitCode: 137,
        timedOut: true,
        output: "started\n",
      })
      expect((await sandbox.status(runId, "call_works")).state).toBe("running")
      await sandbox.writeFile(runId, "go", new Uint8Array())
      expect(await waitForEnd(sandbox, runId, "call_works")).toMatchObject({
        state: "ended",
        exitCode: 0,
        timedOut: false,
        output: "done\n",
      })
    },
    TIMEOUT_MS,
  )

  test(
    "leaves no process at its time limit, also none in a process group of its own (32)",
    async () => {
      expect(
        await runToEnd(
          sandbox,
          runId,
          "timeout 100 sleep 311 & echo started; sleep 312",
          1,
        ),
      ).toMatchObject({
        state: "ended",
        timedOut: true,
        output: "started\n",
      })
      expect(await sleeps(runId)).toEqual([])
    },
    TIMEOUT_MS,
  )

  test(
    "dies whole at a kill, and a kill of the run also ends what left its session (35)",
    async () => {
      // A shell whose child is killed first must not go on to its next command.
      await sandbox.exec(
        runId,
        "call_kill",
        "timeout 100 sleep 313 & setsid sleep 314 & sleep 315; echo went on",
        { timeoutSeconds: 600 },
      )
      await until("3 sleeps", async () =>
        (await sleeps(runId)).length === 3 ? true : null,
      )
      await sandbox.kill(runId, "call_kill")
      expect(await sandbox.status(runId, "call_kill")).toMatchObject({
        state: "ended",
        exitCode: 137,
        timedOut: false,
        output: "",
      })
      expect(await sleeps(runId)).toEqual(["sleep 314"])
      await sandbox.kill(runId)
      expect(await sleeps(runId)).toEqual([])
    },
    TIMEOUT_MS,
  )

  // At the limit no exec starts, so a status or a cancel must find another way.
  test(
    "that fills the process limit still has a status, and a kill ends it (31, 35)",
    async () => {
      await sandbox.exec(runId, "call_full", FILL, { timeoutSeconds: 600 })
      await until("full sandbox", async () => {
        const status = await sandbox.status(runId, "call_full")
        return status.state === "running" && status.output === "full\n"
          ? true
          : null
      })
      // A script in the sandbox can start no process of its own, so the next
      // calls prove the other way in.
      expect(
        await sandbox.writeFile(runId, "full.txt", new Uint8Array()).then(
          () => "written",
          () => "no process",
        ),
      ).toBe("no process")
      expect(await sandbox.status(runId, "call_full")).toEqual({
        state: "running",
        output: "full\n",
      })

      await sandbox.kill(runId, "call_full")
      expect(await sandbox.status(runId, "call_full")).toMatchObject({
        state: "ended",
        exitCode: 137,
      })
      expect(await sleeps(runId)).toEqual([])
    },
    TIMEOUT_MS,
  )

  // The service keeps a status in memory, so a log of any size must not fill it.
  test(
    "that floods its output gives the start and the end of it, and the log keeps all",
    async () => {
      await sandbox.exec(
        runId,
        "call_flood",
        "echo first; head -c 5000000 /dev/zero | tr '\\0' a; echo; echo last",
        { timeoutSeconds: 60 },
      )
      const status = await waitForEnd(sandbox, runId, "call_flood")
      if (status.state !== "ended") throw new Error(`It is ${status.state}.`)
      expect(status.output.length).toBeLessThan(400_000)
      expect(status.output).toStartWith("first\naaa")
      expect(status.output).toEndWith("aaa\nlast\n")
      expect(status.output).toContain("/work/logs/call_flood/output")
      // The live view goes on at an exact byte of the log.
      expect(status.log?.from).toBe(5_000_012 - 262_144)
      expect(status.log?.bytes.length).toBe(262_144)
      expect(new TextDecoder().decode(status.log?.bytes)).toEndWith(
        "aaa\nlast\n",
      )
      const log = await sandbox.readFile(runId, "logs/call_flood/output")
      expect(log?.length).toBe(5_000_012)
    },
    TIMEOUT_MS,
  )
})

// The clone of a run, with the git of the image. A local bare repository is
// "GitHub". The bugs: "the clone from the bundle fails in the real container",
// and "the clone in the sandbox has an origin that a git push or a git fetch
// can use".
test(
  "a clone from a bundle holds the head of the default branch, and push and fetch fail in it",
  async () => {
    const runId = testRunId()
    const root = await mkdtemp(join(tmpdir(), "m4-clone-"))
    const git = (...args: string[]) => {
      const result = Bun.spawnSync(["git", ...args], {
        cwd: root,
        env: {
          PATH: process.env.PATH ?? "",
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_AUTHOR_NAME: "Test",
          GIT_AUTHOR_EMAIL: "test@example.com",
          GIT_COMMITTER_NAME: "Test",
          GIT_COMMITTER_EMAIL: "test@example.com",
        },
      })
      if (!result.success) {
        throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`)
      }
      return result.stdout.toString().trim()
    }
    try {
      const bare = join(root, "example", "repo.git")
      git("init", "--quiet", "--bare", "--initial-branch=trunk", bare)
      git("init", "--quiet", "--initial-branch=trunk", "author")
      await writeFile(join(root, "author", "notes.txt"), "one\n")
      git("-C", "author", "add", "notes.txt")
      git("-C", "author", "commit", "--quiet", "-m", "one")
      git("-C", "author", "push", "--quiet", bare, "trunk")
      const head = git("-C", "author", "rev-parse", "HEAD")

      await sandbox.create(runId, spec)
      const bound = toolSandbox(sandbox, runId, 60)
      expect(await hasClone(bound)).toBe(false)
      const mirrors = createMirrors({
        dir: join(root, "mirrors"),
        remoteUrl: (name) => join(root, `${name}.git`),
      })
      const checkout = await mirrors.prepare({
        agentId: "coder",
        repository: "example/repo",
        runId,
        branch: "agent/coder/1",
        baseCommit: null,
      })
      await checkout.clone(bound)
      expect(await hasClone(bound)).toBe(true)

      expect(
        await runToEnd(
          sandbox,
          runId,
          [
            "cd /work/repo",
            "git rev-parse HEAD",
            "git branch --show-current",
            "cat notes.txt",
            "git status --porcelain",
            "ls -d /work/.clone* 2> /dev/null",
            'test -e "$(git remote get-url origin)" || echo "no origin"',
            "git -c user.name=Agent -c user.email=agent@example.com commit --quiet --allow-empty -m work",
            'for args in push "push origin HEAD" fetch; do git $args > /dev/null 2>&1 || echo "failed: $args"; done',
          ].join("\n"),
        ),
      ).toMatchObject({
        state: "ended",
        exitCode: 0,
        output: [
          head,
          "agent/coder/1",
          "one",
          "no origin",
          "failed: push",
          "failed: push origin HEAD",
          "failed: fetch",
          "",
        ].join("\n"),
      })
    } finally {
      await sandbox.remove(runId)
      await rm(root, { recursive: true, force: true })
    }
  },
  TIMEOUT_MS,
)

/** The text of an attached process up to its exit, and how it exited. */
async function attachedEnd(child: AttachedProcess) {
  let text = ""
  child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()))
  const [code, signal] = await new Promise<
    [number | null, NodeJS.Signals | null]
  >((resolve) =>
    child.exitCode !== null || child.signalCode
      ? resolve([child.exitCode, child.signalCode ?? null])
      : child.once("exit", (code, signal) => resolve([code, signal])),
  )
  return { text, code, signal }
}

/** Resolves with the first line of an attached process. */
function firstLine(child: AttachedProcess): Promise<string> {
  return new Promise((resolve, reject) => {
    let text = ""
    child.stdout.on("data", (chunk: Buffer) => {
      text += chunk.toString()
      const end = text.indexOf("\n")
      if (end >= 0) resolve(text.slice(0, end))
    })
    child.once("exit", (code) =>
      reject(new Error(`The process exited with ${code}: ${text}`)),
    )
  })
}

describe("claude in the Podman sandbox (M4 6.3)", () => {
  let runId = ""
  let dir = ""
  let socketDir = ""
  let server: ReturnType<typeof Bun.serve> | undefined

  beforeEach(async () => {
    runId = testRunId()
    // A stand-in for the model proxy: one socket in a folder that the relay
    // of the container can pass, as the proxy of the service makes it.
    dir = await mkdtemp(join(tmpdir(), "m4-model-"))
    socketDir = join(dir, "sockets")
    await mkdir(socketDir, { mode: 0o755 })
    await chmod(dir, 0o755)
    const unix = join(socketDir, MODEL_SOCKET)
    server = Bun.serve({
      unix,
      fetch: (request) =>
        new Response(`model proxy: ${new URL(request.url).pathname}`),
    })
    await chmod(unix, 0o666)
    await sandbox.create(runId, {
      ...spec,
      limits: { ...spec.limits, pids: 512, memoryMb: 2048 },
      model: { socketDir },
    })
  }, TIMEOUT_MS)

  afterEach(async () => {
    await sandbox.remove(runId)
    await server?.stop(true)
    await rm(dir, { recursive: true, force: true })
  }, TIMEOUT_MS)

  // The bug: "the image holds another claude than the SDK of the service",
  // which speaks another protocol (M4 6.12).
  test(
    "the claude of the image has the version of the SDK, in its label",
    async () => {
      expect((await sandbox.imageLabels(runId)).claude).toBe(
        bundledCliVersion(),
      )
    },
    TIMEOUT_MS,
  )

  // The bug: "a run whose container was made before the model proxy fails
  // at each resume" (M4 6.11), or "an egress list that an agent gets while
  // its run waits gives the resumed run no way out". The workspace makes a
  // new container when the old one does not fit.
  test(
    "a container fits only its own model proxy and egress",
    async () => {
      const withModel = { ...spec, model: { socketDir } }
      expect(await sandbox.fits(runId, withModel)).toBe(true)
      expect(await sandbox.fits(runId, spec)).toBe(false)
      expect(
        await sandbox.fits(runId, { ...withModel, egress: { socketDir } }),
      ).toBe(false)
      expect(
        await sandbox.fits(runId, { ...withModel, model: { socketDir: dir } }),
      ).toBe(false)
      const before = testRunId()
      try {
        await sandbox.create(before, spec)
        expect(await sandbox.fits(before, withModel)).toBe(false)
        expect(await sandbox.fits(before, spec)).toBe(true)
      } finally {
        await sandbox.remove(before)
      }
      expect(await sandbox.fits(before, spec)).toBe(false)
    },
    TIMEOUT_MS,
  )

  // The bug: "claude cannot reach the model", also in a run with no egress
  // list, which has no egress relay (M4 6.11).
  test(
    "an attached process reaches the model proxy on the loopback, with only the env it got",
    async () => {
      const child = sandbox.attach(
        runId,
        [
          "node",
          "-e",
          `fetch("http://127.0.0.1:${MODEL_PORT}/v1/messages").then((r) => r.text()).then((t) => console.log(t, process.env.MARK, process.env.HOME, Object.keys(process.env).sort().join(",")))`,
        ],
        { env: { MARK: "set", HOME: "/work/.home" }, cwd: "/work" },
      )
      child.stdin.end()
      const { text, code } = await attachedEnd(child)
      expect(code).toBe(0)
      const [reply, env] = text.trim().split(" set /work/.home ")
      expect(reply).toBe("model proxy: /v1/messages")
      // The image adds PATH, its cache folders and the browser settings, Podman adds `container`,
      // and the sandbox adds the marker of the kill. Nothing of the env of the service passes.
      expect(env?.split(",")).toEqual([
        "AGENT_BROWSER_ARGS",
        "AGENT_BROWSER_EXECUTABLE_PATH",
        "AGENT_BROWSER_NO_VERSION_CHECK",
        "BUN_INSTALL_CACHE_DIR",
        "HOME",
        "MARK",
        "PATH",
        "TILLER_ATTACHED",
        "UV_CACHE_DIR",
        "container",
        "npm_config_cache",
      ])
    },
    TIMEOUT_MS,
  )

  // The bug: "an orphan claude goes on and calls the model after a cancel or
  // a restart", as a SIGKILL of the host side of podman exec leaves it alive
  // with its commands (M4 6.5). A command of the model can leave the session
  // and the group of its shell, so the kill cannot follow either.
  test(
    "a kill of the run ends the attached process and each process it started, also in the background and in a new session",
    async () => {
      const child = sandbox.attach(
        runId,
        [
          "sh",
          "-c",
          "sleep 310 & setsid sleep 311 & (sleep 312 &); setsid sh -c 'sleep 314 &'; sleep 0.2; echo up; exec sleep 313",
        ],
        { env: {}, cwd: "/work" },
      )
      expect(await firstLine(child)).toBe("up")
      expect(await sleeps(runId)).toEqual([
        "sleep 310",
        "sleep 311",
        "sleep 312",
        "sleep 313",
        "sleep 314",
      ])
      const end = attachedEnd(child)

      await sandbox.kill(runId)

      expect((await end).code).not.toBe(0)
      expect(await sleeps(runId)).toEqual([])
      // The container stays, for the resume.
      const after = await runToEnd(sandbox, runId, "echo alive")
      expect(after).toMatchObject({ state: "ended", output: "alive\n" })
    },
    TIMEOUT_MS,
  )

  // The bug: "a second kill of the run kills the first", as a cancel during
  // a limit breach does. A kill that ends every session it did not start
  // ends the helper of the other kill too, so that kill fails, or both stop
  // each other and never return.
  test(
    "kills of the run at the same time all succeed and end the attached process",
    async () => {
      const child = sandbox.attach(
        runId,
        ["sh", "-c", "sleep 320 & echo up; exec sleep 321"],
        { env: {}, cwd: "/work" },
      )
      expect(await firstLine(child)).toBe("up")
      const end = attachedEnd(child)

      await Promise.all([
        sandbox.kill(runId),
        sandbox.kill(runId),
        sandbox.kill(runId),
      ])

      expect((await end).code).not.toBe(0)
      expect(await sleeps(runId)).toEqual([])
    },
    TIMEOUT_MS,
  )

  // The bug: "claude cannot start at the process limit, or takes the slots
  // that its commands need" (S27). A process limit counts threads.
  test(
    "claude starts at the process limit of 512 and leaves more than 450 slots to its commands",
    async () => {
      await runToEnd(
        sandbox,
        runId,
        "mkdir -p /work/.home /work/.claude-config /work/repo",
      )
      // A start with no user message: claude waits on its input, and calls
      // no model.
      const child = sandbox.attach(
        runId,
        [
          "claude",
          "-p",
          "--input-format",
          "stream-json",
          "--output-format",
          "stream-json",
          "--verbose",
        ],
        {
          env: {
            HOME: "/work/.home",
            CLAUDE_CONFIG_DIR: "/work/.claude-config",
            ANTHROPIC_API_KEY: "placeholder",
            ANTHROPIC_BASE_URL: `http://127.0.0.1:${MODEL_PORT}`,
            DISABLE_AUTOUPDATER: "1",
            CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
          cwd: "/work/repo",
        },
      )
      const end = attachedEnd(child)
      try {
        // The threads of claude start in its first seconds.
        await until(
          "the threads of claude",
          async () => {
            const status = await runToEnd(
              sandbox,
              runId,
              "cat /sys/fs/cgroup/pids.current",
            )
            return status.state === "ended" && Number(status.output) > 10
              ? true
              : null
          },
          20_000,
        )
        await Bun.sleep(2_000)
        const status = await runToEnd(
          sandbox,
          runId,
          "cat /sys/fs/cgroup/pids.current /sys/fs/cgroup/pids.max",
        )
        const [current, max] =
          status.state === "ended" ? status.output.trim().split("\n") : []
        expect(max).toBe("512")
        expect(512 - Number(current)).toBeGreaterThan(450)
        expect(child.exitCode).toBeNull()
      } finally {
        child.stdin.end()
        await sandbox.kill(runId)
        await end
      }
    },
    TIMEOUT_MS,
  )
})

// Bug: the sandboxes together can take more memory than the pool that
// admission counts, and then the kernel kills a process of the host. With
// the pool as the limit of their parent, the kill stays in the pool.
test(
  "two sandboxes over the pool lose a process to the pool limit, not the host",
  async () => {
    const poolInstance = testInstance()
    const pooled = createPodmanSandbox({
      instance: poolInstance,
      skillsDir,
      // A pool of 160 MiB with its headroom.
      memoryTotalMb: 160 - POOL_HEADROOM_MB,
    })
    const problem = await pooled.poolProblem()
    if (problem !== null) {
      console.warn(`Skipped: this machine cannot make the pool. ${problem}`)
      return
    }
    const small = { ...spec, limits: { ...spec.limits, memoryMb: 150 } }
    // Each command holds 90 MiB: with the runtime of bun, well under the
    // limit of its sandbox, and the two together over the pool.
    const hold =
      "bun -e 'globalThis.a=[];for(let i=0;i<90;i++)globalThis.a.push(Buffer.alloc(1<<20,1));console.log(\"held\");setInterval(()=>globalThis.a.length,1000)'"
    const runs = [testRunId(), testRunId()]
    try {
      for (const runId of runs) await pooled.create(runId, small)
      const before = await pooled.memory(runs[0] ?? "")
      for (const runId of runs) {
        await pooled.exec(runId, "call_hold", hold, { timeoutSeconds: 60 })
      }
      const after = await until(
        "a memory kill in the pool",
        async () => {
          const read = await Promise.all(runs.map((id) => pooled.memory(id)))
          return read.some((one) => one.oomKills > 0) ? read : null
        },
        30_000,
      )
      // The pool reached its own limit. No sandbox reached its own.
      for (const one of after) {
        expect(one.pool?.ooms).toBeGreaterThan(before.pool?.ooms ?? Infinity)
        expect(one.ooms).toBe(0)
      }
    } finally {
      for (const runId of runs) await pooled.remove(runId)
      await dropPool(poolInstance)
    }
  },
  TIMEOUT_MS,
)
