// The phone layout of the thread screens (thread screens spec 5.12, issue
// 10): the header with back, the title and the line under it, and the two
// sheets of the phone. The plus sheet holds the attachment, the mode and the
// model. The more sheet holds the thread panel. The parts inside are the
// same parts as on the desktop (rule 7).
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import {
  CheckIcon,
  ChevronLeftIcon,
  EllipsisIcon,
  PaperclipIcon,
} from "lucide-react"
import * as React from "react"

import { ChoiceText, choiceLabels, hasLines } from "./pick-choice"
import { useBack } from "@/components/page"
import { RepoMark } from "@/components/repo-mark"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerBody,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { cn } from "@/lib/utils"

import type { PickView } from "@jrnxf/tiller/chat/client"

/** Back: the screen before, or the home list of the phone (issue 09). */
function BackButton({ onBack }: { onBack?: () => void }) {
  const back = useBack()
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label="Back"
      data-slot="phone-back"
      className="-ml-2 size-11 justify-self-start [&_svg:not([class*='size-'])]:size-6"
      onClick={onBack ?? back}
    >
      <ChevronLeftIcon strokeWidth={2.25} />
    </Button>
  )
}

/**
 * The header of a phone screen, as round 12 draws it: 48px, back on the
 * left, the title and its line in the middle, and an action on the right.
 */
export function PhoneHeader({
  title,
  line,
  action,
  onBack,
}: {
  title: React.ReactNode
  /** The line under the title. */
  line?: React.ReactNode
  /** The button on the right, as the more menu. */
  action?: React.ReactNode
  /** Where back goes. With none, to the screen before. */
  onBack?: () => void
}) {
  return (
    <header
      data-slot="phone-header"
      className="grid h-12 shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center px-2"
    >
      <BackButton onBack={onBack} />
      <div className="@container/phone-title flex min-w-0 flex-col items-center text-center">
        {/* oxlint-disable-next-line shadcn/no-arbitrary-values -- 15px, the title of the round 12 phone header, between two steps of the scale */}
        <h1 className="w-full truncate text-[15px]/[19px] font-semibold">
          {title}
        </h1>
        {line !== undefined && (
          <p
            data-slot="phone-header-line"
            className="flex max-w-full min-w-0 items-center gap-1.25 text-xs/4 text-muted-foreground"
          >
            {line}
          </p>
        )}
      </div>
      <div className="justify-self-end">{action}</div>
    </header>
  )
}

/** The header while the screen loads, in the same shape. */
export function PhoneHeaderSkeleton({ line = true }: { line?: boolean }) {
  return (
    <header
      aria-hidden
      className="grid h-12 shrink-0 grid-cols-[44px_minmax(0,1fr)_44px] items-center px-2"
    >
      <span className="size-9" />
      <div className="flex flex-col items-center gap-1">
        <Skeleton className="h-3.5 w-44" />
        {line && <Skeleton className="h-2.5 w-28" />}
      </div>
    </header>
  )
}

/** The more button of the thread header. */
export function MoreButton({
  onClick,
  ref,
}: {
  onClick: () => void
  ref?: React.Ref<HTMLButtonElement>
}) {
  return (
    <Button
      ref={ref}
      variant="ghost"
      size="icon-lg"
      aria-label="Pull requests and details"
      aria-haspopup="dialog"
      data-slot="phone-more"
      className="-mr-1 [&_svg:not([class*='size-'])]:size-5.5"
      onClick={onClick}
    >
      <EllipsisIcon />
    </Button>
  )
}

/** The mark and the name of the repository, in the line under a title. */
export function PlaceLine({
  label,
  repository,
  rest,
}: {
  label: string | null
  repository: string | undefined
  /** What follows the name: the place, and the live state. */
  rest: React.ReactNode
}) {
  return (
    <>
      {label !== null && (
        <>
          <RepoMark
            label={label}
            repository={repository}
            className="size-3.5"
          />
          {/* Under 10rem the name gets a few pixels at most, and the line
              would read "GA · · This Mac": an empty item between two dots.
              So the name and its dot go from sight, and the mark stays. A
              screen reader still reads the name, as the mark is hidden from
              it. Above 10rem the name gives way first, down to 2rem or its
              own width, whichever is less: the hidden copy under it sets
              that floor. Then the place truncates (its span in the caller
              is min-w-0 truncate). A shrink of 999 left the place a part of
              a pixel of the cut, enough for an ellipsis. 1000000 leaves it
              none. */}
          <span className="grid shrink-1000000 @max-[10rem]/phone-title:sr-only">
            <span className="min-w-0 truncate">{label}</span>
            <span
              aria-hidden
              className="invisible h-0 max-w-8 overflow-x-clip whitespace-nowrap"
            >
              {label}
            </span>
          </span>
          <span aria-hidden className="@max-[10rem]/phone-title:hidden">
            ·
          </span>
        </>
      )}
      {rest}
    </>
  )
}

