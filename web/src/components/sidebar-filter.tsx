// The panel of the sidebar list (thread sections spec 4.11): the project that
// the list shows, its groups, the form of a thread that needs the owner, and
// the place of each field of a row. The device keeps each choice.
import { Radio } from "@base-ui/react/radio"
import { RadioGroup } from "@base-ui/react/radio-group"
import { placeLabel, type ThreadGroup } from "@jrnxf/tiller/chat/client"
import { ChevronsUpDownIcon, FolderIcon, ListFilterIcon } from "lucide-react"
import * as React from "react"

import { PlaceMark } from "@/components/repo-mark"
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
import { SearchRowButton } from "@/components/window-bar"
import { useIsPhone } from "@/hooks/use-media-query"
import {
  fieldPlaces,
  fits,
  groupings,
  needsForms,
  presetOf,
  rowFields,
  rowPresets,
  type SidebarRows,
} from "@/lib/sidebar-rows"

type Item = { key: string | null; label: string; group: ThreadGroup | null }

const ALL: Item = { key: null, label: "All projects", group: null }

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
  project,
  onProject,
}: {
  groups: readonly ThreadGroup[]
  project: ThreadGroup | null
  onProject: (key: string | null) => void
}) {
  const items = React.useMemo<Item[]>(() => {
    const all = groups.map((group): Item => ({
      key: group.key,
      label: placeLabel(group.place),
      group,
    }))
    // "No project" is the last one: it is no name to look for.
    return [
      ALL,
      ...all.filter((item) => item.key !== ""),
      ...all.filter((item) => item.key === ""),
    ]
  }, [groups])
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
        render={<ProjectButton aria-label={`Project: ${picked.label}`} />}
      >
        <ItemMark group={picked.group} />
        <span className="min-w-0 flex-1 truncate">{picked.label}</span>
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
            <ComboboxItem key={item.key ?? "all"} value={item}>
              <ItemMark group={item.group} />
              <span className="truncate">{item.label}</span>
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  )
}

const columns = "grid grid-cols-[1fr_46px_46px_46px] items-center"

/** The place of each field: one row of three radio buttons for each. */
function FieldTable({
  rows,
  onRows,
  computers,
}: {
  rows: SidebarRows
  onRows: (rows: SidebarRows) => void
  computers: boolean
}) {
  return (
    <div data-slot="row-fields">
      <div
        aria-hidden
        className={`${columns} h-6 text-center text-xs text-muted-foreground`}
      >
        <span />
        {fieldPlaces.map((place) => (
          <span key={place.id}>{place.label}</span>
        ))}
      </div>
      {rowFields.map((field) => (
        <RadioGroup
          key={field.id}
          aria-label={field.label}
          data-field={field.id}
          value={rows.places[field.id]}
          onValueChange={(next) => {
            const place = fieldPlaces.find(({ id }) => id === next)
            if (place === undefined) return
            onRows({
              ...rows,
              places: { ...rows.places, [field.id]: place.id },
            })
          }}
          className={`${columns} min-h-8 border-t`}
        >
          <span className="min-w-0 truncate py-1 text-ui">
            {field.label}
            {field.id === "computer" && !computers && (
              <span className="block text-xs leading-4 text-muted-foreground">
                Hidden, one computer
              </span>
            )}
          </span>
          {fieldPlaces.map((place) =>
            fits(field.id, place.id) ? (
              <Radio.Root
                key={place.id}
                value={place.id}
                nativeButton
                aria-label={place.label}
                data-place={place.id}
                render={<button type="button" aria-label={place.label} />}
                className="group/radio flex size-full items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <span className="flex size-3.5 items-center justify-center rounded-full border border-muted-foreground/50 group-hover/radio:border-foreground group-data-checked/radio:border-foreground group-data-checked/radio:bg-foreground">
                  <span className="hidden size-1.25 rounded-full bg-popover group-data-checked/radio:block" />
                </span>
              </Radio.Root>
            ) : (
              <span key={place.id} />
            ),
          )}
        </RadioGroup>
      ))}
    </div>
  )
}

function Part({
  label,
  children,
}: {
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5 *:data-[slot=segmented-control]:w-full [&_[data-slot=segmented-control-item]]:flex-1">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      {children}
    </div>
  )
}

const presetChoices = rowPresets.map(({ id, label }) => ({ value: id, label }))

export function SidebarFilter({
  groups,
  project,
  onProject,
  rows,
  onRows,
  computers,
}: {
  /** Each project of the list, in the order of its newest thread. */
  groups: readonly ThreadGroup[]
  /** The project that the list shows, or null: each one. */
  project: ThreadGroup | null
  onProject: (key: string | null) => void
  rows: SidebarRows
  onRows: (rows: SidebarRows) => void
  /** The threads come from more than one computer. */
  computers: boolean
}) {
  const phone = useIsPhone()
  const label =
    project === null ? "List options" : `Project: ${placeLabel(project.place)}`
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
        className="w-73"
      >
        <div className="flex flex-col gap-3.5 p-0.5">
          <Part label="Project">
            <ProjectPicker
              groups={groups}
              project={project}
              onProject={onProject}
            />
          </Part>
          <Part label="Group by">
            <ChoiceControl
              label="Group by"
              value={rows.groupBy}
              choices={groupings}
              onChange={(groupBy) => onRows({ ...rows, groupBy })}
            />
          </Part>
          <Part label="Needs you">
            <ChoiceControl
              label="Needs you"
              value={rows.needsYou}
              choices={needsForms}
              onChange={(needsYou) => onRows({ ...rows, needsYou })}
            />
          </Part>
          <Part label="Rows">
            <ChoiceControl
              label="Rows"
              value={presetOf(rows.places) ?? ""}
              choices={presetChoices}
              onChange={(id) => {
                const preset = rowPresets.find((each) => each.id === id)
                if (preset) onRows({ ...rows, places: preset.places })
              }}
            />
            <FieldTable rows={rows} onRows={onRows} computers={computers} />
          </Part>
        </div>
      </PopoverContent>
    </Popover>
  )
}
