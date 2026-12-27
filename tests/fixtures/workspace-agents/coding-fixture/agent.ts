import { defineAgent, manual } from "@/platform/define"
import { prOpen } from "@/platform/tools"

// A coding agent with a workspace, for the whole-run test
// (tests/coding-run.test.ts). It is one file in a folder of agents and
// changes nothing in platform/ or web/ (M4 criterion 47). It lives apart
// from tests/fixtures/agents, which the startup tests load whole: an agent
// with a workspace there turns on the Podman calls of the sweeper.

export default defineAgent({
  id: "coding-fixture",
  description: "Fixes a bug in a sandbox and opens a pull request",
  model: "claude-haiku-5-5",
  pool: "plan",
  triggers: [manual({ input: { label: "Task", required: true } })],
  workspace: {
    repository: "example/coding",
    egress: ["registry.npmjs.org"],
  },
  tools: [prOpen],
  budget: { usdPerWeek: 5, atBudget: "ask" },
  limits: { maxTurns: 20, maxMinutes: 10, maxUsd: 1 },
  title: ({ input }) =>
    task(input)
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? "Coding task",
  prompt: ({ input }) => task(input),
})

function task(input: unknown): string {
  return typeof input === "string" && input.trim() !== ""
    ? input
    : "Fix the failing test."
}
