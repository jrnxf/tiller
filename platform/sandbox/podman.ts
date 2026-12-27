// The sandbox of a run as one rootless Podman container (M4 6.1, 6.2). This
// is the only module that starts the container of a run (the lint rule in
// .oxlintrc.json). egress.ts starts the proxy of the run.
//
// The container has no network, no capability, no new privileges, a
// read-only image, one volume at /work and a scratch volume at /tmp. It runs
// as uid 1000, not root. Memory has no swap, and processors and processes
// have a cgroup limit. Nothing of the host passes into it: no env, no proxy
// setting of the host, and no host path but the read-only folders below.
//
// A sandbox with egress (M4 6.8) also mounts the socket folder of its proxy,
// read-only. A relay on its loopback carries each connection to that socket,
// and HTTPS_PROXY names the relay. The relay is a child of the first command
// of the container, so a kill of the run spares it, and a start runs it
// again.
//
// A sandbox with a model proxy (M4 6.11) mounts the socket folder of that
// proxy the same way, and a second relay carries port 3129 of its loopback to
// it. `claude` reaches the model API only through it.
//
// A sandbox with skills (decision 0004) mounts the skill folder of its run,
// read-only, at /run/skills. The service writes each skill set there on the
// host, so code of the run can read the skills and run their scripts, but
// cannot change them. A copy of the volume does not take the folder along.
//
// `attach` starts `claude` with a `podman exec` whose standard input and
// output stay open to the service (M4 6.3). Its env has the marker
// TILLER_ATTACHED=1, and the kill of a run ends it by that marker: see
// exec-wrapper.sh.
//
// Bytes of the volume move in and out through standard input and output of
// an exec, never through a host path. A command runs detached in the
// container, under the wrapper in exec-wrapper.sh, which keeps its record under
// /work/logs/<callId>. So a command does not belong to the service process
// (M4 6.5).
//
// At the process limit of a run an exec does not start, or its script can
// start no process. So a kill, and a status that the exec cannot give, run
// the wrapper in a second container that joins the processes of the run and
// has a limit of its own.
//
// /tmp of a run is the scratch volume `agents-scratch-<runId>` on the disk,
// not a tmpfs: a file on a tmpfs is memory of the cgroup, and the limit has
// no swap, so a large download or a test database in /tmp killed the run.
// The volume lives as long as the container: a stop keeps it, and each
// removal of the container removes it, also for a run whose volume is kept.
// The disk limit counts it with the volume of the run.

import { spawn } from "node:child_process"
import { readFileSync } from "node:fs"
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"

import { sandboxDefaults } from "../config-values"
import { readDisk } from "../disk"
import { IMAGE_LABELS_FORMAT, parseImageLabels } from "./image-fit"
import { inFolder, inVolume, SKILLS, skillSetName, WORK } from "./paths"
import { podmanEnv, runPodman, type PodmanResult } from "./podman-run"
import { CGROUP_ROOT, poolSlice, setPool } from "./pool"
import {
  badPath,
  tooLarge,
  EGRESS_SOCKET,
  SandboxError,
  sandboxName,
  checkInstance,
  hasInstance,
  INSTANCE_LABEL,
  MODEL_PORT,
  MODEL_SOCKET,
  SANDBOX_PREFIX,
  SCRATCH_PREFIX,
  scratchName,
  TOOLS_LABEL,
  toolsOfLabel,
  type AttachedProcess,
  type CommandOutput,
  type CommandStatus,
  type Sandbox,
  type SandboxEntry,
  type SandboxPoolCounts,
  type SandboxSpec,
  type SkillSetFile,
} from "./types"

/**
 * The volume label that keeps the image, for a container on the volume after
 * the container of the run is gone. A copied volume names the image of the
 * run that it was copied for.
 */
const IMAGE_LABEL = "agents.image"

const LOGS = `${WORK}/logs`

// uid 1000 with no name from the host: by default Podman copies the name of
// the host account into /etc/passwd of the container.
const USER = "1000:1000"
const PASSWD_ENTRY = "agent:*:1000:1000:agent:/tmp:/bin/sh"

/** The isolation flags of every container this module starts (M4 6.1). */
const ISOLATION = [
  "--network=none",
  "--cap-drop=ALL",
  "--security-opt=no-new-privileges",
  `--user=${USER}`,
  `--passwd-entry=${PASSWD_ENTRY}`,
  "--read-only",
  "--read-only-tmpfs=false",
  // Podman passes the proxy variables of its own env by default.
  "--http-proxy=false",
  "--pull=never",
]

/**
 * /tmp of a throwaway container: it lives for one script, so a tmpfs. The
 * container of a run mounts its scratch volume there instead.
 */
const THROWAWAY_TMP = "--tmpfs=/tmp:rw,mode=1777"

/** Where the scratch volume of a run is in its container. */
const TMP = "/tmp"

/** Where the socket folder of the egress proxy is in the container. */
const EGRESS_DIR = "/run/egress"
/** The relay on the loopback of the container. */
const PROXY_URL = "http://127.0.0.1:3128"
/** Where the socket folder of the model proxy is in the container. */
const MODEL_DIR = "/run/model"

function relay(port: number, socket: string): string {
  return `socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:${socket} &`
}

/**
 * The first command of a container: the relays that its spec needs, then a
 * sleep that keeps it up. With no relay, only the sleep.
 */
