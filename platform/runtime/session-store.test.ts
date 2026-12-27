import {
  query,
  renameSession,
  type SessionKey,
  type SessionStore,
  type SessionStoreEntry,
} from "@anthropic-ai/claude-agent-sdk"
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { randomUUID } from "node:crypto"
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import {
  POSTGRES_START_TIMEOUT_MS,
  startPostgres,
  type TestPostgres,
} from "../../platform/testing/postgres"
import { migrate } from "../db/migrate"
import { createDb, type Db } from "../db/pool"
import { PostgresSessionStore } from "./session-store"

const entry = (type: string, extra: Record<string, unknown> = {}) =>
  ({ type, ...extra }) as SessionStoreEntry

// A fresh project key for each test keeps the tests independent in one
// database.
const freshKey = (): SessionKey => ({
  projectKey: `project-${randomUUID()}`,
  sessionId: randomUUID(),
})

// Entries in the shape of the on-disk transcript, as far as the SDK readers
// need it.
function transcript(sessionId: string, cwd: string, text: string) {
  const user = randomUUID()
  return [
    entry("user", {
      uuid: user,
      parentUuid: null,
      sessionId,
      cwd,
      isSidechain: false,
      userType: "external",
      timestamp: new Date().toISOString(),
      message: { role: "user", content: text },
    }),
    entry("assistant", {
      uuid: randomUUID(),
      parentUuid: user,
      sessionId,
      cwd,
      isSidechain: false,
      userType: "external",
      timestamp: new Date().toISOString(),
      message: { role: "assistant", content: [{ type: "text", text: "Done" }] },
    }),
  ]
}

// Records the keys that the SDK passes, so a test can write more entries under
// the key that the SDK chose.
function recording(store: PostgresSessionStore) {
  const calls: { method: string; key: unknown }[] = []
  const wrapped: SessionStore = {
    append: (key, entries) => {
      calls.push({ method: "append", key })
      return store.append(key, entries)
    },
    load: (key) => {
      calls.push({ method: "load", key })
      return store.load(key)
    },
    listSessions: (projectKey) => {
      calls.push({ method: "listSessions", key: projectKey })
      return store.listSessions(projectKey)
    },
    delete: (key) => {
      calls.push({ method: "delete", key })
      return store.delete(key)
    },
    listSubkeys: (key) => {
      calls.push({ method: "listSubkeys", key })
      return store.listSubkeys(key)
    },
  }
  return { store: wrapped, calls }
}

