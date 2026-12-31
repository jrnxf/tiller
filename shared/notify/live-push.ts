// The Live Activity of the phone app (phone app spec 5.6). Apple reads all of
// it, so it holds numbers, times and ids only: no title, no name of a machine
// and no text of a thread. The phone knows the name of the machine by its id.
//
// live-push.fixture.json holds one payload of each event: the phone app tests
// its own code with that file. Swift reads `attributes` and `content-state`
// with its default decoder, so each time is a number, in seconds since 1970.

import type { PhoneCounts } from "@jrnxf/tiller/chat/client/threads/phone-counts"
import type { RunnerCounts } from "@jrnxf/tiller/chat/protocol"

/** The name of the Swift type of the attributes. */
export const LIVE_ATTRIBUTES_TYPE = "MachineActivityAttributes"

/** Apple wants this after the bundle id in the topic. */
export const LIVE_TOPIC_SUFFIX = ".push-type.liveactivity"

/**
 * How long the counts of a push are true. After it, the phone shows them grey,
 * with the time of `at`. The runner sends them again before that.
 */
export const LIVE_STALE_MS = 15 * 60 * 1000

/** The content state. `GET /v1/counts` gives the widget the same form. */
export type LiveState = RunnerCounts

/** `at` is the time of the count, in seconds since 1970. */
export function liveStateOf(
  { needsYou, working }: PhoneCounts,
  at: number,
): LiveState {
  const [thread] = needsYou
  return {
    needsYou: needsYou.length,
    working,
    ...(thread === undefined ? {} : { thread }),
    at,
  }
}

export type LiveAttributes = {
  /** The id of the runner, as in the pairing. */
  runner: string
  /** The id of this activity. The app names it when it sends the token. */
  activity: string
}

type LiveEvent =
  | { event: "start"; attributes: LiveAttributes }
  | { event: "update" }
  | { event: "end" }

/** The JSON payload of one push of a Live Activity. */
export function buildLivePayload(what: LiveEvent, state: LiveState): string {
  return JSON.stringify({
    aps: {
      timestamp: state.at,
      event: what.event,
      "content-state": state,
      ...(what.event === "end"
        ? // A time that is over takes it off the Lock Screen at once.
          { "dismissal-date": state.at - 1 }
        : {
            "stale-date": state.at + LIVE_STALE_MS / 1000,
            // The machine that needs the owner gets the Dynamic Island.
            "relevance-score": state.needsYou > 0 ? 100 : 50,
          }),
      ...(what.event === "start"
        ? {
            "attributes-type": LIVE_ATTRIBUTES_TYPE,
            attributes: what.attributes,
            // iOS then gives the app the token of the activity.
            "input-push-token": 1,
            // Apple wants an alert at the start. It has no sound.
            alert: { title: "tiller", body: "A thread is working" },
          }
        : {}),
    },
  })
}
