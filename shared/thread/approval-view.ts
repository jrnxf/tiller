// What an approval card says and offers, for the web app and the phone app.
// The open card (`openCardOf` of `chat/client`) gives the data. No React.
import { partsAt, type OpenApprovalCard } from "@jrnxf/tiller/chat/client"

import type { TextPart } from "@jrnxf/tiller/chat/protocol"

/** The card and its content: an approval can come again with another command. */
export const markOf = (card: Pick<OpenApprovalCard, "id" | "seq">) =>
  `${card.id} ${card.seq}`

/** The answer of `approval.answer`: one of the two of today, or an option. */
export type ApprovalAnswer = "approve" | "deny" | { option: string }

/** "3 files · +120 −14". */
export function changesText(changes: {
  files: number
  added: number
  removed: number
}) {
  const files = changes.files === 1 ? "1 file" : `${changes.files} files`
  return `${files} · +${changes.added} −${changes.removed}`
}

/** One answer of a card: its key, its label, and if it leads. */
export type AnswerButton = {
  key: string
  label: string
  /** The label in pieces, with each hidden character apart. */
  labelParts?: readonly TextPart[]
  answer: ApprovalAnswer
  /** It lets the call run, so it takes no press right after the card changed. */
  allows: boolean
  primary: boolean
  /** The key that presses it. A lasting grant has none. */
  shortcut?: "approve" | "deny"
}

/**
 * The answers of an approval. With no `options`, Approve (primary) and
 * Deny. With `options`, one button for each, in the order of the list,
 * and the first `allow_once` one leads.
 */
export function approvalButtons(card: OpenApprovalCard): AnswerButton[] {
  if (card.options === undefined || card.options.length === 0) {
    return [
      {
        key: "approve",
        label: "Approve",
        answer: "approve",
        allows: true,
        primary: true,
        shortcut: "approve",
      },
      {
        key: "deny",
        label: "Deny",
        answer: "deny",
        allows: false,
        primary: false,
        shortcut: "deny",
      },
    ]
  }
  const { options } = card
  const lead = options.find((option) => option.kind === "allow_once")
  const no = options.find((option) => option.kind === "reject_once")
  return options.map((option, index) => {
    const labelParts = partsAt(card.parts?.options, index, options.length)
    return {
      key: `option:${option.id}`,
      label: option.label,
      ...(labelParts === undefined ? {} : { labelParts }),
      answer: { option: option.id },
      allows: option.kind !== "reject_once" && option.kind !== "reject_always",
      primary: option === lead,
      ...(option === lead ? { shortcut: "approve" as const } : {}),
      ...(option === no ? { shortcut: "deny" as const } : {}),
    }
  })
}
