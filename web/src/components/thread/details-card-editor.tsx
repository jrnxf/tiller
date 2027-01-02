// The edit mode of the details card (thread screens spec 5.18): each line of
// the card is a slot, in the card itself. A drag moves a line in its part, a
// drag out of the card removes it, and a drag of a part name moves the part.
// The menus do the same with the keyboard, as in the editor of a sidebar row.
import {
  DndContext,
  PointerSensor,
  useDraggable,
  useSensor,
  useSensors,
  type DragStartEvent,
} from "@dnd-kit/core"
import { type ThreadRow } from "@jrnxf/tiller/chat/client"
import { GripVerticalIcon, PlusIcon } from "lucide-react"
import * as React from "react"
import { createPortal } from "react-dom"

import { CardLineView, type CardFacts } from "./details-card-lines"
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
import {
  DRAG_SLIDE_MS,
  isOut,
  MENU_SLIDE_MS,
  useSlots,
} from "@/hooks/use-slots"
import {
  cardLines,
  cardParts,
  firstCard,
  lineOf,
  putLine,
  putPart,
  sameCard,
  spareLines,
  type CardLayout,
  type CardLine,
  type CardPart,
  type CardPlace,
} from "@/lib/details-card"
import { openLayer } from "@/lib/shortcut"
import { cn } from "@/lib/utils"

const none = () => undefined

/** The facts of the thread, with a made up one for each that it has not. */
function withSample(facts: CardFacts, now: number): CardFacts {
  const at = now - 4.5 * 60_000
  const child: ThreadRow = {
    id: "sample",
    title: "Child thread",
    runner: "sample",
    seq: 1,
    state: "waiting",
    needsYou: true,
    firstAt: at,
    startedAt: at,
    lastAt: at,
    stateSince: at,
    model: "sample",
    permissionMode: "default",
    archived: false,
    provider: "claude",
    place: {},
  }
  const meter = { value: "40%", share: 0.4, tone: null, more: "" }
  const { branch, kids, servers } = facts
  return {
    ...facts,
    branch: {
      name: branch?.name ?? "fix/typo",
      more: "",
      onCopy: null,
      changes: branch?.changes ?? {
        added: 42,
        removed: 8,
        more: "",
        onOpen: none,
      },
    },
    pr: facts.pr ?? {
      number: 128,
      title: "",
      url: null,
      word: "Ready",
      tone: "pass",
      checks: ["passed", "passed", "passed"],
      others: 0,
    },
    servers:
      servers !== null && servers.list.length > 0
        ? servers
        : { list: [{ port: 5173, command: "bun run dev" }], linked: false },
    folder: facts.folder ?? { text: "projects/app", path: "" },
    kids: {
      needs: kids !== null && kids.needs.length > 0 ? kids.needs : [child],
      all: kids !== null && kids.all.length > 0 ? kids.all : [child],
      onAll: none,
    },
    context: facts.context ?? { ...meter, label: "Context" },
    limits:
      facts.limits.length > 0
        ? facts.limits
        : [
            { ...meter, label: "5h" },
            { ...meter, label: "Week" },
          ],
    model: facts.model ?? "Model name",
    spent: {
      money: facts.spent?.money ?? "$0.84",
      steps: facts.spent?.steps ?? "12 steps",
    },
  }
}

const partName = (part: CardPart): string =>
  cardParts.find(({ id }) => id === part)?.label ?? part

type Held = { kind: "line"; line: CardLine } | { kind: "part"; part: CardPart }

const lineKey = (line: CardLine) => `line:${line}`
const partKey = (part: CardPart) => `part:${part}`
const addKey = (place: CardPlace) => `add:${place}`
const keyOf = (held: Held) =>
  held.kind === "line" ? lineKey(held.line) : partKey(held.part)

const heldBy = (key: string): Held | null => {
  const line = cardLines.find(({ id }) => lineKey(id) === key)
  if (line !== undefined) return { kind: "line", line: line.id }
  const part = cardParts.find(({ id }) => partKey(id) === key)
  return part === undefined ? null : { kind: "part", part: part.id }
}

const slotClass = "block w-full overflow-hidden rounded-md px-1.5 text-left"
const pressClass =
  "cursor-grab touch-none outline-none select-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-expanded:bg-accent"

