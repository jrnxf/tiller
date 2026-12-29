// The panel of the sidebar list (thread sections spec 4.11): the project that
// the list shows, its groups, the form of a thread that needs the owner, the
// lines of a row and the place of each field. The device keeps each choice.
import { placeLabel, type ThreadGroup } from "@jrnxf/tiller/chat/client"
import { ChevronsUpDownIcon, FolderIcon, ListFilterIcon } from "lucide-react"
import * as React from "react"

import { PlaceMark } from "@/components/repo-mark"
import { ProjectName } from "@/components/row-fields"
import { ChoiceControl } from "@/components/settings-row"
import { Checkbox } from "@/components/ui/checkbox"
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
import { Separator } from "@/components/ui/separator"
import { SearchRowButton } from "@/components/window-bar"
import { useIsPhone } from "@/hooks/use-media-query"
import {
  buttonPlaces,
  childSettings,
  defaultSets,
  fits,
  groupings,
  iconSizes,
  indents,
  linePlaces,
  linesOf,
  needsForms,
  rowFields,
  rowLines,
  sameSet,
  type RowLines,
  type RowSet,
  type SidebarRows,
} from "@/lib/sidebar-rows"
import { cn } from "@/lib/utils"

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

/** The columns of the table: the name of the field, and one for each place. */
const tableColumns: Record<RowLines, string> = {
  "1": "grid-cols-[1fr_--spacing(12)]",
  "2": "grid-cols-[1fr_repeat(2,--spacing(12))]",
  "3": "grid-cols-[1fr_repeat(3,--spacing(12))]",
}

/** The small button that turns the form of a field: an icon, or its words. */
function FormButton({
  field,
  full,
  onFull,
}: {
  field: (typeof rowFields)[number]
  full: boolean
  onFull: (full: boolean) => void
}) {
  if (field.forms === null) return null
  const [small, words] = field.forms
  const [now, next] = full ? [words, small] : [small, words]
  return (
    <button
      type="button"
      data-slot="field-form"
      data-command={`row-field-form-${field.id}`}
      aria-label={`${field.label} shows the ${now}. Change to the ${next}.`}
      title={`Show the ${next}`}
      onClick={() => onFull(!full)}
      className="h-4.5 rounded-sm border px-1.5 text-xs leading-none text-muted-foreground capitalize outline-none hover:border-muted-foreground hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
    >
      {now}
    </button>
  )
}

