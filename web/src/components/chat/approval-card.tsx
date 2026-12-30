import { ShieldCheckIcon, ShieldQuestionIcon, ShieldXIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item"
import { cn } from "@/lib/utils"

import type { StepApproval, StreamStep } from "@jrnxf/tiller/chat/client"

import type { AnchorRef } from "./anchors"

export type ApprovalDecision = "approve" | "deny"

/**
 * The answers of the session. With no `answer`, or with `can` false, a card
 * shows its question with no buttons, and says where to answer.
 */
export type ApprovalControls = {
  /**
   * A given note replaces the note of the session, as a typed answer does.
   * Null sends no note. Either way the composer keeps its text.
   */
  answer?(
    approvalId: string,
    decision: ApprovalDecision,
    note?: string | null,
  ): void
  /** False while the session cannot take an answer now. */
  can?: boolean
  /** Where to answer when this page cannot. */
  elsewhere?: string
  /** The answer on its way. One answer goes at a time. */
  answering: { approvalId: string; decision: ApprovalDecision } | null
  /** Why the last answer did not count, for example an answer came first. */
  answerError: { approvalId: string; message: string } | null
  /** A card of the host for approvals of its own kind. */
  card?: HostApprovalCard
}

/**
 * A card of the host that replaces the default card for the approvals that
 * `shows` picks.
 */
export type HostApprovalCard = {
  shows(approval: StepApproval): boolean
  Card: React.ComponentType<{ approval: StepApproval; anchorRef?: AnchorRef }>
  /**
   * The words of a step row for an answered approval of this card, such as
   * "answered by you". Null keeps the words of the default card.
   */
  answeredLabel?(approval: StepApproval): string | null
}

/** The answers of the session for the cards below it. Unset: no buttons. */
export const ApprovalControlsContext = React.createContext<ApprovalControls>({
  answering: null,
  answerError: null,
})

// As many lines of the body as the card shows before "Show more".
const BODY_LINES = 2

/**
 * The start of the body of a call, with a control for the rest. The phone
 * approval screen shows it too, with a larger control.
 */
export function ApprovalBody({
  text,
  toggleClassName,
}: {
  text: string
  toggleClassName?: string
}) {
  const [open, setOpen] = React.useState(false)
  const lines = text.split("\n")
  const more = lines.length - BODY_LINES
  // One hidden line is not worth a control.
  const folds = more > 1
  return (
    <>
      <pre className="font-sans wrap-break-word whitespace-pre-wrap text-foreground">
        {(open || !folds ? lines : lines.slice(0, BODY_LINES)).join("\n")}
      </pre>
      {folds && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className={cn(
            "mt-1 rounded-sm text-xs text-muted-foreground underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
            toggleClassName,
          )}
        >
          {open ? "Show less" : `Show ${more} more lines`}
        </button>
      )}
    </>
  )
}

/**
 * AI Elements: Confirmation. An Item outside Trace. The card has the
 * buttons while its call waits, and then the answer of the owner until the
 * run goes on.
 */
