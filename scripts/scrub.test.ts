import { describe, expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

import { createScrubber, findLeaks, inventedUuid } from "./scrub"

// Real-looking values, built from parts so that this file itself does not
// hold a path or an address that the repository scan would report.
const home = ["", "Users", "someone"].join("/")
const temp = ["", "private", "var", "folders", "ab", "xyz", "T", "rec-1"].join(
  "/",
)
const email = ["someone", "mail.test"].join("@")
const realUuid = "3f2b8c1e-9d4a-4b7e-8c21-5e6f7a8b9c0d"
const otherUuid = "aa11bb22-cc33-4d44-8e55-ff6677889900"
const realTool = "toolu_01ABCdefGHIjklMNOpqr"
const realMessage = "msg_01XYZabcDEF123"
const realRequest = "req_011CabcdEFGH"

describe("createScrubber", () => {
  test("replaces ids with invented values and keeps links intact", () => {
    const scrub = createScrubber({ paths: [] })
    const out = scrub([
      { uuid: realUuid, session_id: otherUuid },
      { session_id: otherUuid, parent: realUuid },
      {
        message: { id: realMessage, content: [{ id: realTool }] },
        request_id: realRequest,
      },
      { tool_use_id: realTool, text: `ran ${realTool}` },
    ])
    expect(out).toEqual([
      { uuid: inventedUuid(1), session_id: inventedUuid(2) },
      { session_id: inventedUuid(2), parent: inventedUuid(1) },
      {
        message: {
          id: "msg_fixture_01",
          content: [{ id: "toolu_fixture_01" }],
        },
        request_id: "req_fixture_01",
      },
      { tool_use_id: "toolu_fixture_01", text: "ran toolu_fixture_01" },
    ])
    // The same scrubber keeps its map across calls, and an invented value
    // stays as it is.
    expect(scrub({ session_id: realUuid, uuid: otherUuid })).toEqual({
      session_id: inventedUuid(1),
      uuid: inventedUuid(2),
    })
    const invented = {
      uuid: inventedUuid(7),
      id: "toolu_fixture_07",
      message: "msg_fixture_07",
    }
    expect(scrub(invented)).toEqual(invented)
  })

  test("replaces local paths, the given paths first", () => {
    const scrub = createScrubber({
      paths: [
        { real: temp, invented: "/home/user/agent" },
        { real: home, invented: "/home/user" },
      ],
    })
    const out = scrub({
      task: "/tmp/claude-1234/project/tasks/output",
      cwd: temp,
      file: `${temp}/notes.txt`,
      config: `${home}/.claude/settings.json`,
      other: `${["", "Users", "else"].join("/")}/x`,
      folder: `${["", "var", "folders", "zz", "q"].join("/")}/f`,
      key: `-Users-someone--claude-projects`,
    })
    expect(out).toEqual({
      task: "/home/user/tmp/claude-1000/project/tasks/output",
      cwd: "/home/user/agent",
      file: "/home/user/agent/notes.txt",
      config: "/home/user/.claude/settings.json",
      other: "/home/user/x",
      folder: "/home/user/tmp/f",
      key: "-home-user--claude-projects",
    })
  })

  // Bug: a recording made on Linux keeps the user id of the machine in the
  // path of the messaging socket.
  test("replaces and reports the runtime folder of a Linux user", () => {
    const socket = ["", "run", "user", "1000", "cc-socks", "1.sock"].join("/")
    expect(findLeaks(JSON.stringify({ socket }))).toHaveLength(1)
    expect(createScrubber({ paths: [] })({ socket })).toEqual({
      socket: "/home/user/tmp/cc-socks/1.sock",
    })
  })

  test("replaces the whole encoded form of a home with a dash in its name and of the temp dir", () => {
    const local = {
      home: ["", "Users", "some-one"].join("/"),
      temp: ["", "private", "var", "folders", "ab", "xy-z", "T"].join("/"),
      username: "some-one",
    }
    const scrub = createScrubber({ paths: [], local })
    const out = scrub({
      home: "-Users-some-one--claude-projects-x",
      project: "-Users-some-one-code-my-app",
      temp: "-private-var-folders-ab-xy-z-T-record-sdk-AbC123",
    })
    expect(out).toEqual({
      home: "-home-user--claude-projects-x",
      project: "-home-user-code-my-app",
      temp: "-home-user-tmp-record-sdk-AbC123",
    })
    expect(findLeaks(JSON.stringify(out), local)).toEqual([])
  })

  test("replaces email addresses and account fields", () => {
    const scrub = createScrubber({ paths: [] })
    const out = scrub({
      text: `mail ${email} now`,
      email: "anything",
      account: { email, organizationId: "org-123", name: "Some One" },
      org_id: "org-456",
      ok: "user@example.com",
    })
    expect(out).toEqual({
      text: "mail user@example.com now",
      email: "user@example.com",
      account: {
        email: "user@example.com",
        organizationId: "redacted",
        name: "Some One",
      },
      org_id: "redacted",
      ok: "user@example.com",
    })
  })

  test("replaces thinking signatures and keeps numbers", () => {
    const scrub = createScrubber({ paths: [] })
    const out = scrub({
      type: "thinking",
      thinking: "hm",
      signature: "EqQBCkYIBxgCKkB0real",
      usage: { input_tokens: 12, cost: 0.00123 },
    })
    expect(out).toEqual({
      type: "thinking",
      thinking: "hm",
      signature: "fixture-signature",
      usage: { input_tokens: 12, cost: 0.00123 },
    })
  })
  test("replaces the personal setup lists of system:init", () => {
    const scrub = createScrubber({ paths: [] })
    const out = scrub({
      type: "system",
      subtype: "init",
      tools: ["mcp__demo__read_note"],
      slash_commands: ["private-skill", "compact"],
      terminal_slash_commands: ["doctor"],
      skills: ["private-skill"],
      agents: ["private-agent"],
      plugins: [{ name: "private", path: "builtin", source: "private@x" }],
      capabilities: ["msg_lifecycle_v1"],
      messaging_socket_path: "/tmp/cc-socks/123.sock",
      credential_expires_at: "2026-12-12T04:38:14.298Z",
    })
    expect(out).toEqual({
      type: "system",
      subtype: "init",
      tools: ["mcp__demo__read_note"],
      slash_commands: ["example-skill", "compact"],
      terminal_slash_commands: ["compact"],
      skills: ["example-skill"],
      agents: ["general-purpose"],
      plugins: [
        {
          name: "example-plugin",
          path: "builtin",
          source: "example-plugin@builtin",
        },
      ],
      capabilities: ["msg_lifecycle_v1"],
      messaging_socket_path: "/home/user/tmp/cc-socks/123.sock",
      credential_expires_at: "2026-12-31T00:00:00.000Z",
    })
  })
})

describe("findLeaks", () => {
  const local = { home, temp, username: "someone" }

  test("reports a local path, an email and ids that are not invented", () => {
    const text = JSON.stringify({
      a: `${home}/x`,
      b: temp,
      c: email,
      d: realUuid,
      e: realTool,
      f: realMessage,
      g: realRequest,
      h: "-Users-someone-",
      i: "/tmp/cc-socks/1.sock",
    })
    const leaks = findLeaks(text, local)
    expect(leaks.length).toBeGreaterThanOrEqual(9)
    expect(leaks.join("\n")).toContain("path")
    expect(leaks.join("\n")).toContain("email")
    expect(leaks.join("\n")).toContain("uuid")
    expect(leaks.join("\n")).toContain("tool id")
  })

  test("reports the encoded form of a home and of the temp dir", () => {
    const linux = {
      home: "/home/jr-nxf",
      temp: "/var/tmp-area/x-y",
      username: "someone",
    }
    expect(
      findLeaks(JSON.stringify({ k: "-home-jr-nxf-code" }), linux),
    ).toEqual([
      "path: holds the encoded form of a local folder of this machine",
    ])
    expect(
      findLeaks(JSON.stringify({ k: "-var-tmp-area-x-y-run" }), linux),
    ).toEqual([
      "path: holds the encoded form of a local folder of this machine",
    ])
  })

  test("matches a local folder only as a whole path part", () => {
    const linux = { home: "/home/jr", temp: "/tmp", username: "someone" }
    expect(
      findLeaks(
        JSON.stringify({
          socket: "/home/user/tmp/cc-socks/1.sock",
          folder: "-home-user-tmp-record-sdk-AbC123",
          other: "/tmpfs/x",
        }),
        linux,
      ),
    ).toEqual([])
    expect(findLeaks(JSON.stringify({ k: "/tmp" }), linux)).toEqual([
      "path: holds a local folder of this machine",
    ])
    expect(findLeaks(JSON.stringify({ k: "x/-tmp-run" }), linux)).toEqual([
      "path: holds the encoded form of a local folder of this machine",
    ])
  })

  test("accepts invented values", () => {
    const text = JSON.stringify({
      cwd: "/home/user/agent",
      uuid: inventedUuid(3),
      id: "toolu_fixture_03",
      message: "msg_fixture_03",
      request: "req_fixture_03",
      mail: "user@example.com",
      capability: "msg_lifecycle_v1",
    })
    expect(findLeaks(text, local)).toEqual([])
  })
})

// Risk U4: the repository will be public. Every recorded stream must hold
// only invented ids, no local path and no email address.
describe("recorded SDK fixtures", () => {
  const dir = join(import.meta.dir, "..", "tests", "fixtures", "sdk")
  const files = readdirSync(dir).filter((name) => name.endsWith(".jsonl"))

  test("the fixture folder holds recordings", () => {
    expect(files.length).toBeGreaterThan(0)
  })

  for (const name of files) {
    test(`${name} has no leak`, () => {
      const text = readFileSync(join(dir, name), "utf8")
      expect(findLeaks(text)).toEqual([])
    })
  }
})

// Bug: a recording of a thread tool call keeps the port of the tool server
// and the bearer token of the thread, which name a real run.
describe("the tool server in a recording", () => {
  const token = "Zk~3q9-~LmN0~pQrS~tUvW~xYz0~1234~5678~9abc~"
  const real = {
    url: "http://127.0.0.1:53211/mcp/thread",
    header: `Bearer ${token}`,
    note: `the token ${token} on localhost:41234. Bearer authentication`,
  }

  test("the scrubber replaces the token and the port", () => {
    const scrub = createScrubber({ paths: [], tokens: [token] })
    const text = JSON.stringify(scrub(real))
    expect(text).not.toContain(token)
    expect(text).not.toContain("53211")
    expect(text).toContain("localhost:41234")
    expect(text).toContain("http://127.0.0.1:9/mcp/thread")
    expect(text).toContain("Bearer fixture-thread-token")
    expect(findLeaks(text, undefined, [token])).toEqual([])
  })

  test("findLeaks reports the token and the port", () => {
    const leaks = findLeaks(JSON.stringify(real), undefined, [token])
    expect(leaks).toContain("secret: holds a thread token")
    expect(leaks).toContain("secret: holds a bearer token")
    expect(leaks).toContain("address: holds the local port of a real run")
    // With no token list, the header and the port still count.
    expect(
      findLeaks(`Bearer ${token} http://127.0.0.1:53211/mcp/pr`),
    ).toHaveLength(2)
  })
})
