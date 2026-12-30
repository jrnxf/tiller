// The work of a thread in real repositories. The bug that these tests guard:
// the board says "Landed" for work that is only on this machine, or says "Not
// pushed" for ever for work that is merged or thrown away.
import { afterEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { scheduler } from "node:timers/promises"

import { pushBranch } from "../github/git"
import { makeWork, type Work, type WorkThread } from "./work"

import type { ThreadGitWork } from "@jrnxf/tiller/chat/protocol"

import type { WorkFacts } from "../store/thread-work"

const folders: string[] = []
const works: Work[] = []

afterEach(() => {
  for (const work of works.splice(0)) work.stop()
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true })
  }
})

/** A commit of long ago, so no turn of a test made it. */
const OLD = {
  GIT_AUTHOR_DATE: "1700000000 +0000",
  GIT_COMMITTER_DATE: "1700000000 +0000",
}

function git(cwd: string, args: string[], env: Record<string, string> = {}) {
  const run = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
    { cwd, stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env } },
  )
  if (run.exitCode !== 0) throw new Error(run.stderr.toString())
  return run.stdout.toString().trim()
}

/** A clone on the branch `topic`, with one old commit on `main` of a remote. */
function clone(): string {
  const root = mkdtempSync(join(tmpdir(), "work-"))
  folders.push(root)
  const folder = join(root, "app")
  git(root, ["init", "-q", "--bare", "-b", "main", "remote.git"])
  git(root, ["clone", "-q", "remote.git", "app"])
  git(folder, ["checkout", "-q", "-b", "main"])
  writeFileSync(join(folder, "a.txt"), "one\n")
  git(folder, ["add", "."])
  git(folder, ["commit", "-qm", "first"], OLD)
  git(folder, ["push", "-q", "-u", "origin", "main"])
  git(folder, ["remote", "set-head", "origin", "main"])
  git(folder, ["checkout", "-q", "-b", "topic"], OLD)
  return folder
}

function write(folder: string, name: string, text: string) {
  writeFileSync(join(folder, name), text)
}

function commit(folder: string, name: string, text: string) {
  write(folder, name, text)
  git(folder, ["add", name])
  git(folder, ["commit", "-qm", `write ${name}`])
  return git(folder, ["rev-parse", "HEAD"])
}

function setup(threads: Record<string, Partial<WorkThread>>) {
  const live = new Set<string>()
  /** The threads whose host is closed after a failed step. */
  const closed = new Set<string>()
  const mergedHeads: string[] = []
  /** The commits that GitHub lists for the merged pull requests. */
  const mergedCommits: string[] = []
  /** The threads with a shell in the background. */
  const tasks = new Set<string>()
  /** Runs one time, when the runner lists the threads. */
  let atList: (() => void) | null = null
  const saved = new Map<string, WorkFacts>()
  const open = () => {
    const work = makeWork({
      rows: {
        list: () => new Map(saved),
        save: (id, facts) => void saved.set(id, facts),
        remove: (id) => void saved.delete(id),
      },
      threads: () => {
        const run = atList
        atList = null
        run?.()
        return Object.keys(threads)
      },
      thread: (id) =>
        closed.has(id)
          ? null
          : {
              folder: undefined,
              worktree: false,
              parent: undefined,
              away: false,
              ...threads[id],
              live: live.has(id),
              tasks: tasks.has(id),
            },
      merged: () => ({ heads: mergedHeads, commits: mergedCommits }),
      changed: () => {},
      sweepMs: 20,
    })
    works.push(work)
    return work
  }
  let work = open()
  const until = async (id: string, want: Partial<ThreadGitWork>) => {
    const end = Date.now() + 4_000
    for (;;) {
      const view = work.view(id)
      const holds = Object.entries(want).every(
        ([key, value]) => view?.[key] === value,
      )
      if (holds || Date.now() > end) {
        const seen = Object.keys(want).map((key) => [key, view?.[key]])
        expect(Object.fromEntries(seen)).toEqual(want)
        return
      }
      await scheduler.wait(5)
    }
  }
  const start = (id: string) => {
    live.add(id)
    work.turnStarted(id)
  }
  const end = (id: string, plan = false) => {
    live.delete(id)
    work.turnEnded(id, plan)
  }
  return {
    until,
    closed,
    mergedHeads,
    mergedCommits,
    tasks,
    atNextList: (run: () => void) => void (atList = run),
    start,
    end,
    work: () => work,
    async turn(id: string, run: () => unknown) {
      // The files of before the turn are older than one tick of the disk.
      await scheduler.wait(30)
      start(id)
      run()
      end(id)
      await scheduler.wait(0)
    },
    restart() {
      work.stop()
      live.clear()
      work = open()
      work.start()
    },
  }
}

