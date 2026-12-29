// The panel of the sidebar list (thread sections spec 4.11), in two tabs: what
// the list shows and how it is grouped, and the lines and fields of a row. The
// device keeps each choice.
import { placeLabel, type ThreadGroup } from "@jrnxf/tiller/chat/client"
import { ChevronsUpDownIcon, FolderIcon, ListFilterIcon } from "lucide-react"
import * as React from "react"

import { PlaceMark } from "@/components/repo-mark"
import { RowEditor } from "@/components/row-editor"
import { ProjectName } from "@/components/row-fields"
import { ChoiceControl } from "@/components/settings-row"
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearch,
  ComboboxTrigger,
} from "@/components/ui/combobox"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Tabs, TabsList, TabsPanel, TabsTab } from "@/components/ui/tabs"
import { SearchRowButton } from "@/components/window-bar"
import { useIsPhone } from "@/hooks/use-media-query"
import {
  buttonPlaces,
  childSettings,
  defaultSets,
  groupings,
  indents,
  kindOf,
  linesOf,
  needsForms,
  rowLines,
  sameSet,
  type RowSet,
  type SidebarRows,
} from "@/lib/sidebar-rows"

type Item = {
  key: string | null
  /** The full name: a search finds the owner too. */
  label: string
  /** The short name. */
  name: string
  group: ThreadGroup | null
}

const ALL: Item = {
  key: null,
  label: "All projects",
  name: "All projects",
  group: null,
}

function ItemMark({ group }: { group: ThreadGroup | null }) {
  return group === null ? (
    <FolderIcon aria-hidden className="size-4 text-muted-foreground" />
  ) : (
    <PlaceMark place={group.place} machine={group.threads[0]?.source} />
  )
}

function ProjectButton(props: React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className="flex h-8 w-full items-center gap-2 rounded-md border bg-background px-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 dark:bg-input/30"
    />
  )
}

