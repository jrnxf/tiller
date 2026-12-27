import { askTools } from "../ask-agent/agent"
import { defineAgent, manual } from "@/platform/define"

// An agent whose budget asks before its call, for the guard of a budget
// approval (e2e/waiting-state.spec.ts). Its budget is below the cost of one
// model request. The live check counts that cost only after the call of the
// request, so the first run in a new service asks for the call, and each
// later run asks the budget. It plays defer-allow, so it has the tools of
// ask-agent.
export default defineAgent({
  id: "budget-agent",
  description:
    "An agent for the budget tests. Its budget asks before its call.",
  model: "claude-haiku-5-5",
  pool: "plan",
  budget: { usdPerWeek: 0.000001, atBudget: "ask" },
  triggers: [manual()],
  tools: askTools,
  limits: { maxTurns: 6 },
  title: () => "Budget agent",
  prompt: () => 'Save a note titled "trip" with the body "pack the tent".',
})
