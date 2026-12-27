import { checkRunRule, defaultLimits } from "@platform/automations/limits"
import { ruleWords } from "@platform/automations/trigger"
import { expect, test } from "bun:test"

import { previewOf } from "./automation-draft-view"
import {
  answerOfSuggestion,
  automationSuggestions,
  suggestionDraft,
  suggestionSentence,
  withSuggestionOf,
} from "./automation-suggestions"

import type { AutomationDraftFields } from "@jrnxf/tiller/chat/protocol"

const now = new Date("2027-03-01T08:00:00Z")
const zone = "Europe/Paris"

const suggestion = (id: string) => {
  const found = automationSuggestions.find((one) => one.id === id)
  if (found === undefined) throw new Error(`No suggestion ${id}.`)
  return found
}

// The bug: Enter on a suggestion gets a refusal, or the tile says another
// hour than the one of the run.
test("a suggestion breaks a limit, or its words name another time", () => {
  const ids = new Set(automationSuggestions.map(({ id }) => id))
  expect(ids.size).toBe(automationSuggestions.length)
  for (const one of automationSuggestions) {
    const { trigger } = suggestionDraft(one, zone).fields
    if (one.trigger.kind === "event") {
      expect(trigger).toBeUndefined()
      continue
    }
    if (trigger === undefined) throw new Error(`${one.id} has no trigger.`)
    checkRunRule(trigger, defaultLimits, now)
    const time = / at (\d+:\d+ [AP]M)$/.exec(one.trigger.when)?.[1]
    if (time !== undefined) expect(ruleWords(trigger)).toContain(time)
  }
})

/** The fields after a read whose model gave these. */
function read(text: string, fields: AutomationDraftFields) {
  const answer = withSuggestionOf(text, {
    state: "read",
    draft: { fields: { kind: "run", ...fields }, guesses: [], unread: [] },
  })
  if (answer.state !== "read") throw new Error(answer.message)
  return answer.draft.fields
}

// The bug: the owner changes Friday to Monday, a model writes the prompt again
// in one line, and the run removes worktrees with none of the rules.
test("a changed time loses the rules of the worktree suggestion", () => {
  const { name, prompt } = suggestion("worktrees")
  const task = "Remove the worktrees of merged branches"
  expect(
    read("Mondays at 9, remove the worktrees of merged branches.", {
      name: "Clean up",
      prompt: "Clean up merged worktrees",
    }),
  ).toMatchObject({ name, prompt })
  for (const text of [
    "Every Monday remove the worktrees of merged branches at 9am",
    "Mondays at 9, please remove the worktrees of merged branches",
    "Tomorrow at 9 a.m., remove the worktrees of merged branches",
    "Every two hours, remove the worktrees of merged branches",
    "Mon, Wed and Fri at 5:30 PM, New York time, remove the worktrees of merged branches",
  ]) {
    expect(read(text, { prompt: "Clean up merged worktrees" }).prompt).toBe(
      prompt,
    )
  }
  expect(
    read("Remove the worktrees of merged branches every Monday", {
      prompt: task,
    }).prompt,
  ).toBe(prompt)
  expect(
    read("Mondays remove the worktrees of merged branches but keep demo", {
      prompt: `${task} but keep demo`,
    }).prompt,
  ).toBe(`${prompt}\n\nThe owner adds: but keep demo`)
  // The model can take a limit for a setting and leave it out.
  const dry = "Mondays, as a dry run, remove the worktrees of merged branches"
  for (const said of [
    task,
    "Clean up merged worktrees",
    `As a dry run, ${task}`,
  ]) {
    expect(read(dry, { prompt: said }).prompt).toBe(
      `${prompt}\n\nThe owner adds: ${dry}`,
    )
  }
  const both = `Fridays, run the tests and ${task}`
  expect(read(both, { prompt: `Run the tests and ${task}` }).prompt).toBe(
    `${prompt}\n\nThe owner adds: ${both}`,
  )
  const two = `Fridays, update the dependencies and ${task}`
  expect(read(two, { prompt: two }).prompt).toStartWith(prompt)
  const only = "but only list them"
  expect(read(`Mondays at 9, ${task}, ${only}`, { prompt: task }).prompt).toBe(
    `${prompt}\n\nThe owner adds: ${only}`,
  )
  // These look like a time and a repository, and the model knows better.
  for (const more of ["from the last two months", "in packages/web"]) {
    expect(
      read(`Fridays at 4, ${task} ${more}`, { prompt: `${task} ${more}` })
        .prompt,
    ).toBe(`${prompt}\n\nThe owner adds: ${more}`)
  }
  const months = "from the last two months"
  expect(read(`Fridays, ${task} ${months}`, { prompt: task }).prompt).toBe(
    `${prompt}\n\nThe owner adds: ${months}`,
  )
  const other = "Mondays, as a dry run, delete the worktrees that are merged"
  expect(read(other, { prompt: task }).prompt).toBe(
    `${prompt}\n\nThe owner adds: ${other}`,
  )
})

// The bug: a sentence that only holds the words of a suggestion becomes it. A
// list of worktrees removes them, or a push says each hour that main is red.
test("a sentence that asks for another thing becomes a suggestion", () => {
  const list = "List but do not remove the worktrees of merged branches"
  expect(read(`Every Friday, ${list}`, { prompt: list }).prompt).toBe(list)
  const ever = "Don't ever remove the worktrees of merged branches"
  expect(read(`Fridays, ${ever}`, { prompt: ever }).prompt).toBe(ever)
  const told = "Remind me to update the dependencies"
  for (const prompt of [told, "Update the dependencies"]) {
    expect(read(`Fridays, ${told}`, { kind: "reminder", prompt }).kind).toBe(
      "reminder",
    )
  }
  const script = "Write a script to remove the worktrees of merged branches"
  expect(read(`Fridays, ${script}`, { prompt: script }).prompt).toBe(script)
  const how = "Write down how to remove the worktrees of merged branches"
  expect(read(`Every Monday, ${how}`, { prompt: how }).prompt).toBe(how)
  const check = "Tell me that main is red"
  expect(
    read(`Every hour, ${check}`, {
      prompt: check,
      trigger: {
        kind: "time",
        rule: { type: "cron", cron: "0 * * * *", timeZone: zone },
      },
    }).kind,
  ).toBe("run")
})

// The bug: an event suggestion with no known repository makes an automation
// that waits on nothing.
test("an event suggestion with no repository can be created", () => {
  const preview = (repository?: string) => {
    const text = suggestionSentence(suggestion("review-pull-requests"))
    const known = answerOfSuggestion(text, zone)
    if (known === null) throw new Error("The sentence is not known.")
    if (known.state !== "read") throw new Error(known.message)
    return previewOf(
      known.draft,
      {
        runner: "runner-1",
        runnerName: "Studio Mac",
        provider: "claude",
        model: "",
        ...(repository !== undefined && {
          place: { folder: "/home/user/shop", repository },
        }),
        madeBy: { kind: "suggestion" },
      },
      { now, limits: defaultLimits },
    )
  }
  expect(preview()).toMatchObject({ create: null, gap: "trigger" })
  expect(preview("acme/shop").create?.trigger).toMatchObject({
    event: "pull_request.opened",
    filter: { repository: "acme/shop" },
  })
})
