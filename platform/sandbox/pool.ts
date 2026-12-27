// The memory pool of the sandboxes: one parent control group for every
// container of a service instance, with a hard limit equal to the pool,
// SANDBOX_MEMORY_TOTAL_MB. Admission keeps the sum of the limits of the live
// sandboxes under the pool (platform/runs/admission.ts), and this limit makes
// the kernel hold it too. When the sandboxes together reach it, the kernel
// kills a process in the pool, never a process of the host.
//
// The parent is a slice of the user manager of the account. With the systemd
// cgroup manager, rootless Podman puts a container with
// `--cgroup-parent=<slice>` in a scope under that slice, and its conmon in a
// scope beside it. systemd owns the attributes of its units, so the limit
// goes through `systemctl --user set-property`, not a write to memory.max.
// `--runtime` keeps the setting in /run: each start of the service, each
// new container and each start of a container set it again from the config.

import { readFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { checkInstance } from "./types"

/** Where the host mounts the control groups (cgroup v2). */
export const CGROUP_ROOT = "/sys/fs/cgroup"

/**
 * The time limit of one `systemctl --user` call. A new run waits for it, so
 * a hung user manager must not hold the run.
 */
const SYSTEMCTL_LIMIT_MS = 10_000

/**
 * The slice of the pool of an instance. A `-` in a slice name makes a level
 * of the tree, so the instance is escaped as systemd-escape does: all pools
 * sit under `tiller.slice`, one level down.
 */
export function poolSlice(instance: string): string {
  return `tiller-${checkInstance(instance).replaceAll("-", "\\x2d")}.slice`
}

/** One `systemctl --user` call, with a time limit. */
export async function runSystemctl(
  args: string[],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(["systemctl", "--user", ...args], {
    cwd: tmpdir(),
    // A system unit gives the service no XDG_RUNTIME_DIR, and systemctl
    // finds the user manager there (as the git scope in repo/mirror.ts).
    env: {
      ...process.env,
      XDG_RUNTIME_DIR:
        process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 0}`,
    },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    signal: AbortSignal.timeout(SYSTEMCTL_LIMIT_MS),
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { exitCode, stdout, stderr }
}

/** The pool of an instance, after `setPool`. */
export type Pool = {
  slice: string
  /** The control group of the slice, under CGROUP_ROOT. */
  cgroup: string
}

/**
 * The pool holds this much above `SANDBOX_MEMORY_TOTAL_MB`. Admission fills
 * the total with sandbox limits, but conmon of each sandbox also sits in the
 * pool: measured 2 MB at peak per sandbox. With no headroom, a run that fills
 * its own limit while the others are full gets a pool kill, not the message
 * of its own limit. The default live run limit is 4, so 64 MiB is 8 times
 * what conmon needs.
 */
export const POOL_HEADROOM_MB = 64

const FIX =
  "Each run with a sandbox fails to start until the pool holds. The user manager of the account must run (linger), and it must have the memory controller (docs/host.md, The sandbox, steps 3 and 4)."

/**
 * Sets the memory limit of the pool of an instance to `totalMb` plus
 * POOL_HEADROOM_MB, with no
 * swap, and checks it in the control group. Throws when the kernel does not
 * hold that limit: a container must never start outside the pool.
 */
export async function setPool(
  instance: string,
  totalMb: number,
): Promise<Pool> {
  const slice = poolSlice(instance)
  const memoryMb = totalMb + POOL_HEADROOM_MB
  const call = async (args: string[]) => {
    const result = await runSystemctl(args).catch((error: unknown) => {
      const why = error instanceof Error ? error.message : String(error)
      return { exitCode: -1, stdout: "", stderr: why }
    })
    if (result.exitCode !== 0) {
      throw new Error(
        `The memory pool of the sandboxes (${slice}) could not be set: systemctl --user ${args.join(" ")} exited with ${result.exitCode}: ${result.stderr.trim() || "no message"}. ${FIX}`,
      )
    }
    return result.stdout.trim()
  }
  await call([
    "set-property",
    "--runtime",
    slice,
    `MemoryMax=${memoryMb}M`,
    "MemorySwapMax=0",
  ])
  // Started, so its control group is there to check before a container.
  await call(["start", slice])
  const cgroup = await call([
    "show",
    "--property=ControlGroup",
    "--value",
    slice,
  ])
  if (!cgroup.startsWith("/") || cgroup.split("/").includes("..")) {
    throw new Error(
      `The memory pool of the sandboxes (${slice}) has no control group: ${JSON.stringify(cgroup)}. ${FIX}`,
    )
  }
  const want = memoryMb * 1024 * 1024
  const max = (
    await readFile(join(CGROUP_ROOT, cgroup, "memory.max"), "utf8").catch(
      () => "no memory.max",
    )
  ).trim()
  if (max !== String(want)) {
    throw new Error(
      `The memory pool of the sandboxes (${slice}) has a memory limit of ${max}, not ${want} bytes (SANDBOX_MEMORY_TOTAL_MB ${totalMb} and ${POOL_HEADROOM_MB} MB of headroom). ${FIX}`,
    )
  }
  return { slice, cgroup }
}
