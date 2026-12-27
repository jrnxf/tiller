// `tiller sandbox ensure`: brings the sandbox image and the egress proxy
// image up to date for the installed package, as the last step of a deploy.
// It builds the sandbox image only when the image does not fit, by the same
// check that the service makes at the start of a run (image-fit.ts), and
// pulls the proxy image only when it is absent.
//
// The build goes to a tag of its own. The tag of the service moves to the
// new image only when the new image fits, so a failed build or check leaves
// the old image in place, which the running version may still need.
//
// Two runs at one time are safe: each builds to its own tag, and Podman
// locks its storage. The tag names the process of its run, so a run that
// was killed before it removed its tag leaves a tag that the next run
// removes, and a run never removes the tag of a run that still goes on. A build while the service runs is safe: the tag moves
// to the new image, and each running container keeps the image that it was
// made from.

import { randomBytes } from "node:crypto"
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"

import { defaultImage } from "../define/agent"
import { bundledCli } from "../runtime/child-detail"
import { ENVOY_IMAGE } from "./egress"
import { expectedImage, type ExpectedImage, imageMismatch } from "./image-fit"
import { buildSandboxImage } from "./podman-image"
import { listImageTags, readImageLabels, removeImageTag } from "./podman-images"
import { runPodman } from "./podman-run"

import type { ImageLabels } from "./types"

export type EnsureDeps = {
  /** The labels of an image, or undefined when it is not on the machine. */
  readLabels(image: string): Promise<ImageLabels | undefined>
  /** Builds the sandbox image. Returns the exit code of the build. */
  build(image: string): Promise<number>
  /** Gives the image of `source` the tag `target` too. */
  tag(source: string, target: string): Promise<void>
  /**
   * Removes a tag. An image with no other tag goes with it. A tag that is
   * not there is no error.
   */
  removeTag(image: string): Promise<void>
  /** The tags of the images of a repository, without the repository. */
  listTags(repository: string): Promise<string[]>
  /**
   * This process, as the owner part of a tag: digits and dots, unique
   * among the processes of the machine that run now.
   */
  self(): string
  /** Whether the process of an owner part from `self` still runs. */
  alive(owner: string): boolean
  imageExists(image: string): Promise<boolean>
  /** Pulls an image. Returns the exit code of the pull. */
  pull(image: string): Promise<number>
  /** One plain line for the person or the deploy log. */
  print(line: string): void
  printError(line: string): void
}

export type EnsureOptions = {
  /** The `claude` version that the image must hold. Default: the SDK's. */
  claude?: string
  /**
   * The custom `workspace.image` of each agent. Each is built from the
   * sandbox image and keeps its labels, so it goes stale with it. The
   * command cannot build one, and the new one can only come from the image
   * that this command builds, so it warns when one does not fit.
   */
  customImages?: readonly string[]
}

