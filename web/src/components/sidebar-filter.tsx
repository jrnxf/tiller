// The filter button of the sidebar (thread sections spec 4.10): the project
// that the list shows, and the form of the list. The device keeps both.
import { placeLabel, type ThreadGroup } from "@jrnxf/tiller/chat/client"
import {
  FolderIcon,
  Layers2Icon,
  ListFilterIcon,
  type LucideIcon,
} from "lucide-react"
import * as React from "react"

import { PlaceMark } from "@/components/repo-mark"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxPrimitive,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import { SearchRowButton } from "@/components/window-bar"

/** The form of the list: the sections, or a group for each repository. */
export type SidebarView = "sections" | "repository"

type Item =
  | { kind: "all"; label: string }
  | { kind: "project"; label: string; group: ThreadGroup }
  | { kind: "view"; label: string; view: SidebarView; icon: LucideIcon }

type ItemGroup = { value: string; label: string; items: Item[] }

const ALL: Item = { kind: "all", label: "All projects" }
const VIEWS: Item[] = [
  { kind: "view", view: "sections", label: "Sections", icon: Layers2Icon },
  { kind: "view", view: "repository", label: "Repository", icon: FolderIcon },
]

/** The identity of an item, as a key. */
function idOf(item: Item): string {
  if (item.kind === "project") return `project:${item.group.key}`
  return item.kind === "view" ? `view:${item.view}` : "all"
}

/** A search looks for a project only, so Enter never changes the view. */
function matches(item: Item, query: string): boolean {
  const text = query.trim().toLowerCase()
  if (text === "") return true
  return item.kind !== "view" && item.label.toLowerCase().includes(text)
}

export function SidebarFilter({
  groups,
  project,
  onProject,
  view,
  onView,
}: {
  /** Each project of the list, in the order of its newest thread. */
  groups: readonly ThreadGroup[]
  /** The project that the list shows, or null: each one. */
  project: ThreadGroup | null
  onProject: (key: string | null) => void
  view: SidebarView
  onView: (view: SidebarView) => void
}) {
  const [open, setOpen] = React.useState(false)
  const itemGroups = React.useMemo<ItemGroup[]>(() => {
    const items = groups.map((group): Item => ({
      kind: "project",
      label: placeLabel(group.place),
      group,
    }))
    // "No project" is the last one: it is no name to look for.
    const named = items.filter(
      (item) => item.kind === "project" && item.group.key !== "",
    )
    const none = items.filter((item) => !named.includes(item))
    return [
      { value: "projects", label: "", items: [ALL, ...named, ...none] },
      { value: "view", label: "Show the list by", items: VIEWS },
    ]
  }, [groups])
  const picked = React.useMemo<Item[]>(
    () => [
      project === null
        ? ALL
        : { kind: "project", label: placeLabel(project.place), group: project },
      ...VIEWS.filter((item) => item.kind === "view" && item.view === view),
    ],
    [project, view],
  )
  const label =
    project === null
      ? "Filter by project"
      : `Project: ${placeLabel(project.place)}`
  return (
    // Two choices in one list, each with its own check.
    <Combobox<Item, true>
      multiple
      items={itemGroups}
      value={picked}
      onValueChange={(next) => {
        // A press on a checked item takes it out: the choice stays.
        const item = next.find(
          (each) => !picked.some((other) => idOf(other) === idOf(each)),
        )
        setOpen(false)
        if (item === undefined) return
        if (item.kind === "view") onView(item.view)
        else onProject(item.kind === "all" ? null : item.group.key)
      }}
      open={open}
      onOpenChange={setOpen}
      filter={matches}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => idOf(a) === idOf(b)}
      autoHighlight
    >
      <ComboboxTrigger
        data-slot="sidebar-filter"
        data-command="sidebar-filter"
        data-filtered={project !== null || undefined}
        render={<SearchRowButton aria-label={label} title={label} />}
      >
        {project === null ? (
          <ListFilterIcon aria-hidden />
        ) : (
          <PlaceMark
            place={project.place}
            machine={project.threads[0]?.source}
          />
        )}
      </ComboboxTrigger>
      <ComboboxPopup side="bottom" align="end" className="w-60">
        <ComboboxSearch
          placeholder="Search projects"
          aria-label="Search projects"
        />
        <ComboboxEmpty>No project has this name.</ComboboxEmpty>
        <ComboboxList>
          {(group: ItemGroup) => (
            <ComboboxPrimitive.Group
              key={group.value}
              items={group.items}
              aria-label={group.label === "" ? "Projects" : undefined}
              className="not-first:-mx-1 not-first:mt-1 not-first:border-t not-first:px-1 not-first:pt-1"
            >
              {group.label !== "" && (
                <ComboboxPrimitive.GroupLabel className="px-2 py-1 text-xs text-muted-foreground">
                  {group.label}
                </ComboboxPrimitive.GroupLabel>
              )}
              <ComboboxPrimitive.Collection>
                {(item: Item) => (
                  <ComboboxItem key={idOf(item)} value={item}>
                    {item.kind === "project" ? (
                      <PlaceMark
                        place={item.group.place}
                        machine={item.group.threads[0]?.source}
                      />
                    ) : item.kind === "view" ? (
                      <item.icon
                        aria-hidden
                        className="size-4 text-muted-foreground"
                      />
                    ) : (
                      <FolderIcon
                        aria-hidden
                        className="size-4 text-muted-foreground"
                      />
                    )}
                    <span className="truncate">{item.label}</span>
                  </ComboboxItem>
                )}
              </ComboboxPrimitive.Collection>
            </ComboboxPrimitive.Group>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}