export function ApprovalCard({
  step,
  anchorRef,
}: {
  step: StreamStep
  anchorRef?: AnchorRef
}) {
  const controls = React.use(ApprovalControlsContext)
  const answer = controls.can === false ? undefined : controls.answer
  const approval = step.approval
  // Only a stored approval opens a card (approvalCards).
  if (approval === null) return null
  const host = controls.card
  if (host?.shows(approval) === true) {
    return <host.Card approval={approval} anchorRef={anchorRef} />
  }
  const { id, state } = approval
  const denied = state === "denied"
  const fields = approval.fields.map((field) => ({
    key: field.label,
    ...field,
  }))
  const hasFacts =
    fields.length > 0 || Boolean(approval.body) || Boolean(approval.reason)
  // One answer is on its way at a time, so a second click cannot race it.
  const busy = controls.answering !== null
  return (
    <div
      data-slot="approval-card"
      data-approval-card
      data-approval-state={state}
      className="overflow-hidden rounded-xl border bg-card shadow-xs"
    >
      <Item size="sm" className="rounded-none border-0 px-3.5 pt-3 pb-2.5">
        <ItemMedia
          variant="icon"
          className={cn(
            "size-7 rounded-md",
            state === "pending"
              ? "bg-attn-soft text-attn"
              : "bg-muted text-muted-foreground",
          )}
        >
          {state === "pending" ? (
            <ShieldQuestionIcon />
          ) : denied ? (
            <ShieldXIcon />
          ) : (
            <ShieldCheckIcon />
          )}
        </ItemMedia>
        <ItemContent>
          <ItemTitle>{approval.question}</ItemTitle>
          <ItemDescription className="line-clamp-none">
            <span className="font-mono text-ui text-foreground">
              {approval.toolName}
            </span>{" "}
            · {approval.effect || "The agent asks before it runs this tool."}
          </ItemDescription>
        </ItemContent>
      </Item>
      {hasFacts && (
        <dl className="grid grid-cols-[minmax(3.5rem,max-content)_minmax(0,1fr)] gap-x-3 gap-y-2 border-t px-3.5 py-3 text-ui leading-5">
          {fields.map((field) => (
            <React.Fragment key={field.key}>
              <dt className="text-muted-foreground">{field.label}</dt>
              <dd className="min-w-0 wrap-break-word whitespace-pre-wrap text-foreground">
                {field.value}
              </dd>
            </React.Fragment>
          ))}
          {approval.body && (
            <>
              <dt className="text-muted-foreground">Body</dt>
              <dd className="min-w-0">
                <ApprovalBody text={approval.body} />
              </dd>
            </>
          )}
          {approval.reason && (
            <>
              <dt className="text-muted-foreground">Why</dt>
              <dd className="min-w-0 wrap-break-word text-muted-foreground">
                "{approval.reason}"
              </dd>
            </>
          )}
        </dl>
      )}
      {state === "pending" ? (
        <div className="border-t bg-subtle px-3.5 py-2.5">
          <div
            // The anchor is where the answer goes, so a card with no buttons
            // is none.
            ref={answer === undefined ? undefined : anchorRef}
            data-slot="approval-actions"
            className="flex flex-wrap items-center justify-end gap-2"
          >
            {answer === undefined ? (
              <span className="min-w-0 flex-1 basis-40 text-xs text-muted-foreground">
                The run waits for an answer.{" "}
                {controls.elsewhere ?? "Answer it where the session runs."}
              </span>
            ) : (
              <>
                <span className="min-w-0 flex-1 basis-40 text-xs text-muted-foreground">
                  The run waits until you answer.
                </span>
                {/* The buttons wrap as one, under the text, on a narrow card. */}
                <div className="flex shrink-0 gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => answer(id, "deny")}
                  >
                    Deny
                  </Button>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => answer(id, "approve")}
                  >
                    Approve
                  </Button>
                </div>
              </>
            )}
          </div>
        </div>
      ) : (
        <div
          data-slot="approval-answer"
          className="flex flex-col gap-0.5 border-t bg-subtle px-3.5 py-2.5 text-xs leading-5 text-muted-foreground"
        >
          <p>
            <span className="font-medium text-foreground">
              {denied ? "You denied this call." : "You approved this call."}
            </span>{" "}
            The run goes on after your last answer.
          </p>
          {approval.note && (
            <p className="wrap-break-word whitespace-pre-wrap">
              Your note: "{approval.note}"
            </p>
          )}
        </div>
      )}
    </div>
  )
}

/** Why the last answer of this approval did not count. It stays at the step. */
export function AnswerError({ approvalId }: { approvalId: string }) {
  const { answerError } = React.use(ApprovalControlsContext)
  if (answerError?.approvalId !== approvalId) return null
  return (
    <p role="alert" className="mt-2 text-xs leading-5 text-destructive">
      {answerError.message}
    </p>
  )
}
