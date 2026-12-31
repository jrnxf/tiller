// The question card of a thread (thread screens spec 5.4, issue 11): the
// agent asks one to four questions, and the card takes the place of the
// composer until the owner answers or skips. Its answered form stays in the
// turn. The view model (`chat/client/question-card.ts`) builds the answer
// and the lines. This file draws them and reads the keys.
import {
  answerFieldNumber,
  answerOf,
  draftText,
  EMPTY_DRAFT,
  pickOption,
  typeAnswer,
  type AnsweredQuestion,
  type OpenQuestionCard,
  type QuestionDraft,
} from "@jrnxf/tiller/chat/client"
import { plainTitle } from "@jrnxf/tiller/chat/protocol"
import {
  CheckIcon,
  CircleHelpIcon,
  CornerDownRightIcon,
  MinusIcon,
} from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Spinner } from "@/components/ui/spinner"
import { keysGoTo } from "@/lib/review-drawer"
import { isTextTarget, openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

import type { QuestionItem, QuestionReply } from "@jrnxf/tiller/chat/protocol"

/** The answer of `question.answer`. */
export type QuestionAnswer = "skip" | { answers: QuestionReply[] }

/** A header of the agent is 12 characters or fewer, but no one checks it. */
function tabLabel(header: string, index: number): string {
  const text = plainTitle(header)
  if (text === null) return `Question ${index + 1}`
  return text.length > 14 ? `${text.slice(0, 13)}…` : text
}

/**
 * The place of a tab that takes focus when the owner's control leaves with
 * the old tab. One Enter or Space there must not answer a question or
 * replace an answer. On a question, the picked option of a single choice
 * (Enter picks it again), or else the field when it holds the owner's own
 * words, or else the card, where Enter goes to the next tab (spec 5.4). A
 * checkbox is never the target: Space would clear it. On the review, Send,
 * or the first question with no answer while Send is off. A control that is
 * off while an answer is on its way cannot take focus, so the card does.
 */
function tabTarget(card: HTMLElement): HTMLElement {
  const find = (selector: string) => card.querySelector<HTMLElement>(selector)
  const own = find("[data-slot=question-own] input:enabled")
  const typed =
    own instanceof HTMLInputElement && own.value.trim() !== "" ? own : null
  return (
    find("[data-slot=question-option][data-on]:not([role=checkbox]):enabled") ??
    typed ??
    find("[data-question-send]:enabled") ??
    find("[data-question-review]:not([data-done]):enabled") ??
    card
  )
}

/**
 * Bring a focused control of the card into the card's own scroll when it
 * sits under the buttons or above the top. A control taller than the room
 * shows its top. A control in view leaves the scroll as it is, so the card
 * stays at its top. The buttons row is sticky and always in view: a scroll
 * cannot move it, so a control there never scrolls the card.
 */
function revealInCard(target: HTMLElement, card: HTMLElement) {
  const viewport = card.querySelector<HTMLElement>(
    "[data-slot=scroll-area-viewport]",
  )
  if (
    viewport === null ||
    target === card ||
    target.closest("[data-slot=question-actions]") !== null
  )
    return
  const room = viewport.getBoundingClientRect()
  const box = target.getBoundingClientRect()
  const style = getComputedStyle(viewport)
  const top = room.top + (Number.parseFloat(style.scrollPaddingTop) || 0)
  const bottom =
    room.bottom - (Number.parseFloat(style.scrollPaddingBottom) || 0)
  if (box.top < top) viewport.scrollTop -= top - box.top
  else if (box.bottom > bottom)
    viewport.scrollTop += Math.min(box.bottom - bottom, box.top - top)
}

/** A key of the card, as round 12 draws one: a raised hairline cap. */
function Key({ children }: { children: React.ReactNode }) {
  return (
    <kbd
      // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the question card sets this size, between two steps of the scale
      className="inline-grid h-5 min-w-5 place-items-center rounded-[5px] border border-b-2 bg-background px-[5px] font-sans text-[11px] font-medium text-soft-foreground"
    >
      {children}
    </kbd>
  )
}

/** One option: its number or its box, its label and its description. */
function OptionRow({
  item,
  index,
  label,
  description,
  on,
  pending,
  disabled,
  onPick,
}: {
  item: QuestionItem
  index: number
  label: string
  description: string
  on: boolean
  pending: boolean
  disabled: boolean
  onPick: () => void
}) {
  return (
    <button
      type="button"
      data-slot="question-option"
      data-on={on || undefined}
      {...(item.multiSelect
        ? { role: "checkbox", "aria-checked": on }
        : { "aria-pressed": on })}
      disabled={disabled}
      onClick={onPick}
      className={cn(
        "group/option flex w-full items-start gap-3 rounded-lg border px-3 py-2.25 text-left transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:bg-transparent",
        on && "border-foreground bg-muted disabled:hover:bg-muted",
      )}
    >
      {item.multiSelect ? (
        <span
          aria-hidden
          className={cn(
            // oxlint-disable-next-line shadcn/no-arbitrary-values -- the checkbox of the mock: a 4px corner and a 1.5px edge, as the Checkbox part draws it
            "mt-0.5 grid size-4 shrink-0 place-items-center rounded-[4px] border-[1.5px] border-ring text-primary-foreground",
            on && "border-primary bg-primary",
          )}
        >
          {on && <CheckIcon className="size-3" strokeWidth={3} />}
        </span>
      ) : (
        <span
          aria-hidden
          className={cn(
            "w-3 shrink-0 pt-px text-center text-ui font-medium text-muted-foreground",
            on && "text-foreground",
          )}
        >
          {pending ? <Spinner className="size-3" /> : index + 1}
        </span>
      )}
      <span className="flex min-w-0 flex-col">
        <span className="text-sm leading-normal font-medium wrap-break-word text-foreground">
          {plainTitle(label)}
        </span>
        {description.trim() !== "" && (
          <span className="text-ui leading-normal wrap-break-word text-muted-foreground">
            {plainTitle(description)}
          </span>
        )}
      </span>
    </button>
  )
}

/** A text answer, numbered only when it follows a list of options. */
function AnswerField({
  number,
  value,
  disabled,
  inputRef,
  onChange,
  onEnter,
}: {
  number: number | null
  value: string
  disabled: boolean
  inputRef: React.Ref<HTMLInputElement>
  onChange: (value: string) => void
  onEnter: () => void
}) {
  const id = React.useId()
  return (
    <label
      htmlFor={id}
      data-slot="question-own"
      className="flex cursor-text items-center gap-3 rounded-lg border px-3 py-1.75 transition-colors focus-within:border-foreground hover:bg-muted has-disabled:cursor-default has-disabled:hover:bg-transparent"
    >
      {number !== null && (
        <span
          aria-hidden
          className="w-3 shrink-0 text-center text-ui font-medium text-muted-foreground"
        >
          {number}
        </span>
      )}
      <span className="sr-only">Your own answer</span>
      <input
        id={id}
        ref={inputRef}
        value={value}
        disabled={disabled}
        autoComplete="off"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            onEnter()
          }
        }}
        placeholder={number === null ? "Your answer…" : "Something else…"}
        className="min-w-0 flex-1 bg-transparent py-0.5 text-sm font-medium text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground"
      />
    </label>
  )
}