const known = { state: "known", uncommitted: 0, unpushed: 0, pushed: 0 }

test("a commit that no remote has is not pushed until a push", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => commit(folder, "b.txt", "b\n"))
  await it.until("a", { ...known, unpushed: 1 })
  // The owner pushes in a terminal: the sweep finds it.
  it.work().start()
  git(folder, ["push", "-q", "origin", "topic"])
  await it.until("a", { ...known, pushed: 1 })
})

test("files of the owner from before the turn are not work of the thread", async () => {
  const folder = clone()
  write(folder, "mine.txt", "mine\n")
  const it = setup({ a: { folder } })
  await it.turn("a", () => {})
  await it.until("a", known)
  await it.turn("a", () => write(folder, "a.txt", "two\n"))
  await it.until("a", { ...known, uncommitted: 1 })
})

test("a thread that pushed and then left a file still has work to lose", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
    write(folder, "c.txt", "c\n")
  })
  await it.until("a", { ...known, pushed: 1, uncommitted: 1 })
})

test("a discarded change and a commit that a reset took out leave nothing", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    write(folder, "a.txt", "two\n")
  })
  await it.until("a", { ...known, unpushed: 1, uncommitted: 1 })
  it.work().start()
  git(folder, ["reset", "-q", "--hard", "HEAD~1"])
  await it.until("a", known)
})

test("a deleted remote branch is safe only after a merge", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  let head = ""
  await it.turn("a", () => {
    head = commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("a", { ...known, pushed: 1 })
  git(folder, ["checkout", "-q", "main"])
  git(folder, ["push", "-q", "origin", "--delete", "topic"])
  it.work().start()
  await it.until("a", { ...known, unpushed: 1 })
  git(folder, ["branch", "-qD", "topic"])
  it.restart()
  await scheduler.wait(200)
  await it.until("a", { ...known, unpushed: 1 })
  it.mergedHeads.push(head)
  await it.until("a", { ...known, pushed: 1 })
})

test("a merge of one branch does not make the commit of another one safe", async () => {
  const folder = clone()
  const it = setup({ a: { folder }, b: { folder } })
  await it.turn("a", () => commit(folder, "a1.txt", "a\n"))
  await it.until("a", { ...known, unpushed: 1 })
  await scheduler.wait(1_000)
  git(folder, ["checkout", "-q", "-b", "two", "main"])
  await it.turn("b", () => it.mergedHeads.push(commit(folder, "b1.txt", "b\n")))
  it.work().start()
  await it.until("b", { ...known, pushed: 1 })
  await it.until("a", { ...known, unpushed: 1 })
})

test("a commit that a pull with a rebase wrote again is not pushed", async () => {
  const folder = clone()
  const other = join(folder, "../other")
  git(folder, ["push", "-q", "-u", "origin", "topic"])
  git(folder, ["clone", "-q", "-b", "topic", "../remote.git", other])
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("a", { ...known, pushed: 1 })
  git(other, ["pull", "-q"])
  commit(other, "o.txt", "o\n")
  git(other, ["push", "-q"])
  await it.turn("a", () => {
    commit(folder, "c.txt", "c\n")
    git(folder, ["pull", "-q", "--rebase", "origin", "topic"])
  })
  await it.until("a", { state: "known", unpushed: 1 })
})

test("work in the stash and in another work tree is left after a push", async () => {
  const folder = clone()
  const side = join(folder, "../side")
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
    write(folder, "a.txt", "two\n")
    git(folder, ["stash", "-q"])
    git(folder, ["worktree", "add", "-q", "-b", "side", side])
    commit(side, "s.txt", "s\n")
    write(side, "left.txt", "left\n")
  })
  await it.until("a", {
    ...known,
    pushed: 1,
    stashed: 1,
    unpushed: 1,
    uncommitted: 1,
  })
  // The owner takes the stash back: it is the file again.
  it.work().start()
  git(folder, ["stash", "pop", "-q"])
  await it.until("a", { stashed: undefined, uncommitted: 2 })
})

