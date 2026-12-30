import { Popover } from "@base-ui/react/popover"
import {
  threadReferenceParts as parts,
  type SlashCommand,
  type ThreadReference as Reference,
} from "@jrnxf/tiller/chat/protocol"
import { useNavigate } from "@tanstack/react-router"
import { Editor, Node, type JSONContent } from "@tiptap/core"
import { history, redo, undo } from "@tiptap/pm/history"
import { keymap } from "@tiptap/pm/keymap"
import { EditorState, Selection } from "@tiptap/pm/state"
import { MessageSquareIcon } from "lucide-react"
import * as React from "react"

import { CommandRow, filterCommands, slashQuery } from "./command-menu"
import { fieldHeight } from "./composer-frame"
import { FileRow, fileText, useFileMatches, type FileMatch } from "./file-menu"
import { chipClass, chipTitle, linkText, pastedText } from "./thread-reference"
import { useThreadTitles } from "@/app/thread-list"
import { matchesKey } from "@/lib/keys"
import { cn } from "@/lib/utils"

// A single plain text block, including literal newlines. No HTML paste,
// formatting rules or block joins. A reference occupies one cursor position.
const extensions = [
  Node.create({ name: "doc", topNode: true, content: "paragraph" }),
  Node.create({
    name: "paragraph",
    content: "inline*",
    whitespace: "pre",
    renderHTML: () => ["p", 0],
    parseHTML: () => [{ tag: "p" }],
    addProseMirrorPlugins: () => [
      history(),
      keymap({ "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo }),
    ],
  }),
  Node.create({ name: "text", group: "inline" }),
  Node.create({
    name: "reference",
    inline: true,
    group: "inline",
    atom: true,
    selectable: false,
    addAttributes: () => ({ id: { default: null }, title: { default: null } }),
    renderText: ({ node }) => linkText(node.attrs as Reference),
    renderHTML({ node }) {
      const { id, title } = node.attrs as Reference
      return [
        "a",
        {
          class: chipClass,
          href: `/threads/${id}`,
          "data-reference": id,
          contenteditable: "false",
        },
        [
          "http://www.w3.org/2000/svg svg",
          {
            viewBox: "0 0 24 24",
            class: "size-3 shrink-0 text-muted-foreground",
            fill: "none",
            stroke: "currentColor",
            "stroke-width": 2,
            "aria-hidden": "true",
          },
          ["path", { d: "M4 3h16q2 0 2 2v12q0 2-2 2H7l-5 3V5q0-2 2-2Z" }],
        ],
        ["span", { class: "truncate" }, chipTitle(title)],
      ]
    },
  }),
]

function inline(text: string): JSONContent[] {
  return parts(text).map((part) =>
    typeof part === "string"
      ? { type: "text", text: part }
      : { type: "reference", attrs: part },
  )
}

function draft(text: string) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: inline(text) }],
  }
}

type Match = {
  /** A thread after `@`, or a command after a `/` at the start. */
  kind: "reference" | "command"
  query: string
  from: number
  to: number
}

function mention(editor: Editor): Match | null {
  const { empty, $from } = editor.state.selection
  if (!empty || !editor.isFocused) return null
  const before = $from.parent.textBetween(0, $from.parentOffset, "", "\uFFFC")
  const query = /(?:^|\s)@([^@\s\uFFFC]+)$/.exec(before)?.[1]
  return query === undefined
    ? null
    : {
        kind: "reference",
        query,
        from: $from.pos - query.length - 1,
        to: $from.pos,
      }
}

// The draft is one paragraph, so the text before the cursor in it is the
// text from the start of the draft.
function slash(editor: Editor): Match | null {
  const { empty, $from } = editor.state.selection
  if (!empty || !editor.isFocused) return null
  const before = $from.parent.textBetween(0, $from.parentOffset, "", "\uFFFC")
  const query = slashQuery(before)
  return query === null
    ? null
    : {
        kind: "command",
        query,
        from: $from.pos - query.length - 1,
        to: $from.pos,
      }
}

type Props = {
  fieldRef: React.RefObject<HTMLDivElement | null>
  value: string
  onChange(text: string): void
  submit(): void
  /** Queues the message (the `queue-message` key). Unset: the key submits. */
  queue?(): void
  disabled: boolean
  placeholder: string
  label: string
  phone: boolean
  autoFocus?: boolean
  addFiles?(files: File[]): void
  threadId?: string
  /** The rows of the slash menu. With none, `/` opens no menu. */
  commands?: readonly SlashCommand[]
  /** The files of the thread's folder for the @ list. With none, only threads show. */
  findFiles?(q: string, signal: AbortSignal): Promise<FileMatch[]>
  /** The folder of `findFiles`, for an editor whose folder can change. */
  filesFolder?: string
}

