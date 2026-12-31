import {
  branchChipLabel,
  CHECKOUT,
  checkoutLine,
  NEW_WORKTREE,
  NO_FOLDER,
  worktreeLine,
} from "@jrnxf/tiller/chat/client"
// The three chips under the field of the new thread page (thread screens spec
// 5.13): the repository, a menu with "No project" first (no-folder threads
// spec 4.1), the folders with a search that puts them before "No project",
// and "Choose a folder" last, the place, where the thread runs, and the branch, with a new worktree.
import {
  ChevronDownIcon,
  FolderGit2Icon,
  FolderOpenIcon,
  GitBranchIcon,
  GitBranchPlusIcon,
  InfoIcon,
  LaptopIcon,
  SquareDashedIcon,
} from "lucide-react"
import * as React from "react"

import { usePlaceName } from "@/app/thread-list"
import { ADD_ON_MAC, ADD_ON_MAC_WHY } from "@/components/machine-folders"
import { RepoMark } from "@/components/repo-mark"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxPrimitive,
  ComboboxSearch,
  ComboboxTrigger,
  HIGHLIGHT_ON_OPEN,
} from "@/components/ui/combobox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { InputGroupButton } from "@/components/ui/input-group"
import { usePickFocus } from "@/lib/pick-focus"

import type {
  BranchPick,
  BranchRef,
  RepositoryItem,
} from "@jrnxf/tiller/chat/client"
import type { FolderBranch } from "@jrnxf/tiller/chat/protocol"

/** The chevron of a chip, as the picks of the composer draw it. */
function Chevron() {
  return <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
}

/** An item of the menu: "No project", a folder, or "Choose a folder". */
type MenuItem = RepositoryItem & { choose?: true }

/** A group of the menu. */
type MenuGroup = { value: "none" | "folders" | "choose"; items: MenuItem[] }

const NONE_GROUP: MenuGroup = { value: "none", items: [NO_FOLDER] }

const GROUP_LABELS: Record<MenuGroup["value"], string> = {
  none: "No project",
  folders: "Folders",
  choose: "Other folder",
}

/** The mark of a thread with no folder: a dashed square, as T3 Code. */
export function NoFolderMark() {
  return <SquareDashedIcon aria-hidden className="size-4 shrink-0" />
}

const CHOOSE: MenuItem = { folder: "", label: "Choose a folder…", choose: true }

const CHOOSE_GROUP: MenuGroup = { value: "choose", items: [CHOOSE] }

/**
 * The search matches the label and the folder of each row. "No project" and
 * "Choose a folder" are no exception: Enter takes the first row, so a row
 * that the owner did not type for must not stay above the match.
 */
export function matches(item: MenuItem, query: string): boolean {
  const text = query.trim().toLowerCase()
  return (
    text === "" ||
    item.label.toLowerCase().includes(text) ||
    item.folder.toLowerCase().includes(text)
  )
}

/**
 * How well the name of a folder fits the search: 0 for the same name, 1 for a
 * name that starts with the text, 2 for a name that holds it, and 3 for a
 * match in the path alone. A repository has its label and its last part as
 * names.
 */
function rankOf(item: RepositoryItem, text: string): number {
  const label = item.label.toLowerCase()
  const names = [label, label.slice(label.lastIndexOf("/") + 1)]
  if (names.includes(text)) return 0
  if (names.some((name) => name.startsWith(text))) return 1
  return label.includes(text) ? 2 : 3
}

/**
 * "No project", the folders, then "Choose a folder", each in a group of its
 * own: a listbox holds options and groups only, so no separator. The first
 * row is on when the list opens and while the owner types. So "No project" is
 * not the first while it is off, and not while the search has text: Enter
 * then takes the folder whose name fits the text best. Folders that fit the
 * same keep their order, the newest first.
 */
export function menuGroups(
  items: readonly RepositoryItem[],
  {
    query,
    noFolder,
    choose,
  }: {
    query: string
    /** "No project" can start. */
    noFolder: boolean
    /** The page can add a folder, or says where to add one. */
    choose: boolean
  },
): MenuGroup[] {
  const text = query.trim().toLowerCase()
  const folders: MenuGroup = {
    value: "folders",
    items:
      text === ""
        ? [...items]
        : items.toSorted((a, b) => rankOf(a, text) - rankOf(b, text)),
  }
  return [
    ...(noFolder && text === ""
      ? [NONE_GROUP, folders]
      : [folders, NONE_GROUP]),
    ...(choose ? [CHOOSE_GROUP] : []),
  ]
}

/** The parts of a folder path, with a home folder as `~`. */
function pathParts(folder: string): string[] {
  const home = /^\/(?:Users|home)\/[^/]+(?=\/|$)/
  const parts = folder.replace(home, "~").split("/")
  return parts.filter((part, index) => part !== "" || index === 0)
}