test("work in a submodule is left after a push of the outer repository", async () => {
  const folder = clone()
  const lib = join(folder, "../lib.git")
  git(folder, ["clone", "-q", "--bare", "../remote.git", lib])
  const file = ["-c", "protocol.file.allow=always"]
  git(folder, [...file, "submodule", "add", "-q", lib, "lib"])
  git(folder, ["commit", "-qm", "add lib"], OLD)
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(join(folder, "lib"), "l.txt", "l\n")
    write(folder, "lib/a.txt", "two\n")
    git(folder, ["commit", "-qam", "bump lib"])
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("a", { ...known, pushed: 1, unpushed: 1, uncommitted: 1 })
})

test("a failed step at the end of a turn forgets no work", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("a", { ...known, pushed: 1 })
  await scheduler.wait(30)
  it.start("a")
  write(folder, "c.txt", "c\n")
  it.closed.add("a")
  it.end("a")
  it.closed.delete("a")
  await it.until("a", { state: "unknown" })
  it.work().opened("a")
  await it.until("a", { ...known, pushed: 1, uncommitted: 1 })
})

test("an amend of the owner is still one commit of the thread", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => commit(folder, "b.txt", "b\n"))
  await it.until("a", { ...known, unpushed: 1 })
  it.work().start()
  git(folder, ["commit", "-q", "--amend", "-m", "better words"])
  git(folder, ["push", "-q", "origin", "topic"])
  await it.until("a", { ...known, pushed: 1 })
})

test("a commit of the owner that takes the file of the thread in is its work", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => write(folder, "b.txt", "b\n"))
  await it.until("a", { ...known, uncommitted: 1 })
  it.work().start()
  git(folder, ["add", "b.txt"])
  git(folder, ["commit", "-qm", "by hand"])
  await it.until("a", { ...known, unpushed: 1 })
})

test("two threads at once in one folder share the work, a later one does not", async () => {
  const folder = clone()
  const it = setup({ a: { folder }, b: { folder }, c: { folder } })
  it.start("a")
  it.start("b")
  commit(folder, "b.txt", "b\n")
  git(folder, ["push", "-q", "origin", "topic"])
  it.end("a")
  it.end("b")
  await it.until("a", { ...known, pushed: 1, shared: true })
  await it.until("b", { ...known, pushed: 1, shared: true })
  await scheduler.wait(1_000)
  await it.turn("c", () => write(folder, "c.txt", "c\n"))
  await it.until("c", { ...known, uncommitted: 1, shared: undefined })
  await it.until("a", { ...known, pushed: 1 })
})

test("a turn that a stop of the runner cut is read at the next start", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await scheduler.wait(30)
  it.start("a")
  write(folder, "b.txt", "b\n")
  it.restart()
  await it.until("a", { ...known, uncommitted: 1 })
})

test("a folder that git cannot read is unknown and claims nothing", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => write(folder, ".git/index", "broken"))
  await it.until("a", { state: "unknown" })
  // Here `git status` passes and `git log` does not.
  const second = clone()
  const that = setup({ a: { folder: second } })
  await that.turn("a", () => git(second, ["config", "log.showRoot", "bogus"]))
  await that.until("a", { state: "unknown" })
})