function ProjectPicker({
  groups,
  names,
  project,
  onProject,
}: {
  groups: readonly ThreadGroup[]
  names: ReadonlyMap<string, string>
  project: ThreadGroup | null
  onProject: (key: string | null) => void
}) {
  const items = React.useMemo<Item[]>(() => {
    const all = groups.map((group): Item => ({
      key: group.key,
      label: placeLabel(group.place),
      name: names.get(group.key) ?? placeLabel(group.place),
      group,
    }))
    // "No project" is the last one: it is no name to look for.
    return [
      ALL,
      ...all.filter((item) => item.key !== ""),
      ...all.filter((item) => item.key === ""),
    ]
  }, [groups, names])
  const picked =
    items.find((item) => item.key === (project?.key ?? null)) ?? ALL
  return (
    <Combobox<Item>
      items={items}
      value={picked}
      onValueChange={(next) => onProject(next?.key ?? null)}
      itemToStringLabel={(item) => item.label}
      isItemEqualToValue={(a, b) => a.key === b.key}
      autoHighlight
    >
      <ComboboxTrigger
        data-slot="sidebar-project"
        data-command="sidebar-project"
        render={
          <ProjectButton
            aria-label={`Project: ${picked.label}`}
            title={picked.label}
          />
        }
      >
        <ItemMark group={picked.group} />
        <span className="flex min-w-0 flex-1">
          <ProjectName name={picked.name} />
        </span>
        <ChevronsUpDownIcon
          aria-hidden
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      </ComboboxTrigger>
      <ComboboxPopup side="bottom" align="start" className="w-67">
        <ComboboxSearch
          placeholder="Search projects"
          aria-label="Search projects"
        />
        <ComboboxEmpty>No project has this name.</ComboboxEmpty>
        <ComboboxList>
          {(item: Item) => (
            <ComboboxItem
              key={item.key ?? "all"}
              value={item}
              title={item.label}
            >
              <ItemMark group={item.group} />
              <ProjectName name={item.name} />
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}

/** One setting: its name at the left and its control at the right. */
function Line({
  id,
  label,
  children,
}: {
  /** The stable id of the control. */
  id?: string
  label: string
  children: React.ReactNode
}) {
  return (
    <div
      data-control={id}
      className="grid min-h-7 grid-cols-[--spacing(23)_1fr] items-center *:data-[slot=segmented-control]:w-full [&_[data-slot=segmented-control-item]]:flex-1 [&_[data-slot=segmented-control-item]]:px-1 [&_[data-slot=segmented-control-item]]:text-xs"
    >
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

/** One setting with a few choices, all in view. */
function ChoiceLine<T extends string>({
  id,
  ...props
}: React.ComponentProps<typeof ChoiceControl<T>> & { id?: string }) {
  return (
    <Line {...(id === undefined ? {} : { id })} label={props.label}>
      <ChoiceControl {...props} />
    </Line>
  )
}

const lineChoices = rowLines.map((value) => ({ value, label: value }))

export function SidebarFilter({
  groups,
  names,
  project,
  onProject,
  rows,
  onRows,
}: {
  /** Each project of the list, in the order of its newest thread. */
  groups: readonly ThreadGroup[]
  /** The short name of each project, by its key. */
  names: ReadonlyMap<string, string>
  /** The project that the list shows, or null: each one. */
  project: ThreadGroup | null
  onProject: (key: string | null) => void
  rows: SidebarRows
  onRows: (rows: SidebarRows) => void
}) {
  const phone = useIsPhone()
  const label =
    project === null ? "List options" : `Project: ${placeLabel(project.place)}`
  const inProject = rows.groupBy === "project"
  const kind = kindOf(rows)
  const set = rows.sets[kind]
  const onSet = (next: RowSet) =>
    onRows({ ...rows, sets: { ...rows.sets, [kind]: next } })
  /** The project of the sample row: the one that the list shows first. */
  const shown = project ?? groups[0]
  const [tab, setTab] = React.useState<"list" | "rows">("list")
  return (
    <Popover>
      <PopoverTrigger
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
      </PopoverTrigger>
      <PopoverContent
        data-slot="sidebar-panel"
        aria-label="List options"
        side={phone ? "bottom" : "right"}
        align={phone ? "end" : "start"}
        // Past the New thread button, to the page at the right of the sidebar.
        sideOffset={phone ? 4 : 48}
        className="max-h-(--available-height) w-101 max-w-(--available-width) overflow-y-auto"
      >
        <Tabs
          value={tab}
          onValueChange={(next: "list" | "rows") => setTab(next)}
        >
          <div className="flex items-center border-b">
            <TabsList variant="underline" size="sm" className="-mb-px -ml-2">
              <TabsTab value="list" data-command="list-options-list">
                List
              </TabsTab>
              <TabsTab value="rows" data-command="list-options-rows">
                Rows
              </TabsTab>
            </TabsList>
            {tab === "rows" && !sameSet(set, defaultSets[kind]) && (
              <button
                type="button"
                data-command="reset-row-fields"
                onClick={() => onSet(defaultSets[kind])}
                className="ml-auto rounded-sm text-xs text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                Reset
              </button>
            )}
          </div>
          <TabsPanel value="list">
            <div className="flex flex-col gap-2">
              <Line id="sidebar-project" label="Project">
                <ProjectPicker
                  groups={groups}
                  names={names}
                  project={project}
                  onProject={onProject}
                />
              </Line>
              <ChoiceLine
                id="sidebar-group-by"
                label="Group by"
                value={rows.groupBy}
                choices={groupings}
                onChange={(groupBy) => onRows({ ...rows, groupBy })}
              />
              {inProject && (
                <ChoiceLine
                  id="sidebar-indent"
                  label="Indent"
                  value={rows.indent}
                  choices={indents}
                  onChange={(indent) => onRows({ ...rows, indent })}
                />
              )}
              <ChoiceLine
                id="sidebar-needs-you"
                label="Needs you"
                value={rows.needsYou}
                choices={needsForms}
                onChange={(needsYou) => onRows({ ...rows, needsYou })}
              />
              <ChoiceLine
                id="sidebar-child-threads"
                label="Child threads"
                value={rows.children}
                choices={childSettings}
                onChange={(children) => onRows({ ...rows, children })}
              />
              <ChoiceLine
                id="sidebar-hover-buttons"
                label="Hover buttons"
                value={rows.buttons}
                choices={buttonPlaces}
                onChange={(buttons) => onRows({ ...rows, buttons })}
              />
            </div>
          </TabsPanel>
          <TabsPanel value="rows">
            <div className="flex flex-col gap-2">
              <ChoiceLine
                id="sidebar-row-lines"
                label="Lines"
                value={linesOf(rows)}
                choices={inProject ? lineChoices.slice(0, 2) : lineChoices}
                onChange={(lines) => onRows({ ...rows, lines })}
              />
              <RowEditor
                key={kind}
                kind={kind}
                set={set}
                from={shown?.threads[0]}
                project={
                  shown === undefined
                    ? "Project"
                    : (names.get(shown.key) ?? placeLabel(shown.place))
                }
                inProject={inProject}
                onSet={onSet}
              />
              <p className="text-xs text-muted-foreground">
                Drag to move. Drag outside to remove.
                {inProject && (
                  <span className="block">
                    The group header names the project.
                  </span>
                )}
              </p>
            </div>
          </TabsPanel>
        </Tabs>
      </PopoverContent>
    </Popover>
  )
}
