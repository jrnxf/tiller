import { expect, test } from "bun:test"

import { CHECKOUT } from "./branch-chip"
import { createCommand, newThreadModelPick } from "./new-thread"
import { CLAUDE_PROVIDER } from "./providers"
import {
  lastModel,
  repositoryMode,
  storedSettings,
  withLastModel,
  withRepositorySettings,
} from "./settings"
import { memoryStorage } from "./threads"

// The bug: "the default mode of a repository is lost after a reload".
test("the default mode of a repository stays after a reload, and goes when it is cleared", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(
    withRepositorySettings(page.read(), "example/app", { mode: "plan" }),
  )
  const reloaded = storedSettings(storage).read()

  // The default mode goes with the next thread.create of the repository.
  const command = createCommand(
    {
      runner: "runner-01",
      provider: CLAUDE_PROVIDER,
      place: { folder: "/home/user/code/app", repository: "example/app" },
      pick: CHECKOUT,
      model: "claude-opus-5-5",
      mode: repositoryMode(reloaded, "example/app", CLAUDE_PROVIDER),
      text: "Fix the start list",
    },
    () => "id",
  )
  expect(command.permissionMode).toBe("plan")

  // "Use the default": the repository leaves the list.
  const cleared = withRepositorySettings(reloaded, "example/app", {
    mode: undefined,
  })
  expect(cleared.repositories).toEqual({})
})

// A new thread starts on the model that the owner picked last, and a model
// that the provider no longer lists must not reach `thread.create`.
test("the last model comes back after a reload, and a model that is gone falls back to Default", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(withLastModel(page.read(), "claude", "claude-haiku-5-5"))

  const reloaded = storedSettings(storage).read()
  expect(lastModel(reloaded, CLAUDE_PROVIDER)).toBe("claude-haiku-5-5")
  expect(lastModel(reloaded, { ...CLAUDE_PROVIDER, models: [] })).toBeNull()
  expect(lastModel(reloaded, { ...CLAUDE_PROVIDER, id: "other" })).toBeNull()
})

test("the new thread page forgets the effort on reload or keeps a level the model dropped", () => {
  const storage = memoryStorage()
  const page = storedSettings(storage)
  page.write(withLastModel(page.read(), "claude", "m", "high"))
  const saved = storedSettings(storage).read()
  const pick = (efforts: string[]) => {
    const provider = {
      ...CLAUDE_PROVIDER,
      models: [{ value: "m", label: "M", efforts, defaultEffort: "low" }],
    }
    return newThreadModelPick(
      provider,
      lastModel(saved, provider),
      saved.lastEfforts[provider.id],
    ).effort
  }
  expect(pick(["low", "high"])?.value).toBe("high")
  expect(pick(["low"])?.value).toBe("low")
  expect(pick([])).toBeUndefined()
})
