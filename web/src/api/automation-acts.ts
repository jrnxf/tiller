// What the owner does to an automation (automations spec 5.14), for each
// screen that shows one: the write, the answer in each read that the page
// holds, and the words for the owner when it did not work.
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import {
  actOnAutomation,
  actProblem,
  changeAutomation,
  createAutomation,
  putAutomation,
  type AutomationAct,
} from "./automations"
import { ApiRequestError } from "./client"
import { keys } from "./keys"
import { refresh } from "./refresh"

import type {
  Automation,
  AutomationCreate,
  AutomationPatch,
} from "@jrnxf/tiller/chat/protocol"

export type AutomationActs = {
  /** Makes one, and gives it. It rejects with the words for the owner. */
  create: (body: AutomationCreate) => Promise<Automation>
  /** Does an act. It rejects with the words for the owner. */
  act: (id: string, act: AutomationAct) => Promise<void>
  change: (id: string, patch: AutomationPatch) => Promise<void>
}

export function useAutomationActs(): AutomationActs {
  const client = useQueryClient()
  return React.useMemo(() => {
    const write = async (
      call: () => Promise<Automation>,
      wordsOf: (error: unknown) => string = actProblem,
    ) => {
      try {
        const automation = await call()
        putAutomation(client, automation)
        return automation
      } catch (error) {
        throw new Error(wordsOf(error), { cause: error })
      } finally {
        // The shell gets no frame of the change. A refusal can mean that
        // another device changed it first.
        void refresh(client, keys.automations)
      }
    }
    return {
      create: (body) => write(() => createAutomation(body)),
      act: async (id, act) => {
        await write(
          () => actOnAutomation(id, act),
          act === "restore" ? restoreProblem : actProblem,
        )
      },
      change: async (id, patch) => {
        await write(() => changeAutomation(id, patch))
      },
    }
  }, [client])
}

function restoreProblem(error: unknown): string {
  return error instanceof ApiRequestError && error.status === 404
    ? "It was deleted more than 30 days ago, so it cannot come back."
    : actProblem(error)
}
