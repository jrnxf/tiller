// The bugs: a run starts on a profile image built on an old base, the build
// of the approval and the build at a run start find two images for one
// profile, the build sees a file of the host or another base, the sweep
// removes an image that a profile in use needs, an image of another service
// instance or the image of a run that starts now, one failed removal stops
// the sweep, or two builds of one image run at once.

import { describe, expect, spyOn, test } from "bun:test"
import { readdir, rm } from "node:fs/promises"
import { dirname } from "node:path"

import { defaultImage } from "../define/agent"
import {
  parseImageDates,
  prepareBuildDir,
} from "../sandbox/podman-profile-image"
import {
  createProfileImages,
  ENSURE_GRACE_MS,
  profileBuildArgs,
  profileBuildKey,
  profileImageTag,
  type ProfileImageDeps,
} from "./image"

import type { ImageLabels } from "../sandbox/types"

const HASH_A = "a".repeat(64)
const HASH_B = "b".repeat(64)
const BASE_OLD = "1".repeat(64)
const BASE_NEW = "2".repeat(64)
const INSTANCE = "db-0123456789ab"

const CONTAINERFILE = `ARG TILLER_BASE
FROM \${TILLER_BASE}
RUN echo hi
`

// Podman's imageReporter embeds ImageSummary.Created in Unix seconds.
// https://github.com/containers/podman/blob/v5.4.2/cmd/podman/images/list.go#L318-L336
test("Podman image ages use Unix seconds and warn on an unreadable line", () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {})
  try {
    const tag = "localhost/tiller-profile:0123456789abcdef"
    const dates = parseImageDates(`${tag} 1704067200\n${tag} 2 days ago\n\n`)
    expect(dates.get(tag)).toEqual(new Date("2024-01-01T00:00:00Z"))
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("2 days ago"))
  } finally {
    warn.mockRestore()
  }
})

describe("the build key and the tag", () => {
  test("a new base, a new profile or another instance gives a new tag", () => {
    const tagOf = (hash: string, base: string, instance = INSTANCE) =>
      profileImageTag(profileBuildKey(hash, base, instance))
    const tag = tagOf(HASH_A, BASE_OLD)
    expect(tag).toMatch(/^localhost\/tiller-profile:[0-9a-f]{16}$/)
    expect(tagOf(HASH_A, BASE_NEW)).not.toBe(tag)
    expect(tagOf(HASH_B, BASE_OLD)).not.toBe(tag)
    expect(tagOf(HASH_A, BASE_OLD, "test")).not.toBe(tag)
  })

  test("an id with or without sha256: gives one key", () => {
    expect(profileBuildKey(HASH_A, `sha256:${BASE_OLD}`, INSTANCE)).toBe(
      profileBuildKey(HASH_A, BASE_OLD, INSTANCE),
    )
  })
})

test("the build gets the base by id, an empty context and no host path or proxy", async () => {
  const build = await prepareBuildDir(CONTAINERFILE)
  try {
    expect(await readdir(build.contextDir)).toEqual([])
    expect(dirname(build.containerfilePath)).not.toBe(build.contextDir)
    expect(await Bun.file(build.containerfilePath).text()).toBe(CONTAINERFILE)
    const args = profileBuildArgs({
      tag: "localhost/tiller-profile:0123456789abcdef",
      ...build,
      baseImageId: BASE_OLD,
      instance: INSTANCE,
    })
    expect(args).toEqual([
      "build",
      "--pull=never",
      "--http-proxy=false",
      "--memory=4096m",
      "--memory-swap=4096m",
      `--label=tiller.instance=${INSTANCE}`,
      "--tag",
      "localhost/tiller-profile:0123456789abcdef",
      "--file",
      build.containerfilePath,
      `--build-arg=TILLER_BASE=${BASE_OLD}`,
      build.contextDir,
    ])
  } finally {
    await rm(build.dir, { recursive: true, force: true })
  }
})

const FITS: ImageLabels = { claude: "2.1.0", liveOutput: true, build: "b1" }

// A Podman in memory: images by tag, with their labels.
function fakePodman(base: string | undefined) {
  const images = new Map<string, ImageLabels>()
  const builds: string[] = []
  const inUse = new Set<string>()
  const failRemove = new Set<string>()
  let release: () => void = () => {}
  let hold: Promise<void> | null = null
  let time = 0
  images.set(defaultImage, FITS)
  const deps: ProfileImageDeps = {
    instance: INSTANCE,
    baseImageId: async () => base,
    readLabels: async (image) => images.get(image),
    async build({ tag }) {
      builds.push(tag)
      if (hold !== null) await hold
      images.set(tag, FITS)
      return { exitCode: 0, output: "" }
    },
    async removeTag(image) {
      if (failRemove.has(image)) throw new Error("rmi failed")
      if (inUse.has(image)) return false
      images.delete(image)
      return true
    },
    imageDates: async () => new Map(),
    listTags: async () =>
      [...images.keys()]
        .filter((image) => image.startsWith("localhost/tiller-profile:"))
        .map((image) => image.split(":")[1] ?? ""),
    expected: () => ({ claude: "2.1.0", build: "b1" }),
    now: () => time,
  }
  return {
    deps,
    images,
    builds,
    inUse,
    failRemove,
    advance(ms: number) {
      time += ms
    },
    holdBuilds() {
      hold = new Promise((resolve) => {
        release = resolve
      })
    },
    release: () => release(),
  }
}

