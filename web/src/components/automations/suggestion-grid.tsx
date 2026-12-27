// The suggestions of the Automations page (automations spec 5.16): a grid of
// two by two, whose last tile is a blank form. "See all" opens each one of
// the list in the same place.
import {
  ArchiveIcon,
  BellIcon,
  BookOpenIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  FileTextIcon,
  FolderGitIcon,
  GitCommitHorizontalIcon,
  GitPullRequestArrowIcon,
  GitPullRequestIcon,
  MessageSquareIcon,
  PackageIcon,
  PlusIcon,
  ScrollTextIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { KindTile } from "./kind-tile"
import { GRID, LABEL, TILE } from "./page-layout"
import {
  automationSuggestions,
  leadingSuggestions,
  type AutomationSuggestion,
} from "@/api/automation-suggestions"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

/** The tiles at rest: three suggestions, and the blank one. */
const SHOWN = 3

/** The icons by the id of a suggestion. Another one gets the clock. */
const ICONS: Readonly<Record<string, LucideIcon>> = {
  "merge-ready": GitPullRequestIcon,
  standup: FileTextIcon,
  "review-pull-requests": GitPullRequestArrowIcon,
  "review-commits": GitCommitHorizontalIcon,
  "sum-up": MessageSquareIcon,
  dependencies: PackageIcon,
  stale: ArchiveIcon,
  docs: BookOpenIcon,
  changelog: ScrollTextIcon,
  worktrees: FolderGitIcon,
}

export function SuggestionGrid({
  automations,
  onPick,
  onBlank,
}: {
  automations: readonly Automation[]
  onPick: (suggestion: AutomationSuggestion) => void
  onBlank: () => void
}) {
  const [all, setAll] = React.useState(false)
  const id = React.useId()
  const total = automationSuggestions.length
  const shown = all
    ? automationSuggestions
    : leadingSuggestions(automationSuggestions, automations, SHOWN)
  return (
    <section data-panel="automation-suggestions" className="mt-7">
      <div className={LABEL}>
        <h2>Suggested</h2>
        {total > SHOWN && (
          <Button
            size="xs"
            variant="ghost"
            data-command="see-all-suggestions"
            aria-expanded={all}
            aria-controls={id}
            // The words end at the edge of the grid.
            className="relative -mr-2 ml-auto after:absolute after:-inset-2.5"
            onClick={() => setAll(!all)}
          >
            {all ? "Show fewer" : `See all ${total}`}
            <ChevronRightIcon
              className={cn(
                "transition-transform duration-150",
                all && "-rotate-90",
              )}
            />
          </Button>
        )}
      </div>
      <div id={id} className={GRID}>
        {shown.map((suggestion) => (
          <Tile
            key={suggestion.id}
            id={suggestion.id}
            name={suggestion.name}
            words={
              suggestion.kind === "reminder"
                ? `Reminder · ${suggestion.trigger.when}`
                : suggestion.trigger.when
            }
            icon={
              suggestion.kind === "reminder"
                ? BellIcon
                : (ICONS[suggestion.id] ?? CalendarClockIcon)
            }
            look={suggestion.kind === "reminder" ? "bare" : "tile"}
            onPress={() => onPick(suggestion)}
          />
        ))}
        <Tile
          id="blank"
          name="Customize a blank one"
          words="Every control, no sentence"
          icon={PlusIcon}
          look="dashed"
          onPress={onBlank}
        />
      </div>
    </section>
  )
}

function Tile({
  id,
  name,
  words,
  icon,
  look,
  onPress,
}: {
  id: string
  name: string
  words: string
  icon: LucideIcon
  look: "tile" | "bare" | "dashed"
  onPress: () => void
}) {
  return (
    <button
      type="button"
      data-command={
        id === "blank" ? "blank-automation" : `suggest-automation/${id}`
      }
      className={cn(
        TILE,
        "text-left outline-none odd:last:col-span-2 hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-muted",
      )}
      onClick={onPress}
    >
      <KindTile icon={icon} look={look} />
      <span className="flex min-w-0 flex-col gap-0.5 @xl/automations:gap-0">
        <span
          className={cn(
            "text-sm leading-5 font-medium @xl/automations:truncate @xl/automations:text-ui",
            look === "dashed" && "text-soft-foreground",
          )}
        >
          {name}
        </span>
        <span className="text-xs leading-4.5 text-muted-foreground @xl/automations:truncate">
          {words}
        </span>
      </span>
    </button>
  )
}
