// The bugs: a repository with two profile files gets one of them with no
// word; a typo in a limit drops it to its default; an image file swaps the
// base, copies a file the approval never saw, or drops the labels of the
// base; an approval pins a hash that does not move with the content.

import { describe, expect, test } from "bun:test"

import {
  MOVE_PROFILE_ERROR,
  readProfile,
  TWO_PROFILE_FILES_ERROR,
  type ProfileRead,
  type ReadRepositoryFiles,
  type RepositoryPathsExist,
} from "./load"
import { profileLimits } from "./schema"

// The first profile of jrnxf/tiller (spec section 4).
const profile = `{
  "$schema": "https://raw.githubusercontent.com/jrnxf/tiller/main/schemas/run-profile.v1.schema.json",
  "version": 1,
  // 4096 MB: the checks of bun preflight peaked at 2124 MiB.
  "limits": { "memoryMb": 4096, "cpus": 2, "pids": 512, "diskGb": 4, "commandSec": 600 },
  "check": [
    { "name": "lint", "run": ["bun", "run", "lint"] },
    { "name": "tests", "run": ["bun", "run", "test"] },
  ],
  "checkFiles": ["package.json", "scripts/"]
}
`

const containerfile = `ARG TILLER_BASE
FROM \${TILLER_BASE}
# The Postgres 17 programs for the throwaway test clusters.
ARG POSTGRESQL_VERSION=17.12-0+deb13u1
RUN apt-get -o APT::Sandbox::User=root update \\
 && DEBIAN_FRONTEND=noninteractive apt-get -o APT::Sandbox::User=root \\
      install -y --no-install-recommends "postgresql-17=\${POSTGRESQL_VERSION}" \\
 && rm -rf /var/lib/apt/lists/*
ENV PG_BIN=/usr/lib/postgresql/17/bin
`

function repo(files: Record<string, string>): ReadRepositoryFiles {
  return async (paths) =>
    paths.map((path) => {
      const text = files[path]
      return text === undefined ? null : new TextEncoder().encode(text)
    })
}

// Any path of the map is an entry, as a file, a link or a folder would be.
function has(files: Record<string, string>): RepositoryPathsExist {
  return async (paths) => paths.map((path) => path in files)
}

async function load(files: Record<string, string>): Promise<ProfileRead> {
  return readProfile(repo(files), has(files))
}

async function reasons(files: Record<string, string>): Promise<string[]> {
  const read = await load(files)
  if (read.kind !== "invalid") throw new Error(`expected invalid: ${read.kind}`)
  return read.reasons
}

async function hashOf(files: Record<string, string>): Promise<string> {
  const read = await load(files)
  if (read.kind !== "valid") throw new Error(`expected valid: ${read.kind}`)
  return read.hash
}

test("the first profile of the spec loads, with its limits", async () => {
  const read = await load({
    ".tiller/profile.jsonc": profile,
    ".tiller/Containerfile": containerfile,
  })
  expect(read.kind).toBe("valid")
  if (read.kind !== "valid") return
  expect(profileLimits(read.profile)).toEqual({
    memoryMb: 4096,
    cpus: 2,
    pids: 512,
    diskGb: 4,
    commandSec: 600,
  })
  expect(read.profile.check?.map((step) => step.name)).toEqual([
    "lint",
    "tests",
  ])
})

test("a repository with no profile file has none", async () => {
  expect(await load({ "README.md": "hi" })).toEqual({ kind: "none" })
})

test("a repository whose profile is still in the old folder gets the move reason, not none", async () => {
  for (const name of ["profile.jsonc", "profile.json", "Containerfile"]) {
    expect(await reasons({ [`.agents/${name}`]: "{}" })).toEqual([
      MOVE_PROFILE_ERROR,
    ])
  }
  expect(await load({ ".agents/skills/x/SKILL.md": "hi" })).toEqual({
    kind: "none",
  })
})

// The bug: the mirror refuses to read a link, a folder or a file over the
// limit, so a read of such an entry in .agents/ made a valid profile invalid.
test("a valid profile in .tiller/ stays valid when .agents/ holds an entry that the mirror cannot read", async () => {
  const files = {
    ".tiller/profile.jsonc": profile,
    ".tiller/Containerfile": containerfile,
    ".agents/profile.json": "a folder",
    ".agents/Containerfile": "a link",
  }
  const read: ReadRepositoryFiles = async (paths) => {
    const old = paths.find((path) => path.startsWith(".agents/"))
    if (old !== undefined) throw new Error(`${old} is not a plain file.`)
    return repo(files)(paths)
  }
  expect((await readProfile(read, has(files))).kind).toBe("valid")
})

test("with a profile file in both folders, .tiller/ counts and .agents/ does not", async () => {
  expect(
    await load({
      ".tiller/profile.jsonc": profile,
      ".agents/profile.jsonc": "{}",
    }),
  ).toEqual(await load({ ".tiller/profile.jsonc": profile }))
})

test("a repository with both profile files gets the two-file error", async () => {
  const read = await load({
    ".tiller/profile.jsonc": profile,
    ".tiller/profile.json": '{ "version": 1 }',
  })
  expect(read).toEqual({
    kind: "invalid",
    reasons: [TWO_PROFILE_FILES_ERROR],
    files: null,
    hash: null,
  })
})