/** Ensures both images. Returns the exit code of the command. */
export async function ensureSandbox(
  deps: EnsureDeps,
  options: EnsureOptions = {},
): Promise<number> {
  const image = defaultImage
  let worked = false

  // A failure names the step, and the command to run by hand.
  const failed = (step: string, why: string, command: string) => {
    deps.printError(`${step} failed: ${why}. Run it by hand: ${command}`)
    return 1
  }

  // A build of the image cannot fix an SDK with no version: the install
  // must run again.
  const cli =
    options.claude === undefined ? bundledCli() : { version: options.claude }
  if ("error" in cli) {
    deps.printError(
      `The claude version of the Agent SDK cannot be read: ${cli.error}. Install the dependencies again with: bun install --frozen-lockfile`,
    )
    return 1
  }
  let expected: ExpectedImage
  try {
    expected = expectedImage(cli.version)
  } catch (error) {
    return failed(
      "The check of the sandbox image",
      message(error),
      "bun install --frozen-lockfile",
    )
  }

  // The pull comes first: a failed pull then leaves the old sandbox image
  // in place, which the running version may still need.
  let present: boolean
  try {
    present = await deps.imageExists(ENVOY_IMAGE)
  } catch (error) {
    return failed(
      "The check of the egress proxy image",
      message(error),
      `podman image exists ${ENVOY_IMAGE}`,
    )
  }
  if (!present) {
    deps.print("The egress proxy image is not on this machine. Pulling it.")
    const code = await deps.pull(ENVOY_IMAGE).catch((error: unknown) => {
      deps.printError(message(error))
      return 1
    })
    if (code !== 0) {
      return failed(
        "The pull of the egress proxy image",
        `exit ${code}`,
        `podman pull ${ENVOY_IMAGE}`,
      )
    }
    deps.print(`Pulled the egress proxy image ${ENVOY_IMAGE}.`)
    worked = true
  }

  // After the first call to Podman: a Podman that fails names its step
  // first.
  await removeLeftovers(deps)

  let labels: ImageLabels | undefined
  try {
    labels = await deps.readLabels(image)
  } catch (error) {
    return failed(
      "The check of the sandbox image",
      message(error),
      `podman image inspect ${image}`,
    )
  }
  const why =
    labels === undefined
      ? "is not on this machine"
      : imageMismatch(labels, expected)
  if (why !== undefined) {
    deps.print(`The sandbox image ${image} ${why}. Building it.`)
    const code = await buildAndTag(deps, image, expected)
    if (code !== 0) return code
    deps.print(`Built the sandbox image ${image}.`)
    worked = true
  }

  // A run of an agent with a stale custom image fails at its start. The
  // command cannot build that image, so it warns, and the warning names the
  // way to fix it. The check at the start of a run stays the gate.
  let warned = false
  for (const custom of new Set(options.customImages ?? [])) {
    if (custom === image) continue
    let stale: string | undefined
    try {
      const customLabels = await deps.readLabels(custom)
      stale =
        customLabels === undefined
          ? "is not on this machine"
          : imageMismatch(customLabels, expected)
    } catch (error) {
      stale = `cannot be read (${message(error)})`
    }
    if (stale !== undefined) {
      deps.printError(
        `Warning: the custom image ${custom} ${stale}. Each run of an agent with it fails at its start. Build it again from ${image}.`,
      )
      warned = true
    }
  }

  if (!worked && !warned) {
    deps.print(
      `The sandbox image ${image} and the egress proxy image are up to date.`,
    )
  }
  return 0
}

/**
 * Builds the sandbox image to a tag of its own, checks it, and only then
 * moves the tag `image` to it. Returns the exit code of the command.
 */
async function buildAndTag(
  deps: EnsureDeps,
  image: string,
  expected: ExpectedImage,
): Promise<number> {
  const unchanged = `The sandbox image ${image} did not change`
  // The new image is gone after a failure, so the next step is a new run of
  // this command, which checks its build again. A plain `tiller sandbox
  // build` would move the tag with no check.
  const failed = (step: string, why: string) => {
    deps.printError(
      `${step} failed: ${why}. ${unchanged}. Fix the cause, then run: tiller sandbox ensure`,
    )
    return 1
  }
  const candidate = `${CANDIDATE_REPOSITORY}:${deps.self()}-${randomBytes(6).toString("hex")}`
  // The new image goes with its tag when it does not fit. A removal that
  // fails leaves only a tag of no use, so it is a warning.
  const removeCandidate = async () => {
    await deps.removeTag(candidate).catch((error: unknown) => {
      deps.printError(
        `Warning: the removal of the tag ${candidate} failed: ${message(error)}. Remove it by hand: podman rmi ${candidate}`,
      )
    })
  }

  const code = await deps.build(candidate).catch((error: unknown) => {
    deps.printError(message(error))
    return 1
  })
  if (code !== 0) {
    await removeCandidate()
    return failed("The build of the sandbox image", `exit ${code}`)
  }
  let built: ImageLabels | undefined
  try {
    built = await deps.readLabels(candidate)
  } catch (error) {
    await removeCandidate()
    return failed("The check of the new sandbox image", message(error))
  }
  const still =
    built === undefined
      ? "is not on this machine"
      : imageMismatch(built, expected)
  if (still !== undefined) {
    await removeCandidate()
    return failed("The build of the sandbox image", `the new image ${still}`)
  }
  try {
    await deps.tag(candidate, image)
  } catch (error) {
    await removeCandidate()
    return failed("The tag of the new sandbox image", message(error))
  }
  await removeCandidate()
  return 0
}