function firstCommand(spec: SandboxSpec): string[] {
  const relays = [
    ...(spec.egress ? [relay(3128, `${EGRESS_DIR}/${EGRESS_SOCKET}`)] : []),
    ...(spec.model ? [relay(MODEL_PORT, `${MODEL_DIR}/${MODEL_SOCKET}`)] : []),
  ]
  return relays.length === 0
    ? ["sleep", "infinity"]
    : ["sh", "-c", `${relays.join(" ")} exec sleep infinity`]
}

// An env name that `podman exec --env` takes as one pair.
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// A call id becomes a folder name in the container.
const CALL_ID = /^[A-Za-z0-9_-]{1,128}$/

const WRAPPER = readFileSync(
  new URL("exec-wrapper.sh", import.meta.url),
  "utf8",
)

/** The arguments of one action of the wrapper (exec-wrapper.sh). */
function wrapperArgs(action: string, ...args: string[]): string[] {
  return [WRAPPER, action, ...args]
}

// Exit 44: no such file.
// With a size in $2, no more than that many bytes leave the container, also
// from a file that grows during the read.
const READ_SCRIPT = `[ -f "$1" ] || exit 44
[ -z "$2" ] || exec head -c "$2" -- "$1"
exec cat -- "$1"`

// Exit 45: the path cannot hold a file, because it is a folder, goes
// through a file, or is a link that leaves the volume ($2). `readlink -m`
// follows each link, so the new file takes the place of the one that the path
// names, and a link stays a link. The new file takes the mode of the old one.
// `mv -T`, so a folder at the path never takes the file inside it.
const WRITE_SCRIPT = `set -eu
target="$(readlink -m -- "$1")" || exit 45
case "$target" in "$2"/*) ;; *) exit 45 ;; esac
[ ! -d "$target" ] || exit 45
dir="$(dirname -- "$target")"
parent="$dir"
while [ ! -e "$parent" ]; do parent="$(dirname -- "$parent")"; done
[ -d "$parent" ] || exit 45
mkdir -p -- "$dir"
tmp="$target.tmp.$$"
trap 'rm -f -- "$tmp"' EXIT
cat > "$tmp"
[ ! -f "$target" ] || chmod --reference="$target" -- "$tmp"
mv -fT -- "$tmp" "$target"`

// A new file of the owner in the folder $1, with the name $2 (interactive
// session spec 4.3). Exit 45: the folder is a link, goes through one, or is
// not a folder. The check runs again after the mkdir, which can make the
// folder. Exit 46: an entry, a link among them, has the name. `set -C` opens
// the file with O_EXCL, so the write never replaces an entry, also one that
// comes after the check. A redirect that fails leaves `created` at 0. A race
// in the sandbox can still move the folder after the check. It reaches only
// files that the agent user can change itself.
const WRITE_NEW_SCRIPT = `set -eu
[ "$(readlink -m -- "$1")" = "$1" ] || exit 45
mkdir -p -- "$1" 2>/dev/null || exit 45
[ "$(readlink -m -- "$1")" = "$1" ] && [ -d "$1" ] || exit 45
path="$1/$2"
[ ! -e "$path" ] && [ ! -L "$path" ] || exit 46
set -C
created=0
if { created=1; cat; } > "$path"; then exit 0; fi
[ "$created" = 1 ] || exit 46
exit 1`

// Removes the file $2 in the folder $1 that writeNewFile made (interactive
// session spec 5.5). Exit 45: the folder is a link, goes through one, or is
// not a folder. Exit 46: the entry is gone, is a link or is not a plain file.
// `rm` removes the entry itself and never follows a link.
const REMOVE_SCRIPT = `set -eu
[ "$(readlink -m -- "$1")" = "$1" ] && [ -d "$1" ] || exit 45
path="$1/$2"
[ -f "$path" ] && [ ! -L "$path" ] || exit 46
rm -f -- "$path"`

// A name of one entry: no slash, and no leading dot.
const NEW_FILE_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/

type Result = PodmanResult

/**
 * How long a command of a read that a screen or a new run waits for may take.
 * Measured on a host with 40 volumes of 40,000 files: an image inspect takes
 * 20 ms, and `system df`, which reads every volume, takes up to 7.5 s. The
 * `info` of the free disk read takes up to 873 ms at a load of 26 on 12
 * processors.
 */
const READ_LIMITS = {
  // One `podman container inspect` for the control group path, then a read
  // of its files on the host: at a stream start, a tool result, a stop or a
  // failed run.
  memoryMs: 10_000,
  imageToolsMs: 5_000,
  storageMs: 15_000,
  freeDiskMs: 5_000,
}

/**
 * The time limit of the removal of one attached file. The script is one
 * `rm`, so the time is the start of the exec. The reads above take up to
 * 873 ms at a load of 26, so 10 s leaves a wide margin.
 */
const REMOVE_LIMIT_MS = 10_000

type Container = { pid: number; image: string }

// Podman can name a mount by the resolved path of its source.
async function samePath(one: string, other: string): Promise<boolean> {
  return (await realOrResolved(one)) === (await realOrResolved(other))
}

async function isFolder(path: string): Promise<boolean> {
  return stat(path).then(
    (info) => info.isDirectory(),
    () => false,
  )
}

// The resolved path of a source that does not exist (yet).
function realOrResolved(path: string): Promise<string> {
  return realpath(path).catch(() => resolve(path))
}

