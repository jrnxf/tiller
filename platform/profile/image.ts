// The image of a run profile (docs/specs/run-profile/spec.md 3.1, 3.6).
//
// The service builds the image file of an approved profile on top of the
// base image, with an empty folder as the build context. The base goes in
// by its image id, as the build argument TILLER_BASE, so the profile cannot
// name another base, and a new base makes a new build.
//
// The tag is `tiller-profile:<first 16 characters of the build key>`. The
// build key is the SHA-256 of the profile hash, the image id of the base and
// the service instance. The image has the label of the instance too, so the
// sweep of one service lists and removes only its own images, and two
// services on one Podman account never share a tag.
// The repository name is not in the tag: an image name must be lower case,
// and a repository name may hold upper case or start with a dot.
//
// The service builds the image when the owner approves the profile, and again
// at the start of a run when the image is missing. `tiller sandbox ensure
// --profiles` builds every approved profile after a deploy. The sweeper
// removes a profile image that no profile in use needs, but not one that a
// call of `ensure` gave in the last ENSURE_GRACE_MS: a run start creates its
// container in that time, and Podman keeps an image that a container uses.

import { createHash } from "node:crypto"

import { defaultImage } from "../define/agent"
import { type ExpectedImage, imageMismatch } from "../sandbox/image-fit"
import { INSTANCE_LABEL } from "../sandbox/types"
import { containerfileProblems } from "./containerfile"

import type { ImageLabels } from "../sandbox/types"

/** The repository of each profile image, as Podman lists it. */
export const PROFILE_IMAGE_REPOSITORY = "localhost/tiller-profile"

/** The length of the build key in the tag. */
const TAG_LENGTH = 16

/** How many lines of the build output a failure keeps. */
export const BUILD_TAIL_LINES = 40

/**
 * The memory of the RUN steps of a build, with no swap. Not measured: the
 * size of the largest run sandbox, so a build that fits a run fits here.
 */
export const BUILD_MEMORY_MB = 4096

/**
 * How long a build may take before it is killed. Not measured: a guess that
 * leaves room for a large package install on a slow mirror.
 */
export const BUILD_LIMIT_MS = 30 * 60_000

/**
 * How long the sweep keeps the tag of a call of `ensure`, so a run start has
 * the time to create its container on it.
 */
export const ENSURE_GRACE_MS = 10 * 60_000

/**
 * The build key of a profile on a base image: the SHA-256 of the profile
 * hash, the image id of the base and the service instance. Podman prints an
 * id with or without `sha256:`, and both give one key, so the build at the
 * approval and the build at a run start find the same image.
 */
export function profileBuildKey(
  profileHash: string,
  baseImageId: string,
  instance: string,
): string {
  const base = baseImageId
    .trim()
    .toLowerCase()
    .replace(/^sha256:/, "")
  return createHash("sha256")
    .update(`${profileHash}\0${base}\0${instance}`)
    .digest("hex")
}

/** The tag of the image of a build key. */
export function profileImageTag(buildKey: string): string {
  return `${PROFILE_IMAGE_REPOSITORY}:${buildKey.slice(0, TAG_LENGTH)}`
}

/**
 * The arguments of `podman build` for the image of a profile. The context is
 * an empty folder, so the build sees no file but the image file. The build
 * gets the default network of Podman, which it needs to download packages,
 * no host path and no proxy variable of the host. `--pull=never` keeps the
 * base the local image of that id. The label names the service instance.
 */
export function profileBuildArgs(build: {
  tag: string
  containerfilePath: string
  contextDir: string
  baseImageId: string
  instance: string
}): string[] {
  return [
    "build",
    "--pull=never",
    "--http-proxy=false",
    `--memory=${BUILD_MEMORY_MB}m`,
    `--memory-swap=${BUILD_MEMORY_MB}m`,
    `--label=${INSTANCE_LABEL}=${build.instance}`,
    "--tag",
    build.tag,
    "--file",
    build.containerfilePath,
    `--build-arg=TILLER_BASE=${build.baseImageId}`,
    build.contextDir,
  ]
}

/**
 * The tags to remove from the tags of `PROFILE_IMAGE_REPOSITORY`: each one
 * that is not the tag of a build key in use. A tag of another shape is not a
 * tag of the service, so it stays.
 */
export function profileTagsToRemove(
  tags: readonly string[],
  keep: ReadonlySet<string>,
): string[] {
  const kept = new Set([...keep].map((key) => key.slice(0, TAG_LENGTH)))
  const shape = new RegExp(`^[0-9a-f]{${TAG_LENGTH}}$`)
  return tags.filter((tag) => shape.test(tag) && !kept.has(tag))
}

