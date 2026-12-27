// The boundary between the platform and the sandbox of a run (M4 6.2). The
// tools and the executor know only these types. Two implementations sit
// behind them: podman.ts, the only module that starts Podman, and fake.ts,
// which keeps files in memory so every test below the container level is free.

import type { Readable, Writable } from "node:stream"

/** The limits of one sandbox (M4 6.9). The disk limit is checked by the service. */
export type SandboxLimits = {
  memoryMb: number
  cpus: number
  pids: number
  diskMb: number
}

/**
 * The way out of a sandbox (M4 6.8): a host folder that holds the Unix socket
 * of the egress proxy of the run, as `EGRESS_SOCKET`. With none, the sandbox
 * has no egress at all.
 */
export type SandboxEgress = {
  socketDir: string
}

/**
 * The way to the model API (M4 6.11): a host folder that holds the Unix
 * socket of the model proxy of the run, as `MODEL_SOCKET`. A relay on the
 * loopback of the container carries port `MODEL_PORT` to it. With none, the
 * sandbox cannot reach the model.
 */
export type SandboxModel = {
  socketDir: string
}

export type SandboxSpec = {
  image: string
  limits: SandboxLimits
  egress?: SandboxEgress
  model?: SandboxModel
  /**
   * Mounts the skill folder of the run, read-only, at `SKILLS` (decision
   * 0004). `writeSkills` fills it.
   */
  skills?: boolean
}

/** One file of the skill set of a run, by its path in the set. */
export type SkillSetFile = Readonly<{
  path: string
  bytes: Uint8Array
  executable: boolean
}>

/** The file name of the socket of the egress proxy in its folder. */
export const EGRESS_SOCKET = "proxy.sock"

/** The file name of the socket of the model proxy in its folder. */
export const MODEL_SOCKET = "model.sock"

/** The port of the relay to the model proxy, on the loopback of a sandbox. */
export const MODEL_PORT = 3129

/**
 * The image label that holds the version of the `claude` binary in the image
 * (M4 6.12). The service compares it with the version of its SDK.
 */
export const CLAUDE_LABEL = "tiller.claude"
/**
 * The label of an image that holds the command prefix of the Bash tool
 * (sandbox/live-output). The service sets the prefix, so an image without it
 * fails every Bash call.
 */
export const LIVE_OUTPUT_LABEL = "tiller.live-output"
/**
 * The label of an image that holds the hash of its build files: the
 * Containerfile and each file that it copies (image-fit.ts). The service
 * refuses an image whose hash is not the hash of its own build files.
 */
export const BUILD_LABEL = "tiller.build"

/** The labels of an image that the fit check (image-fit.ts) reads. */
export type ImageLabels = {
  /** The `claude` version, or null when the image has no such label. */
  claude: string | null
  liveOutput: boolean
  /** The hash of the build files, or null when the image has none. */
  build: string | null
}

/**
 * One process in the container, with its standard input and output open to
 * the service (M4 6.2). Its shape is the `SpawnedProcess` of the Agent SDK,
 * which a Node `ChildProcess` already has.
 */