export type PodmanSandboxOptions = {
  /**
   * The service instance, for the label of each container and volume. The
   * list shows only the objects with this label (INSTANCE_LABEL).
   */
  instance: string
  /**
   * The host folder that holds the skill folder of each run (decision 0004),
   * one `<runId>/` each. Only the account of the service passes it.
   */
  skillsDir: string
  /** The Podman binary. Default: `podman` on PATH. */
  binary?: string
  /**
   * The memory pool of all sandboxes of the instance, in MB
   * (SANDBOX_MEMORY_TOTAL_MB). Their parent control group holds it plus
   * POOL_HEADROOM_MB as its hard limit (pool.ts). Default: `sandboxDefaults.memoryTotalMb`.
   */
  memoryTotalMb?: number
  /** The time limits of the reads. Default: `READ_LIMITS`. */
  readLimits?: Partial<typeof READ_LIMITS>
}

const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/

/**
 * Writes the files of a skill set into the new folder `root`. Each folder
 * gets mode 755 and each file 644 or 755, whatever the umask of the service:
 * the user of the container is another uid on the host, so it reads them as
 * any user.
 */
async function writeSkillSet(
  root: string,
  files: readonly SkillSetFile[],
): Promise<void> {
  const folders = new Set<string>([root])
  for (const file of files) {
    const path = inFolder(root, file.path)
    if (path === null) throw badPath(file.path)
    for (let dir = dirname(path); !folders.has(dir); dir = dirname(dir)) {
      folders.add(dir)
    }
    await mkdir(dirname(path), { recursive: true })
    const mode = file.executable ? 0o755 : 0o644
    // `wx`: two files with one path fail, and no link is followed.
    await writeFile(path, file.bytes, { flag: "wx", mode })
    await chmod(path, mode)
  }
  for (const dir of folders) await chmod(dir, 0o755)
}

function fail(runId: string, what: string, result: Result): never {
  const stderr = result.stderr.trim()
  if (/no such (container|volume)/i.test(stderr)) {
    throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
  }
  if (/state improper|is not running/i.test(stderr)) {
    throw new SandboxError("stopped", `The sandbox of run ${runId} is stopped.`)
  }
  throw new Error(
    `podman ${what} for run ${runId} failed (${result.exitCode}): ${stderr}`,
  )
}

function record(callId: string): string {
  if (!CALL_ID.test(callId)) {
    throw new Error(`The call id ${JSON.stringify(callId)} is not valid.`)
  }
  return `${LOGS}/${callId}`
}

// The status script prints the state, the place of the log, and the log.
function parseStatus(stdout: Uint8Array): CommandStatus {
  const decoder = new TextDecoder()
  const lineEnd = (start: number) => {
    const end = stdout.indexOf(0x0a, start)
    return end === -1 ? stdout.length : end
  }
  const headEnd = lineEnd(0)
  const placeEnd = lineEnd(headEnd + 1)
  const head = decoder.decode(stdout.subarray(0, headEnd))
  // A record with no log has no place.
  const [from = 0, count = 0] = decoder
    .decode(stdout.subarray(headEnd + 1, placeEnd))
    .split(" ")
    .map(Number)
  const rest = stdout.subarray(placeEnd + 1)
  const output = decoder.decode(rest)
  // The decoder replaces what is not UTF-8, and drops a byte order mark.
  const exact =
    from === 0 &&
    !output.includes("\uFFFD") &&
    Buffer.byteLength(output) === rest.length
  const found: CommandOutput = {
    output,
    ...(!exact && {
      log: {
        from,
        bytes: rest.subarray(Math.max(0, rest.length - count)),
      },
    }),
  }
  if (head === "none") return { state: "none" }
  if (head === "running") return { state: "running", ...found }
  if (head === "lost") return { state: "lost", ...found }
  const ended = /^ended (\d+) ([01]) (\d+)$/.exec(head)
  if (ended) {
    return {
      state: "ended",
      exitCode: Number(ended[1]),
      timedOut: ended[2] === "1",
      durationMs: Number(ended[3]),
      ...found,
    }
  }
  throw new Error(`The status script printed ${JSON.stringify(head)}.`)
}

/**
 * The byte count in a file of a control group. A kernel with no such file
 * gives null, and so does `max` in memory.max, which is no limit.
 */
async function cgroupBytes(path: string): Promise<number | null> {
  const text = await readFile(path, "utf8").catch(() => "")
  const found = /^(\d+)$/.exec(text.trim())?.[1]
  return found === undefined ? null : Number(found)
}

/** The count of a key in a memory.events file, or null with none. */
function eventCount(text: string, key: string): number | null {
  const found = new RegExp(`^${key} (\\d+)$`, "m").exec(text)?.[1]
  return found === undefined ? null : Number(found)
}

/** The OOM counts of the pool in `dir`, or null when `dir` is not a pool. */
async function poolCounts(
  dir: string,
  slice: string,
): Promise<SandboxPoolCounts | null> {
  if (basename(dir) !== slice) return null
  const read = (file: string) =>
    readFile(join(dir, file), "utf8").catch(() => "")
  const [local, tree] = await Promise.all([
    read("memory.events.local"),
    read("memory.events"),
  ])
  const ooms = eventCount(local, "oom")
  const treeOoms = eventCount(tree, "oom")
  const treeKills = eventCount(tree, "oom_kill")
  if (ooms === null || treeOoms === null || treeKills === null) return null
  return { ooms, treeOoms, treeKills }
}

// The JSON list that a `podman ... ls --format json` prints, empty for no output.
function jsonList(bytes: Uint8Array): unknown[] {
  return JSON.parse(new TextDecoder().decode(bytes) || "[]") as unknown[]
}

