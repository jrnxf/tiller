import { describe, expect, test } from "bun:test"

import { ENVOY_IMAGE } from "./egress"
import { sandboxBuildHash } from "./image-fit"
import {
  CANDIDATE_REPOSITORY,
  ensureSandbox,
  type EnsureDeps,
} from "./podman-ensure"

import type { ImageLabels } from "./types"

const CLAUDE = "2.0.0"
const fitting: ImageLabels = {
  claude: CLAUDE,
  liveOutput: true,
  build: sandboxBuildHash(),
}

// A Podman with images by tag. A build gives its tag the labels `built` and
// exits with `buildCode`. The owners in `live` run, with this process.
function fakePodman(
  start: ImageLabels | undefined,
  options: {
    buildCode?: number
    built?: ImageLabels
    envoy?: boolean
    custom?: Record<string, ImageLabels>
    live?: string[]
  } = {},
) {
  const tags = new Map<string, ImageLabels>(
    Object.entries(options.custom ?? {}),
  )
  if (start !== undefined) tags.set(SANDBOX, start)
  const images = new Set(options.envoy === false ? [] : [ENVOY_IMAGE])
  const builds: string[] = []
  const pulls: string[] = []
  const out: string[] = []
  const err: string[] = []
  const deps: EnsureDeps = {
    readLabels: async (image) => tags.get(image),
    build: async (image) => {
      builds.push(image)
      const code = options.buildCode ?? 0
      if (code === 0) tags.set(image, options.built ?? fitting)
      return code
    },
    tag: async (source, target) => {
      const labels = tags.get(source)
      if (labels === undefined) throw new Error(`${source}: image not known`)
      tags.set(target, labels)
    },
    removeTag: async (image) => {
      tags.delete(image)
    },
    listTags: async (repository) =>
      [...tags.keys()]
        .filter((tag) => tag.startsWith(`${repository}:`))
        .map((tag) => tag.slice(repository.length + 1)),
    self: () => "1.100",
    alive: (owner) => owner === "1.100" || (options.live ?? []).includes(owner),
    imageExists: async (image) => images.has(image),
    pull: async (image) => {
      pulls.push(image)
      images.add(image)
      return 0
    },
    print: (line) => out.push(line),
    printError: (line) => err.push(line),
  }
  return { deps, tags, builds, pulls, out, err }
}

const SANDBOX = "tiller-sandbox:2"

const run = (deps: EnsureDeps) => ensureSandbox(deps, { claude: CLAUDE })

describe("tiller sandbox ensure", () => {
  // Bug: "a deploy that changed only the Containerfile kept the old image",
  // and the service then refused every run with a workspace.
  test.each<[string, ImageLabels | undefined]>([
    ["is absent", undefined],
    ["holds another claude", { ...fitting, claude: "1.0.0" }],
    ["has no live-output", { ...fitting, liveOutput: false }],
    ["is from other build files", { ...fitting, build: "old" }],
  ])("builds an image that %s", async (_, labels) => {
    const podman = fakePodman(labels)
    expect(await run(podman.deps)).toBe(0)
    expect(podman.builds).toHaveLength(1)
    expect(podman.tags.get(SANDBOX)).toEqual(fitting)
  })

  // Bug: "ensure moved the tag of the service to a new image that did not
  // fit, then failed", so the old version, which the failed deploy keeps
  // running, refused each run with a workspace.
  test("keeps the old image when the new build does not fit", async () => {
    const old = { ...fitting, build: "old" }
    const podman = fakePodman(old, { built: { ...fitting, claude: "9.9.9" } })
    expect(await run(podman.deps)).toBe(1)
    expect(podman.tags.get(SANDBOX)).toEqual(old)
    expect([...podman.tags.keys()]).toEqual([SANDBOX])
  })

  // Bug: "a killed ensure left its temporary tag, and no later ensure
  // removed it", so each one held an image of about 1 GB on the disk.
  test("removes the tags of killed runs and keeps the tag of a live run", async () => {
    const tag = (name: string) => `${CANDIDATE_REPOSITORY}:${name}`
    const podman = fakePodman(fitting, {
      live: ["4242.7"],
      custom: {
        [tag("4242.7-aa")]: fitting,
        [tag("4242.3-cc")]: fitting,
        [tag("999999.5-bb")]: fitting,
        [tag("3833fbf582a4")]: fitting,
      },
    })
    expect(await run(podman.deps)).toBe(0)
    expect([...podman.tags.keys()].toSorted()).toEqual([
      tag("4242.7-aa"),
      SANDBOX,
    ])
  })

  // Bug: "each deploy rebuilds the image", which takes minutes and a
  // network for nothing.
  test("does no work when both images fit", async () => {
    const podman = fakePodman(fitting)
    expect(await run(podman.deps)).toBe(0)
    expect(podman.builds).toEqual([])
    expect(podman.pulls).toEqual([])
    expect(podman.out).toHaveLength(1)
  })

  // Bug: "a deploy that changed ENVOY_IMAGE kept the old proxy image", and
  // each run with an egress list then failed at its start.
  test("pulls the proxy image of the package when it is absent", async () => {
    const podman = fakePodman(fitting, { envoy: false })
    expect(await run(podman.deps)).toBe(0)
    expect(podman.pulls).toEqual([ENVOY_IMAGE])
  })

  // Bug: "a change of the Containerfile made ensure report success", and
  // then each run of an agent with a custom image built from the old
  // sandbox image failed at its start, with no word in the deploy log.
  test("warns when a custom image is from the old sandbox image", async () => {
    const podman = fakePodman(
      { ...fitting, build: "old" },
      { custom: { "mine:1": { ...fitting, build: "old" } } },
    )
    const code = await ensureSandbox(podman.deps, {
      claude: CLAUDE,
      customImages: ["mine:1"],
    })
    expect(code).toBe(0)
    expect(podman.builds).toHaveLength(1)
    expect(podman.err.join("\n")).toContain("mine:1")
  })

  // Bug: "a failed build let the deploy restart the service", which then
  // failed late, at the first run with a workspace.
  test("exits non-zero with the next command when the build fails", async () => {
    const podman = fakePodman(undefined, { buildCode: 125 })
    expect(await run(podman.deps)).toBe(1)
    expect(podman.err.join("\n")).toContain("tiller sandbox ensure")
  })
})
