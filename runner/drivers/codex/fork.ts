// The copy of a Codex thread up to the point before one message, for a branch
// of a thread (edit and branch spec 5). `thread/fork` makes the copy with no
// model call and does not change the first thread.
import { checkCodex } from "../../providers/codex"
import { type ForkPoint, ForkRefused } from "../../queue/types"
import { CodexFailed, startCodex } from "./rpc"
import { threadOpened, turnPage } from "./schema"

import type { z } from "zod"

type Options = {
  path: string
  env: NodeJS.ProcessEnv
  timeoutMs: number
  log: (line: string) => void
}

/** The answer of Codex when it has no file of the thread. */
const GONE = /not found|not loaded|no rollout/i

/**
 * Gives the id of the new Codex thread, or "" when no turn stands before the
 * message. The point of `thread/fork` is a turn, and it is inclusive.
 */
export async function forkBefore(
  { session, turn }: ForkPoint,
  options: Options & { title: string },
): Promise<string> {
  return await inProcess(options, async (rpc) => {
    try {
      let before: string | null = null
      let found = false
      let cursor: string | null = null
      do {
        const page: z.infer<typeof turnPage> = await rpc.read(
          "thread/turns/list",
          {
            threadId: session,
            sortDirection: "asc",
            itemsView: "full",
            ...(cursor === null ? {} : { cursor }),
          },
          turnPage,
        )
        for (const one of page.data) {
          found = one.items.some((item) => item.clientId === turn)
          if (found) break
          before = one.id
        }
        cursor = found ? null : (page.nextCursor ?? null)
      } while (cursor !== null)
      if (!found) {
        throw new ForkRefused(
          "Codex did not keep this message, so no thread can branch from it.",
        )
      }
      if (before === null) return ""
      // The next `thread/resume` of the new thread gives the folder and the
      // access. Until then no turn runs in it, so the copy gets the least.
      const { thread } = await rpc.read(
        "thread/fork",
        {
          threadId: session,
          lastTurnId: before,
          cwd: "/",
          sandbox: "read-only",
          approvalPolicy: "never",
          excludeTurns: true,
        },
        threadOpened,
      )
      // Only a name in the lists of Codex.
      await rpc
        .request("thread/name/set", {
          threadId: thread.id,
          name: options.title,
        })
        .catch(() => undefined)
      return thread.id
    } catch (error) {
      if (error instanceof CodexFailed && GONE.test(error.detail)) {
        throw new ForkRefused(
          "Codex no longer has the session of this message, so no thread can branch from it.",
        )
      }
      throw error
    }
  })
}

/** Removes a copy that no thread uses. */
export async function dropCopy(
  threadId: string,
  options: Options,
): Promise<void> {
  await inProcess(options, (rpc) => rpc.request("thread/delete", { threadId }))
}

/** Runs `work` with a Codex process of its own, which ends after it. */
async function inProcess<T>(
  { path, env, log, timeoutMs }: Options,
  work: (rpc: ReturnType<typeof startCodex>) => Promise<T>,
): Promise<T> {
  const rpc = startCodex(path, {
    cwd: "/",
    env,
    log,
    // False refuses a request of Codex.
    handle: ({ id }) => id === undefined,
  })
  if (rpc.pid === undefined) {
    await rpc.exited
    throw new Error("Codex CLI did not start. Run `codex` in a terminal.")
  }
  const limit = setTimeout(() => void rpc.close(), timeoutMs)
  try {
    const { refused } = await checkCodex(rpc, { experimentalApi: true })
    if (refused !== null) throw new Error(refused.reason)
    return await work(rpc)
  } finally {
    clearTimeout(limit)
    await rpc.close()
  }
}
