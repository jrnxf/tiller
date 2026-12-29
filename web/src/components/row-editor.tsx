// The editor of a sidebar row (thread sections spec 4.11): a sample row with
// each field as a slot. A drag moves a field, and a drag out of the row
// removes it. The menus of the slots and of the "+" buttons do the same with
// the keyboard.
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragStartEvent,
} from "@dnd-kit/core"
import { type ListThread } from "@jrnxf/tiller/chat/client"
import { PlusIcon } from "lucide-react"
import * as React from "react"
import { createPortal } from "react-dom"

import { PlaceMark } from "@/components/repo-mark"
import {
  cuts,
  Field,
  ProjectName,
  type FieldProps,
} from "@/components/row-fields"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { quietAnnouncements, useDragEscape } from "@/hooks/use-drag"
import { reducedMotion } from "@/hooks/use-media-query"
import {
  fits,
  linesOfKind,
  placeField,
  placeOfField,
  rowFields,
  sameSet,
  sidesOf,
  type FieldPlace,
  type RowField,
  type RowKind,
  type RowLine,
  type RowSet,
  type RowSide,
} from "@/lib/sidebar-rows"
import { cn } from "@/lib/utils"

/** The time of a slide while a drag goes on, and after a menu command. */
const DRAG_SLIDE_MS = 140
const MENU_SLIDE_MS = 260
const SLIDE_EASE = "cubic-bezier(0.2, 0, 0, 1)"

/** A pointer this far out of the row, in px, removes the field. */
const OUT = 28

/**
 * The thread of the sample. The project and the computer are the ones of a
 * thread of the list. The rest is made up, so each field has a value.
 */
function sampleOf(from: ListThread | undefined, now: number): ListThread {
  const minutes = (count: number) => now - count * 60_000
  return {
    source: from?.source ?? "",
    place: from?.place ?? "mac",
    summary: {
      id: "sample",
      title: "Thread title",
      runner: "sample",
      seq: 1,
      state: "waiting",
      needsYou: true,
      firstAt: minutes(30),
      startedAt: minutes(30),
      lastAt: minutes(4),
      stateSince: minutes(4),
      model: "sample",
      permissionMode: "default",
      archived: false,
      provider: from?.summary.provider ?? "claude",
      place: { ...from?.summary.place, branch: "fix/typo" },
      uncommitted: { files: 3, added: 42, removed: 8 },
      latestEvent: { kind: "text", text: "Reads the open files" },
      pullRequests: [
        {
          number: 128,
          title: "Sample",
          state: "open",
          checks: [],
          fixer: null,
          tries: 0,
          triesLimit: null,
          review: null,
        },
      ],
    },
  }
}

const slotKey = (field: RowField) => `field:${field}`
const addKey = (line: RowLine, side: RowSide) => `add:${line}:${side}`

/**
 * The slots and the "+" buttons by their key, and the slide of each one from
 * its last place to its new one.
 */
function useSlots() {
  const nodes = React.useRef(new Map<string, HTMLElement>())
  const slides = React.useRef(new Map<string, Animation>())
  const from = React.useRef<{
    rects: ReadonlyMap<string, DOMRect>
    ms: number
    /** The slot that moves over the others. */
    top: string | null
  } | null>(null)
  /** Keeps the places of now. The next render slides from them. */
  const keep = (ms: number, top: string | null = null) => {
    if (reducedMotion()) return
    from.current = {
      rects: new Map(
        [...nodes.current].map(([key, node]) => [
          key,
          node.getBoundingClientRect(),
        ]),
      ),
      ms,
      top,
    }
  }
  React.useLayoutEffect(() => {
    const before = from.current
    if (before === null) return
    from.current = null
    for (const slide of slides.current.values()) slide.cancel()
    slides.current.clear()
    for (const [key, node] of nodes.current) {
      const old = before.rects.get(key)
      const { left, top } = node.getBoundingClientRect()
      const x = (old?.left ?? left) - left
      const y = (old?.top ?? top) - top
      if (old !== undefined && x === 0 && y === 0) continue
      const zIndex = key === before.top ? 1 : 0
      slides.current.set(
        key,
        node.animate(
          old === undefined
            ? [{ opacity: 0, transform: "scale(0.8)" }, {}]
            : [
                { transform: `translate(${x}px, ${y}px)`, zIndex },
                { transform: "none", zIndex },
              ],
          { duration: before.ms, easing: SLIDE_EASE },
        ),
      )
    }
  })
  const setNode = (key: string, node: HTMLElement | null) => {
    if (node === null) nodes.current.delete(key)
    else nodes.current.set(key, node)
  }
  return { nodes, keep, setNode }
}

