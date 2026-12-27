// The suggestions of the Automations page (automations spec 5.16) against the
// tools that a thread has. The check of their shape is with the web app.
import { expect, test } from "bun:test"

import suggestions from "../../web/src/api/automation-suggestions.json"
import { threadTools } from "./index"

// The bug: the prompt tells the agent to call a tool that no thread serves,
// so the run does its work without the check that the tool was for.
test("a suggestion names a tool that a thread does not have", () => {
  const served = new Set([
    "shell",
    ...Object.entries(threadTools).flatMap(([server, tools]) =>
      tools.map(({ name }) => `${server}.${name}`),
    ),
  ])
  expect(
    suggestions.flatMap(({ id, tools }) =>
      tools.filter((tool) => !served.has(tool)).map((tool) => [id, tool]),
    ),
  ).toEqual([])
})