/** The approved content that the build needs. */
export type ProfileImageSource = {
  repository: string
  hash: string
  /** Null: the profile has no image file, and the run uses the base. */
  containerfile: string | null
}

export type ProfileImageResult =
  | {
      ok: true
      image: string
      /** `base`: no image file. `present`: the image was there. */
      how: "base" | "present" | "built"
    }
  | {
      ok: false
      /** One sentence for the transcript or the log. */
      reason: string
      /** The last lines of the build output, or empty. */
      output: string
    }

export type ProfileImageDeps = {
  /** The service instance: in the build key and the label of each image. */
  instance: string
  /** The image id of the base image, or undefined when it is missing. */
  baseImageId(): Promise<string | undefined>
  /** The labels of an image, or undefined when it is not on the machine. */
  readLabels(image: string): Promise<ImageLabels | undefined>
  /** Builds one image. The output is the end of what the build printed. */
  build(request: {
    tag: string
    containerfile: string
    baseImageId: string
  }): Promise<{ exitCode: number; output: string }>
  /**
   * Removes a tag. A tag that is not there is no error. Returns false when
   * a container uses the image, so it stays.
   */
  removeTag(image: string): Promise<boolean>
  /**
   * The tags of `PROFILE_IMAGE_REPOSITORY` with the label of `instance`,
   * without the repository.
   */
  listTags(): Promise<string[]>
  /** Full profile tags and their creation times on this instance. */
  imageDates(): Promise<ReadonlyMap<string, Date>>
  /** What the image must hold: the labels of the base. Throws when unknown. */
  expected(): ExpectedImage
  /** The time in milliseconds. Default: `Date.now`. */
  now?(): number
}

/** What a sweep did. */
export type ProfileSweep = {
  removed: string[]
  /** The tags that stay after a failed removal, with the error. */
  failed: { tag: string; error: string }[]
}

/**
 * A run start that its profile image failed (3.6). `output` holds the last
 * lines of the build output, for the detail of the failure.
 */
export class ProfileImageError extends Error {
  override name = "ProfileImageError"
  constructor(
    message: string,
    readonly output: string,
  ) {
    super(message)
  }
}

/** What a caller of `ensure` hears while it waits. */
export type EnsureOptions = {
  /**
   * Called once when the image is missing and a build starts, or has
   * started for another call. A run start writes its transcript step then.
   */
  onBuild?: () => void
}

export type ProfileImageState =
  | { state: "none" }
  | { state: "building" }
  | { state: "ready"; createdAt: string }

export type ProfileImages = {
  /** A read only. Never starts or waits for a build. */
  states(
    profiles: readonly ProfileImageSource[],
  ): Promise<Record<string, ProfileImageState>>
  /**
   * The image of a profile: the base when it has no image file, else its
   * tag, built when it is missing. Two calls for one tag share one build.
   */
  ensure(
    profile: ProfileImageSource,
    options?: EnsureOptions,
  ): Promise<ProfileImageResult>
  /**
   * Removes each profile image of this instance whose build key is not in
   * use. `hashesInUse` gives the profile hashes that runs use or will use.
   * One failed removal does not stop the others.
   */
  sweep(hashesInUse: () => Promise<readonly string[]>): Promise<ProfileSweep>
}

