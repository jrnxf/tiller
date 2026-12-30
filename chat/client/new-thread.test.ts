import { expect, test } from "bun:test"

import { CHECKOUT, NEW_WORKTREE } from "./branch-chip"
import {
  NO_FOLDER,
  createCommand,
  createOrRetry,
  placeOf,
  sendStep,
  type NewThreadDraft,
} from "./new-thread"
import { CLAUDE_PROVIDER } from "./providers"
import { DEFAULT_SETTINGS, repositoryMode } from "./settings"
import { deviceZone } from "./time-zone"

// The risk: the runner refuses a `thread.create` with no mode, so a
// repository with no mode setting must still name one: the default mode of
// the provider.
test("a new thread with no repository mode sends no mode", () => {
  const ids = ["command", "thread", "draft"].values()
  const mode = repositoryMode(DEFAULT_SETTINGS, "example/app", CLAUDE_PROVIDER)
  const command = createCommand(
    {
      runner: "runner-01",
      provider: CLAUDE_PROVIDER,
      place: { folder: "/home/user/code/app", repository: "example/app" },
      pick: CHECKOUT,
      model: "claude-sonnet-5-5",
      mode,
      text: "  Fix the start list\n",
    },
    () => ids.next().value ?? "",
  )
  expect(mode).toBeNull()
  expect(command).toEqual({
    type: "thread.create",
    id: "command",
    thread: "thread",
    runner: "runner-01",
    place: { folder: "/home/user/code/app", repository: "example/app" },
    provider: "claude",
    model: "claude-sonnet-5-5",
    permissionMode: CLAUDE_PROVIDER.defaultMode,
    message: { id: "draft", text: "Fix the start list", ...deviceZone() },
  })
})

// The risk: a send that failed may have reached the runner, so a second
// Send with new ids starts a second thread. The same draft sends the same
// command again, which the runner answers with its kept receipt.
test("a Send after a failed send starts no second thread", () => {
  let n = 0
  const makeId = () => `id-${++n}`
  const draft: NewThreadDraft = {
    provider: CLAUDE_PROVIDER,
    runner: "runner-01",
    place: { folder: "/home/user/code/app", repository: "example/app" },
    pick: CHECKOUT,
    model: "claude-sonnet-5-5",
    mode: null,
    text: "Fix the start list",
  }
  const failed = createCommand(draft, makeId)
  expect(
    createOrRetry(failed, { ...draft, text: " Fix the start list\n" }, makeId),
  ).toBe(failed)
  // A changed draft is a new thread.
  for (const changed of [
    { ...draft, text: "Fix the end list" },
    { ...draft, place: { folder: "/home/user/code/web" } },
    { ...draft, pick: NEW_WORKTREE },
    {
      ...draft,
      pick: {
        worktree: true as const,
        from: { name: "dev", ref: "refs/heads/dev" },
      },
    },
    { ...draft, model: "claude-opus-5-5" },
    { ...draft, effort: "high" },
    { ...draft, mode: "plan" },
    { ...draft, provider: { ...draft.provider, id: "another" } },
    // A file added after the failed send must not stay behind.
    {
      ...draft,
      attachments: [
        { id: "f1", name: "image.png", kind: "image" as const, bytes: 4 },
      ],
    },
  ]) {
    const next = createOrRetry(failed, changed, makeId)
    if (next === null) throw new Error("The new thread cannot start.")
    expect(next.id).not.toBe(failed.id)
    expect(next.thread).not.toBe(failed.thread)
  }
})

test("the new thread screen cannot send to a provider that is not installed", () => {
  const draft = {
    runner: "runner-01",
    place: {},
    pick: CHECKOUT,
    provider: CLAUDE_PROVIDER,
    model: "claude-sonnet-5-5",
    mode: null,
    text: "Check the build",
  }
  const kept = createOrRetry(null, draft)
  expect(kept).not.toBeNull()
  expect(
    createOrRetry(kept, {
      ...draft,
      provider: {
        ...draft.provider,
        ready: false,
        reason: "Install Claude Code.",
      },
    }),
  ).toBeNull()
})

// The risk: a start with no folder sends the folder of the last pick, or
// opens the trust dialog (or the setup dialog) with an empty path.
test("a start with no folder sends no folder and asks for no trust", () => {
  const setup = { setup: { steps: [], hash: "h1", approved: false } }
  expect(sendStep(NO_FOLDER, [], setup, CHECKOUT)).toBe("start")
  const command = createCommand({
    runner: "runner-01",
    provider: CLAUDE_PROVIDER,
    place: placeOf(NO_FOLDER),
    pick: CHECKOUT,
    model: "claude-sonnet-5-5",
    mode: null,
    text: "What is a monad?",
  })
  expect(command.place).toEqual({})
})