describe("PostgresSessionStore", () => {
  let postgres: TestPostgres
  let db: Db
  let store: PostgresSessionStore
  let base: string

  beforeAll(async () => {
    postgres = await startPostgres()
    await migrate(postgres.url)
    db = createDb(postgres.url)
    store = new PostgresSessionStore(db)
    // The SDK resolves symlinks in cwd (macOS has /var -> /private/var), so
    // the tests work with resolved paths.
    base = realpathSync(mkdtempSync(join(tmpdir(), "tiller-store-")))
  }, POSTGRES_START_TIMEOUT_MS)

  afterAll(async () => {
    await db?.close()
    await postgres?.stop()
    if (base) rmSync(base, { recursive: true, force: true })
  })

  function agentDir(name: string): string {
    const dir = join(base, name)
    mkdirSync(dir, { recursive: true })
    return dir
  }

  describe("the SessionStore contract", () => {
    test("load returns the appended entries in the same order and shape", async () => {
      const key = freshKey()
      const entries = [
        entry("a", { n: 1, nested: { x: [1, 2], y: null }, z: true }),
        entry("b", {
          n: 2,
          uuid: randomUUID(),
          timestamp: "2026-11-28T00:00Z",
        }),
      ]
      await store.append(key, entries)
      expect(await store.load(key)).toEqual(entries)
      // Later appends keep the call order.
      await store.append(key, [entry("c")])
      await store.append(key, [entry("d"), entry("e")])
      expect(await store.load(key)).toEqual([
        ...entries,
        entry("c"),
        entry("d"),
        entry("e"),
      ])
    })

    test("load of a key that was never written returns null", async () => {
      const key = freshKey()
      expect(await store.load(key)).toBeNull()
      expect(await store.load({ ...key, subpath: "subagents/a" })).toBeNull()
    })

    test("an empty append writes nothing", async () => {
      const key = freshKey()
      await store.append(key, [])
      expect(await store.load(key)).toBeNull()
      await store.append(key, [entry("a")])
      await store.append(key, [])
      expect(await store.load(key)).toEqual([entry("a")])
    })

    test("text that jsonb rejects round-trips: NUL and a lone surrogate", async () => {
      // Tool output can hold these. With jsonb the insert fails, the SDK drops
      // the batch, and a resume misses the turn.
      const key = freshKey()
      const entries = [entry("tool", { text: "a\u0000b", odd: "\ud800" })]
      await store.append(key, entries)
      expect(await store.load(key)).toEqual(entries)
    })

    test("a repeated uuid is stored once, an entry without uuid every time", async () => {
      // The SDK retries a failed append, and a retry can follow a commit.
      const key = freshKey()
      const uuid = randomUUID()
      await store.append(key, [entry("user", { uuid, n: 1 })])
      await store.append(key, [
        entry("user", { uuid, n: 1 }),
        entry("tag", { tag: "x" }),
      ])
      await store.append(key, [entry("tag", { tag: "x" })])
      expect(await store.load(key)).toEqual([
        entry("user", { uuid, n: 1 }),
        entry("tag", { tag: "x" }),
        entry("tag", { tag: "x" }),
      ])

      // The same uuid in another session or subpath is a separate entry.
      const other = { ...key, sessionId: randomUUID() }
      await store.append(other, [entry("user", { uuid, n: 1 })])
      await store.append({ ...key, subpath: "subagents/a" }, [
        entry("user", { uuid, n: 1 }),
      ])
      expect(await store.load(other)).toEqual([entry("user", { uuid, n: 1 })])
      expect(await store.load({ ...key, subpath: "subagents/a" })).toEqual([
        entry("user", { uuid, n: 1 }),
      ])
    })

    test("two project keys with the same session id are separate", async () => {
      const sessionId = randomUUID()
      const a = { projectKey: `a-${randomUUID()}`, sessionId }
      const b = { projectKey: `b-${randomUUID()}`, sessionId }
      await store.append(a, [entry("a")])
      await store.append(b, [entry("b")])
      expect(await store.load(a)).toEqual([entry("a")])
      expect(await store.load(b)).toEqual([entry("b")])
    })

    test("listSessions gives the main sessions of one project with an mtime", async () => {
      const projectKey = `project-${randomUUID()}`
      const before = Date.now()
      await store.append({ projectKey, sessionId: "s1" }, [entry("a")])
      await store.append({ projectKey, sessionId: "s2" }, [entry("b")])
      await store.append(
        { projectKey: `other-${randomUUID()}`, sessionId: "s3" },
        [entry("c")],
      )
      await store.append(
        { projectKey, sessionId: "s4", subpath: "subagents/x" },
        [entry("sub")],
      )

      const sessions = await store.listSessions(projectKey)
      expect(sessions.map((s) => s.sessionId).toSorted()).toEqual(["s1", "s2"])
      for (const session of sessions) {
        expect(Number.isInteger(session.mtime)).toBe(true)
        // The database clock and the test clock can differ a little.
        expect(Math.abs(session.mtime - before)).toBeLessThan(60_000)
      }
      expect(await store.listSessions(`never-${randomUUID()}`)).toEqual([])

      // A later append moves the mtime forward.
      const first = sessions.find((s) => s.sessionId === "s1")!
      await Bun.sleep(5)
      await store.append({ projectKey, sessionId: "s1" }, [entry("a2")])
      const later = (await store.listSessions(projectKey)).find(
        (s) => s.sessionId === "s1",
      )!
      expect(later.mtime).toBeGreaterThan(first.mtime)
    })

    test("delete of the main key removes the session and its subpaths only", async () => {
      const key = freshKey()
      await store.append(key, [entry("main")])
      await store.append({ ...key, subpath: "subagents/a" }, [entry("sa")])
      await store.append({ ...key, subpath: "subagents/b" }, [entry("sb")])
      const otherSession = { ...key, sessionId: randomUUID() }
      const otherProject = { ...key, projectKey: `other-${randomUUID()}` }
      await store.append(otherSession, [entry("o")])
      await store.append(otherProject, [entry("p")])

      await store.delete(key)

      expect(await store.load(key)).toBeNull()
      expect(await store.load({ ...key, subpath: "subagents/a" })).toBeNull()
      expect(await store.load({ ...key, subpath: "subagents/b" })).toBeNull()
      expect(await store.listSubkeys(key)).toEqual([])
      expect(await store.load(otherSession)).toEqual([entry("o")])
      expect(await store.load(otherProject)).toEqual([entry("p")])
      // A key that does not exist is not an error.
      await store.delete(freshKey())

      // A delete with a subpath removes only that subpath.
      const second = freshKey()
      await store.append(second, [entry("main")])
      await store.append({ ...second, subpath: "subagents/a" }, [entry("sa")])
      await store.append({ ...second, subpath: "subagents/b" }, [entry("sb")])
      await store.delete({ ...second, subpath: "subagents/a" })
      expect(await store.load(second)).toEqual([entry("main")])
      expect(await store.load({ ...second, subpath: "subagents/a" })).toBeNull()
      expect(await store.load({ ...second, subpath: "subagents/b" })).toEqual([
        entry("sb"),
      ])
    })

    test("listSubkeys gives the subpaths of one session, not the main transcript", async () => {
      const key = freshKey()
      await store.append(key, [entry("main")])
      expect(await store.listSubkeys(key)).toEqual([])
      await store.append({ ...key, subpath: "subagents/a" }, [entry("sa")])
      await store.append({ ...key, subpath: "subagents/b" }, [entry("sb")])
      await store.append({ ...key, subpath: "subagents/a" }, [entry("sa2")])
      await store.append(
        { ...key, sessionId: randomUUID(), subpath: "subagents/c" },
        [entry("sc")],
      )
      expect((await store.listSubkeys(key)).toSorted()).toEqual([
        "subagents/a",
        "subagents/b",
      ])
      expect(await store.listSubkeys(freshKey())).toEqual([])
    })
  })

  describe("through the SDK, with no model call", () => {
    test("the key is the resolved cwd with each other character as '-'", async () => {
      // Pinned because a change on an SDK upgrade would orphan every stored
      // session: the new key would not find the old rows.
      const dir = agentDir("agent_one.v2")
      const link = join(base, "link-to-agent")
      symlinkSync(dir, link)
      const { store: spy, calls } = recording(store)
      await renameSession(randomUUID(), "t", { dir: link, sessionStore: spy })
      expect((calls[0]!.key as SessionKey).projectKey).toBe(
        dir.replace(/[^a-zA-Z0-9]/g, "-"),
      )
    })

    describe("resume in query()", () => {
      // A stand-in for the claude binary: it copies the transcript files that
      // the SDK wrote from the store before spawn, then exits. No model call.
      function fakeClaude(): string {
        const path = join(base, "fake-claude")
        writeFileSync(
          path,
          [
            "#!/bin/sh",
            'mkdir -p "$OUT/subagents"',
            'cp "$CLAUDE_CONFIG_DIR"/projects/*/*.jsonl "$OUT/" 2>/dev/null',
            'cp "$CLAUDE_CONFIG_DIR"/projects/*/*/subagents/*.jsonl "$OUT/subagents/" 2>/dev/null',
            "exit 3",
            "",
          ].join("\n"),
        )
        chmodSync(path, 0o755)
        return path
      }

      async function resume(
        sessionStore: SessionStore,
        cwd: string,
        id: string,
      ) {
        const out = mkdtempSync(join(base, "out-"))
        const run = async () => {
          for await (const message of query({
            prompt: "Continue",
            options: {
              cwd,
              resume: id,
              sessionStore,
              sessionStoreFlush: "eager",
              pathToClaudeCodeExecutable: fakeClaude(),
              env: {
                PATH: process.env.PATH,
                CLAUDE_CONFIG_DIR: join(base, "config"),
                OUT: out,
              },
              settingSources: [],
              strictMcpConfig: true,
              tools: [],
            },
          })) {
            void message
          }
        }
        await expect(run()).rejects.toThrow("exited with code 3")
        const read = (file: string) =>
          readFileSync(join(out, file), "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line): unknown => JSON.parse(line))
        const files = readdirSync(out).filter((f) => f.endsWith(".jsonl"))
        return {
          main: files.length > 0 ? read(files[0]!) : null,
          subagents: readdirSync(join(out, "subagents")),
          read,
        }
      }

      test("loads the session of its cwd from the store before spawn", async () => {
        const sessionId = randomUUID()
        const dirA = agentDir("resume-a")
        const dirB = agentDir("resume-b")
        const { store: spy, calls } = recording(store)
        await renameSession(sessionId, "A", { dir: dirA, sessionStore: spy })
        await renameSession(sessionId, "B", { dir: dirB, sessionStore: spy })
        const [keyA, keyB] = calls.map((call) => call.key as SessionKey)
        const entriesA = transcript(sessionId, dirA, "Hello \u0000 A")
        await store.append(keyA!, entriesA)
        await store.append({ ...keyA!, subpath: "subagents/agent-x1" }, [
          entry("user", { uuid: randomUUID(), sessionId, agentId: "x1" }),
        ])
        await store.append(keyB!, transcript(sessionId, dirB, "Hello B"))

        const a = await resume(store, dirA, sessionId)

        expect(a.main).toEqual(await store.load(keyA!))
        expect(a.main).toContainEqual(entriesA[0])
        expect(a.subagents).toEqual(["agent-x1.jsonl"])

        const b = await resume(store, dirB, sessionId)
        expect(b.main).toEqual(await store.load(keyB!))
        expect(b.subagents).toEqual([])
      })
    })
  })
})