/** A line or a part name: a click opens its menu, and a drag moves it. */
function Slot({
  id,
  label,
  command,
  open,
  setNode,
  onOpen,
  className,
  children,
}: {
  id: string
  label: string
  /** The stable logical id. */
  command: string
  open: boolean
  setNode: (key: string, node: HTMLElement | null) => void
  onOpen: (anchor: HTMLElement) => void
  className: string
  children: React.ReactNode
}) {
  const { listeners, setNodeRef } = useDraggable({ id })
  return (
    <button
      ref={(node) => {
        setNodeRef(node)
        setNode(id, node)
        return () => {
          setNodeRef(null)
          setNode(id, null)
        }
      }}
      type="button"
      data-command={command}
      aria-label={`Change ${label}`}
      aria-haspopup="menu"
      aria-expanded={open}
      {...listeners}
      onClick={(event) => onOpen(event.currentTarget)}
      className={cn(pressClass, className)}
    >
      {children}
    </button>
  )
}

/** The offsets leave out the slides, which are transforms. */
const indexAt = (others: readonly (HTMLElement | undefined)[], y: number) =>
  others.filter(
    (node) => node !== undefined && y > node.offsetTop + node.offsetHeight / 2,
  ).length

/** "Move up" and "Move down" of a list, and what each one does. */
const moves = <T,>(list: readonly T[], item: T, put: (to: number) => void) => {
  const at = list.indexOf(item)
  return (
    list.length > 1 && (
      <>
        <DropdownMenuItem
          data-command="move-card-slot-up"
          disabled={at === 0}
          onClick={() => put(at - 1)}
        >
          Move up
        </DropdownMenuItem>
        <DropdownMenuItem
          data-command="move-card-slot-down"
          disabled={at === list.length - 1}
          onClick={() => put(at + 1)}
        >
          Move down
        </DropdownMenuItem>
      </>
    )
  )
}

/** The choices of a "+" menu stay while it fades out. */
type OpenMenu =
  | Held
  | { kind: "add"; place: CardPlace; lines: readonly CardLine[] }

