// The alerts while the app runs: which one shows a banner, what a tap opens,
// and the state of an answer that goes out from an alert.
import {
  clearLastNotificationResponse,
  DEFAULT_ACTION_IDENTIFIER,
  dismissNotificationAsync,
  getPresentedNotificationsAsync,
  setNotificationHandler,
  useLastNotificationResponse,
} from "expo-notifications"
import { useRouter } from "expo-router"
import { useEffect } from "react"

import tillerAlerts from "../../modules/tiller-alerts"
import { answers } from "../home"
import { machines, threads } from "../machines"
import { machineKey } from "../machines/store"
import { closeSheet } from "../ui/sheet"
import { targetOf } from "./target"

type Front = { runner: string; thread: string }

/** The thread that the owner looks at. */
let front: Front | null = null

const isFront = (runner: string, thread: string | undefined) =>
  front?.runner === runner && front.thread === thread

/** For the screen of a thread: it is the one in front while `isShown`. */
export function useFrontThread(
  runner: string,
  thread: string,
  isShown: boolean,
) {
  useEffect(() => {
    if (!isShown) return
    const mine = { runner, thread }
    front = mine
    return () => {
      if (front === mine) front = null
    }
  }, [runner, thread, isShown])
}

// The open thread shows the same news itself. iOS asks only while the app is
// in front.
setNotificationHandler({
  handleNotification: (alert) => {
    const target = targetOf(alert)
    const isSeen =
      target !== null &&
      target.failed !== true &&
      isFront(target.runner, target.thread)
    return Promise.resolve({
      shouldShowBanner: !isSeen,
      shouldShowList: !isSeen,
      shouldPlaySound: !isSeen,
      shouldSetBadge: false,
    })
  },
})

/** Takes the alerts of machines that left out of Notification Center. */
async function dismiss(left: ReadonlySet<string>) {
  for (const alert of await getPresentedNotificationsAsync()) {
    if (left.has(targetOf(alert)?.runner ?? "")) {
      await dismissNotificationAsync(alert.request.identifier)
    }
  }
}

// An alert holds the title of a thread and a command. Remove clears the copy of
// a machine from this phone, and its alerts are a part of it.
const paired = () => new Set(machines.open().map(({ runner }) => runner))
let known = paired()
machines.subscribe(() => {
  const now = paired()
  const left = new Set([...known].filter((runner) => !now.has(runner)))
  known = now
  // iOS can refuse the list. The alerts then stay until the owner clears them.
  if (left.size > 0) dismiss(left).catch(() => undefined)
})

// The card of the app shows the answer of an alert too, so nobody answers
// twice. An approval that this phone does not show now has no card.
tillerAlerts.addListener("onAnswer", (given) => {
  const key = machineKey(given.runner)
  const card = threads
    .snapshot()
    .find((one) => one.key === key)
    ?.threads.openCards.get(given.thread)
  const machine = machines.all().find((one) => one.key === key)
  if (machine === undefined || card?.kind !== "approval") return
  if (card.id !== given.approval) return
  answers.heard(
    {
      machine,
      thread: given.thread,
      since: card.seq,
      command: {
        type: "approval.answer",
        approval: given.approval,
        answer: given.answer,
      },
    },
    given.state,
  )
})

/** A tap on an alert opens its thread, also when the tap starts the app. */
export function useAlertTap() {
  const router = useRouter()
  const response = useLastNotificationResponse()
  useEffect(() => {
    if (response == null) return
    // It stays the last one in the next start of the JavaScript too.
    clearLastNotificationResponse()
    // Swift sends the answer of a button (modules/tiller-alerts).
    if (response.actionIdentifier !== DEFAULT_ACTION_IDENTIFIER) return
    const target = targetOf(response.notification)
    machines.wake()
    const isKnown = machines.all().some((one) => one.runner === target?.runner)
    if (target?.thread !== undefined && isFront(target.runner, target.thread)) {
      return
    }
    closeSheet()
    if (target?.thread === undefined || !isKnown) router.dismissTo("/")
    else {
      router.navigate({
        pathname: "/thread/[machine]/[id]",
        params: { machine: target.runner, id: target.thread },
      })
    }
  }, [response, router])
}
