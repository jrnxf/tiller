import { type ApprovalEvent, holdsHidden } from "@jrnxf/tiller/chat/protocol"
// The alert of the phone app. Apple carries it, and Apple must not read it: the
// title, the text and the ids are in a box that only the phone opens. The part
// that Apple reads says "A thread needs you" and nothing more.
//
// The box is AES-256-GCM. Its bytes are the iv (12), the ciphertext and the tag
// (16), in base64url with no padding. The additional data is the `id` of the
// send, so a box works only in its own alert. apple-push.fixture.json holds one
// box with its key: the phone app tests its own code with that file.
import { createCipheriv, randomBytes } from "node:crypto"

import { cut, size } from "./bytes"
import { approvalText } from "./push-text"

/** Apple takes at most this many bytes for the whole payload. */
export const APPLE_PAYLOAD_BYTES = 4096

/** The most bytes of a title, so a long one leaves room for the command. */
const TITLE_BYTES = 256

const IV_BYTES = 12
const TAG_BYTES = 16

/** What an alert says before the box is made. */
export type AppleAlert = {
  title: string
  body: string
  /** The thread that a tap opens, or null. */
  thread: string | null
  /** The approval that the alert is about. */
  approval?: ApprovalEvent
  /** The provider of the thread. */
  provider?: string
}

/** The JSON in the box. */
export type AppleBox = {
  title: string
  body: string
  thread: string | null
  /** The id of an approval that waits. */
  approval?: string
  /**
   * The body shows the whole of what an approve allows, so the alert can have
   * an Approve button. With false it has only Open.
   */
  answerable: boolean
}

export const APPROVAL_NOTE = {
  /** The text does not fit in an alert. */
  long: "The command is too long to show here.",
  /** A part cannot show as it is, such as a hidden character or a diff. */
  partial: "Open it to see the whole request.",
} as const

// The cards of these two show each part of a call that matters. The card of
// another agent holds the words of that agent, and the call can differ.
const WHOLE_CARDS = new Set(["claude", "codex"])

// The card shows these switches with words of its own, or leaves them out
// because they change nothing about what the call can do (drivers/claude/asks).
const SILENT_KEYS = new Set([
  "dangerouslyDisableSandbox",
  "limit",
  "offset",
  "replace_all",
  "run_in_background",
  "timeout",
  "timeout_ms",
])

/** Each text, number and boolean of the input of a call, as text. */
function leavesOf(value: unknown, key = ""): string[] {
  if (typeof value === "string") return [value]
  if (value === null || typeof value !== "object") {
    return SILENT_KEYS.has(key) ? [] : [String(value)]
  }
  return Object.entries(value).flatMap(([name, one]) => leavesOf(one, name))
}

/**
 * The whole request as text, or null when a part of it cannot show as it is.
 * An approve from an alert allows what this text says, so a doubt gives null.
 */
function wholeRequest(
  approval: ApprovalEvent,
  provider: string | undefined,
): string | null {
  const { body, calls, effect, fields, input, options, toolName } = approval
  if (
    provider === undefined ||
    !WHOLE_CARDS.has(provider) ||
    // One answer for more than one call, or for a pull request.
    calls !== 1 ||
    (approval.pullRequest ?? null) !== null ||
    // The card holds a hidden character or a long run of nothing.
    approval.parts !== undefined ||
    "cut" in approval ||
    // A plan: an approve also picks the mode that builds it.
    options?.some((option) => option.mode !== undefined) === true ||
    fields.some(({ label }) => label === "Cut" || label === "Not shown")
  ) {
    return null
  }
  const rows = fields.flatMap(({ label, raw, value }) => {
    if (raw === true) return [`${label}: ${value}`]
    // A plain approve gives no grant for the session.
    if (label === "Session") return []
    return [label === "Command" ? value : `${label}: ${value}`]
  })
  const shown = [approvalText(toolName), effect, ...rows, body ?? ""].filter(
    (one) => one !== "",
  )
  const text = shown.join("\n")
  // A line break in a value could write a row of its own below it, so only the
  // end of the text can have one.
  const breaksOnlyLast = (one: string) =>
    !one.includes("\n") || text.endsWith(one)
  const leaves = leavesOf(input)
  return !holdsHidden(text) &&
    !text.includes(" (cut)") &&
    leaves.length > 0 &&
    leaves.every((one) => text.includes(one) && breaksOnlyLast(one)) &&
    rows.every(breaksOnlyLast)
    ? text
    : null
}

/** The base64url text of `bytes` bytes takes this many characters. */
const inBase64 = (bytes: number) => Math.ceil((bytes * 4) / 3)

/** Encrypts a text for the phone that made the key. */
export function sealBox(
  text: string,
  { key, id, iv }: { key: string; id: string; iv?: Uint8Array },
): string {
  const start = iv ?? randomBytes(IV_BYTES)
  const cipher = createCipheriv(
    "aes-256-gcm",
    Buffer.from(key, "base64url"),
    start,
  )
  cipher.setAAD(Buffer.from(id))
  const inside = [cipher.update(text, "utf8"), cipher.final()]
  return Buffer.concat([start, ...inside, cipher.getAuthTag()]).toString(
    "base64url",
  )
}

/** The JSON payload of an alert, at most `APPLE_PAYLOAD_BYTES` bytes. */
export function buildApplePayload(
  alert: AppleAlert,
  send: { id: string; runner: string; key: string; iv?: Uint8Array },
): string {
  const { id, iv, key, runner } = send
  const payload = (box: string) =>
    JSON.stringify({
      aps: {
        alert: { title: "tiller", body: "A thread needs you" },
        "mutable-content": 1,
        sound: "default",
      },
      runner,
      id,
      box,
    })
  const room = APPLE_PAYLOAD_BYTES - size(payload(""))
  const fits = (box: AppleBox) =>
    inBase64(IV_BYTES + size(JSON.stringify(box)) + TAG_BYTES) <= room
  const seal = (box: AppleBox) =>
    payload(sealBox(JSON.stringify(box), { key, id, iv }))

  const { approval, body, provider, thread } = alert
  const title = cut(alert.title, TITLE_BYTES)
  if (approval !== undefined) {
    const whole = wholeRequest(approval, provider)
    const ids = { title, thread, approval: approval.id }
    if (whole !== null) {
      const box = { ...ids, body: whole, answerable: true }
      if (fits(box)) return seal(box)
    }
    const note = whole === null ? APPROVAL_NOTE.partial : APPROVAL_NOTE.long
    const line = approvalText(approval.toolName)
    return seal({ ...ids, body: `${line}\n${note}`, answerable: false })
  }
  const box = { title, body, thread, answerable: false }
  if (fits(box)) return seal(box)
  const empty = size(JSON.stringify({ ...box, body: "" }))
  const limit = Math.floor((room * 3) / 4) - IV_BYTES - TAG_BYTES - empty
  return seal({ ...box, body: cut(body, limit) })
}