/** The place of each field: a tick at one place of the row, or at none. */
function FieldTable({
  lines,
  set,
  inProject,
  loose,
  onSet,
}: {
  lines: RowLines
  set: RowSet
  /** The group header names the project, so a row does not. */
  inProject: boolean
  /** Some rows have no group header over them. */
  loose: boolean
  onSet: (set: RowSet) => void
}) {
  const places = linePlaces[lines]
  const grid = cn("grid items-center", tableColumns[lines])
  return (
    <div data-slot="row-fields">
      <div
        className={cn(grid, "h-6 text-center text-xs text-muted-foreground")}
      >
        <span className="text-left">
          {!sameSet(set, defaultSets[lines]) && (
            <button
              type="button"
              data-command="reset-row-fields"
              onClick={() => onSet(defaultSets[lines])}
              className="rounded-sm underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              Reset
            </button>
          )}
        </span>
        {places.map((place) => (
          <span key={place.id} aria-hidden>
            {place.label}
          </span>
        ))}
      </div>
      {rowFields.map((field) => {
        const place = set.places[field.id]
        const grouped = field.id === "project" && inProject
        const taken = grouped && !loose
        return (
          <div
            key={field.id}
            role="group"
            aria-label={field.label}
            data-field={field.id}
            className={cn(grid, "min-h-7.5 border-t")}
          >
            <div
              className={cn(
                "min-w-0 text-ui",
                (place === null || taken) && "text-muted-foreground",
              )}
            >
              <div className="flex items-center gap-1.5 whitespace-nowrap">
                {field.label}
                {place !== null &&
                  !taken &&
                  // Beside the title, the project is always its icon.
                  !(field.id === "project" && place === "title") && (
                    <FormButton
                      field={field}
                      full={set.full[field.id]}
                      onFull={(full) =>
                        onSet({
                          ...set,
                          full: { ...set.full, [field.id]: full },
                        })
                      }
                    />
                  )}
              </div>
              {grouped && (
                <div className="pb-1 text-xs leading-3.5 text-muted-foreground">
                  {taken
                    ? "Now in the group header"
                    : "Only on rows outside a project"}
                </div>
              )}
            </div>
            {places.map(({ id, label }) =>
              fits(field.id, id) ? (
                <span key={id} className="flex justify-center">
                  <Checkbox
                    aria-label={`${field.label}, ${label}`}
                    data-place={id}
                    checked={place === id}
                    disabled={taken}
                    onCheckedChange={(checked) =>
                      onSet({
                        ...set,
                        places: {
                          ...set.places,
                          [field.id]: checked ? id : null,
                        },
                      })
                    }
                  />
                </span>
              ) : (
                <span
                  key={id}
                  title="Too long to sit beside the title"
                  className="text-center text-muted-foreground/60"
                >
                  <span aria-hidden>–</span>
                  <span className="sr-only">
                    Too long to sit beside the title
                  </span>
                </span>
              ),
            )}
          </div>
        )
      })}
    </div>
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
  loose,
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
  /** Some rows have no group header over them. */
  loose: boolean
}) {
  const phone = useIsPhone()
  const label =
    project === null ? "List options" : `Project: ${placeLabel(project.place)}`
  const inProject = rows.groupBy === "project"
  const lines = linesOf(rows)
  const set = rows.sets[lines]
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
        // Past the search button, to the page at the right of the sidebar.
        sideOffset={phone ? 4 : 48}
        className="max-h-(--available-height) w-79 overflow-y-auto"
      >
        <div className="flex flex-col gap-2 p-0.5">
          <h2 className="text-ui font-medium">List</h2>
          <Line label="Project">
            <ProjectPicker
              groups={groups}
              names={names}
              project={project}
              onProject={onProject}
            />
          </Line>
          <ChoiceLine
            label="Group by"
            value={rows.groupBy}
            choices={groupings}
            onChange={(groupBy) => onRows({ ...rows, groupBy })}
          />
          {inProject && (
            <ChoiceLine
              label="Indent"
              value={rows.indent}
              choices={indents}
              onChange={(indent) => onRows({ ...rows, indent })}
            />
          )}
          <ChoiceLine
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
          <Separator className="my-0.5" />
          <h2 className="text-ui font-medium">
            Rows
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
              {inProject
                ? "1 or 2 lines under a project"
                : "The same in every grouping"}
            </span>
          </h2>
          <ChoiceLine
            label="Lines"
            value={lines}
            choices={inProject ? lineChoices.slice(0, 2) : lineChoices}
            onChange={(next) => onRows({ ...rows, lines: next })}
          />
          <FieldTable
            lines={lines}
            set={set}
            inProject={inProject}
            loose={loose}
            onSet={(next) =>
              onRows({ ...rows, sets: { ...rows.sets, [lines]: next } })
            }
          />
          {lines === "2" &&
            (!inProject || loose) &&
            set.places.project === "title" && (
              <ChoiceLine
                label="Project icon"
                value={rows.icon}
                choices={iconSizes}
                onChange={(icon) => onRows({ ...rows, icon })}
              />
            )}
          <Separator className="my-0.5" />
          <ChoiceLine
            label="Hover buttons"
            value={rows.buttons}
            choices={buttonPlaces}
            onChange={(buttons) => onRows({ ...rows, buttons })}
          />
          {!phone && (
            <p className="border-t pt-2 text-xs text-muted-foreground">
              Rest the pointer on a thread to see every field.
            </p>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