export function createPodmanSandbox(options: PodmanSandboxOptions): Sandbox {
  const binary = options.binary ?? "podman"
  const instance = checkInstance(options.instance)
  const instanceLabel = `${INSTANCE_LABEL}=${instance}`
  const readLimits = { ...READ_LIMITS, ...options.readLimits }
  const memoryTotalMb = options.memoryTotalMb ?? sandboxDefaults.memoryTotalMb

  /**
   * Sets the limit of the pool again, from the config, and checks it. Each
   * create and each start call it, so no container starts outside a pool
   * that holds.
   */
  function pool() {
    return setPool(instance, memoryTotalMb)
  }

  /** The host folder that the container of a run mounts at `SKILLS`. */
  function skillFolder(runId: string): string {
    if (!RUN_ID.test(runId)) {
      throw new Error(`The run id ${JSON.stringify(runId)} is not valid.`)
    }
    return join(options.skillsDir, runId)
  }

  function podman(
    args: string[],
    options?: { stdin?: Uint8Array; timeLimitMs?: number },
  ): Promise<Result> {
    return runPodman(binary, args, options)
  }

  /** The disk that holds the volumes of the container storage. */
  async function storageDisk(timeLimitMs?: number): Promise<{
    totalBytes: number
    freeBytes: number
  }> {
    const result = await podman(["info", "--format={{.Store.VolumePath}}"], {
      timeLimitMs,
    })
    const path = new TextDecoder().decode(result.stdout).trim()
    const disk =
      result.exitCode === 0 && path !== "" ? await readDisk(path) : null
    if (disk === null) {
      throw new Error(
        `The free disk of the container storage could not be read: ${result.stderr.trim()}`,
      )
    }
    return disk
  }

  async function ok(
    runId: string,
    args: string[],
    options?: { stdin?: Uint8Array; timeLimitMs?: number },
  ) {
    const result = await podman(args, options)
    if (result.exitCode !== 0) fail(runId, args[0] ?? "", result)
    return result
  }

  async function exists(kind: "container" | "volume", name: string) {
    return (await podman([kind, "exists", name])).exitCode === 0
  }

  /**
   * Throws when the image is not on the machine. No call pulls one, so the
   * message gives the command that builds it (M4 7).
   */
  async function requireImage(runId: string, image: string) {
    const result = await podman(["image", "exists", image])
    if (result.exitCode === 1) {
      throw new SandboxError(
        "no_image",
        `The sandbox image ${image} is not on this machine. Build it with: tiller sandbox ensure`,
      )
    }
    if (result.exitCode !== 0) fail(runId, "image exists", result)
  }

  /**
   * The container of a run, or undefined when there is none. `pid` is the id
   * that the host gives its process 1, and 0 when it is stopped. `image` is
   * the id of its image, which stays on the machine while the container
   * lives.
   */
  async function inspect(runId: string): Promise<Container | undefined> {
    const result = await podman([
      "container",
      "inspect",
      "--format",
      "{{.State.Pid}} {{.Image}}",
      sandboxName(runId),
    ])
    if (result.exitCode !== 0) {
      if (/no such container/i.test(result.stderr)) return undefined
      fail(runId, "inspect", result)
    }
    const [pid, image] = new TextDecoder()
      .decode(result.stdout)
      .trim()
      .split(" ")
    return { pid: Number(pid), image: image ?? "" }
  }

  async function volumeImage(runId: string): Promise<string> {
    const result = await ok(runId, [
      "volume",
      "inspect",
      "--format",
      `{{index .Labels "${IMAGE_LABEL}"}}`,
      sandboxName(runId),
    ])
    const image = new TextDecoder().decode(result.stdout).trim()
    if (!image) {
      throw new Error(`The volume of run ${runId} has no image label.`)
    }
    return image
  }

  /** Runs a script in the live container of a run. */
  function inside(
    runId: string,
    script: string,
    args: string[],
    stdin?: Uint8Array,
    timeLimitMs?: number,
  ): Promise<Result> {
    return podman(
      [
        "exec",
        ...(stdin ? ["--interactive"] : []),
        sandboxName(runId),
        "sh",
        "-c",
        script,
        "sh",
        ...args,
      ],
      { stdin, timeLimitMs },
    )
  }

  /**
   * The image for a throwaway container of a run: the image of its container,
   * which stays while the container lives, else the label of its volume.
   */
  async function runImage(runId: string, container?: Container) {
    return container?.image || (await volumeImage(runId))
  }

  /**
   * Runs a script in a throwaway container of an image, on the volumes of
   * the mounts. With the host id of a live container of a run, it also sees
   * its processes. The path of the namespace, unlike `--pid=container:`,
   * never starts a stopped container.
   */
  function onVolume(
    image: string,
    mounts: string[],
    script: string,
    args: string[],
    join?: number,
  ): Promise<Result> {
    return podman([
      "run",
      "--rm",
      ...ISOLATION,
      THROWAWAY_TMP,
      // A process of the run could act through this one, so it has limits.
      ...(join
        ? [`--pid=ns:/proc/${join}/ns/pid`, "--pids-limit=64", "--memory=256m"]
        : []),
      ...mounts.flatMap((mount) => ["--volume", mount]),
      image,
      "sh",
      "-c",
      script,
      "sh",
      ...args,
    ])
  }

  /** Removes the scratch volume of a run, when it has one. */
  async function removeScratch(runId: string) {
    const name = scratchName(runId)
    if (!(await exists("volume", name))) return
    const result = await podman(["volume", "rm", "--force", name])
    if (result.exitCode !== 0 && !/no such volume/i.test(result.stderr)) {
      fail(runId, "volume rm", result)
    }
  }

  // Kills each process of the container at once: a run that ended needs no
  // clean stop. The scratch volume goes with it, after it: a volume in use
  // cannot go.
  async function removeContainer(runId: string) {
    const result = await podman([
      "rm",
      "--force",
      "--ignore",
      "--time=0",
      sandboxName(runId),
    ])
    if (result.exitCode !== 0) fail(runId, "rm", result)
    await removeScratch(runId)
  }

  /** The mountpoint of a volume on the host, or null when it is not there. */
  async function mountpoint(
    runId: string,
    name: string,
    timeLimitMs: number | undefined,
  ): Promise<string | null> {
    const found = await podman(
      ["volume", "inspect", "--format={{.Mountpoint}}", name],
      { timeLimitMs },
    )
    if (found.exitCode !== 0) {
      if (/no such volume/i.test(found.stderr)) return null
      fail(runId, "volume inspect", found)
    }
    return new TextDecoder().decode(found.stdout).trim()
  }

  return {
    async create(runId, spec: SandboxSpec) {
      const name = sandboxName(runId)
      if (await exists("container", name)) {
        throw new SandboxError("exists", `Run ${runId} has a sandbox.`)
      }
      // Before the volume, so a run with no image leaves nothing behind.
      await requireImage(runId, spec.image)
      // A run whose pool does not hold leaves nothing behind either.
      const { slice } = await pool()
      // A volume with no container is the copy of a retry: the container
      // goes on it.
      if (!(await exists("volume", name))) {
        await ok(runId, [
          "volume",
          "create",
          "--label",
          `${IMAGE_LABEL}=${spec.image}`,
          "--label",
          instanceLabel,
          name,
        ])
      }
      if (spec.skills === true) {
        // After the volume: `remove` deletes the folder, and the sweeper
        // finds a run by its volume.
        await mkdir(options.skillsDir, { recursive: true, mode: 0o700 })
        await mkdir(skillFolder(runId), { recursive: true })
        await chmod(skillFolder(runId), 0o755)
      }
      // With no container, a scratch volume is a leftover of a crash or of
      // a container that did not fit: /tmp starts empty. The image gives
      // the new volume the owner and the mode of its /tmp (root, 1777) at
      // the first mount.
      await removeScratch(runId)
      await ok(runId, [
        "volume",
        "create",
        "--label",
        instanceLabel,
        scratchName(runId),
      ])
      const { memoryMb, cpus, pids } = spec.limits
      await ok(runId, [
        "run",
        "--detach",
        `--name=${name}`,
        "--label",
        instanceLabel,
        // The parent of the container, with the pool as its memory limit:
        // the sandboxes together never take more than the pool.
        `--cgroup-parent=${slice}`,
        // A reaper as process 1: a detached command outlives its exec and
        // must not stay a zombie that counts against the process limit.
        "--init",
        ...ISOLATION,
        `--memory=${memoryMb}m`,
        `--memory-swap=${memoryMb}m`,
        `--cpus=${cpus}`,
        `--pids-limit=${pids}`,
        `--volume=${name}:${WORK}`,
        `--volume=${scratchName(runId)}:${TMP}`,
        `--workdir=${WORK}`,
        ...(spec.egress
          ? [
              `--volume=${spec.egress.socketDir}:${EGRESS_DIR}:ro`,
              // Some tools read only the lower case form. Node reads
              // neither without NODE_USE_ENV_PROXY.
              `--env=HTTPS_PROXY=${PROXY_URL}`,
              `--env=https_proxy=${PROXY_URL}`,
              "--env=NODE_USE_ENV_PROXY=1",
            ]
          : []),
        ...(spec.model
          ? [`--volume=${spec.model.socketDir}:${MODEL_DIR}:ro`]
          : []),
        ...(spec.skills === true
          ? [`--volume=${skillFolder(runId)}:${SKILLS}:ro`]
          : []),
        spec.image,
        ...firstCommand(spec),
      ])
    },

    async start(runId) {
      // A reboot drops the limit of the pool, and a start of a container
      // makes the slice again with none.
      await pool()
      await ok(runId, ["start", sandboxName(runId)])
    },

    async fits(runId, spec) {
      const found = await podman(["container", "inspect", sandboxName(runId)])
      if (found.exitCode !== 0) {
        if (/no such container/i.test(found.stderr)) return false
        fail(runId, "inspect", found)
      }
      const [container] = JSON.parse(
        new TextDecoder().decode(found.stdout),
      ) as {
        Mounts?:
          | { Name?: string; Source?: string; Destination?: string }[]
          | null
        ImageName?: string
        Config?: { Cmd?: string[] | null }
        HostConfig?: { CgroupParent?: string }
      }[]
      // A run whose profile got an image file since its last start gets a
      // container from the new image (run profile spec 3.6). Podman names a
      // local image with `localhost/` in front.
      if (localImage(container?.ImageName ?? "") !== localImage(spec.image)) {
        return false
      }
      // A container from before the pool sits outside it, and a start does
      // not move it.
      if (container?.HostConfig?.CgroupParent !== poolSlice(instance)) {
        return false
      }
      // A container from before the scratch volume has a tmpfs at /tmp.
      const scratch = container?.Mounts?.find((one) => one.Destination === TMP)
      if (scratch?.Name !== scratchName(runId)) return false
      const mount = container?.Mounts?.find(
        (one) => one.Destination === MODEL_DIR,
      )
      const relayed = (container?.Config?.Cmd ?? []).some((part) =>
        part.includes(`TCP-LISTEN:${MODEL_PORT},`),
      )
      // The host list lives in the egress proxy, which starts again on a
      // change. The container holds only the way to it, or none.
      const way = container?.Mounts?.find(
        (one) => one.Destination === EGRESS_DIR,
      )
      const sameWay =
        spec.egress === undefined
          ? way === undefined
          : way?.Source !== undefined &&
            (await samePath(way.Source, spec.egress.socketDir))
      if (!sameWay) return false
      const shelf = container?.Mounts?.find((one) => one.Destination === SKILLS)
      // `podman start` fails when the source of a mount is gone, for
      // example after a restore of the data folder without it.
      const sameSkills =
        spec.skills === true
          ? shelf?.Source !== undefined &&
            (await isFolder(skillFolder(runId))) &&
            (await samePath(shelf.Source, skillFolder(runId)))
          : shelf === undefined
      if (!sameSkills) return false
      return spec.model === undefined
        ? mount === undefined && !relayed
        : mount?.Source !== undefined &&
            (await samePath(mount.Source, spec.model.socketDir)) &&
            relayed
    },

    async stop(runId) {
      await ok(runId, ["stop", "--time=2", sandboxName(runId)])
    },

    async exec(runId, callId, command, limits) {
      const result = await inside(
        runId,
        WRAPPER,
        wrapperArgs(
          "start",
          record(callId),
          // The shell counts in whole seconds, and 0 would mean no limit.
          String(Math.max(1, Math.ceil(limits.timeoutSeconds))),
          command,
        ),
      )
      if (result.exitCode !== 0) fail(runId, "exec", result)
    },

    async status(runId, callId) {
      const args = wrapperArgs("status", record(callId))
      if ((await inspect(runId))?.pid) {
        const result = await inside(runId, WRAPPER, args)
        if (result.exitCode === 0) return parseStatus(result.stdout)
      }
      // The container does not run, or no exec starts in it. The volume
      // holds the record. With no live container, no command of it runs.
      const container = await inspect(runId)
      const result = await onVolume(
        await runImage(runId, container),
        [`${sandboxName(runId)}:${WORK}:ro`],
        WRAPPER,
        args,
        container?.pid,
      )
      if (result.exitCode !== 0) fail(runId, "status", result)
      return parseStatus(result.stdout)
    },

    async kill(runId, callId) {
      const args =
        callId === undefined
          ? wrapperArgs("kill-all", LOGS)
          : wrapperArgs("kill", record(callId))
      const container = await inspect(runId)
      if (container === undefined) {
        throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
      }
      if (container.pid === 0) {
        throw new SandboxError(
          "stopped",
          `The sandbox of run ${runId} is stopped.`,
        )
      }
      // Always from a second container, so it works at the process limit.
      const result = await onVolume(
        container.image,
        [`${sandboxName(runId)}:${WORK}:ro`],
        WRAPPER,
        args,
        container.pid,
      )
      if (result.exitCode !== 0) fail(runId, "kill", result)
    },

    attach(runId, command, { env, cwd }): AttachedProcess {
      const pairs = Object.entries(env).map(([name, value]) => {
        if (!ENV_NAME.test(name)) {
          throw new Error(`The env name ${JSON.stringify(name)} is not valid.`)
        }
        return `--env=${name}=${value}`
      })
      // Node streams, as the Agent SDK reads them. The cwd of the host side
      // is a temp folder for the `oom` file of conmon, as in podman().
      return spawn(
        binary,
        [
          "exec",
          "--interactive",
          `--workdir=${cwd}`,
          ...pairs,
          // Last, so no pair replaces it: the kill of the run finds the
          // attached process by it (exec-wrapper.sh).
          "--env=TILLER_ATTACHED=1",
          sandboxName(runId),
          ...command,
        ],
        {
          cwd: tmpdir(),
          // Only what Podman needs to find its storage: never a value of the
          // service reaches the container, which gets the pairs above.
          env: podmanEnv(),
          // The SDK reads only stdin and stdout. A stderr pipe that no one
          // reads fills, and then `claude` blocks on its next write.
          stdio: ["pipe", "pipe", "ignore"],
        },
      )
    },

    async imageLabels(runId) {
      const container = await inspect(runId)
      if (container === undefined) {
        throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
      }
      const result = await ok(runId, [
        "image",
        "inspect",
        "--format",
        IMAGE_LABELS_FORMAT,
        container.image,
      ])
      return parseImageLabels(new TextDecoder().decode(result.stdout))
    },

    async readFile(runId, path, maxBytes) {
      // One byte more than the caller takes tells a file over the size.
      const most = maxBytes === undefined ? "" : String(maxBytes + 1)
      const result = await inside(runId, READ_SCRIPT, [inVolume(path), most])
      if (result.exitCode === 44) return undefined
      if (result.exitCode !== 0) fail(runId, "read", result)
      if (maxBytes !== undefined && result.stdout.length > maxBytes) {
        throw tooLarge(path, maxBytes)
      }
      return result.stdout
    },

    async writeFile(runId, path, bytes) {
      const result = await inside(
        runId,
        WRITE_SCRIPT,
        [inVolume(path), WORK],
        bytes,
      )
      if (result.exitCode === 45) throw badPath(path)
      if (result.exitCode !== 0) fail(runId, "write", result)
    },

    async writeNewFile(runId, dir, name, bytes) {
      const path = `${dir}/${name}`
      if (inVolume(dir) !== dir || !NEW_FILE_NAME.test(name)) {
        throw badPath(path)
      }
      const result = await inside(runId, WRITE_NEW_SCRIPT, [dir, name], bytes)
      if (result.exitCode === 45) throw badPath(path)
      if (result.exitCode === 46) return false
      if (result.exitCode !== 0) fail(runId, "write", result)
      return true
    },

    async removeFile(runId, dir, name) {
      const path = `${dir}/${name}`
      if (inVolume(dir) !== dir || !NEW_FILE_NAME.test(name)) {
        throw badPath(path)
      }
      // The end of a run waits for the removal of the files of a dropped
      // steer, so a stuck exec must not hold it.
      const result = await inside(
        runId,
        REMOVE_SCRIPT,
        [dir, name],
        undefined,
        REMOVE_LIMIT_MS,
      )
      if (result.exitCode === 45) throw badPath(path)
      if (result.exitCode === 46) return false
      if (result.exitCode !== 0) fail(runId, "remove", result)
      return true
    },

    async copyVolume(fromRunId, toRunId, image) {
      const from = sandboxName(fromRunId)
      const to = sandboxName(toRunId)
      // A mount of a volume that is not there makes it, empty: the copy
      // would be an empty workspace with no error.
      if (!(await exists("volume", from))) {
        throw new SandboxError("no_sandbox", `No sandbox for run ${fromRunId}.`)
      }
      if (await exists("volume", to)) {
        throw new SandboxError("exists", `Run ${toRunId} has a sandbox.`)
      }
      // The image of the new run: the label of the old volume can name an
      // image that is gone.
      await requireImage(toRunId, image)
      await ok(toRunId, [
        "volume",
        "create",
        "--label",
        `${IMAGE_LABEL}=${image}`,
        "--label",
        instanceLabel,
        to,
      ])
      // The new volume is empty, so Podman gives it to the user of the
      // container at the first mount.
      const result = await onVolume(
        image,
        [`${from}:/from:ro`, `${to}:${WORK}`],
        `cp -a /from/. ${WORK}/`,
        [],
      )
      if (result.exitCode !== 0) {
        await podman(["volume", "rm", "--force", to])
        fail(fromRunId, "copy", result)
      }
    },

    removeContainer,

    async writeSkills(runId, files) {
      const dir = skillFolder(runId)
      const name = skillSetName(files)
      let entries: string[]
      try {
        entries = await readdir(dir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
        throw new SandboxError(
          "no_sandbox",
          `The sandbox of run ${runId} has no skill folder.`,
        )
      }
      // Each start writes the set again, also with the same hash: nothing
      // syncs it to the disk, so a power loss can leave empty files in it.
      // The new set comes in whole, by one rename.
      const temp = await mkdtemp(join(dir, ".new-"))
      try {
        await writeSkillSet(temp, files)
        await rm(join(dir, name), { recursive: true, force: true })
        await rename(temp, join(dir, name))
      } catch (error) {
        await rm(temp, { recursive: true, force: true })
        throw error
      }
      // An old set, and a part that a crash left.
      for (const entry of entries) {
        if (entry !== name) {
          await rm(join(dir, entry), { recursive: true, force: true })
        }
      }
      return `${SKILLS}/${name}`
    },

    async remove(runId) {
      const name = sandboxName(runId)
      await removeContainer(runId)
      // Before the volume, so a folder that cannot go yet is tried again. A
      // name that the sweeper finds can fail RUN_ID: no folder has that name.
      if (RUN_ID.test(runId)) {
        await rm(skillFolder(runId), { recursive: true, force: true })
      }
      if (await exists("volume", name)) {
        await ok(runId, ["volume", "rm", "--force", name])
      }
    },

    // The agent owns the files, and it can close a folder to the account of
    // the service. In the user namespace of Podman, the account reads all of
    // them, so the agent cannot hide a part of its volume. With `scratch`, the
    // scratch volume counts too, so /tmp is no way past the disk limit.
    // The time limit holds for all the commands together.
    async volumeBytes(runId, options = {}) {
      const { timeLimitMs, scratch = false } = options
      const deadline =
        timeLimitMs === undefined ? undefined : Date.now() + timeLimitMs
      const [work, tmp] = await Promise.all([
        mountpoint(runId, sandboxName(runId), timeLimitMs),
        scratch
          ? mountpoint(runId, scratchName(runId), timeLimitMs)
          : Promise.resolve(null),
      ])
      if (work === null) {
        throw new SandboxError("no_sandbox", `No sandbox for run ${runId}.`)
      }
      const paths = tmp === null ? [work] : [work, tmp]
      const used = await podman(["unshare", "du", "-sk", "--", ...paths], {
        timeLimitMs:
          deadline === undefined
            ? undefined
            : Math.max(1, deadline - Date.now()),
      })
      // A file that goes during the walk makes du exit 1, and its total still
      // counts all the rest. du prints one line for each path that it found:
      // the scratch volume can go with the container during the read.
      const sizes = new Map(
        [
          ...new TextDecoder().decode(used.stdout).matchAll(/^(\d+)\t(.*)$/gm),
        ].map(([, kib, path]) => [path, Number(kib)]),
      )
      const workKib = sizes.get(work)
      if (workKib === undefined) fail(runId, "unshare du", used)
      return (workKib + (tmp === null ? 0 : (sizes.get(tmp) ?? 0))) * 1024
    },

    // The control group of the container, read on the host, so no process
    // of the sandbox can change the answer. crun puts the memory limit on the
    // scope of the container and again on the group `container` below it,
    // which is all that a read inside the container sees. At the limit the
    // kernel can count the `oom` on the scope alone (seen with crun 1.21 on
    // Linux 7.0), so only the scope tells a kill at the limit from a kill of
    // a parent group or the host. `memory.peak` needs Linux 5.19. The
    // parent of the scope is the pool (pool.ts), whose own `oom` tells a
    // kill at the pool from a kill of the host.
    async memory(runId) {
      const found = await ok(
        runId,
        [
          "container",
          "inspect",
          "--format",
          "{{.State.Running}} {{.State.CgroupPath}}",
          sandboxName(runId),
        ],
        { timeLimitMs: readLimits.memoryMs },
      )
      const [running, path = ""] = new TextDecoder()
        .decode(found.stdout)
        .trim()
        .split(" ")
      if (running !== "true") {
        throw new SandboxError(
          "stopped",
          `The sandbox of run ${runId} is stopped.`,
        )
      }
      if (!path.startsWith("/") || path.split("/").includes("..")) {
        throw new Error(
          `The control group of the sandbox of run ${runId} is not known: ${JSON.stringify(path)}.`,
        )
      }
      const dir = join(CGROUP_ROOT, path)
      // The scope goes away when the container stops after the inspect.
      const events = await readFile(join(dir, "memory.events"), "utf8").catch(
        (error: unknown) => {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
          throw new SandboxError(
            "stopped",
            `The sandbox of run ${runId} is stopped.`,
          )
        },
      )
      const kills = /^oom_kill (\d+)$/m.exec(events)?.[1]
      const ooms = /^oom (\d+)$/m.exec(events)?.[1]
      if (kills === undefined || ooms === undefined) {
        throw new Error(
          `The memory events of the sandbox of run ${runId} have no OOM counts.`,
        )
      }
      return {
        oomKills: Number(kills),
        ooms: Number(ooms),
        pool: await poolCounts(dirname(dir), poolSlice(instance)),
        peakBytes: await cgroupBytes(join(dir, "memory.peak")),
        limitBytes: await cgroupBytes(join(dir, "memory.max")),
      }
    },

    async poolProblem() {
      return pool().then(
        () => null,
        (error: unknown) =>
          error instanceof Error ? error.message : String(error),
      )
    },

    async freeDiskBytes() {
      return (await storageDisk(readLimits.freeDiskMs)).freeBytes
    },

    // `system df` reads the volumes in the user namespace of Podman, as
    // `volumeBytes` does, so a folder that the agent closed still counts.
    async storage() {
      const timeLimitMs = readLimits.storageMs
      const [disk, result] = await Promise.all([
        storageDisk(timeLimitMs),
        podman(["system", "df", "--format", "json"], { timeLimitMs }),
      ])
      if (result.exitCode !== 0) {
        throw new Error(
          `The size of the container storage could not be read: ${result.stderr.trim()}`,
        )
      }
      const parts = JSON.parse(
        new TextDecoder().decode(result.stdout) || "[]",
      ) as { RawSize?: number }[]
      const usedBytes = parts.reduce(
        (sum, part) => sum + (part.RawSize ?? 0),
        0,
      )
      return { usedBytes, ...disk }
    },

    async imageTools(image) {
      const result = await podman(
        [
          "image",
          "inspect",
          `--format={{index .Labels "${TOOLS_LABEL}"}}`,
          image,
        ],
        { timeLimitMs: readLimits.imageToolsMs },
      )
      if (result.exitCode !== 0) {
        if (/image not known|no such image/i.test(result.stderr)) {
          return undefined
        }
        throw new Error(
          `The tools of the image ${image} could not be read: ${result.stderr.trim()}`,
        )
      }
      return toolsOfLabel(new TextDecoder().decode(result.stdout).trim())
    },

    async list(options) {
      const [containers, volumes] = await Promise.all([
        // One filter each: `volume ls` of Podman 5.4 shows an object that
        // meets any one of two filters, so the prefix is checked below.
        podman(
          [
            "ps",
            "--all",
            "--filter",
            `label=${instanceLabel}`,
            "--format",
            "json",
          ],
          options,
        ),
        podman(
          [
            "volume",
            "ls",
            "--filter",
            `label=${instanceLabel}`,
            "--format",
            "json",
          ],
          options,
        ),
      ])
      for (const result of [containers, volumes]) {
        if (result.exitCode !== 0) {
          throw new Error(`podman list failed: ${result.stderr.trim()}`)
        }
      }
      const entries: SandboxEntry[] = []
      for (const item of jsonList(containers.stdout) as {
        Names: string[]
        Created: number
        Labels: Record<string, string> | null
      }[]) {
        const name = item.Names[0] ?? ""
        if (!name.startsWith(SANDBOX_PREFIX)) continue
        if (!hasInstance(item.Labels, instance)) continue
        entries.push({
          kind: "container",
          runId: name.slice(SANDBOX_PREFIX.length),
          createdAt: new Date(item.Created * 1000),
        })
      }
      for (const item of jsonList(volumes.stdout) as {
        Name: string
        CreatedAt: string
        Labels: Record<string, string> | null
      }[]) {
        if (!hasInstance(item.Labels, instance)) continue
        const [kind, prefix] = item.Name.startsWith(SANDBOX_PREFIX)
          ? (["volume", SANDBOX_PREFIX] as const)
          : item.Name.startsWith(SCRATCH_PREFIX)
            ? (["scratch", SCRATCH_PREFIX] as const)
            : [undefined, ""]
        if (kind === undefined) continue
        entries.push({
          kind,
          runId: item.Name.slice(prefix.length),
          createdAt: new Date(item.CreatedAt),
        })
      }
      return entries
    },
  }
}

/** An image name as Podman stores a local one, with `localhost/` in front. */
function localImage(name: string): string {
  const first = name.split("/")[0] ?? ""
  const registry =
    name.includes("/") &&
    (first === "localhost" || first.includes(".") || first.includes(":"))
  return registry ? name : `localhost/${name}`
}
