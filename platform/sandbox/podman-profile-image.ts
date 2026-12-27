// The deps of the profile images (platform/profile/image.ts) on this machine's rootless
// Podman, for the service and for `tiller sandbox ensure --profiles`.

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { defaultImage } from "../define/agent"
import {
  BUILD_LIMIT_MS,
  BUILD_TAIL_LINES,
  PROFILE_IMAGE_REPOSITORY,
  profileBuildArgs,
  type ProfileImageDeps,
} from "../profile/image"
import { bundledCli } from "../runtime/child-detail"
import { expectedImage } from "./image-fit"
import {
  inspectImage,
  listImageTags,
  readImageLabels,
  removeImageTag,
} from "./podman-images"
import { LIST_LIMIT_MS, podmanEnv, runPodman } from "./podman-run"
import { INSTANCE_LABEL } from "./types"

/**
 * How long a removal of a tag may take. Not measured: `rmi` deletes the
 * layers of an image with no other tag, which takes longer than a list.
 */
const REMOVE_LIMIT_MS = 60_000

/** The folder of one build: the image file beside an empty context. */
export type BuildDir = {
  dir: string
  containerfilePath: string
  contextDir: string
}

/**
 * Writes the image file to a new temporary folder, beside the context and
 * never in it, so the context is an empty folder. The caller removes `dir`.
 */
export async function prepareBuildDir(
  containerfile: string,
): Promise<BuildDir> {
  const dir = await mkdtemp(join(tmpdir(), "tiller-profile-"))
  const containerfilePath = join(dir, "Containerfile")
  const contextDir = join(dir, "context")
  await writeFile(containerfilePath, containerfile)
  await mkdir(contextDir)
  return { dir, containerfilePath, contextDir }
}

/** One full tag and its Unix creation time per line of podman images. */
export function parseImageDates(output: string): Map<string, Date> {
  const dates = new Map<string, Date>()
  for (const raw of output.split("\n")) {
    const line = raw.trim()
    if (!line) continue
    const [tag, seconds, extra] = line.split(/\s+/)
    const created = new Date(Number(seconds) * 1000)
    if (
      !tag ||
      !seconds ||
      extra !== undefined ||
      !/^\d+$/.test(seconds) ||
      !Number.isFinite(created.getTime())
    ) {
      console.warn(
        `Could not read the profile image creation time from Podman: ${line}`,
      )
      continue
    }
    dates.set(tag, created)
  }
  return dates
}

/**
 * The deps on Podman. `onOutput` gets the build output as it comes, such as
 * the terminal of `tiller sandbox ensure --profiles`.
 */
export function podmanProfileImageDeps(options: {
  instance: string
  onOutput?: (text: string) => void
}): ProfileImageDeps {
  const cli = bundledCli()
  const { instance } = options
  return {
    instance,

    async baseImageId() {
      const text = await inspectImage(defaultImage, "{{.Id}}", LIST_LIMIT_MS)
      const id = text?.trim()
      return id === "" ? undefined : id
    },

    readLabels: (image) => readImageLabels(image, LIST_LIMIT_MS),

    async build({ tag, containerfile, baseImageId }) {
      const { dir, containerfilePath, contextDir } =
        await prepareBuildDir(containerfile)
      try {
        const args = profileBuildArgs({
          tag,
          containerfilePath,
          contextDir,
          baseImageId,
          instance,
        })
        let tail = ""
        const keep = (text: string) => {
          options.onOutput?.(text)
          tail = (tail + text)
            .split("\n")
            .slice(-BUILD_TAIL_LINES - 1)
            .join("\n")
        }
        const exitCode = await runBuild(args, keep)
        return { exitCode, output: tail.trimEnd() }
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    },

    removeTag: (image) => removeImageTag(image, REMOVE_LIMIT_MS),

    listTags: () =>
      listImageTags(PROFILE_IMAGE_REPOSITORY, {
        label: `${INSTANCE_LABEL}=${instance}`,
        timeLimitMs: LIST_LIMIT_MS,
      }),

    async imageDates() {
      // One list for every repository, including images from before a restart.
      // .Created alone prints a relative age. The summary holds Unix seconds.
      const result = await runPodman(
        "podman",
        [
          "images",
          "--format",
          "{{.Repository}}:{{.Tag}} {{.ImageSummary.Created}}",
          `--filter=reference=${PROFILE_IMAGE_REPOSITORY}`,
          `--filter=label=${INSTANCE_LABEL}=${instance}`,
        ],
        { timeLimitMs: LIST_LIMIT_MS },
      )
      if (result.exitCode !== 0) throw new Error(result.stderr.trim())
      return parseImageDates(new TextDecoder().decode(result.stdout))
    },

    expected() {
      if ("error" in cli) {
        throw new Error(
          `The claude version of the Agent SDK cannot be read: ${cli.error}. Install the dependencies again, then restart the service.`,
        )
      }
      return expectedImage(cli.version)
    },
  }
}

/**
 * Runs one `podman build` in a process group of its own, with only the env
 * that Podman needs. The whole group is killed at BUILD_LIMIT_MS and at a
 * SIGTERM or a SIGINT of this process, as `buildSandboxImage` stops its
 * build: without it, the build goes on after a stop and then tags its image.
 * Returns the exit code, which is not zero after a kill.
 */
async function runBuild(
  args: string[],
  onText: (text: string) => void,
): Promise<number> {
  const child = Bun.spawn(["podman", ...args], {
    cwd: tmpdir(),
    env: podmanEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    detached: true,
  })
  const kill = () => {
    try {
      process.kill(-child.pid, "SIGKILL")
    } catch {
      // The whole group has ended already.
    }
  }
  const stop = () => {
    onText("\nThe build was stopped.\n")
    kill()
  }
  const timer = setTimeout(() => {
    onText(
      `\nThe build did not end in ${BUILD_LIMIT_MS / 60_000}m, so it was killed.\n`,
    )
    kill()
  }, BUILD_LIMIT_MS)
  process.on("SIGTERM", stop)
  process.on("SIGINT", stop)
  const read = async (stream: ReadableStream<Uint8Array>) => {
    const decoder = new TextDecoder()
    for await (const chunk of stream) {
      onText(decoder.decode(chunk, { stream: true }))
    }
  }
  try {
    const [exitCode] = await Promise.all([
      child.exited,
      read(child.stdout),
      read(child.stderr),
    ])
    return exitCode
  } finally {
    clearTimeout(timer)
    process.off("SIGTERM", stop)
    process.off("SIGINT", stop)
  }
}