/** A sheet of the phone: a grab bar, a title, and its body. */
export function PhoneSheet({
  open,
  onOpenChange,
  title,
  description,
  hideTitle = false,
  children,
  slot,
  opener,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  description?: string
  /** The title names the sheet for a screen reader only. */
  hideTitle?: boolean
  children: React.ReactNode
  /** The data-slot of the sheet, for a test. */
  slot: string
  /**
   * The button that opens the sheet. The focus goes back to it when the
   * sheet closes, as with a trigger.
   */
  opener: React.RefObject<HTMLElement | null>
}) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent data-slot={slot} finalFocus={opener}>
        <DrawerBody>
          <DrawerTitle className={cn(hideTitle && "sr-only")}>
            {title}
          </DrawerTitle>
          {description !== undefined && (
            <DrawerDescription className="sr-only">
              {description}
            </DrawerDescription>
          )}
          {children}
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  )
}

/** The label of a group of the plus sheet. */
function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mt-1 px-1 text-xs font-medium text-muted-foreground">
      {children}
    </h3>
  )
}

/**
 * A list of rows, as the phone groups draw them: 48px, a hairline between. It
 * never shrinks: a tall sheet scrolls, and does not crush a group of one row.
 */
const GROUP = "flex shrink-0 flex-col overflow-hidden rounded-lg border bg-card"

const ROW =
  "flex h-12 w-full items-center gap-3 px-3.5 text-left text-base outline-none not-first:border-t focus-visible:bg-muted active:bg-muted disabled:opacity-50"

/**
 * The choices of a pick as rows. The row of the value has a check. One tab
 * stop: the arrow keys move between the rows, and Space or Enter picks.
 * An arrow key does not pick, so it sends no `option.set` and the sheet
 * stays open.
 */
function PickGroup({
  pick,
  label,
  onPick,
}: {
  pick: PickView
  label: string
  onPick: (value: string) => void
}) {
  const shown = pick.waiting ?? pick.value
  const id = React.useId()
  return (
    <section className="flex flex-col gap-1.5">
      <GroupLabel>{label}</GroupLabel>
      <ToggleGroup
        // A toggle takes "" (the default model) as no value.
        value={[`pick:${shown}`]}
        orientation="vertical"
        aria-label={label}
        data-slot={`phone-pick-${pick.option}`}
        className={GROUP}
      >
        {pick.choices.map((choice) => {
          const on = choice.value === shown
          return (
            <Toggle
              key={choice.value}
              value={`pick:${choice.value}`}
              className={cn(
                ROW,
                hasLines(pick.choices) && "h-auto min-h-14 py-2",
              )}
              {...choiceLabels(`${id}-${choice.value}`, choice)}
              onClick={() => {
                // A pick on its way can be taken back: the current value goes
                // again, so the last pick wins.
                if (choice.value !== pick.value || pick.waiting !== null) {
                  onPick(choice.value)
                }
              }}
            >
              <span className="flex min-w-0 flex-1">
                <ChoiceText id={`${id}-${choice.value}`} choice={choice} />
              </span>
              {on &&
                (pick.waiting === null ? (
                  <CheckIcon aria-hidden className="size-4.5" />
                ) : (
                  <Spinner aria-label="Sending the pick" className="size-4" />
                ))}
            </Toggle>
          )
        })}
      </ToggleGroup>
    </section>
  )
}

/** Whether the plus sheet has a row: with none, the plus button hides. */
export function plusSheetHasRows(parts: {
  mode: PickView | null
  model: PickView | null
  /** The thread takes files now. */
  files: boolean
}): boolean {
  return parts.mode !== null || parts.model !== null || parts.files
}

/**
 * The sheet of the plus button: the attachment row when the thread takes
 * files, then the mode and the model. A pick closes the sheet.
 */
export function PlusSheet({
  open,
  onOpenChange,
  provider = null,
  mode,
  model,
  onPick,
  addFiles,
  opener,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The plus button, which takes the focus back. */
  opener: React.RefObject<HTMLElement | null>
  provider?: PickView | null
  mode: PickView | null
  model: PickView | null
  onPick: (option: string, value: string) => void
  /** Takes picked files. Null: the thread takes no files (`can.attachments`). */
  addFiles: ((files: File[]) => void) | null
}) {
  const input = React.useRef<HTMLInputElement>(null)
  const pick = (option: string) => (value: string) => {
    onPick(option, value)
    onOpenChange(false)
  }
  return (
    <PhoneSheet
      open={open}
      onOpenChange={onOpenChange}
      title="Add to the message"
      description="The files, the mode and the model of the thread."
      slot="phone-plus-sheet"
      opener={opener}
    >
      {addFiles !== null && (
        <div className={GROUP}>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              addFiles(Array.from(event.target.files ?? []))
              event.target.value = ""
              onOpenChange(false)
            }}
          />
          <button
            type="button"
            data-slot="phone-attach"
            className={ROW}
            onClick={() => input.current?.click()}
          >
            <PaperclipIcon
              aria-hidden
              className="size-4.5 text-muted-foreground"
            />
            Add files
          </button>
        </div>
      )}
      {provider !== null && (
        <PickGroup
          pick={provider}
          label="Provider"
          onPick={pick(provider.option)}
        />
      )}
      {mode !== null && (
        <PickGroup pick={mode} label="Mode" onPick={pick(mode.option)} />
      )}
      {model !== null && (
        <div className={model.effort ? "grid grid-cols-2 gap-2" : undefined}>
          <PickGroup pick={model} label="Model" onPick={pick(model.option)} />
          {model.effort && (
            <PickGroup
              pick={model.effort}
              label="Effort"
              onPick={pick(model.effort.option)}
            />
          )}
        </div>
      )}
    </PhoneSheet>
  )
}