/** The options of one question and the field of the owner's own answer. */
function QuestionBody({
  item,
  draft,
  busy,
  pendingLabel,
  inputRef,
  onPick,
  onType,
  onEnter,
}: {
  item: QuestionItem
  draft: QuestionDraft
  busy: boolean
  /** The option on its way, for a pick that sends at once. */
  pendingLabel: string | null
  inputRef: React.Ref<HTMLInputElement>
  onPick: (label: string) => void
  onType: (text: string) => void
  onEnter: () => void
}) {
  return (
    <div
      role="group"
      aria-label={plainTitle(item.question) ?? undefined}
      className="contents"
    >
      {item.options.map((option, index) => (
        <OptionRow
          key={option.label}
          item={item}
          index={index}
          label={option.label}
          description={option.description}
          on={draft.labels.includes(option.label)}
          pending={pendingLabel === option.label}
          disabled={busy}
          onPick={() => onPick(option.label)}
        />
      ))}
      <AnswerField
        number={answerFieldNumber(item)}
        value={draft.text}
        disabled={busy}
        inputRef={inputRef}
        onChange={onType}
        onEnter={onEnter}
      />
    </div>
  )
}

/**
 * The open question card, in place of the composer. It takes its data as
 * props: `ThreadCards` feeds it from the stream and sends its answer.
 */
