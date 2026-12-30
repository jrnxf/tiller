// What the owner does to an automation (automations spec 5.14), for each
// screen that shows one: the write, the answer in each read that the page
// holds, and the words for the owner when it did not work.
import { useQueryClient } from "@tanstack/react-query"
import * as React from "react"

import {
  actOnAutomation,
  actProblem,
  changeAutomation,
  makeAutomation,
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

/** For a screen that shows no change that waits. */
export const WAITS =
  "The machine did not answer yet. The change waits on this device, and goes when it does."

export type AutomationActs = {
  /**
   * Makes one, and gives it. Null: it waits on this device for the machine.
   * It rejects with the words for the owner.
   * `runner` keeps a reminder whose body names no machine.
   */
  create: (
    body: AutomationCreate,
    runner: string | null,
  ) => Promise<Automation | null>
  /**
   * Does an act. False: it waits on this device for the machine. It rejects
   * with the words for the owner.
   */
  act: (id: string, act: AutomationAct) => Promise<boolean>
  /** Null: the change waits on this device for the machine. */
  change: (id: string, patch: AutomationPatch) => Promise<Automation | null>
}

export function useAutomationActs(): AutomationActs {
  const client = useQueryClient()
  return React.useMemo(() => {
    const write = async (
      call: () => Promise<Automation | null>,
      wordsOf: (error: unknown) => string = actProblem,
    ) => {
      try {
        const automation = await call()
        if (automation !== null) putAutomation(client, automation)
        return automation
      } catch (error) {
        throw new Error(wordsOf(error), { cause: error })
      } finally {
        // A refusal can mean that another device changed it first.
        void refresh(client, keys.automations)
      }
    }
    return {
      create: (body, runner) => write(() => makeAutomation(body, runner)),
      act: async (id, act) => {
        const automation = await write(
          () => actOnAutomation(id, act),
          act === "restore" ? restoreProblem : actProblem,
        )
        return automation !== null
      },
      change: (id, patch) => write(() => changeAutomation(id, patch)),
    }
  }, [client])
}

function restoreProblem(error: unknown): string {
  return error instanceof ApiRequestError && error.status === 404
    ? "It was deleted more than 30 days ago, so it cannot come back."
    : actProblem(error)
}
