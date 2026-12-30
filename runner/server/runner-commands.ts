// `POST /v1/commands`: the commands of the runner itself (more drivers issue
// 11, spec 5.10). They name no thread: today `acp_agent.add` and
// `acp_agent.remove`. The answer is a receipt, as for a command of a thread.
// No answer and no error text holds the body: an add holds the environment
// of the agent.
import {
  refuseUnknownRunnerCommand,
  runnerCommandSchema,
} from "@jrnxf/tiller/chat/protocol"

import type { AcpAgents } from "../providers/acp"

function problem(status: number, code: string, message: string): Response {
  return Response.json({ code, message }, { status })
}

export async function runnerCommand(
  agents: AcpAgents,
  request: Request,
): Promise<Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return problem(400, "body_invalid", "The body is not JSON.")
  }
  const unknown = refuseUnknownRunnerCommand(body)
  if (unknown !== null) return Response.json(unknown)
  const parsed = runnerCommandSchema.safeParse(body)
  if (!parsed.success) {
    // The paths and the messages of the issues, never the values.
    const issue = parsed.error.issues[0]
    const where = issue?.path.join(".") ?? ""
    return problem(
      400,
      "command_invalid",
      `${where === "" ? "The command" : where}: ${issue?.message ?? "is not valid."}`,
    )
  }
  try {
    return Response.json(agents.command(parsed.data))
  } catch (error) {
    return problem(
      500,
      "runner_failed",
      error instanceof Error ? error.message : String(error),
    )
  }
}
