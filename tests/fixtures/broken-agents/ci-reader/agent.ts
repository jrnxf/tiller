import { defineAgent, manual } from "@/platform/define"
import { cloudflare, github } from "@/platform/tools"

// Its tools are the shipped ones, so each one requires its env variables.
export default defineAgent({
  id: "ci-reader",
  description: "An agent for the credential tests.",
  model: "claude-haiku-5-5",
  pool: "api",
  triggers: [manual()],
  tools: [github.suite, cloudflare.buildLog],
  budget: { usdPerMonth: 5, atBudget: "queue" },
  limits: { maxTurns: 3 },
  title: () => "Failed check",
  prompt: () => "Read the failed check.",
})