describe("the profile schema refuses", () => {
  test.each([
    ["a typo in a limit", '{ "version": 1, "limits": { "memoryMB": 4096 } }'],
    ["an unknown key", '{ "version": 1, "image": "debian" }'],
    [
      "a limit over the platform maximum",
      '{ "version": 1, "limits": { "memoryMb": 8193 } }',
    ],
    [
      "a limit that is not whole",
      '{ "version": 1, "limits": { "cpus": 1.5 } }',
    ],
    [
      "a check step as a shell line",
      '{ "version": 1, "check": [{ "name": "t", "run": "bun test" }] }',
    ],
    [
      "two check steps with one name",
      '{ "version": 1, "check": [{ "name": "t", "run": ["a"] }, { "name": "t", "run": ["b"] }] }',
    ],
    [
      "a check file outside the repository",
      '{ "version": 1, "checkFiles": ["../secrets"] }',
    ],
    ["no version", '{ "limits": {} }'],
    ["text that is not JSONC", "{ version: 1 }"],
  ])("%s", async (_, text) => {
    expect(await reasons({ ".tiller/profile.jsonc": text })).not.toEqual([])
  })

  test("another version, and names the version it knows", async () => {
    expect(
      await reasons({ ".tiller/profile.json": '{ "version": 2 }' }),
    ).toEqual([
      ".tiller/profile.json: version: 2 is not known. This service reads version 1",
    ])
  })
})

describe("the image file checks refuse", () => {
  const base = "ARG TILLER_BASE\nFROM ${TILLER_BASE}\n"
  test.each([
    ["another base", "FROM debian:13\n"],
    ["a base with no ARG before it", "FROM ${TILLER_BASE}\n"],
    [
      "a default for the base",
      "ARG TILLER_BASE=debian:13\nFROM ${TILLER_BASE}\n",
    ],
    ["COPY", `${base}COPY secrets /secrets\n`],
    ["ADD", `${base}add https://example.com/x /x\n`],
    ["USER", `${base}USER root\n`],
    ["ENTRYPOINT", `${base}ENTRYPOINT ["sh"]\n`],
    ["CMD", `${base}CMD sh\n`],
    ["a label of the platform", `${base}LABEL tiller.build=x\n`],
    [
      "a quoted label of the platform",
      `${base}LABEL other=1 "tiller.build"=x\n`,
    ],
    ["a second stage", `${base}RUN true\nFROM \${TILLER_BASE}\n`],
    ["a parser directive", `# escape=\`\n${base}`],
    // The builder joins a continued line with no space.
    ["COPY split over two lines", `${base}CO\\\nPY x /x\n`],
    ["USER split over two lines", `${base}US\\\nER root\n`],
    ["a second stage split over two lines", `${base}FR\\\nOM debian:13\n`],
    [
      "a label of the platform on a continued line",
      `${base}LABEL other=1 \\\n  tiller.build=x\n`,
    ],
    ["a label key from an ARG", `${base}ARG K=tiller.build\nLABEL $K=x\n`],
    [
      "a RUN flag",
      `${base}RUN --mount=type=bind,from=debian:13,target=/b true\n`,
    ],
  ])("%s", async (_, text) => {
    expect(
      await reasons({
        ".tiller/profile.jsonc": '{ "version": 1 }',
        ".tiller/Containerfile": text,
      }),
    ).not.toEqual([])
  })
})

test("an image file that the builder joins to a RUN argument loads", async () => {
  const read = await load({
    ".tiller/profile.jsonc": '{ "version": 1 }',
    ".tiller/Containerfile": `${containerfile}RUN echo \\\nCOPY x /x\nLABEL org.example.k="tiller.x"\n`,
  })
  expect(read.kind).toBe("valid")
})

test("a profile file with a zero byte is not text", async () => {
  expect(
    await reasons({ ".tiller/profile.jsonc": '{ "version": 1 }\0' }),
  ).toEqual(["A profile file is not UTF-8 text"])
})

test("an image file needs a profile file", async () => {
  expect(
    await reasons({ ".tiller/Containerfile": containerfile }),
  ).toHaveLength(1)
})

describe("the profile hash", () => {
  const files = {
    ".tiller/profile.jsonc": profile,
    ".tiller/Containerfile": containerfile,
  }

  test("is the same for the same content", async () => {
    expect(await hashOf(files)).toBe(await hashOf({ ...files }))
  })

  test("changes with the profile, the image file and the file name", async () => {
    const hashes = new Set([
      await hashOf(files),
      await hashOf({ ...files, ".tiller/profile.jsonc": `${profile} ` }),
      await hashOf({
        ...files,
        ".tiller/Containerfile": `${containerfile}RUN true\n`,
      }),
      await hashOf({ ".tiller/profile.jsonc": profile }),
      await hashOf({
        ".tiller/profile.json": profile,
        ".tiller/Containerfile": containerfile,
      }),
    ])
    expect(hashes.size).toBe(5)
  })
})