export function createProfileImages(deps: ProfileImageDeps): ProfileImages {
  // The builds in flight, by tag. The sweep keeps their tags, and a second
  // call for one tag waits for the first build.
  const inFlight = new Map<string, Promise<ProfileImageResult>>()
  // The time of the last `ensure` that gave each tag. The sweep keeps a tag
  // for ENSURE_GRACE_MS after it.
  const ensured = new Map<string, number>()
  // The tags whose build has started, and the callers that wait to hear
  // that a build starts.
  const building = new Set<string>()
  const waitingFor = new Map<string, (() => void)[]>()
  const now = () => (deps.now ?? Date.now)()

  function waitFor(tag: string, onBuild: () => void) {
    waitingFor.set(tag, [...(waitingFor.get(tag) ?? []), onBuild])
  }

  async function fits(image: string): Promise<string | undefined> {
    const labels = await deps.readLabels(image)
    if (labels === undefined) return "is not on this machine"
    return imageMismatch(labels, deps.expected())
  }

  async function build(
    profile: ProfileImageSource & { containerfile: string },
    tag: string,
    baseImageId: string,
  ): Promise<ProfileImageResult> {
    const what = `The image of the profile of ${profile.repository}`
    const present = await fits(tag)
    if (present === undefined) return { ok: true, image: tag, how: "present" }

    // A base that does not fit gives an image that does not fit, so the
    // build would only waste its minutes.
    const base = await fits(defaultImage)
    if (base !== undefined) {
      return {
        ok: false,
        reason: `The base image ${defaultImage} ${base}. Run: tiller sandbox ensure`,
        output: "",
      }
    }

    building.add(tag)
    for (const onBuild of waitingFor.get(tag) ?? []) onBuild()
    waitingFor.delete(tag)
    const { exitCode, output } = await deps.build({
      tag,
      containerfile: profile.containerfile,
      baseImageId,
    })
    if (exitCode !== 0) {
      return {
        ok: false,
        reason: `${what} did not build: exit ${exitCode}.`,
        output,
      }
    }
    // The checks of the image file refuse `LABEL tiller.*`, so the labels of
    // the base reach the image. A check after the build makes sure of it.
    const built = await fits(tag)
    if (built !== undefined) {
      const reason = `${what} ${built}.`
      try {
        await deps.removeTag(tag)
      } catch (error) {
        return {
          ok: false,
          reason: `${reason} Its tag ${tag} stays: ${message(error)}`,
          output,
        }
      }
      return { ok: false, reason, output }
    }
    return { ok: true, image: tag, how: "built" }
  }

  return {
    async states(profiles) {
      const states: Record<string, ProfileImageState> = {}
      const custom = profiles.filter(
        (profile) => profile.containerfile !== null,
      )
      for (const profile of profiles)
        states[profile.repository] = { state: "none" }
      if (custom.length === 0) return states
      const base = await deps.baseImageId()
      if (base === undefined) return states
      const dates = await deps.imageDates()
      for (const { repository, hash } of custom) {
        const tag = profileImageTag(profileBuildKey(hash, base, deps.instance))
        const date = dates.get(tag)
        if (building.has(tag)) states[repository] = { state: "building" }
        else if (date !== undefined)
          states[repository] = { state: "ready", createdAt: date.toISOString() }
      }
      return states
    },

    async ensure(profile, options = {}) {
      const { containerfile } = profile
      if (containerfile === null) {
        return { ok: true, image: defaultImage, how: "base" }
      }
      // The approval checked the text. A check here too keeps a row that an
      // older service approved from a build that this service refuses.
      const problems = containerfileProblems(containerfile)
      if (problems.length > 0) {
        return {
          ok: false,
          reason: `The image file of the profile of ${profile.repository} fails a check: ${problems.join("; ")}.`,
          output: "",
        }
      }
      const baseImageId = await deps.baseImageId()
      if (baseImageId === undefined) {
        return {
          ok: false,
          reason: `The base image ${defaultImage} is not on this machine. Run: tiller sandbox ensure`,
          output: "",
        }
      }
      const tag = profileImageTag(
        profileBuildKey(profile.hash, baseImageId, deps.instance),
      )
      const { onBuild } = options
      const running = inFlight.get(tag)
      if (running !== undefined) {
        // A build that has started tells this caller now. One that still
        // reads the labels tells it when the build starts.
        if (onBuild !== undefined) {
          if (building.has(tag)) onBuild()
          else waitFor(tag, onBuild)
        }
        return running
      }
      if (onBuild !== undefined) waitFor(tag, onBuild)
      const work = build({ ...profile, containerfile }, tag, baseImageId)
        .catch((error: unknown): ProfileImageResult => ({
          ok: false,
          reason: `The image of the profile of ${profile.repository} did not build: ${message(error)}`,
          output: "",
        }))
        .then((result) => {
          if (result.ok) ensured.set(tag, now())
          return result
        })
        .finally(() => {
          inFlight.delete(tag)
          building.delete(tag)
          waitingFor.delete(tag)
        })
      inFlight.set(tag, work)
      return work
    },

    async sweep(hashesInUse) {
      // The list comes before the read of the hashes: the approval writes
      // its row before its build, so a tag on the list has its hash in the
      // read.
      const result: ProfileSweep = { removed: [], failed: [] }
      const tags = await deps.listTags()
      if (tags.length === 0) return result
      const baseImageId = await deps.baseImageId()
      // With no base, no key is known, so nothing goes.
      if (baseImageId === undefined) return result
      const keep = new Set(
        (await hashesInUse()).map((hash) =>
          profileBuildKey(hash, baseImageId, deps.instance),
        ),
      )
      const since = now() - ENSURE_GRACE_MS
      for (const [tag, at] of ensured) {
        if (at < since) ensured.delete(tag)
      }
      for (const tag of [...inFlight.keys(), ...ensured.keys()]) {
        keep.add(tag.slice(PROFILE_IMAGE_REPOSITORY.length + 1))
      }
      for (const tag of profileTagsToRemove(tags, keep)) {
        try {
          if (await deps.removeTag(`${PROFILE_IMAGE_REPOSITORY}:${tag}`)) {
            result.removed.push(tag)
          }
        } catch (error) {
          result.failed.push({ tag, error: message(error) })
        }
      }
      return result
    },
  }
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