export type AttachedProcess = {
  stdin: Writable
  stdout: Readable
  readonly killed: boolean
  readonly exitCode: number | null
  readonly signalCode?: NodeJS.Signals | null
  kill(signal: NodeJS.Signals): boolean
  on(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void
  on(event: "error", listener: (error: Error) => void): void
  once(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void
  once(event: "error", listener: (error: Error) => void): void
  off(
    event: "exit",
    listener: (code: number | null, signal: NodeJS.Signals | null) => void,
  ): void
  off(event: "error", listener: (error: Error) => void): void
}

export type AttachOptions = {
  /** The whole env of the process. Nothing of the env of the service passes. */
  env: Record<string, string>
  /** The working folder in the container. */
  cwd: string
}

/** The limits of one command. The wrapper in the container enforces the time. */
export type ExecLimits = {
  timeoutSeconds: number
}

/**
 * The state of one command, read from its record under /work/logs/<callId>
 * (M4 6.5). `lost` means a record with no exit code and no process: the host
 * stopped, or the container was killed. `none` means no record at all: the
 * command never started. `timedOut` says that the command was killed at its
 * time limit. The output is the log of the command, with its middle cut when
 * it is longer than a status gives.
 */
export type CommandStatus =
  | ({ state: "running" } & CommandOutput)
  | ({
      state: "ended"
      exitCode: number
      timedOut: boolean
      durationMs: number
    } & CommandOutput)
  | ({ state: "lost" } & CommandOutput)
  | { state: "none" }

/** The log of a command, as one status gives it. */
export type CommandOutput = {
  output: string
  /**
   * Set when `output` does not tell where its bytes are in the log: its
   * middle is cut, or the log is not UTF-8. The live view reads these bytes:
   * the whole log, or above the cap of a status its end.
   */
  log?: LogBytes
}

/** The bytes of a log from its byte `from`. */
export type LogBytes = { from: number; bytes: Uint8Array }

/** One container or volume with the prefix of the platform, for the sweeper. */
export type SandboxEntry = {
  /** `scratch`: the volume of `/tmp`, which goes with the container. */
  kind: "container" | "volume" | "scratch"
  runId: string
  createdAt: Date
}

export type Sandbox = {
  /** Makes the volume and the container of a run, and starts the container. */
  create(runId: string, spec: SandboxSpec): Promise<void>
  /** Starts the container again after a wait or a reboot. */
  start(runId: string): Promise<void>
  /**
   * True when the container of a run has the mount and the relay of the
   * model proxy of `spec`, or none when `spec` has no model. False when the
   * run has no container. The image of the container is for `imageLabels`
   * to check.
   */
  fits(runId: string, spec: SandboxSpec): Promise<boolean>
  /** Stops the container and keeps the volume. */
  stop(runId: string): Promise<void>
  /** Starts one command detached, with a record under /work/logs/<callId>. */
  exec(
    runId: string,
    callId: string,
    command: string,
    limits: ExecLimits,
  ): Promise<void>
  status(runId: string, callId: string): Promise<CommandStatus>
  /**
   * Stops one command, or with no callId every process of the run: each
   * command, the attached process and every process that they left.
   */
  kill(runId: string, callId?: string): Promise<void>
  /**
   * Starts one process in the running container of a run, as its user, with
   * its standard input and output open to the service (M4 6.3). It returns
   * at once: a failure to start shows as an exit of the process. Only the
   * runner calls it, for `claude`. A kill of the run ends it, with all that
   * it started.
   */
  attach(
    runId: string,
    command: readonly string[],
    options: AttachOptions,
  ): AttachedProcess
  /**
   * The labels of the image of the container of a run that the fit check
   * reads (M4 6.12, image-fit.ts). The container need not run.
   */
  imageLabels(runId: string): Promise<ImageLabels>
  /**
   * The bytes of a file in the volume, or undefined when it does not exist. A
   * file over `maxBytes` is a `too_large` error, and the service takes no more
   * of it than that.
   */
  readFile(
    runId: string,
    path: string,
    maxBytes?: number,
  ): Promise<Uint8Array | undefined>
  /**
   * Replaces a file, and makes its folders. The file keeps its mode, and a
   * symbolic link stays one: the write goes to the file that it names. A path
   * that cannot hold a file is a `bad_path` error.
   */
  writeFile(runId: string, path: string, bytes: Uint8Array): Promise<void>
  /**
   * Creates a new file in `dir`, for a file that the owner attached
   * (interactive session spec 4.3). Unlike writeFile, it follows no symbolic
   * link and never replaces an entry: it returns false when an entry has the
   * name, and the caller takes the next name. A `dir` that is a link or not a
   * folder is a `bad_path` error. `dir` is absolute and in /work.
   */
  writeNewFile(
    runId: string,
    dir: string,
    name: string,
    bytes: Uint8Array,
  ): Promise<boolean>
  /**
   * Removes the plain file `name` in `dir`, for the file of a steer that the
   * owner took back (interactive session spec 5.5). It follows no symbolic
   * link: it returns false when the entry is gone, is a link or is not a
   * plain file. A `dir` that is a link or not a folder is a `bad_path` error.
   */
  removeFile(runId: string, dir: string, name: string): Promise<boolean>
  /**
   * Copies the volume of one run into a new volume for another run, for a
   * retry from the failed step (M4 6.5). The copy runs on `image`, the image
   * of the new run, as the image of the old run may be gone. A source with
   * no volume is a `no_sandbox` error, and a target with one is `exists`.
   */
  copyVolume(fromRunId: string, toRunId: string, image: string): Promise<void>
  /**
   * Deletes the container and its scratch volume (`/tmp`), and keeps the
   * volume, for a run that failed or was cancelled (M4 6.6). Every command of
   * the run ends. Nothing to delete is not an error.
   */
  removeContainer(runId: string): Promise<void>
  /**
   * Writes a skill set into the skill folder of the run, as `<hash>/`, and
   * returns its path in the container (decision 0004). The service writes it
   * on the host, and the container mounts it read-only, so code of the run
   * cannot change it. Each call writes the set again, also with the same
   * hash, and each other set in the folder goes. A path that is absolute, or has an empty, `.` or
   * `..` part, is a `bad_path` error. A sandbox made without `skills` has no
   * skill folder: `no_sandbox`. Two calls for one run must not overlap.
   */
  writeSkills(runId: string, files: readonly SkillSetFile[]): Promise<string>
  /**
   * Deletes the container, the scratch volume, the skill folder and the
   * volume. Nothing to delete is not an error.
   */
  remove(runId: string): Promise<void>
  /**
   * Each container, volume and scratch volume of this service instance, for
   * the sweeper and the retry check. With `timeLimitMs`, as for
   * `volumeBytes`.
   */
  list(options?: { timeLimitMs?: number }): Promise<SandboxEntry[]>
  /**
   * The bytes that the volume of a run holds on the disk. The volume needs
   * no container. With `scratch`, for the disk limit (M4 6.9), the scratch
   * volume (`/tmp`) counts too, when the run has one: a copy for a retry
   * takes only the volume, so its size check leaves `scratch` off. With
   * `timeLimitMs`, for a caller that must not wait, a read that takes longer
   * is killed and fails.
   */
  volumeBytes(
    runId: string,
    options?: { timeLimitMs?: number; scratch?: boolean },
  ): Promise<number>
  /**
   * The memory of the running container of a run, from its control group:
   * for the cause of a process that the kernel killed, and for the memory
   * record of the run before its container stops or goes. The end of a run
   * waits for this read, so it has a time limit: with no answer, it throws
   * `no_answer`.
   */
  memory(runId: string): Promise<SandboxMemory>
  /**
   * Sets the memory limit of the pool of all sandboxes, and checks that the
   * kernel holds it. Null when it holds, else why not, as one line for the
   * log. The service calls it at its start. Each create and each start
   * set it too, and fail when it does not hold.
   */
  poolProblem(): Promise<string | null>
  /**
   * The free bytes of the disk that holds the volumes. A new run waits for
   * this read, so it has a time limit: with no answer, it throws
   * `no_answer`.
   */
  freeDiskBytes(): Promise<number>
  /**
   * The disk of the container storage, for the Machine screen (M4 8, E5).
   * `usedBytes` is what the storage holds: its images, its containers and
   * its volumes. The other two are those of the disk that it sits on.
   * Only a screen reads it, so it fails and does not wait for a hung Podman.
   */
  storage(): Promise<SandboxStorage>
  /**
   * The names of the tools in an image, from the label that the image build
   * writes (M4 8, E3). Undefined when the image is not on the machine, or
   * when it has no such label. Only a screen reads it, so it fails and does
   * not wait for a hung Podman.
   */
  imageTools(image: string): Promise<string[] | undefined>
}

/** The OOM counts of the pool of the sandboxes. */
export type SandboxPoolCounts = {
  /** The times the pool reached its own limit (`oom` of memory.events.local). */
  ooms: number
  /**
   * The times the pool or a sandbox in it reached its limit (`oom` of
   * memory.events). Each such time kills at most one process.
   */
  treeOoms: number
  /**
   * The processes in the pool that the kernel killed for memory (`oom_kill`
   * of memory.events), by any OOM killer, the one of the host too.
   */
  treeKills: number
}

/** What the control group of a container says about its memory. */
export type SandboxMemory = {
  /**
   * The processes of the container that the kernel killed for memory, since
   * the container started (`oom_kill`). Any OOM killer counts here: the one
   * of the container limit, of a parent group, or of the whole host.
   */
  oomKills: number
  /**
   * The times the container reached its own memory limit (`oom`), since it
   * started. A kill at the limit of a parent group or of the host does not
   * count here.
   */
  ooms: number
  /**
   * The counts of the pool of all sandboxes of the service (their parent
   * control group, platform/sandbox/pool.ts), since the pool was made: the
   * counts of the pool, not of this container. Null when the container is
   * not in a pool.
   */
  pool: SandboxPoolCounts | null
  /** The most memory that the container held. Null when the kernel has no such count. */
  peakBytes: number | null
  /** The memory limit of the container. Null when it has none. */
  limitBytes: number | null
}

export type SandboxStorage = {
  usedBytes: number
  totalBytes: number
  freeBytes: number
}

/**
 * The image label with the installed tools: a JSON object of each tool and
 * its version. `sandbox/Containerfile` writes it.
 */
export const TOOLS_LABEL = "tiller.tools"

/** The tool names of a tools label, or undefined when it is not one. */
export function toolsOfLabel(label: string): string[] | undefined {
  let value: unknown
  try {
    value = JSON.parse(label)
  } catch {
    return undefined
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined
  }
  return Object.keys(value)
}

/** The prefix that the sweeper finds orphans by (M4 6.6). */
export const SANDBOX_PREFIX = "tiller-run-"

/**
 * The label that names the service instance of each container, volume and
 * egress proxy. Two services can share one Podman account, and the sweeper of
 * one must not take the sandboxes of the other for orphans. A list shows only
 * the objects with the label of its own instance, so an object with no such
 * label is never removed as an orphan.
 */
export const INSTANCE_LABEL = "tiller.instance"

const INSTANCE = /^[a-z0-9][a-z0-9_.-]{0,62}$/

/** Throws for an instance that is not a plain label value. */
export function checkInstance(instance: string): string {
  if (!INSTANCE.test(instance)) {
    throw new Error(
      `The sandbox instance ${JSON.stringify(instance)} is not valid: use 1 to 63 lower case letters, digits, '.', '_' or '-'.`,
    )
  }
  return instance
}

/** True when the labels of a listed object name `instance`. */
export function hasInstance(
  labels: Record<string, string> | null | undefined,
  instance: string,
): boolean {
  return labels?.[INSTANCE_LABEL] === instance
}

/** The name of the container and of the volume of a run. */
export function sandboxName(runId: string): string {
  return `${SANDBOX_PREFIX}${runId}`
}

/**
 * The prefix of the scratch volume of a run, which the container mounts at
 * `/tmp` (M4 6.1). It differs from `SANDBOX_PREFIX`, so a scratch volume is
 * never taken for the volume of another run.
 */
export const SCRATCH_PREFIX = "tiller-scratch-"

/** The name of the scratch volume of a run. */
export function scratchName(runId: string): string {
  return `${SCRATCH_PREFIX}${runId}`
}

export class SandboxError extends Error {
  constructor(
    readonly code:
      | "no_sandbox"
      | "exists"
      | "stopped"
      | "no_image"
      | "bad_path"
      | "too_large"
      /** A command passed its time limit and was killed. */
      | "no_answer",
    message: string,
  ) {
    super(message)
    this.name = "SandboxError"
  }
}

/** The error of a write to a path that cannot hold a file. */
export function badPath(path: string): SandboxError {
  return new SandboxError(
    "bad_path",
    `Cannot write ${JSON.stringify(path)}: it is a folder, a part of it is a file, or it is a link that leaves /work.`,
  )
}

/** The error of a read of a file over the size that the caller takes. */
export function tooLarge(path: string, maxBytes: number): SandboxError {
  return new SandboxError(
    "too_large",
    `${JSON.stringify(path)} is larger than ${maxBytes} bytes.`,
  )
}