/**
 * A short hint of where each folder lives, only for items whose label
 * another item has too: the fewest parent parts that tell them apart
 * (`~/dev`, `work`). A unique label needs no hint. The key is the folder.
 */
export function clashHints(
  items: readonly RepositoryItem[],
): Map<string, string> {
  const byLabel = new Map<string, RepositoryItem[]>()
  for (const item of items) {
    byLabel.set(item.label, [...(byLabel.get(item.label) ?? []), item])
  }
  const hints = new Map<string, string>()
  for (const group of byLabel.values()) {
    if (group.length < 2) continue
    const paths = group.map((item) => pathParts(item.folder))
    const longest = Math.max(...paths.map((parts) => parts.length))
    for (const [index, item] of group.entries()) {
      const parts = paths[index] ?? []
      // The last parts, one more each time, until no other folder ends so.
      let count = 1
      const tail = (p: string[]) => p.slice(-count).join("/")
      while (
        count < longest &&
        paths.some((other, at) => at !== index && tail(other) === tail(parts))
      ) {
        count += 1
      }
      // The folder's own name is in the label already (a repository label
      // ends with it), so it shows only when it tells the folders apart.
      const name = parts.at(-1)
      const shown = parts.slice(-count)
      const inLabel = name === item.label.split("/").at(-1)
      if (shown.length > 1 && inLabel) shown.pop()
      // Only `~` or the root before it: show it, as `~/dev` or `/srv`.
      const before = parts.slice(0, -count)
      const lead = before.length === 1 && before[0] !== "" ? before : []
      const prefix = before.length === 1 && before[0] === "" ? "/" : ""
      hints.set(item.folder, prefix + [...lead, ...shown].join("/"))
    }
  }
  return hints
}