export function QuestionCardView({
  card,
  onAnswer,
  pending,
  error,
}: {
  card: OpenQuestionCard
  onAnswer: (answer: QuestionAnswer) => void
  /** The answer on its way, or null. */
  pending: "answer" | "skip" | null
  /** Why the last answer did not count. */
  error: string | null
}) {
  const { questions } = card
  const many = questions.length > 1
  const [drafts, setDrafts] = React.useState<QuestionDraft[]>(() =>
    questions.map(() => EMPTY_DRAFT),
  )
  // The tab: a question, or `questions.length` for the review.
  const [tab, setTab] = React.useState(0)
  const titleId = React.useId()
  const busy = pending !== null
  const inputRef = React.useRef<HTMLInputElement>(null)
  const cardRef = React.useRef<HTMLElement>(null)
  const scrollRef = React.useRef<HTMLDivElement>(null)
  const review = many && tab === questions.length
  const item = review ? undefined : questions[tab]
  const draft = drafts[tab] ?? EMPTY_DRAFT
  const answer = answerOf(drafts)

  const textOnly = item?.options.length === 0
  // The row of Back, Next and Send.
  const actions = many || item?.multiSelect === true || textOnly
  const textTab = textOnly ? tab : null

  // Keep focus outside the card if the owner is using another control.
  // A text-only tab takes typing immediately, including after a tab change.
  React.useEffect(() => {
    const active = document.activeElement
    if (
      active === null ||
      active === document.body ||
      (textTab !== null && cardRef.current?.contains(active)) ||
      (active instanceof HTMLElement && !active.checkVisibility())
    ) {
      const target = textTab === null ? cardRef.current : inputRef.current
      target?.focus({ preventScroll: true })
    }
  }, [textTab])

  // Back on the second tab, a picked option and an arrow key from an
  // option each take the focused control away with the old tab, and Next
  // on the last question turns into a Send that may be off. Focus would
  // then fall to the page, and Enter would do nothing. So the target of
  // the new tab takes it (`tabTarget`). A control that stays (Next, Back
  // past the second tab, a tab) keeps focus, and focus outside the card
  // stays.
  const shownTab = React.useRef(tab)
  React.useEffect(() => {
    if (shownTab.current === tab) return
    shownTab.current = tab
    const card = cardRef.current
    const active = document.activeElement
    if (card === null) return
    const lost =
      active === null ||
      active === document.body ||
      (card.contains(active) &&
        (active.matches(":disabled") ||
          (active instanceof HTMLElement && !active.checkVisibility())))
    if (!lost) return
    // The browser scroll could move the whole page, so the card scrolls by
    // itself. The scroll gutter comes some frames after a tab that
    // overflows, and the text wraps again, so the card looks again each
    // time the target changes size while it keeps focus.
    const target = tabTarget(card)
    target.focus({ preventScroll: true })
    revealInCard(target, card)
    if (target === card) return
    const observer = new ResizeObserver(() => {
      if (document.activeElement === target) revealInCard(target, card)
      else observer.disconnect()
    })
    observer.observe(target)
    return () => observer.disconnect()
  }, [tab])

  // The buttons cover the end of the scroll, so a focused option stops
  // above them and their 1rem fade: the scroll padding takes their height,
  // which grows when the row wraps.
  const observeActions = React.useCallback((row: HTMLDivElement | null) => {
    const viewport = row?.closest<HTMLElement>(
      "[data-slot=scroll-area-viewport]",
    )
    if (row === null || viewport === null || viewport === undefined) return
    const observer = new ResizeObserver(() => {
      viewport.style.setProperty("--actions-height", `${row.offsetHeight}px`)
    })
    observer.observe(row)
    return () => {
      observer.disconnect()
      viewport.style.removeProperty("--actions-height")
    }
  }, [])

  const setDraft = (index: number, next: QuestionDraft) =>
    setDrafts((all) => all.map((d, i) => (i === index ? next : d)))

  const send = (all: readonly QuestionDraft[]) => {
    const value = answerOf(all)
    if (value !== null && !busy) onAnswer(value)
  }

  const go = (next: number) => {
    const last = many ? questions.length : 0
    const to = Math.max(0, Math.min(last, next))
    if (to === tab) return
    // A new tab starts at its top, so its title and the tabs show: the old
    // tab's scroll would hold them above the card.
    const viewport = scrollRef.current?.querySelector<HTMLElement>(
      "[data-slot=scroll-area-viewport]",
    )
    if (viewport) viewport.scrollTop = 0
    setTab(to)
  }

  const pick = (label: string) => {
    if (item === undefined || busy) return
    const next = pickOption(item, draft, label)
    const all = drafts.map((d, i) => (i === tab ? next : d))
    setDrafts(all)
    if (item.multiSelect) return
    // A single choice answers its question: one question sends, and a tab
    // moves to the next one.
    if (!many) send(all)
    else go(tab + 1)
  }

  const enter = () => {
    if (busy) return
    if (review) send(drafts)
    else if (!many) send(drafts)
    // Enter goes to the next tab, answered or not (spec 5.4).
    else go(tab + 1)
  }

  const skip = () => {
    if (!busy) onAnswer("skip")
  }

  // The keys of the card: numbers pick, Esc skips, the arrows move between
  // tabs, Enter goes on. A key with a modifier, a key of another text field
  // and a key while a dialog or a menu is open are not for the card. The
  // card's own field keeps its keys, but Esc skips from it too.
  const keys = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    // The review covers the thread: the card is out of sight, and a key of
    // the review must not answer or skip the question.
    if (cardRef.current?.closest("[inert]")) return
    if (keysGoTo() === "review") return
    const target = event.target
    const own = target === inputRef.current
    if (!own && isTextTarget(target)) return
    if (document.querySelector(openLayer) !== null) return
    if (event.key === "Escape") {
      event.preventDefault()
      skip()
      return
    }
    if (own) return
    if (many && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault()
      go(tab + (event.key === "ArrowLeft" ? -1 : 1))
      return
    }
    if (event.key === "Enter") {
      // Only a press on the card: a link, a summary or another control of
      // the page keeps its own Enter, and a button of the card answers
      // Enter itself.
      const card = cardRef.current
      if (!(target instanceof Node) || card === null) return
      if (!card.contains(target) || target instanceof HTMLButtonElement) return
      event.preventDefault()
      enter()
      return
    }
    // A held number key picks once, not on each repeat.
    if (event.repeat || item === undefined) return
    if (!/^[1-9]$/.test(event.key)) return
    const number = Number(event.key)
    const option = item.options[number - 1]
    if (option !== undefined) {
      event.preventDefault()
      pick(option.label)
    } else if (number === answerFieldNumber(item)) {
      event.preventDefault()
      inputRef.current?.focus()
    }
  })
  React.useEffect(() => {
    // The card is nearer than the shell, so its Esc runs first, in the
    // capture phase, and the Esc of the shell sees it taken. The other keys
    // wait for the bubble phase, so a control of the page keeps its own.
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") keys(event)
    }
    const others = (event: KeyboardEvent) => {
      if (event.key !== "Escape") keys(event)
    }
    window.addEventListener("keydown", escape, { capture: true })
    window.addEventListener("keydown", others)
    return () => {
      window.removeEventListener("keydown", escape, { capture: true })
      window.removeEventListener("keydown", others)
    }
  }, [])

  const title = review
    ? "Review your answers"
    : (item?.question ?? card.question)
  const pendingLabel =
    pending === "answer" && !many && item !== undefined && !item.multiSelect
      ? (draft.labels[0] ?? null)
      : null

  return (
    // It shrinks to the room above the plan line, as the approval card does:
    // the card text scrolls, and the skip row stays under it.
    <div data-slot="question" className="flex min-h-0 flex-col">
      <section
        ref={cardRef}
        tabIndex={-1}
        data-slot="question-card"
        data-question-id={card.id}
        aria-busy={busy}
        // A screen reader reads the place and the question when the card
        // takes focus after a tab change.
        aria-label={
          !many
            ? "Question"
            : review
              ? "Review your answers"
              : `Question ${tab + 1} of ${questions.length}`
        }
        aria-describedby={review ? undefined : titleId}
        // The card takes at most half of a tall window, and not less than
        // 29rem. The clip holds the scroll thumb, which is a frame late to
        // size when the text starts to overflow. The clip also hides the
        // ring of the scroller, a Tab stop when the text overflows, so the
        // card draws that ring.
        className="flex max-h-[max(50dvh,29rem)] min-h-0 flex-col overflow-hidden rounded-xl border bg-card shadow-xs outline-none focus-visible:ring-3 focus-visible:ring-ring/50 has-[[data-slot=scroll-area-viewport]:focus-visible]:ring-3 has-[[data-slot=scroll-area-viewport]:focus-visible]:ring-ring/50"
      >
        {/* One scroller for the head, the tabs and the body. The gutter
            keeps the bar off the buttons. */}
        <ScrollArea
          ref={scrollRef}
          className="group/question h-auto [&>[data-slot=scroll-area-viewport]]:scroll-pb-[calc(var(--actions-height)+1rem)]"
          data-slot="question-scroll"
          scrollbarGutter
        >
          {/* On a narrow card the keys go under the title, so the title
              keeps room for its words. */}
          <header className="flex flex-wrap items-center gap-x-2.5 gap-y-1 px-3.5 pt-3 pb-1">
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-lg bg-attn-soft text-attn"
            >
              <CircleHelpIcon className="size-4" />
            </span>
            <span
              // The keys wrap under the title before the title drops below
              // 10rem, but on a card narrower than that the title stays
              // beside the icon (1.75rem and the 0.625rem gap).
              className="min-w-0 flex-1 basis-[min(10rem,calc(100%-2.375rem))]"
            >
              <span className="block text-xs text-muted-foreground">
                {many ? `${questions.length} questions` : "Question"}
              </span>
              <h2
                id={titleId}
                className="text-sm font-semibold wrap-break-word text-foreground"
              >
                {plainTitle(title)}
                {item?.multiSelect === true && (
                  <span className="font-normal text-muted-foreground">
                    {" "}
                    Pick any.
                  </span>
                )}
              </h2>
            </span>
            <span
              // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the question card sets this size, between two steps of the scale
              className="flex max-w-full min-w-0 flex-wrap items-center gap-1 self-start pt-1 text-[11.5px] text-muted-foreground max-md:hidden pointer-coarse:hidden"
            >
              {many && (
                <>
                  <Key>←</Key>
                  <Key>→</Key>
                  <span className="mr-1.5">tabs</span>
                </>
              )}
              <Key>Esc</Key> to skip
            </span>
          </header>
          {many && (
            <div
              role="tablist"
              aria-label="Questions"
              className="flex flex-wrap gap-1 px-3.5 pt-2"
            >
              {[...questions, null].map((q, index) => {
                const done =
                  q !== null && draftText(drafts[index] ?? EMPTY_DRAFT) !== null
                return (
                  <button
                    key={q?.question ?? "review"}
                    type="button"
                    role="tab"
                    aria-selected={tab === index}
                    disabled={busy}
                    onClick={() => go(index)}
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-ui text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
                      tab === index && "bg-fg7 font-medium text-foreground",
                    )}
                  >
                    {done && tab !== index && (
                      <CheckIcon aria-hidden className="size-3.5 text-pass" />
                    )}
                    {q === null ? "Review" : tabLabel(q.header, index)}
                  </button>
                )
              })}
            </div>
          )}
          <div
            className={cn(
              "flex flex-col gap-1.5 px-3.5 pt-2",
              !actions && "pb-3.5",
            )}
          >
            {item !== undefined && (
              <QuestionBody
                key={tab}
                item={item}
                draft={draft}
                busy={busy}
                pendingLabel={pendingLabel}
                inputRef={inputRef}
                onPick={pick}
                onType={(text) => setDraft(tab, typeAnswer(draft, text))}
                onEnter={enter}
              />
            )}
            {review && (
              <ul className="flex flex-col gap-1.5">
                {questions.map((q, index) => (
                  <li key={q.question}>
                    <button
                      type="button"
                      data-question-review
                      data-done={
                        draftText(drafts[index] ?? EMPTY_DRAFT) !== null ||
                        undefined
                      }
                      onClick={() => go(index)}
                      disabled={busy}
                      className="flex w-full flex-col rounded-lg border px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                    >
                      <span className="text-xs text-muted-foreground">
                        {plainTitle(q.question)}
                      </span>
                      <span
                        className={cn(
                          "text-sm",
                          draftText(drafts[index] ?? EMPTY_DRAFT) === null
                            ? "text-muted-foreground"
                            : "font-medium text-foreground",
                        )}
                      >
                        {plainTitle(draftText(drafts[index] ?? EMPTY_DRAFT)) ??
                          "No answer yet"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {actions && (
            <div
              ref={observeActions}
              data-slot="question-actions"
              // The buttons stay at the end of the card while its text
              // scrolls, with the card padding under them for their ring. A
              // fade above them shows that more text is under them. On a
              // narrow card Send goes under Back.
              className="sticky bottom-0 flex flex-wrap items-center justify-end gap-2 bg-card px-3.5 pt-3 pb-3.5 before:pointer-events-none before:absolute before:inset-x-0 before:bottom-full before:h-4 before:bg-linear-to-t before:from-card before:opacity-0 group-data-overflow-y-end/question:before:opacity-100"
            >
              {many && !review && (
                // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the question card sets this size, between two steps of the scale
                <span className="mr-auto text-[12.5px] text-muted-foreground num">
                  {`${tab + 1} of ${questions.length}`}
                </span>
              )}
              {many && tab > 0 && (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => go(tab - 1)}
                >
                  Back
                </Button>
              )}
              {many && !review ? (
                <Button disabled={busy} onClick={() => go(tab + 1)}>
                  Next
                </Button>
              ) : (
                <Button
                  data-question-send
                  disabled={busy || answer === null}
                  onClick={() => send(drafts)}
                >
                  {pending === "answer" && (
                    <Spinner aria-label="Sending" className="size-3.5" />
                  )}
                  {many ? "Send answers" : "Send answer"}
                </Button>
              )}
            </div>
          )}
        </ScrollArea>
      </section>
      {/* On a narrow column the skip button goes under the hint. */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 px-1 pt-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 basis-40">
          {many
            ? "Answer each question, or type your own answer."
            : textOnly
              ? "Press Enter to send your answer."
              : "Pick an option, or type your own answer."}
        </span>
        <button
          type="button"
          data-slot="question-skip"
          disabled={busy}
          onClick={skip}
          className="relative ml-auto inline-flex shrink-0 items-center gap-1 rounded-md border px-2 py-0.5 text-xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:opacity-50 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-3"
        >
          {pending === "skip" && (
            <Spinner aria-label="Sending" className="size-3" />
          )}
          Skip and write a message
        </button>
      </div>
      {error !== null && (
        <p
          role="alert"
          className="shrink-0 px-1 pt-1 text-xs leading-5 text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  )
}

/** The card that an answered question leaves in its turn. */
export function AnsweredQuestionCard({ card }: { card: AnsweredQuestion }) {
  return (
    <section
      data-slot="question-answered"
      data-question-id={card.id}
      aria-label={plainTitle(card.title) ?? undefined}
      className="overflow-hidden rounded-xl border bg-card"
    >
      <header className="flex items-center gap-2.5 px-3.5 pt-3 pb-0.5 text-ui font-medium text-soft-foreground">
        <span
          aria-hidden
          // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the question card sets this radius
          className="grid size-6 shrink-0 place-items-center rounded-[7px] bg-pass/14 text-pass"
        >
          <CheckIcon className="size-3.5" />
        </span>
        {plainTitle(card.title)}
      </header>
      <div className="flex flex-col gap-2.5 px-3.5 pt-2.5 pb-3">
        {card.rows.map((row, index) => (
          <div key={index} className="flex flex-col gap-0.5">
            <p className="mb-0.5 text-ui wrap-break-word text-soft-foreground">
              {plainTitle(row.question)}
            </p>
            {row.skipped ? (
              // A reply that skips this one question: no tick, in the muted
              // color, so it does not read as an answer.
              <p className="flex items-center gap-2 text-sm wrap-break-word text-muted-foreground">
                <MinusIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="min-w-0">{plainTitle(row.answer)}</span>
              </p>
            ) : (
              <p className="flex items-center gap-2 text-sm font-medium wrap-break-word text-foreground">
                <CheckIcon
                  aria-hidden
                  className="size-3.5 shrink-0 text-pass"
                />
                <span className="min-w-0">{plainTitle(row.answer)}</span>
              </p>
            )}
            {row.detail !== null && (
              <p
                // oxlint-disable-next-line shadcn/no-arbitrary-values -- the mock of the question card sets this size, between two steps of the scale
                className="mt-px flex items-center gap-1.5 pl-[22px] text-[12.5px] text-muted-foreground/85"
              >
                <CornerDownRightIcon
                  aria-hidden
                  className="size-[13px] shrink-0"
                />
                <span className="min-w-0">{plainTitle(row.detail)}</span>
              </p>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
