// Three lines of the conversation (thread screens spec 5.8, 5.9 and 5.10,
// issue 07): the line of a turn that a restart of the runner cut, the line
// of a turn that failed, and the delivery line under a message that this
// device sent and that waits for its machine. The view models (`cutLineOf`
// and `failedLineOf` of `chat/client`) give the data. This file draws it
// and runs its actions.
import {
  shortAge,
  type CutLine,
  type Delivery,
  type FailedLine,
} from "@jrnxf/tiller/chat/client"
import {
  ClockIcon,
  RotateCwIcon,
  SendIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { useThreadActions } from "./thread-actions"
import { useConversationFollow } from "@/components/ai/conversation"
import {
  GitCommandApproval,
  useGitCommandReview,
} from "@/components/git-command-approval"
import { Button } from "@/components/ui/button"
import { useClockValue } from "@/lib/clock"
import { isTextTarget } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

type Retry = {
  /** The retry went, and no answer came yet. */
  retrying: boolean
  /** Why the runner refused it, or why it did not go. */
  error: string | null
  run: () => void
}

/**
 * "Retry" of the last turn: it sends `turn.retry`, which starts the last
 * message again. The cut line and the failed line share it.
 */
function useRetry(): Retry {
  const actions = useThreadActions()
  const [retrying, setRetrying] = React.useState(false)
  const [error, setError] = React.useState<string | null>(null)

  async function retry() {
    if (actions === null) return
    setRetrying(true)
    setError(null)
    try {
      const answer = await actions.client.command({
        type: "turn.retry",
        id: crypto.randomUUID(),
        thread: actions.threadId,
      })
      // An accepted retry starts a turn, and this line stops being the
      // last. Until then the button stays busy.
      if (answer.state === "refused") {
        setRetrying(false)
        setError(answer.reason.message)
      }
    } catch (failure) {
      setRetrying(false)
      setError(
        failure instanceof Error ? failure.message : "The retry did not go.",
      )
    }
  }

  return { retrying, error, run: () => void retry() }
}

function RetryButton({ retry }: { retry: Retry }) {
  return (
    <Button
      size="xs"
      variant="outline"
      // 1px into the gap above and below, so the line has the 22px of the
      // live row that it replaces. On a touch screen it takes taps in 44px:
      // up to the work line above, and the rest below.
      className="relative -my-px ml-1 shrink-0 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-top-1.5 pointer-coarse:after:-bottom-4"
      disabled={retry.retrying}
      onClick={retry.run}
    >
      Retry
    </Button>
  )
}

/** Why the runner refused the retry, under its line. */
function RetryNote({ retry }: { retry: Retry }) {
  if (retry.error === null) return null
  return (
    <p
      role="alert"
      className="mt-1 pl-5 text-xs wrap-anywhere text-destructive"
    >
      {retry.error}
    </p>
  )
}

/**
 * The line of a cut turn, in place of its answer. A turn that waits for the
 * owner gives the composer the focus once, when the line is the last part
 * of the conversation: not while the owner writes in another field, and not
 * when the owner scrolled up (spec 5.9). The owner types to continue, so
 * the line has no button. "Retry" sends `turn.retry`.
 */
export function CutTurnLine({ turn, line }: { turn: string; line: CutLine }) {
  const actions = useThreadActions()
  const follow = useConversationFollow()
  const retry = useRetry()

  React.useEffect(() => {
    if (line.action !== "focus" || actions === null) return
    if (actions.focused.has(turn)) return
    if (follow !== null && follow.current !== "end") return
    const field = actions.field.current
    if (field === null) return
    // The owner writes in another field.
    const active = document.activeElement
    if (active !== field && isTextTarget(active)) return
    actions.focused.add(turn)
    field.focus({ preventScroll: true })
  }, [actions, follow, line.action, turn])

  return (
    <div data-slot="thread-cut-line" data-subtype={line.subtype}>
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <RotateCwIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0">
          {line.text}
          {line.queue !== null && ` ${line.queue}`}
        </span>
        {line.action === "retry" && actions !== null && (
          <RetryButton retry={retry} />
        )}
      </p>
      <RetryNote retry={retry} />
    </div>
  )
}

/**
 * The line at the end of a turn that failed: what failed, in the words of
 * the runner (spec 5.8). The last turn of the thread has "Retry", as the
 * row of the thread list has.
 */
export function FailedTurnLine({ line }: { line: FailedLine }) {
  const actions = useThreadActions()
  const retry = useRetry()
  // A turn refused for a git shell setting with no approval: "Review" opens
  // the approval screen, and its "Approve" sends the retry. Only the socket
  // of the Mac answers the approvals, so the phone shows the text.
  const review = useGitCommandReview(
    actions?.client ?? null,
    actions?.folder,
    line.unapproved && line.retry,
  )
  const [reviewing, setReviewing] = React.useState(false)
  return (
    <div data-slot="thread-failed-line">
      <p role="status" className="flex items-center gap-1.5 text-xs">
        <XIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0 wrap-break-word text-destructive">
          {line.text}
        </span>
        {review && (
          <Button
            size="xs"
            variant="outline"
            data-slot="git-command-review"
            className="-my-px ml-1 shrink-0"
            onClick={() => setReviewing(true)}
          >
            Review
          </Button>
        )}
        {line.retry && actions !== null && <RetryButton retry={retry} />}
      </p>
      <RetryNote retry={retry} />
      {review && actions !== null && (
        <GitCommandApproval
          client={actions.client}
          folder={reviewing ? (actions.folder ?? null) : null}
          thread={actions.title ?? "This thread"}
          onApproved={() => {
            setReviewing(false)
            retry.run()
          }}
          onCancel={() => setReviewing(false)}
        />
      )}
    </div>
  )
}

const deliveryIcons: Record<Delivery["kind"], LucideIcon> = {
  waiting: ClockIcon,
  sent: SendIcon,
}

/** "· 3h": how long a message waits on this device. */
function WaitAge({ since }: { since: number }) {
  const age = useClockValue((now) => shortAge(now - since))
  return (
    <span data-slot="thread-delivery-age" className="num">
      · {age}
    </span>
  )
}

/** "Take back" of a message that waits. */
export type DeliveryAction = {
  label: string
  run: () => void
  pending: boolean
}

/**
 * The delivery line under a message that this device sent, as round 12
 * draws it: small, to the right, close under the message.
 */
export function DeliveryLine({
  delivery,
  action,
  className,
}: {
  delivery: Delivery
  action?: DeliveryAction | undefined
  className?: string
}) {
  const Icon = deliveryIcons[delivery.kind]
  return (
    <p
      data-slot="thread-delivery"
      data-kind={delivery.kind}
      className={cn(
        "flex items-center gap-1.25 self-end meta-size text-muted-foreground",
        className,
      )}
    >
      <Icon aria-hidden className="size-2.75 shrink-0" />
      <span className="min-w-0 wrap-anywhere">{delivery.text}</span>
      {delivery.kind === "waiting" && <WaitAge since={delivery.since} />}
      {action !== undefined && (
        // A text action at the size of the line, so the line ends flush
        // with the bubble, as round 12 draws the line.
        <button
          type="button"
          className="ml-1 rounded-sm font-medium text-foreground underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
          disabled={action.pending}
          onClick={action.run}
        >
          {action.label}
        </button>
      )}
    </p>
  )
}
