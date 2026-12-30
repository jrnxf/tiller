// The driver of a thread of an ACP agent that the owner added in Settings
// (more drivers spec, section 5.10, issue 11). The store of the runner
// keeps the agents, and `runner/providers/acp.ts` checks them.
import { homedir } from "node:os"

import { UnknownProvider } from "../../thread/host"
import { acpThreadOptions, isAcpData, makeAcpDriver } from "./driver"

import type { AcpAgents } from "../../providers/acp"
import type { Driver, ToolServerAccess } from "../../queue/types"
import type { MakeDriver } from "../../thread/host"
import type { AcpData } from "./driver"

// The id of an agent is the id of its add command, a UUID.
const agentId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The own folder that a thread with no folder runs in, or undefined for the
 * home folder. Such a thread runs in its own folder, not in the home folder
 * above the data folder (runner issue 24). What the agent can write still
 * rests on its own sandbox. A session that started in the home folder before
 * that resumes there: an agent keeps its sessions by folder.
 */
export function ownFolder<Home extends { path: string }>(
  folder: string | undefined,
  home: Home | undefined,
  saved: AcpData | undefined,
): Home | undefined {
  if (folder !== undefined || home === undefined) return undefined
  return saved === undefined || saved.cwd === home.path ? home : undefined
}

/** The driver of a thread of an ACP agent, or null for another provider. */
export function makeAcpAgentDriver(
  input: Parameters<MakeDriver>[0] & {
    records: string
    agents: AcpAgents
    /**
     * Gives a new token of the thread. It runs only for an ACP thread, so
     * the token of a thread of another provider stays.
     */
    threadTools?: () => ToolServerAccess
    /** The stdio bridge of the tools for threads. */
    bridge?: { command: string; args: readonly string[] }
    /**
     * The own folder of a thread with no folder, and the call that makes it
     * (`runner/drivers/claude/thread-home.ts`). Absent: the home folder.
     */
    home?: { path: string; make: () => void }
  },
): Driver | null {
  const { provider, agents } = input
  const agent = agents.agent(provider)
  if (agent === null) {
    if (!agentId.test(provider)) return null
    // Its threads keep their logs, and a new turn cannot start.
    throw new UnknownProvider(
      provider,
      "The agent of this thread was removed in Settings.",
    )
  }
  const { sink, place, data, settings, records, threadTools, bridge, home } =
    input
  const saved = data !== null && isAcpData(data) ? data : undefined
  const own = ownFolder(place.folder, home, saved)
  return makeAcpDriver({
    sink,
    agent,
    cwd: place.folder ?? own?.path ?? homedir(),
    ...(own === undefined ? {} : { beforeStart: own.make }),
    records,
    ...(threadTools === undefined ? {} : { threadTools: threadTools() }),
    ...(bridge === undefined ? {} : { bridge }),
    options: () => acpThreadOptions(settings()),
    onSession: (lists) => agents.saveLists(provider, lists),
    ...(saved === undefined ? {} : { data: saved }),
  })
}