const slotClass =
  "flex h-6 min-w-6 items-center justify-center overflow-hidden rounded-md px-1.25"

/** One field of the sample: a click opens its menu, and a drag moves it. */
function Slot({
  field,
  sample,
  held,
  open,
  setNode,
  onOpen,
}: {
  field: RowField
  sample: FieldProps
  /** The field is under the pointer of the drag. */
  held: boolean
  /** Its menu is open. */
  open: boolean
  setNode: (key: string, node: HTMLElement | null) => void
  onOpen: (anchor: HTMLElement) => void
}) {
  const { listeners, setNodeRef } = useDraggable({ id: field })
  const label = rowFields.find(({ id }) => id === field)?.label ?? field
  const words = cuts(field, sample.full)
  return (
    <button
      ref={(node) => {
        setNodeRef(node)
        setNode(slotKey(field), node)
        return () => {
          setNodeRef(null)
          setNode(slotKey(field), null)
        }
      }}
      type="button"
      data-slot="row-field"
      data-command={`row-field-${field}`}
      aria-label={`Change ${label}`}
      aria-haspopup="menu"
      aria-expanded={open}
      title={label}
      {...listeners}
      onClick={(event) => onOpen(event.currentTarget)}
      className={cn(
        slotClass,
        "cursor-grab touch-none outline-none select-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-expanded:bg-sidebar-accent [&_[title]]:pointer-events-none",
        held
          ? "opacity-35 outline-1 -outline-offset-1 outline-muted-foreground outline-dashed"
          : "inset-ring inset-ring-border",
        !words && "shrink-0",
        (field === "machine" || field === "branch" || field === "latest") &&
          words &&
          "min-w-9 shrink-[99999]",
      )}
    >
      <Field field={field} {...sample} />
    </button>
  )
}

/** The fields that a "+" button can add, and the ones that it can move. */
function choicesOf(set: RowSet, line: RowLine, side: RowSide) {
  const add: (typeof rowFields)[number][] = []
  const move: (typeof rowFields)[number][] = []
  for (const field of rowFields) {
    if (!fits(field.id, line, side)) continue
    const place = placeOfField(set, field.id)
    if (place === null) add.push(field)
    else if (place.line !== line || place.side !== side) move.push(field)
  }
  return { add, move }
}

type Choices = ReturnType<typeof choicesOf>

/** The choices of a "+" menu stay while it fades out. */
type OpenMenu =
  | { kind: "field"; field: RowField }
  | { kind: "add"; line: RowLine; side: RowSide; choices: Choices }

