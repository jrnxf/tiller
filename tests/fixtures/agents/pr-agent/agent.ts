import { z } from "zod"

import { defineAgent, defineTool, manual } from "@/platform/define"

// An agent whose run opens a pull request, for the browser test of a message
// after the pull request. The fake service plays a recording that calls
// pr.open one time and ends with a text. The agent has no workspace, so the
// follow-up needs no sandbox, and the tool is a stand-in that returns an
// example URL. The chat view reads the pull request from that result.
const openPr = defineTool({
  name: "pr.open",
  description: "Opens a pull request.",
  effect: "read",
  input: z.object({ title: z.string() }),
  handler: async () => "Opened https://github.com/example/repo/pull/7",
})

export default defineAgent({
  id: "pr-agent",
  description: "An agent for the follow-up test. It opens one pull request.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual({ input: { label: "Task", required: false } })],
  tools: [openPr],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 4 },
  title: () => "PR agent",
  prompt: () => "Open a pull request.",
})