test("work of a shell in the background is left when the shell ends", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  it.work().start()
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
    it.tasks.add("a")
  })
  await it.until("a", { ...known, pushed: 1 })
  await scheduler.wait(1_000)
  commit(folder, "c.txt", "c\n")
  write(folder, "d.txt", "d\n")
  // While the shell runs, the sweep shows what it wrote.
  await it.until("a", { ...known, pushed: 1, unpushed: 1, uncommitted: 1 })
  write(folder, "e.txt", "e\n")
  it.tasks.delete("a")
  await it.turn("a", () => {})
  await it.until("a", { ...known, pushed: 1, unpushed: 1, uncommitted: 2 })
})

test("work in the worktree of an idle thread is of the thread that wrote it", async () => {
  const folder = clone()
  const side = join(folder, "../side")
  git(folder, ["worktree", "add", "-q", "-b", "side", side])
  const it = setup({ a: { folder }, b: { folder: side, worktree: true } })
  await scheduler.wait(1_000)
  await it.turn("a", () => {
    commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
    write(side, "left.txt", "left\n")
    write(side, "a.txt", "two\n")
    git(side, ["add", "a.txt"])
  })
  await it.until("a", { ...known, pushed: 1, uncommitted: 2 })
})

test("a turn that starts and ends during a read is not lost", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await scheduler.wait(30)
  it.start("a")
  it.end("a")
  // The read lists the threads again after it looked at the commits.
  it.atNextList(() => {
    it.start("a")
    commit(folder, "b.txt", "b\n")
    it.end("a")
  })
  await it.until("a", { ...known, unpushed: 1 })
})

test("a commit on no branch is not pushed after a switch away", async () => {
  const folder = clone()
  const it = setup({ a: { folder }, b: { folder } })
  await it.turn("a", () => {
    git(folder, ["checkout", "-q", "--detach"])
    commit(folder, "b.txt", "b\n")
    git(folder, ["checkout", "-q", "topic"])
  })
  await it.until("a", { ...known, unpushed: 1 })
  // The same commit on a branch takes its place.
  await scheduler.wait(1_000)
  await it.turn("b", () => {
    git(folder, ["checkout", "-q", "--detach"])
    const sha = commit(folder, "c.txt", "c\n")
    git(folder, ["checkout", "-q", "topic"])
    git(folder, ["cherry-pick", sha])
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("b", { ...known, pushed: 1 })
})

test("a squash merge after a merge on GitHub is safe, and a later commit is not", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  let sha = ""
  await it.turn("a", () => {
    sha = commit(folder, "b.txt", "b\n")
    git(folder, ["push", "-q", "origin", "topic"])
  })
  await it.until("a", { ...known, pushed: 1 })
  // GitHub names a head that this clone never got.
  it.mergedHeads.push("1".repeat(40))
  it.mergedCommits.push(sha, "1".repeat(40))
  git(folder, ["push", "-q", "origin", "--delete", "topic"])
  it.work().start()
  await it.until("a", { ...known, pushed: 1 })
  await it.turn("a", () => commit(folder, "c.txt", "c\n"))
  await it.until("a", { ...known, pushed: 1, unpushed: 1 })
})

test("a push by the app is still a push after a restart", async () => {
  const folder = clone()
  const it = setup({ a: { folder } })
  await it.turn("a", () => commit(folder, "b.txt", "b\n"))
  await it.until("a", { ...known, unpushed: 1 })
  await it.work().during("a", () =>
    pushBranch({
      folder,
      data: join(folder, "../data"),
      url: join(folder, "../remote.git"),
      branch: "topic",
      checkedBase: () => Promise.resolve("main"),
    }),
  )
  await it.until("a", { ...known, pushed: 1 })
  // Another branch, so the runner knows the push from its facts alone.
  git(folder, ["checkout", "-q", "-b", "next"])
  it.restart()
  await scheduler.wait(300)
  await it.until("a", { ...known, pushed: 1 })
  // A fetch that finds the branch without the commit ends that.
  git(folder, ["push", "-q", "-f", "origin", "main:topic"])
  await it.until("a", { ...known, unpushed: 1 })
})