/** The repository chip. */
export function RepositoryChip({
  items,
  value,
  open,
  onOpenChange,
  field,
  onPick,
  onChoose,
  chooseOff = false,
  noFolderOff,
  trigger,
}: {
  items: readonly RepositoryItem[]
  value: RepositoryItem | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** The text field, which gets the focus after a pick. */
  field: React.RefObject<HTMLElement | null>
  onPick: (item: RepositoryItem) => void
  /** Opens the folder dialog, or the form. Null: the page has neither. */
  onChoose: (() => void) | null
  /** The runner takes no folder from a browser, so the row says where to add one. */
  chooseOff?: boolean
  /** Why "No project" is off, or null: it is on. */
  noFolderOff: string | null
  /** The chip, which gets the focus back from the form. */
  trigger?: React.Ref<HTMLButtonElement>
}) {
  const [query, setQuery] = React.useState("")
  const noFolder = noFolderOff === null
  const choose = onChoose !== null || chooseOff
  const groups = React.useMemo(
    () => menuGroups(items, { query, noFolder, choose }),
    [items, query, noFolder, choose],
  )
  const hints = React.useMemo(() => clashHints(items), [items])
  const placeName = usePlaceName(items)
  const label =
    value === null
      ? "Pick a folder"
      : value.none === true
        ? value.label
        : (placeName(value) ?? value.label)
  const focus = usePickFocus(field)
  return (
    <Combobox<MenuItem>
      items={groups}
      value={value}
      open={open}
      onOpenChange={(next, details) => {
        // Base UI closes the list on Enter with no match. Here Enter does
        // nothing, so the owner can correct the search.
        const { event, reason } = details
        const missed =
          reason === "none" &&
          event instanceof KeyboardEvent &&
          event.key === "Enter"
        if (!next && missed) details.cancel()
        else onOpenChange(next)
      }}
      onValueChange={(item) => {
        if (item === null) return
        focus.picked()
        if (item.choose === true) onChoose?.()
        else onPick(item)
      }}
      onInputValueChange={setQuery}
      filter={matches}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) =>
        a.folder === b.folder && a.choose === b.choose && a.none === b.none
      }
      autoHighlight={HIGHLIGHT_ON_OPEN}
    >
      <ComboboxTrigger
        ref={trigger}
        data-slot="new-thread-repository"
        title="Change the repository"
        render={
          <InputGroupButton
            size="pick"
            data-need={value === null ? "" : undefined}
            className="min-w-0"
          />
        }
      >
        {value === null ? (
          <FolderOpenIcon aria-hidden />
        ) : value.none === true ? (
          <SquareDashedIcon aria-hidden />
        ) : (
          <RepoMark label={label} repository={value.repository} />
        )}
        <span className="truncate">{label}</span>
        <Chevron />
      </ComboboxTrigger>
      <ComboboxPopup
        side="bottom"
        align="start"
        sideOffset={8}
        ref={focus.menu}
        finalFocus={focus.finalFocus}
        className="w-80"
      >
        <ComboboxSearch
          placeholder="Search folders"
          aria-label="Search folders"
        />
        <ComboboxEmpty>No folder has this name.</ComboboxEmpty>
        <ComboboxList>
          {(group: MenuGroup) => (
            <ComboboxPrimitive.Group
              key={group.value}
              items={group.items}
              aria-label={GROUP_LABELS[group.value]}
              className="not-first:-mx-1 not-first:mt-1 not-first:border-t not-first:px-1 not-first:pt-1"
            >
              <ComboboxPrimitive.Collection>
                {(item: MenuItem) =>
                  item.none === true ? (
                    <ComboboxItem
                      key="none"
                      value={item}
                      data-slot="new-thread-no-folder"
                      disabled={noFolderOff !== null}
                      className="items-start"
                    >
                      <span className="flex h-5 items-center text-muted-foreground">
                        <NoFolderMark />
                      </span>
                      <span className="flex min-w-0 flex-col">
                        <span>No project</span>
                        <span className="text-xs text-muted-foreground">
                          {noFolderOff ?? "An empty sandboxed folder"}
                        </span>
                      </span>
                    </ComboboxItem>
                  ) : item.choose === true && chooseOff ? (
                    <ComboboxItem
                      key="choose"
                      value={item}
                      data-slot="new-thread-choose-off"
                      disabled
                      className="items-start"
                    >
                      <span className="flex h-5 items-center text-muted-foreground">
                        <InfoIcon aria-hidden className="size-4" />
                      </span>
                      <span className="flex min-w-0 flex-col">
                        <span>{ADD_ON_MAC}</span>
                        <span className="text-xs text-muted-foreground">
                          {ADD_ON_MAC_WHY}
                        </span>
                      </span>
                    </ComboboxItem>
                  ) : item.choose === true ? (
                    <ComboboxItem
                      key="choose"
                      value={item}
                      data-slot="new-thread-choose-folder"
                    >
                      <FolderOpenIcon
                        aria-hidden
                        className="size-4 text-muted-foreground"
                      />
                      Choose a folder…
                    </ComboboxItem>
                  ) : (
                    <ComboboxItem
                      key={item.folder}
                      value={item}
                      title={item.folder}
                    >
                      <RepoMark
                        label={item.label}
                        repository={item.repository}
                      />
                      <span className="truncate">{item.label}</span>
                      {hints.has(item.folder) && (
                        <span className="min-w-0 shrink-[4] truncate text-muted-foreground">
                          {hints.get(item.folder)}
                        </span>
                      )}
                    </ComboboxItem>
                  )
                }
              </ComboboxPrimitive.Collection>
            </ComboboxPrimitive.Group>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}

/** A place that the chip offers. */
export type PlaceChoice = {
  value: string
  label: string
  icon: React.ReactNode
  /** A quiet word after the label, as "Offline". */
  note?: string
}

/** The place of a page with one machine. */
export const THIS_MAC: PlaceChoice = {
  value: "mac",
  label: "This Mac",
  icon: <LaptopIcon aria-hidden />,
}

/** The place chip: the machine that will own the thread. */
export function PlaceChip({
  value,
  choices,
  field,
  onPick,
}: {
  value: string | null
  choices: readonly PlaceChoice[]
  /** The text field, which gets the focus after a pick. */
  field: React.RefObject<HTMLElement | null>
  onPick: (value: string) => void
}) {
  const focus = usePickFocus(field)
  const place = choices.find((choice) => choice.value === value)
  if (place === undefined) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title="Change where it runs"
        render={
          <InputGroupButton
            size="pick"
            data-slot="new-thread-place"
            className="min-w-0"
          />
        }
      >
        {place.icon}
        <span className="truncate">{place.label}</span>
        <Chevron />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="bottom"
        align="start"
        ref={focus.menu}
        finalFocus={focus.finalFocus}
        className="w-48"
      >
        <DropdownMenuGroup>
          <DropdownMenuLabel>Runs on</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={value}
            onValueChange={(next: string) => onPick(next)}
          >
            {choices.map((choice) => (
              <DropdownMenuRadioItem
                key={choice.value}
                value={choice.value}
                closeOnClick
                onClick={focus.picked}
              >
                {choice.icon}
                <span className="truncate">{choice.label}</span>
                {choice.note !== undefined && (
                  <span className="text-muted-foreground">{choice.note}</span>
                )}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** An item of the branch chip: its icon, its name and a small line. */
function BranchRow({
  icon,
  name,
  line,
}: {
  icon: React.ReactNode
  name: string
  line: string | null
}) {
  return (
    <>
      <span className="flex h-5 items-center text-muted-foreground">
        {icon}
      </span>
      <span className="flex min-w-0 flex-col">
        <span>{name}</span>
        {line !== null && (
          <span className="text-xs wrap-anywhere text-muted-foreground">
            {line}
          </span>
        )}
      </span>
    </>
  )
}

/**
 * The branch chip: the branch of the checkout, or a new worktree. `branch` is
 * null while the machine does not say, and the chip then shows the pick alone.
 */
export function BranchChip({
  branch,
  pick,
  trigger,
  field,
  onOpenChange,
  onPick,
}: {
  branch: FolderBranch | null
  pick: BranchPick
  /** The look of the chip. */
  trigger: Pick<
    React.ComponentProps<typeof DropdownMenuTrigger>,
    "className" | "render"
  >
  /** The text field, which gets the focus after a pick. */
  field: React.RefObject<HTMLElement | null>
  /** The menu, or the list of branches, opened or closed. */
  onOpenChange: (open: boolean) => void
  onPick: (pick: BranchPick) => void
}) {
  const [open, setOpen] = React.useState<"menu" | "branches" | null>(null)
  const show = (next: typeof open) => {
    setOpen(next)
    onOpenChange(next !== null)
  }
  const focus = usePickFocus(field)
  const listFocus = usePickFocus(field)
  const chip = React.useRef<HTMLButtonElement>(null)
  const toBranches = React.useRef(false)
  const noWorktree = branch?.noWorktree !== undefined
  const label = branchChipLabel(branch, pick)
  return (
    <>
      <DropdownMenu
        open={open === "menu"}
        onOpenChange={(next) => {
          if (next) show("menu")
          // The item that opens the branches closed this menu.
          else if (!toBranches.current) show(null)
        }}
      >
        <DropdownMenuTrigger
          ref={chip}
          title={label}
          data-slot="new-thread-branch"
          {...trigger}
        >
          <GitBranchIcon aria-hidden />
          <span className="truncate">{label}</span>
          <Chevron />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          side="bottom"
          align="start"
          ref={focus.menu}
          finalFocus={(closeType) => {
            if (!toBranches.current) return focus.finalFocus(closeType)
            toBranches.current = false
            return false
          }}
          className="w-82.5 max-w-(--available-width)"
        >
          <DropdownMenuRadioGroup
            aria-label="Works in"
            value={pick.worktree ? "worktree" : "checkout"}
            onValueChange={(next: string) =>
              onPick(next === "worktree" ? NEW_WORKTREE : CHECKOUT)
            }
          >
            <DropdownMenuRadioItem
              value="worktree"
              disabled={noWorktree}
              closeOnClick
              onClick={focus.picked}
              className="items-start"
            >
              <BranchRow
                icon={<GitBranchPlusIcon aria-hidden />}
                name="New worktree"
                line={worktreeLine(branch, pick)}
              />
            </DropdownMenuRadioItem>
            <DropdownMenuRadioItem
              value="checkout"
              closeOnClick
              onClick={focus.picked}
              className="items-start"
            >
              <BranchRow
                icon={<FolderGit2Icon aria-hidden />}
                name="This checkout"
                line={checkoutLine(branch)}
              />
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {branch !== null && !noWorktree && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                data-slot="new-thread-other-branch"
                onClick={() => {
                  toBranches.current = true
                  show("branches")
                }}
              >
                <GitBranchIcon aria-hidden className="text-muted-foreground" />
                Start from another branch…
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <Combobox<BranchRef>
        items={branch?.branches ?? NO_BRANCHES}
        value={pick.worktree ? (pick.from ?? null) : null}
        open={open === "branches"}
        onOpenChange={(next) => show(next ? "branches" : null)}
        onValueChange={(from) => {
          if (from === null) return
          listFocus.picked()
          // The machine fetches the default branch when the pick names none.
          onPick(
            from.ref === `refs/heads/${branch?.base ?? ""}`
              ? NEW_WORKTREE
              : { worktree: true, from: { name: from.name, ref: from.ref } },
          )
        }}
        itemToStringLabel={({ name }) => name}
        isItemEqualToValue={(a, b) => a.ref === b.ref}
        autoHighlight={HIGHLIGHT_ON_OPEN}
      >
        <ComboboxPopup
          ref={listFocus.menu}
          anchor={chip}
          side="bottom"
          align="start"
          sideOffset={8}
          finalFocus={(closeType) => {
            const to = listFocus.finalFocus(closeType)
            return to === true ? chip.current : to
          }}
          className="w-82.5"
        >
          <ComboboxSearch
            placeholder="Search branches"
            aria-label="Search branches"
          />
          <ComboboxEmpty>No branch has this name.</ComboboxEmpty>
          <ComboboxList>
            {(item: BranchRef) => (
              <ComboboxItem key={item.ref} value={item} title={item.name}>
                <GitBranchIcon
                  aria-hidden
                  className="size-4 shrink-0 text-muted-foreground"
                />
                <span className="truncate">{item.name}</span>
              </ComboboxItem>
            )}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </>
  )
}

const NO_BRANCHES: BranchRef[] = []