export function RowEditor({
  kind,
  set,
  from,
  project,
  inProject,
  onSet,
}: {
  kind: RowKind
  set: RowSet
  /** A thread of the list, for the project of the sample. */
  from: ListThread | undefined
  /** The name of its project, as the list shows it. */
  project: string
  /** A group header names the project of the rows. */
  inProject: boolean
  onSet: (set: RowSet) => void
}) {
  const lines = linesOfKind[kind]
  const { nodes, keep, setNode } = useSlots()
  const box = React.useRef<HTMLDivElement>(null)
  const ghost = React.useRef<HTMLDivElement>(null)
  const [now] = React.useState(() => Date.now())
  const sample: FieldProps = {
    thread: sampleOf(from, now),
    openCard: null,
    seenSeq: 0,
    wakesAt: null,
    needs: true,
    full: set.full,
  }

  // --- The drag ---------------------------------------------------------------
  const [drag, setDrag] = React.useState<{
    field: RowField
    /** The set before the drag, for a cancel. */
    start: RowSet
    width: number
    /** From the pointer to the corner of the slot, in px. */
    grip: { x: number; y: number }
    at: { x: number; y: number }
    out: boolean
  } | null>(null)
  const dragging = drag !== null
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
  )
  useDragEscape(dragging)

  /**
   * The place under the pointer: null out of the row, and undefined where the
   * field does not fit. The offsets of the slots leave out their slides.
   */
  const placeAt = (
    field: RowField,
    clientX: number,
    clientY: number,
  ): FieldPlace | null | undefined => {
    const node = box.current
    if (node === null) return undefined
    const rect = node.getBoundingClientRect()
    if (
      clientX < rect.left - OUT ||
      clientX > rect.right + OUT ||
      clientY < rect.top - OUT ||
      clientY > rect.bottom + OUT
    ) {
      return null
    }
    const x = clientX - rect.left
    const y = clientY - rect.top
    let best: { line: RowLine; gap: HTMLElement; away: number } | null = null
    for (const line of lines) {
      const gap = nodes.current.get(`gap:${line}`)
      if (gap === undefined) continue
      const away = Math.abs(y - gap.offsetTop - gap.offsetHeight / 2)
      if (best === null || away < best.away) best = { line, gap, away }
    }
    if (best === null) return undefined
    const { line, gap } = best
    // A long left side pushes the middle to the right.
    const middle = Math.min(
      rect.width - 48,
      Math.max(rect.width / 2, gap.offsetLeft),
    )
    const side = line === "title" || x > middle ? "right" : "left"
    if (!fits(field, line, side)) return undefined
    const index = set.lines[line][side].filter((each) => {
      const slot = nodes.current.get(slotKey(each))
      return (
        each !== field &&
        slot !== undefined &&
        x > slot.offsetLeft + slot.offsetWidth / 2
      )
    }).length
    return { line, side, index }
  }

  const onPointer = React.useEffectEvent((event: PointerEvent) => {
    if (drag === null) return
    if (ghost.current !== null) {
      const { style } = ghost.current
      style.setProperty("--ghost-x", `${event.clientX - drag.grip.x}px`)
      style.setProperty("--ghost-y", `${event.clientY - drag.grip.y}px`)
    }
    const at = placeAt(drag.field, event.clientX, event.clientY)
    // Back in the row, a removed field shows again, also where it does not fit.
    const place =
      at === undefined && placeOfField(set, drag.field) === null
        ? placeOfField(drag.start, drag.field)
        : at
    const out = at === null
    if (out !== drag.out) {
      setDrag({ ...drag, at: { x: event.clientX, y: event.clientY }, out })
    }
    if (place === undefined) return
    const next = placeField(set, drag.field, place)
    if (sameSet(next, set)) return
    keep(DRAG_SLIDE_MS)
    onSet(next)
  })
  React.useEffect(() => {
    if (!dragging) return
    const move = (event: PointerEvent) => onPointer(event)
    window.addEventListener("pointermove", move, { passive: true })
    return () => window.removeEventListener("pointermove", move)
  }, [dragging])

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const field = rowFields.find(({ id }) => id === active.id)?.id
    const slot =
      field === undefined ? undefined : nodes.current.get(slotKey(field))
    if (
      field === undefined ||
      slot === undefined ||
      !(activatorEvent instanceof PointerEvent)
    ) {
      return
    }
    const { clientX: x, clientY: y, pointerId } = activatorEvent
    // The slot leaves the page when its field goes to another line. The box
    // keeps the pointer, so a drop out of the panel does not close it.
    try {
      box.current?.setPointerCapture(pointerId)
    } catch {
      // The pointer is up already.
    }
    const rect = slot.getBoundingClientRect()
    setMenu(null)
    setDrag({
      field,
      start: set,
      width: rect.width,
      grip: { x: x - rect.left, y: y - rect.top },
      at: { x, y },
      out: false,
    })
  }
  const endDrag = (back: boolean) => {
    if (drag === null) return
    if (back && !sameSet(set, drag.start)) {
      keep(DRAG_SLIDE_MS)
      onSet(drag.start)
    }
    dropped.current = drag.field
    setDrag(null)
  }
  /** The field of the drag that ended, until its slot has the focus. */
  const dropped = React.useRef<RowField | null>(null)
  React.useLayoutEffect(() => {
    if (dragging || dropped.current === null) return
    // A slot that went to another line is a new button, with no focus.
    nodes.current.get(slotKey(dropped.current))?.focus({ preventScroll: true })
    dropped.current = null
  }, [dragging, nodes])

  // --- The menus --------------------------------------------------------------
  const [menu, setMenu] = React.useState<OpenMenu | null>(null)
  // The menu keeps its words while it fades out.
  const [lastMenu, setLastMenu] = React.useState<OpenMenu | null>(null)
  const anchor = React.useRef<HTMLElement | null>(null)
  /** The button that gets the focus when the menu closes. */
  const focusKey = React.useRef<string | null>(null)
  const openMenu = (next: OpenMenu, node: HTMLElement) => {
    anchor.current = node
    focusKey.current =
      next.kind === "field" ? slotKey(next.field) : addKey(next.line, next.side)
    setMenu(next)
    setLastMenu(next)
  }
  const change = (field: RowField, next: RowSet) => {
    keep(MENU_SLIDE_MS, slotKey(field))
    onSet(next)
  }
  const put = (field: RowField, line: RowLine, side: RowSide) => {
    // A "+" is between the fields of the two sides.
    const index =
      side === "right"
        ? 0
        : set.lines[line][side].filter((each) => each !== field).length
    focusKey.current = slotKey(field)
    change(field, placeField(set, field, { line, side, index }))
  }
  const remove = (field: RowField) => {
    const place = placeOfField(set, field)
    if (place !== null) focusKey.current = addKey(place.line, place.side)
    change(field, placeField(set, field, null))
  }

  const sideNode = (line: RowLine, side: RowSide) => {
    if (!sidesOf(line).includes(side)) return null
    const slots = set.lines[line][side].map((field) => (
      <Slot
        key={field}
        field={field}
        sample={sample}
        held={drag?.field === field}
        open={menu?.kind === "field" && menu.field === field}
        setNode={setNode}
        onOpen={(node) => openMenu({ kind: "field", field }, node)}
      />
    ))
    const choices = choicesOf(set, line, side)
    const name =
      lines.length > 1
        ? `on line ${lines.indexOf(line) + 1}, ${side}`
        : "on the right"
    const add = choices.add.length + choices.move.length > 0 && (
      <button
        key="add"
        ref={(node) => setNode(addKey(line, side), node)}
        type="button"
        data-command={`add-row-field-${line}-${side}`}
        aria-label={`Add a field ${name}`}
        aria-haspopup="menu"
        aria-expanded={
          menu?.kind === "add" && menu.line === line && menu.side === side
        }
        title={`Add a field, ${side}`}
        onClick={(event) =>
          openMenu({ kind: "add", line, side, choices }, event.currentTarget)
        }
        className="flex size-6 shrink-0 items-center justify-center rounded-md border border-dashed border-input text-muted-foreground outline-none hover:border-muted-foreground hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-expanded:bg-sidebar-accent"
      >
        <PlusIcon aria-hidden className="size-3" />
      </button>
    )
    return side === "left" ? [...slots, add] : [add, ...slots]
  }

  const mark = (
    <PlaceMark
      place={sample.thread.summary.place}
      machine={sample.thread.source}
    />
  )
  return (
    <DndContext
      sensors={sensors}
      autoScroll={false}
      accessibility={{ announcements: quietAnnouncements }}
      onDragStart={onDragStart}
      onDragEnd={() => endDrag(false)}
      onDragCancel={() => endDrag(true)}
    >
      <div
        ref={box}
        role="group"
        aria-label="Fields of a row"
        data-slot="row-editor"
        className={cn(
          "relative flex flex-col gap-0.5 rounded-lg bg-sidebar p-2 pl-2.5 text-xs text-muted-foreground ring-1 ring-border",
          dragging && "cursor-grabbing **:cursor-grabbing",
        )}
      >
        {lines.map((line) => (
          <div
            key={line}
            className="flex min-h-7 min-w-0 items-center gap-0.75 whitespace-nowrap"
          >
            {line === "project" && (
              <span className="mr-1 flex min-w-8.5 items-center gap-1">
                {mark}
                <ProjectName name={project} />
              </span>
            )}
            {line === "title" && (
              <span className="mr-1 flex min-w-14 items-center gap-2 text-sm font-medium text-sidebar-title-new">
                {kind === "1" && !inProject && mark}
                <span className="truncate">Thread title</span>
              </span>
            )}
            {sideNode(line, "left")}
            <span
              ref={(node) => setNode(`gap:${line}`, node)}
              aria-hidden
              className="h-6 min-w-1 flex-1"
            />
            {sideNode(line, "right")}
          </div>
        ))}
      </div>
      {drag !== null &&
        // Out of the panel: a fixed box in it would take the place of the
        // panel as its origin.
        createPortal(
          <div
            ref={ghost}
            aria-hidden
            data-slot="row-field-ghost"
            className={cn(
              slotClass,
              "pointer-events-none fixed top-0 left-0 z-60 w-(--ghost-width) translate-x-(--ghost-x) translate-y-(--ghost-y) overflow-visible bg-popover text-xs text-foreground shadow-md ring-1 ring-muted-foreground",
              drag.out && "*:data-field:opacity-55",
            )}
            style={
              {
                "--ghost-width": `${drag.width}px`,
                "--ghost-x": `${drag.at.x - drag.grip.x}px`,
                "--ghost-y": `${drag.at.y - drag.grip.y}px`,
              } as React.CSSProperties
            }
          >
            <Field field={drag.field} {...sample} />
            {drag.out && (
              <span className="absolute top-7 left-0 rounded-sm bg-popover px-1.5 py-px ring-1 ring-border">
                Remove
              </span>
            )}
          </div>,
          document.body,
        )}
      <DropdownMenu
        open={menu !== null}
        onOpenChange={(open) => {
          if (!open) setMenu(null)
        }}
      >
        <DropdownMenuContent
          anchor={anchor}
          className="w-auto min-w-38"
          finalFocus={() => nodes.current.get(focusKey.current ?? "") ?? true}
        >
          {lastMenu?.kind === "field" && (
            <FieldMenu
              field={lastMenu.field}
              full={set.full[lastMenu.field]}
              onFull={(full) =>
                change(lastMenu.field, {
                  ...set,
                  full: { ...set.full, [lastMenu.field]: full },
                })
              }
              onRemove={() => remove(lastMenu.field)}
            />
          )}
          {lastMenu?.kind === "add" && (
            <AddMenu
              {...lastMenu.choices}
              onPick={(field) => put(field, lastMenu.line, lastMenu.side)}
            />
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </DndContext>
  )
}

/** The two forms of a field, and the way out of the row. */
function FieldMenu({
  field,
  full,
  onFull,
  onRemove,
}: {
  field: RowField
  full: boolean
  onFull: (full: boolean) => void
  onRemove: () => void
}) {
  const own = rowFields.find(({ id }) => id === field)
  const forms = own?.forms ?? null
  return (
    <>
      <DropdownMenuGroup>
        <DropdownMenuLabel>{own?.label}</DropdownMenuLabel>
        {forms !== null && (
          <DropdownMenuRadioGroup
            value={full}
            onValueChange={(next: boolean) => onFull(next)}
          >
            {forms.map((form, index) => (
              <DropdownMenuRadioItem
                key={form}
                value={index === 1}
                closeOnClick
                data-command={`row-field-form-${form.toLowerCase()}`}
              >
                {form}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        )}
      </DropdownMenuGroup>
      {forms !== null && <DropdownMenuSeparator />}
      <DropdownMenuItem data-command="remove-row-field" onClick={onRemove}>
        Remove
      </DropdownMenuItem>
    </>
  )
}

/** The fields that do not show, and the ones that show in another place. */
function AddMenu({
  add,
  move,
  onPick,
}: Choices & { onPick: (field: RowField) => void }) {
  const part = (label: string, fields: typeof add) =>
    fields.length > 0 && (
      <DropdownMenuGroup>
        <DropdownMenuLabel>{label}</DropdownMenuLabel>
        {fields.map((field) => (
          <DropdownMenuItem
            key={field.id}
            data-command={`put-row-field-${field.id}`}
            onClick={() => onPick(field.id)}
          >
            {field.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuGroup>
    )
  return (
    <>
      {part("Add", add)}
      {add.length > 0 && move.length > 0 && <DropdownMenuSeparator />}
      {part("Move here", move)}
    </>
  )
}