/** The repository of the tag that a build of `ensure` goes to first. */
export const CANDIDATE_REPOSITORY = "localhost/tiller-sandbox-ensure"

/**
 * Removes each tag of an earlier run that no longer runs: a kill, or a
 * build that went on after its run was killed, leaves one. A tag of the
 * format before the owner part has no owner to check, so it goes too: only
 * a run of an older version makes one, and a host deploys one version at a
 * time. A failure leaves only tags of no use, so it is a warning.
 */
async function removeLeftovers(deps: EnsureDeps): Promise<void> {
  let tags: string[]
  try {
    tags = await deps.listTags(CANDIDATE_REPOSITORY)
  } catch (error) {
    deps.printError(
      `Warning: the list of the tags of earlier runs failed: ${message(error)}. The next run removes them.`,
    )
    return
  }
  for (const tag of tags) {
    const owner = /^(\d+(?:\.\d+)?)-[0-9a-f]+$/.exec(tag)?.[1]
    if (owner !== undefined && deps.alive(owner)) continue
    const image = `${CANDIDATE_REPOSITORY}:${tag}`
    await deps.removeTag(image).catch((error: unknown) => {
      deps.printError(
        `Warning: the removal of the tag ${image} failed: ${message(error)}. Remove it by hand: podman rmi ${image}`,
      )
    })
  }
}

/**
 * The start time of a process, in clock ticks after the boot, or undefined
 * when the machine does not show it. With the id, it names one process: a
 * new process can get the id of an old one, but not its start time.
 */
function processStart(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // The name of the command, in brackets, can hold spaces. The fields
    // after it start at field 3, and the start time is field 22.
    const start = stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]
    return start !== undefined && /^\d+$/.test(start) ? start : undefined
  } catch {
    return undefined
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function podman(args: string[]) {
  return runPodman("podman", args)
}

/** The deps of `ensureSandbox` on this machine's Podman. */
export function podmanEnsureDeps(): EnsureDeps {
  return {
    readLabels: (image) => readImageLabels(image),
    build: (image) => buildSandboxImage([], image),
    async tag(source, target) {
      const result = await podman(["tag", source, target])
      if (result.exitCode !== 0) {
        throw new Error(result.stderr.trim() || `exit ${result.exitCode}`)
      }
    },
    async removeTag(image) {
      if (!(await removeImageTag(image))) {
        throw new Error(`${image} is in use by a container.`)
      }
    },
    listTags: (repository) => listImageTags(repository),
    self() {
      const start = processStart(process.pid)
      return start === undefined ? `${process.pid}` : `${process.pid}.${start}`
    },
    alive(owner) {
      const [pid, start] = owner.split(".").map(Number)
      if (pid === undefined) return false
      try {
        process.kill(pid, 0)
      } catch (error) {
        // EPERM: it runs, as another account.
        if ((error as { code?: unknown }).code !== "EPERM") return false
      }
      // A start time that cannot be read keeps the tag: a tag of no use is
      // better than the tag of a run that goes on.
      const now = processStart(pid)
      return start === undefined || now === undefined || Number(now) === start
    },
    async imageExists(image) {
      const result = await podman(["image", "exists", image])
      if (result.exitCode === 0) return true
      if (result.exitCode === 1) return false
      throw new Error(result.stderr.trim() || `exit ${result.exitCode}`)
    },
    async pull(image) {
      // The output of the pull goes to the terminal, as for the build.
      const child = Bun.spawn(["podman", "pull", image], {
        cwd: tmpdir(),
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
      })
      return child.exited
    },
    print: (line) => console.log(line),
    printError: (line) => console.error(line),
  }
}