describe("ensure", () => {
  test("a profile with no image file uses the base, with no build", async () => {
    const podman = fakePodman(BASE_OLD)
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: null,
    })
    expect(result).toEqual({ ok: true, image: defaultImage, how: "base" })
    expect(podman.builds).toEqual([])
  })

  test("two calls for one profile share one build", async () => {
    const podman = fakePodman(BASE_OLD)
    podman.holdBuilds()
    const images = createProfileImages(podman.deps)
    const profile = {
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    }
    const first = images.ensure(profile)
    const second = images.ensure(profile)
    await Bun.sleep(0)
    podman.release()
    const results = await Promise.all([first, second])
    expect(podman.builds).toHaveLength(1)
    expect(results.every((r) => r.ok && r.how === "built")).toBe(true)
    // The next call finds the image.
    expect(await images.ensure(profile)).toMatchObject({ how: "present" })
    expect(podman.builds).toHaveLength(1)
  })

  test("an image that lost the labels of the base fails and goes", async () => {
    const podman = fakePodman(BASE_OLD)
    podman.deps.build = async ({ tag }) => {
      podman.images.set(tag, { ...FITS, build: null })
      return { exitCode: 0, output: "" }
    }
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    expect(result.ok).toBe(false)
    expect([...podman.images.keys()]).toEqual([defaultImage])
  })

  test("a base that does not fit fails with no build", async () => {
    const podman = fakePodman(BASE_OLD)
    podman.images.set(defaultImage, { ...FITS, claude: "2.0.0" })
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    expect(result).toMatchObject({ ok: false })
    expect(result.ok ? "" : result.reason).toContain("tiller sandbox ensure")
    expect(podman.builds).toEqual([])
  })

  test("an image file that fails a check is not built", async () => {
    const podman = fakePodman(BASE_OLD)
    const result = await createProfileImages(podman.deps).ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: "FROM debian\nCOPY . /x\n",
    })
    expect(result.ok).toBe(false)
    expect(podman.builds).toEqual([])
  })
})

describe("the sweep", () => {
  const tagOf = (hash: string, base: string) =>
    profileImageTag(profileBuildKey(hash, base, INSTANCE))
  const profileTags = (podman: { images: Map<string, ImageLabels> }) =>
    [...podman.images.keys()]
      .filter((image) => image !== defaultImage)
      .toSorted()

  test("removes the images of an old base and of an old profile, and keeps the current one", async () => {
    const podman = fakePodman(BASE_NEW)
    for (const tag of [
      tagOf(HASH_A, BASE_OLD),
      tagOf(HASH_B, BASE_NEW),
      tagOf(HASH_A, BASE_NEW),
      "localhost/tiller-profile:mine",
    ]) {
      podman.images.set(tag, FITS)
    }
    await createProfileImages(podman.deps).sweep(async () => [HASH_A])
    expect(profileTags(podman)).toEqual(
      [tagOf(HASH_A, BASE_NEW), "localhost/tiller-profile:mine"].toSorted(),
    )
  })

  test("keeps an image that a container uses, and an image that builds now", async () => {
    const podman = fakePodman(BASE_NEW)
    const used = tagOf(HASH_B, BASE_NEW)
    podman.images.set(used, FITS)
    podman.inUse.add(used)
    podman.holdBuilds()
    const images = createProfileImages(podman.deps)
    const building = images.ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    await Bun.sleep(0)
    // A Podman that shows the tag of a build before its end.
    podman.images.set(tagOf(HASH_A, BASE_NEW), FITS)
    expect((await images.sweep(async () => [])).removed).toEqual([])
    podman.release()
    await building
    expect(podman.images.has(used)).toBe(true)
    expect(podman.images.has(tagOf(HASH_A, BASE_NEW))).toBe(true)
  })

  test("removes nothing when the base is missing", async () => {
    const podman = fakePodman(undefined)
    podman.images.set(tagOf(HASH_A, BASE_OLD), FITS)
    expect(
      (await createProfileImages(podman.deps).sweep(async () => [])).removed,
    ).toEqual([])
    expect(profileTags(podman)).toEqual([tagOf(HASH_A, BASE_OLD)])
  })

  test("goes on after a failed removal", async () => {
    const podman = fakePodman(BASE_NEW)
    const stuck = tagOf(HASH_A, BASE_OLD)
    const old = tagOf(HASH_B, BASE_OLD)
    podman.images.set(stuck, FITS)
    podman.images.set(old, FITS)
    podman.failRemove.add(stuck)
    const result = await createProfileImages(podman.deps).sweep(async () => [])
    expect(result.failed).toEqual([
      { tag: stuck.split(":")[1] ?? "", error: "rmi failed" },
    ])
    expect(profileTags(podman)).toEqual([stuck])
  })

  test("keeps the image of an ensure for a grace time, for the run that starts on it", async () => {
    const podman = fakePodman(BASE_NEW)
    const images = createProfileImages(podman.deps)
    const result = await images.ensure({
      repository: "o/r",
      hash: HASH_A,
      containerfile: CONTAINERFILE,
    })
    expect(result).toMatchObject({ ok: true, how: "built" })
    // The profile is no longer in use, as after a new approval.
    await images.sweep(async () => [])
    expect(profileTags(podman)).toEqual([tagOf(HASH_A, BASE_NEW)])
    podman.advance(ENSURE_GRACE_MS + 1)
    await images.sweep(async () => [])
    expect(profileTags(podman)).toEqual([])
  })
})
