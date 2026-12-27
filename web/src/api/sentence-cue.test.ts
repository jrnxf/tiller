import { expect, test } from "bun:test"

import { asksForAutomation } from "./sentence-cue"

// The bug: the owner looks for a thread in the palette, and each search costs
// a model turn of the subscription.
test("a normal palette search starts a read", () => {
  const searches = [
    "every",
    "every weekday",
    "fix the login form",
    "daily digest email bug",
    "weekly report export",
    "the test fails on main",
    "look at 3 files",
    "monday standup notes",
    "when does the token expire",
    "issue 17 entry points",
    "each row of the list",
    "remind",
    "sun and moon theme",
    "2027 01 02 03 04",
    "retry in the runner",
    "pause all automations",
    "crash when tests fail",
    "fix error if build fails",
    "hide button when branch is new",
    "bug on monday view",
  ]
  expect(searches.filter(asksForAutomation)).toEqual([])
})

// The bug: the page reads a sentence, and the palette answers "No match."
test("a sentence with a time or an event gets no answer in the palette", () => {
  const sentences = [
    "every weekday at 9 write my standup",
    "remind me to check the deploy every weekday at 9",
    "remind me tomorrow at 9 to call the bank",
    "write my standup on weekdays at 9",
    "mondays at 9:00 update the dependencies",
    "every 2 hours check my pull requests",
    "check the deploy in 2 hours",
    "every 30 min check the deploy",
    "in 2 hrs check the build",
    "check the deploy next monday",
    "review it when a pull request opens in acme/web",
    "tomorrow morning run the tests",
    "daily at 6pm review my commits",
    "sum up my threads at 17:30",
    "when a pull request opens in acme/web, review it",
    "tell me when main goes red in acme/web",
    "when I label an issue agent in acme/web, start on it",
    "review each new pull request in acme/web",
    "0 9 * * 1-5 write my standup",
    "write my standup `0 9 * * 1-5`",
  ]
  expect(sentences.filter((text) => !asksForAutomation(text))).toEqual([])
})
