// The clock of the hub, for an age that starts at a time of the hub: a browser
// with a wrong clock then shows the right age, as on the Machine screen. Each
// answer of the hub has its time in the `Date` header.

/** Less than this is the way of the answer, and not a wrong clock. */
const SLACK_MS = 5000

let aheadMs = 0

export function readHubClock({ headers }: Response): void {
  const at = Date.parse(headers.get("date") ?? "")
  if (Number.isNaN(at)) return
  const ahead = at - Date.now()
  aheadMs = Math.abs(ahead) < SLACK_MS ? 0 : ahead
}

/** The time of the hub at a time of this device, both in ms. */
export const hubTime = (now: number): number => now + aheadMs