export function DetailsCardEditor({
  layout,
  facts: live,
  onLayout,
  onDone,
}: {
  layout: CardLayout
  facts: CardFacts
  onLayout: (layout: CardLayout) => void
  onDone: () => void
}) {
  const [now] = React.useState(() => Date.now())
  const facts = withSample(live, now)
  const { nodes, keep, setNode } = useSlots()
  const box = React.useRef<HTMLDivElement>(null)
  const ghost = React.useRef<HTMLDivElement>(null)
  const boxes = React.useRef(new Map<CardPart, HTMLElement>())
  const done = React.useRef<HTMLButtonElement>(null)
  React.useLayoutEffect(() => done.current?.focus(), [])

  // --- The drag ---------------------------------------------------------------
  const [drag, setDrag] = React.useState<{
    held: Held
    /** The layout before the drag, for a cancel. */
    start: CardLayout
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

  // Escape in the card ends the edit, and the turn goes on.
  const onEscape = React.useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || dragging) return
    if (box.current?.contains(document.activeElement) !== true) return
    if (document.querySelector(openLayer) !== null) return
    event.preventDefault()
    event.stopPropagation()
    onDone()
  })
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => onEscape(event)
    window.addEventListener("keydown", onKey, true)
    return () => window.removeEventListener("keydown", onKey, true)
  }, [])

  const onPointer = React.useEffectEvent((event: PointerEvent) => {
    const node = box.current
    if (drag === null || node === null) return
    const { clientX: x, clientY: y } = event
    if (ghost.current !== null) {
      const { style } = ghost.current
      style.setProperty("--ghost-x", `${x - drag.grip.x}px`)
      style.setProperty("--ghost-y", `${y - drag.grip.y}px`)
    }
    const rect = node.getBoundingClientRect()
    const { held } = drag
    const out = held.kind === "line" && isOut(rect, x, y)
    if (out !== drag.out) setDrag({ ...drag, at: { x, y }, out })
    const from = y - rect.top
    const next =
      held.kind === "part"
        ? putPart(
            layout,
            held.part,
            indexAt(
              layout.order
                .filter((part) => part !== held.part)
                .map((part) => boxes.current.get(part)),
              from,
            ),
          )
        : putLine(
            layout,
            held.line,
            out
              ? null
              : indexAt(
                  layout.lines[lineOf(held.line).place]
                    .filter((line) => line !== held.line)
                    .map((line) => nodes.current.get(lineKey(line))),
                  from,
                ),
          )
    if (sameCard(next, layout)) return
    keep(DRAG_SLIDE_MS)
    onLayout(next)
  })
  React.useEffect(() => {
    if (!dragging) return
    const move = (event: PointerEvent) => onPointer(event)
    window.addEventListener("pointermove", move, { passive: true })
    return () => window.removeEventListener("pointermove", move)
  }, [dragging])

  const onDragStart = ({ active, activatorEvent }: DragStartEvent) => {
    const held = heldBy(String(active.id))
    const slot = nodes.current.get(String(active.id))
    if (
      held === null ||
      slot === undefined ||
      !(activatorEvent instanceof PointerEvent)
    ) {
      return
    }
    const { clientX: x, clientY: y, pointerId } = activatorEvent
    // A removed slot leaves the page while the drag goes on, so the box keeps
    // the pointer.
    try {
      box.current?.setPointerCapture(pointerId)
    } catch {
      // The pointer is up already.
    }
    const rect = slot.getBoundingClientRect()
    setMenu(null)
    setDrag({
      held,
      start: layout,
      width: rect.width,
      grip: { x: x - rect.left, y: y - rect.top },
      at: { x, y },
      out: false,
    })
  }
  const dropped = React.useRef<Held | null>(null)
  const endDrag = (back: boolean) => {
    if (drag === null) return
    if (back && !sameCard(layout, drag.start)) {
      keep(DRAG_SLIDE_MS)
      onLayout(drag.start)
    }
    dropped.current = drag.held
    setDrag(null)
  }
  React.useLayoutEffect(() => {
    const held = dropped.current
    if (dragging || held === null) return
    dropped.current = null
    // A removed line has no slot: its "+" gets the focus.
    const node =
      nodes.current.get(keyOf(held)) ??
      (held.kind === "line"
        ? nodes.current.get(addKey(lineOf(held.line).place))
        : undefined)
    node?.focus({ preventScroll: true })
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
    focusKey.current = next.kind === "add" ? addKey(next.place) : keyOf(next)
    setMenu(next)
    setLastMenu(next)
  }
  const change = (next: CardLayout, top: string | null = null) => {
    keep(MENU_SLIDE_MS, top)
    onLayout(next)
  }
  const isOpen = (key: string) =>
    menu !== null && menu.kind !== "add" && keyOf(menu) === key

  const slotsOf = (place: CardPlace) => {
    const spare = spareLines(layout, place)
    return (
      <div className="-mx-1.5 flex flex-col items-start gap-0.75">
        {layout.lines[place].map((line) => {
          const held =
            drag?.held.kind === "line" && drag.held.line === line && !drag.out
          return (
            <Slot
              key={line}
              id={lineKey(line)}
              label={lineOf(line).label}
              command={`card-line-${line}`}
              open={isOpen(lineKey(line))}
              setNode={setNode}
              onOpen={(node) => openMenu({ kind: "line", line }, node)}
              className={cn(
                slotClass,
                held
                  ? "opacity-35 outline-1 -outline-offset-1 outline-muted-foreground outline-dashed"
                  : "inset-ring inset-ring-border",
              )}
            >
              <CardLineView
                line={line}
                form={layout.forms[line] ?? 0}
                facts={facts}
                still
              />
            </Slot>
          )
        })}
        {spare.length > 0 && (
          <button
            ref={(node) => setNode(addKey(place), node)}
            type="button"
            data-command={`add-card-line-${place}`}
            aria-label={`Add a line to ${place === "foot" ? "the last line" : partName(place)}`}
            aria-haspopup="menu"
            aria-expanded={menu?.kind === "add" && menu.place === place}
            title="Add a line"
            onClick={(event) =>
              openMenu(
                { kind: "add", place, lines: spare },
                event.currentTarget,
              )
            }
            className="flex h-6 w-full items-center justify-center rounded-md border border-dashed border-input text-muted-foreground outline-none hover:border-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset aria-expanded:bg-accent"
          >
            <PlusIcon aria-hidden className="size-3" />
          </button>
        )}
      </div>
    )
  }

  const menuOf = (shown: OpenMenu) => {
    if (shown.kind === "add") {
      return (
        <DropdownMenuGroup>
          <DropdownMenuLabel>Add</DropdownMenuLabel>
          {shown.lines.map((line) => (
            <DropdownMenuItem
              key={line}
              data-command={`put-card-line-${line}`}
              onClick={() => {
                focusKey.current = lineKey(line)
                change(putLine(layout, line, layout.lines[shown.place].length))
              }}
            >
              {lineOf(line).label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      )
    }
    if (shown.kind === "part") {
      return (
        <DropdownMenuGroup>
          <DropdownMenuLabel>{partName(shown.part)}</DropdownMenuLabel>
          {moves(layout.order, shown.part, (to) =>
            change(putPart(layout, shown.part, to), partKey(shown.part)),
          )}
        </DropdownMenuGroup>
      )
    }
    const { line } = shown
    const { label, forms, place } = lineOf(line)
    return (
      <>
        <DropdownMenuGroup>
          <DropdownMenuLabel>{label}</DropdownMenuLabel>
          {forms !== undefined && (
            <DropdownMenuRadioGroup
              value={layout.forms[line] ?? 0}
              onValueChange={(form: number) =>
                change({
                  ...layout,
                  forms: { ...layout.forms, [line]: form },
                })
              }
            >
              {forms.map((form, index) => (
                <DropdownMenuRadioItem
                  key={form}
                  value={index}
                  closeOnClick
                  data-command={`card-line-form-${String(index)}`}
                >
                  {form}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          )}
        </DropdownMenuGroup>
        {forms !== undefined && <DropdownMenuSeparator />}
        {moves(layout.lines[place], line, (to) =>
          change(putLine(layout, line, to), lineKey(line)),
        )}
        <DropdownMenuItem
          data-command="remove-card-line"
          onClick={() => {
            focusKey.current = addKey(place)
            change(putLine(layout, line, null))
          }}
        >
          Remove
        </DropdownMenuItem>
      </>
    )
  }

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
        aria-label="Card layout"
        data-slot="details-card-editor"
        className={cn(
          "relative",
          dragging && "cursor-grabbing **:cursor-grabbing",
        )}
      >
        <div className="flex h-10 items-center gap-3 border-b px-3.5">
          <span className="font-medium">Card layout</span>
          <button
            type="button"
            data-command="reset-card-layout"
            disabled={sameCard(layout, firstCard)}
            onClick={() => {
              change(firstCard)
              done.current?.focus()
            }}
            className="ml-auto rounded-sm text-muted-foreground underline underline-offset-2 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 disabled:invisible"
          >
            Reset
          </button>
          <button
            ref={done}
            type="button"
            data-command="done-card-layout"
            onClick={onDone}
            className="rounded-sm font-medium outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            Done
          </button>
        </div>
        {layout.order.map((part) => (
          <div
            key={part}
            ref={(node) => {
              if (node === null) boxes.current.delete(part)
              else boxes.current.set(part, node)
            }}
            data-part={part}
            className="flex flex-col gap-1 border-b px-3.5 pt-2 pb-2.5"
          >
            <Slot
              id={partKey(part)}
              label={`the part ${partName(part)}`}
              command={`card-part-${part}`}
              open={isOpen(partKey(part))}
              setNode={setNode}
              onOpen={(node) => openMenu({ kind: "part", part }, node)}
              className={cn(
                "-ml-1.5 flex h-5 items-center gap-1 self-start rounded-sm pr-1.5 pl-0.5 text-xs font-medium text-muted-foreground",
                drag?.held.kind === "part" &&
                  drag.held.part === part &&
                  "opacity-35",
              )}
            >
              <GripVerticalIcon aria-hidden className="size-3" />
              {partName(part)}
            </Slot>
            {slotsOf(part)}
          </div>
        ))}
        <div className="px-3.5 py-2">{slotsOf("foot")}</div>
      </div>
      {drag !== null &&
        createPortal(
          <div
            ref={ghost}
            aria-hidden
            data-slot="card-ghost"
            className={cn(
              // oxlint-disable-next-line shadcn/no-arbitrary-values -- the text of the card, as in its frame
              "pointer-events-none fixed top-0 left-0 z-60 w-(--ghost-width) translate-x-(--ghost-x) translate-y-(--ghost-y) rounded-md bg-popover px-1.5 text-[12.5px] leading-4.5 text-popover-foreground num shadow-md ring-1 ring-muted-foreground",
              drag.held.kind === "part" &&
                "flex h-5 items-center px-2 text-xs font-medium whitespace-nowrap",
            )}
            style={
              {
                "--ghost-width": `${drag.width}px`,
                "--ghost-x": `${drag.at.x - drag.grip.x}px`,
                "--ghost-y": `${drag.at.y - drag.grip.y}px`,
              } as React.CSSProperties
            }
          >
            {drag.held.kind === "part" ? (
              partName(drag.held.part)
            ) : (
              <div className={cn(drag.out && "opacity-55")}>
                <CardLineView
                  line={drag.held.line}
                  form={layout.forms[drag.held.line] ?? 0}
                  facts={facts}
                  still
                />
              </div>
            )}
            {drag.out && (
              <span className="absolute top-full left-0 mt-1 rounded-sm bg-popover px-1.5 py-px text-xs ring-1 ring-border">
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
          {lastMenu !== null && menuOf(lastMenu)}
        </DropdownMenuContent>
      </DropdownMenu>
    </DndContext>
  )
}