export function ThreadEditor(props: Props) {
  const {
    fieldRef,
    value,
    disabled,
    placeholder,
    label,
    phone,
    autoFocus,
    threadId,
  } = props
  const anchor = React.useRef<HTMLDivElement>(null)
  const editor = React.useRef<Editor | null>(null)
  // The last draft value the sync below applied, so a change of the @ list
  // state does not reset the editor when its text differs from the value.
  const synced = React.useRef<string | null>(null)
  const navigate = useNavigate()
  const titles = useThreadTitles()
  const menu = React.useId()
  const [match, setMatch] = React.useState<Match | null>(null)
  const [index, setIndex] = React.useState(0)
  const choices = React.useMemo(() => {
    if (!match || match.kind !== "reference" || disabled) return []
    const query = match.query.toLowerCase()
    const results: Reference[] = []
    for (const [id, title] of titles) {
      if (id === threadId || !title.toLowerCase().includes(query)) continue
      results.push({ id, title: chipTitle(title) })
      if (results.length === 50) break
    }
    return results
  }, [titles, match, disabled, threadId])
  const commands = React.useMemo(() => {
    if (!match || match.kind !== "command" || disabled) return []
    return filterCommands(props.commands ?? [], match.query)
  }, [props.commands, match, disabled])
  const files = useFileMatches(
    match?.kind === "reference" && !disabled ? match.query : null,
    props.findFiles,
    props.filesFolder,
  )
  const count = choices.length + files.length + commands.length
  const active = index < count ? index : 0
  const open = count > 0

  function pick(i: number) {
    if (!match || !editor.current) return
    const range = { from: match.from, to: match.to }
    const command = commands[i]
    const item = choices[i]
    const file = files[i - choices.length]
    if (command !== undefined) {
      editor.current.commands.insertContentAt(range, {
        type: "text",
        text: `/${command.name} `,
      })
    } else if (item !== undefined) {
      editor.current.commands.insertContentAt(range, {
        type: "reference",
        attrs: item,
      })
    } else if (file !== undefined) {
      editor.current.commands.insertContentAt(range, {
        type: "text",
        text: fileText(file),
      })
    } else return
    editor.current.view.focus()
    setMatch(null)
  }

  function handleKey(event: KeyboardEvent) {
    if (open && !event.shiftKey) {
      if (event.key === "Escape") {
        setMatch(null)
        return true
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        setIndex(
          (active + (event.key === "ArrowDown" ? 1 : -1) + count) % count,
        )
        return true
      }
      if (event.key === "Enter" || event.key === "Tab") {
        pick(active)
        return true
      }
    }
    if (event.key !== "Enter") return false
    if (event.shiftKey) {
      const view = editor.current?.view
      if (view) view.dispatch(view.state.tr.insertText("\n").scrollIntoView())
    } else if (props.queue && matchesKey(event, "queue-message")) props.queue()
    else props.submit()
    return true
  }

  // The editor lives for one thread. Keep its selection and undo stack when
  // a stream update changes the available commands or the list of titles.
  const current = React.useRef({ props, titles, handleKey, navigate })
  React.useLayoutEffect(() => {
    current.current = { props, titles, handleKey, navigate }
  })
  React.useLayoutEffect(() => {
    if (!anchor.current) return
    function insertText(data: DataTransfer, pos?: number) {
      if (current.current.props.disabled) return
      const text = data.getData("text/plain").replace(/\r\n?/g, "\n")
      if (!text) return
      const content = inline(
        pastedText(text, current.current.titles, location.origin),
      )
      if (pos === undefined) instance.commands.insertContent(content)
      else instance.commands.insertContentAt(pos, content)
    }
    const instance = new Editor({
      element: anchor.current,
      extensions,
      injectCSS: false,
      content: draft(current.current.props.value),
      editable: !current.current.props.disabled,
      editorProps: {
        attributes: {
          role: "textbox",
          "aria-label": label,
          "aria-multiline": "true",
          "data-slot": "input-group-control",
          class: cn(
            "max-h-48 w-full overflow-y-auto px-4 pt-3.5 pb-1 text-base leading-6 wrap-anywhere whitespace-pre-wrap outline-none pointer-fine:md:text-sm",
            fieldHeight(phone),
          ),
        },
        handleKeyDown: (_, event) =>
          !event.isComposing && current.current.handleKey(event),
        handleDOMEvents: {
          click: (_, event) => {
            if (!(event.target instanceof Element)) return false
            const id = event.target
              .closest("a[data-reference]")
              ?.getAttribute("data-reference")
            if (!id) return false
            event.preventDefault()
            void current.current.navigate({
              to: "/threads/$threadId",
              params: { threadId: id },
            })
            return true
          },
          paste: (_, event) => {
            const data = event.clipboardData
            if (!data) return false
            event.preventDefault()
            if (current.current.props.disabled) return true
            if (data.files.length > 0 && current.current.props.addFiles)
              current.current.props.addFiles(Array.from(data.files))
            else insertText(data)
            return true
          },
          drop: (view, event) => {
            const data = event.dataTransfer
            if (!data) return false
            // ComposerShell handles file drops as the event bubbles.
            if (data.files.length > 0) return true
            // A drag inside this editor is a move: ProseMirror deletes the source.
            if (view.dragging) return false
            event.preventDefault()
            const at = view.posAtCoords({
              left: event.clientX,
              top: event.clientY,
            })
            insertText(data, at?.pos)
            return true
          },
        },
      },
      onUpdate: ({ editor }) =>
        current.current.props.onChange(editor.getText()),
      onSelectionUpdate: ({ editor }) => {
        setMatch(slash(editor) ?? mention(editor))
        setIndex(0)
      },
      onBlur: () => setMatch(null),
    })
    editor.current = instance
    fieldRef.current = instance.view.dom as HTMLDivElement
    if (autoFocus) {
      // A kept draft goes on where its words end.
      const { state, view } = instance
      view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)))
      view.focus()
    }
    return () => {
      fieldRef.current = null
      editor.current = null
      instance.destroy()
    }
  }, [fieldRef, autoFocus, label, phone])

  React.useLayoutEffect(() => {
    const instance = editor.current
    if (!instance) return
    if (instance.isEditable === disabled) instance.setEditable(!disabled, false)
    const dom = instance.view.dom
    dom.setAttribute("aria-disabled", String(disabled))
    dom.setAttribute("aria-placeholder", placeholder)
    if (open) {
      dom.setAttribute("aria-expanded", "true")
      dom.setAttribute("aria-haspopup", "listbox")
      dom.setAttribute("aria-controls", menu)
      dom.setAttribute("aria-activedescendant", `${menu}-${active}`)
      document
        .getElementById(`${menu}-${active}`)
        ?.scrollIntoView({ block: "nearest" })
    } else {
      dom.removeAttribute("aria-expanded")
      dom.removeAttribute("aria-haspopup")
      dom.removeAttribute("aria-controls")
      dom.removeAttribute("aria-activedescendant")
    }
    // Send and Take back replace the draft, including its undo history.
    if (synced.current !== value && instance.getText() !== value) {
      const { schema, plugins } = instance.state
      const doc = schema.nodeFromJSON(draft(value))
      instance.view.updateState(
        EditorState.create({ doc, selection: Selection.atEnd(doc), plugins }),
      )
      setMatch(null)
    }
    synced.current = value
  }, [value, disabled, open, menu, active, placeholder])

  return (
    <div
      className="relative w-full min-w-0 aria-disabled:opacity-50"
      aria-disabled={disabled}
    >
      {!value && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-4 top-3.5 truncate text-base leading-6 text-muted-foreground/80 pointer-fine:md:text-sm"
        >
          {placeholder}
        </span>
      )}
      <div ref={anchor} />
      <Popover.Root
        open={open}
        onOpenChange={(next) => {
          if (!next) setMatch(null)
        }}
      >
        <Popover.Portal>
          <Popover.Positioner
            anchor={anchor}
            side="top"
            align="start"
            sideOffset={6}
            className="z-50"
          >
            <Popover.Popup
              initialFocus={false}
              finalFocus={false}
              className={cn(
                "rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10",
                commands.length > 0 || files.length > 0
                  ? "w-[min(32rem,calc(100vw-2rem))]"
                  : "w-72",
              )}
            >
              <div
                role="listbox"
                aria-label={
                  commands.length > 0
                    ? "Commands"
                    : files.length > 0
                      ? "Threads and files"
                      : "Threads"
                }
                id={menu}
                data-slot={commands.length > 0 ? "command-menu" : undefined}
                className="max-h-56 overflow-y-auto"
              >
                {commands.map((command, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={command.name}
                    id={`${menu}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setIndex(i)}
                    onClick={() => pick(i)}
                  >
                    <CommandRow command={command} />
                  </button>
                ))}
                {choices.map((item, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={item.id}
                    id={`${menu}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setIndex(i)}
                    onClick={() => pick(i)}
                  >
                    <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.title}</span>
                  </button>
                ))}
                {files.map((file, j) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={file.path}
                    id={`${menu}-${choices.length + j}`}
                    role="option"
                    aria-selected={choices.length + j === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setIndex(choices.length + j)}
                    onClick={() => pick(choices.length + j)}
                  >
                    <FileRow file={file} />
                  </button>
                ))}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
