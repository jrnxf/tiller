// How busy this machine is, for `GET /v1/machine` (thread protocol spec 5.31).
//
// Linux reads `/proc`, not `node:os`. In an LXC container, lxcfs puts the
// limits of the container in `/proc/meminfo`, and `os.totalmem()` still gives
// the memory of the host (measured: 31 GiB for a container of 16 GiB).
// Where the numbers are wider than the runner:
// - A Docker container has the `/proc` of its host, so the load and the memory
//   are those of the host, not of a limit on the container.
// - lxcfs passes the load of the host on, unless it runs with `-l`.
// - `MemAvailable` counts the ARC of ZFS as used, as `free` does.
// - A ZFS dataset gives as its total what it holds and what it can still take,
//   so the total moves when another dataset grows.
import { readFile, statfs } from "node:fs/promises"
import { cpus, loadavg, totalmem } from "node:os"
import { dirname } from "node:path"

import { systemTool } from "./tools"

import type { MachineNumbers } from "@jrnxf/tiller/chat/protocol"

type Load = NonNullable<MachineNumbers["load"]>
type Memory = NonNullable<MachineNumbers["memory"]>
type Disk = NonNullable<MachineNumbers["disk"]>

/** How long an answer waits for one number before it leaves the number out. */
const READ_LIMIT_MS = 2_000

/** The memory of a `/proc/meminfo`, or null when it lacks a field. */
export function parseMeminfo(text: string): Memory | null {
  const field = (name: string) => {
    const match = new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(text)
    return match === null ? null : Number(match[1]) * 1024
  }
  const total = field("MemTotal")
  const available = field("MemAvailable")
  if (total === null || total === 0 || available === null) return null
  return { used: Math.max(0, total - available), total }
}

/**
 * The bytes in use of an output of `vm_stat`, or null when it lacks a field:
 * the "Memory Used" of Activity Monitor, which is the memory of the apps, the
 * wired memory and the compressor. The file cache and the purgeable pages are
 * free to take, and "Pages free" counts neither.
 */
export function parseVmStat(text: string): number | null {
  const page = /page size of (\d+) bytes/.exec(text)
  const pages = (name: string) => {
    const match = new RegExp(`^${name}:\\s+(\\d+)\\.$`, "m").exec(text)
    return match === null ? null : Number(match[1])
  }
  const apps = pages("Anonymous pages")
  const purgeable = pages("Pages purgeable")
  const wired = pages("Pages wired down")
  const compressor = pages("Pages occupied by compressor")
  if (
    page === null ||
    apps === null ||
    purgeable === null ||
    wired === null ||
    compressor === null
  ) {
    return null
  }
  return (Math.max(0, apps - purgeable) + wired + compressor) * Number(page[1])
}

async function readLoad(): Promise<Load | null> {
  const averages =
    process.platform === "linux"
      ? (await readFile("/proc/loadavg", "utf8")).split(" ", 3).map(Number)
      : loadavg()
  const [one, five, fifteen] = averages
  const cores = cpus().length
  if (
    one === undefined ||
    five === undefined ||
    fifteen === undefined ||
    !averages.every(Number.isFinite) ||
    cores === 0
  ) {
    return null
  }
  return { one, five, fifteen, cores }
}

async function readMemory(): Promise<Memory | null> {
  if (process.platform === "linux") {
    return parseMeminfo(await readFile("/proc/meminfo", "utf8"))
  }
  if (process.platform !== "darwin") return null
  const child = Bun.spawn([systemTool("vm_stat")], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: READ_LIMIT_MS,
    killSignal: "SIGKILL",
  })
  const used = parseVmStat(await new Response(child.stdout).text())
  return used === null ? null : { used, total: totalmem() }
}

/** The volume of a folder. A folder that no thread made yet: of its parent. */
async function volume(folder: string): Promise<Disk> {
  try {
    // The blocks count in `frsize`, as `df` reads them. `bsize` is the best size
    // of a read, and on a FUSE disk it can be larger.
    const { bavail, blocks, frsize } = await statfs(folder)
    return { free: bavail * frsize, total: blocks * frsize }
  } catch (error) {
    const parent = dirname(folder)
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    if (parent === folder) throw error
    return volume(parent)
  }
}

/**
 * Of the volumes of the folders, the one with less room. It waits for each of
 * them, also when one fails: an answer before the end of a read that hangs
 * would let the next call start one more. With one that failed, the volume with
 * less room is not known.
 */
async function readDisk(folders: readonly string[]): Promise<Disk | null> {
  const reads = await Promise.allSettled(folders.map(volume))
  const disks = reads.flatMap((read) =>
    read.status === "fulfilled" ? [read.value] : [],
  )
  if (disks.length < reads.length) return null
  const [least] = disks.toSorted((a, b) => a.free - b.free)
  return least === undefined || least.total === 0 ? null : least
}

/**
 * Bounds a read. A call waits at most `limitMs`, then gives undefined, as it
 * does for a read that failed. A call during a read joins it. So a dead
 * network disk holds one thread of the pool that the runner reads files with
 * for each folder on it, and not one more for each call. For that, `read` ends
 * only when each part of it has ended.
 */
export function bounded<T>(
  read: () => Promise<T | null>,
  limitMs = READ_LIMIT_MS,
): () => Promise<T | undefined> {
  let current: Promise<T | undefined> | null = null
  const start = async () => {
    try {
      return (await read()) ?? undefined
    } catch {
      return undefined
    }
  }
  return async () => {
    current ??= start().finally(() => {
      current = null
    })
    const { promise: late, resolve } = Promise.withResolvers<undefined>()
    const timer = setTimeout(() => resolve(undefined), limitMs)
    try {
      return await Promise.race([current, late])
    } finally {
      clearTimeout(timer)
    }
  }
}

/** Reads the numbers of this machine. `folders`: where the threads write. */
export function machineReader(
  folders: readonly string[],
): () => Promise<Omit<MachineNumbers, "runs">> {
  const reads = {
    load: bounded(readLoad),
    memory: bounded(readMemory),
    disk: bounded(() => readDisk(folders)),
  }
  return async () => {
    const [load, memory, disk] = await Promise.all([
      reads.load(),
      reads.memory(),
      reads.disk(),
    ])
    return {
      ...(load === undefined ? {} : { load }),
      ...(memory === undefined ? {} : { memory }),
      ...(disk === undefined ? {} : { disk }),
    }
  }
}
