import { Popover } from "@base-ui/react/popover"
import {
  fileLink,
  messageParts as parts,
  type FileReference,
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
import { createPortal } from "react-dom"

import { CommandRow, filterCommands, slashQuery } from "./command-menu"
import { fieldHeight } from "./composer-frame"
import {
  draftViewFile,
  stateOf,
  type DraftFile,
  type DraftFiles,
} from "./draft-files"
import { FileChip } from "./file-chip"
import { FileRow, fileText, useFileMatches, type FileMatch } from "./file-menu"
import { useFileViewer } from "./file-viewer"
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

/** The place of a file in the text: React draws its chip in `dom`. */
type ChipPlace = FileReference & { id: string; dom: HTMLElement }

/** The name of a file in the text, at one cursor position. */
function fileNode(mount: (place: ChipPlace) => () => void) {
  return Node.create({
    name: "file",
    inline: true,
    group: "inline",
    atom: true,
    selectable: false,
    addAttributes: () => ({ file: { default: null }, name: { default: null } }),
    renderText: ({ node }) => fileLink(node.attrs as FileReference),
    renderHTML: ({ node }) => ["span", (node.attrs as FileReference).name],
    addNodeView:
      () =>
      ({ node }) => {
        const dom = document.createElement("span")
        dom.contentEditable = "false"
        return {
          dom,
          destroy: mount({
            id: crypto.randomUUID(),
            dom,
            ...(node.attrs as FileReference),
          }),
          ignoreMutation: () => true,
          // The chip is a button: its clicks and its keys are not text. A
          // drop on it is one on the field.
          stopEvent: ({ type }) => !/^(drag|drop)/.test(type),
        }
      },
  })
}

const chipNode = ({ key, name }: DraftFile): JSONContent => ({
  type: "file",
  attrs: { file: key, name },
})

/** A name is a chip only for a file of this draft. */
function inline(text: string, files: DraftFiles | undefined): JSONContent[] {
  return parts(text).map((part) => {
    if (typeof part === "string") return { type: "text", text: part }
    if (!("file" in part)) return { type: "reference", attrs: part }
    const file = files?.find(part.file)
    return file === undefined
      ? { type: "text", text: part.name }
      : chipNode(file)
  })
}

function draft(text: string, files: DraftFiles | undefined) {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: inline(text, files) }],
  }
}

/** The files that the text names. */
function namedIn({ state }: Editor): ReadonlySet<string> {
  const ids = new Set<string>()
  state.doc.descendants((node) => {
    if (node.type.name === "file") ids.add((node.attrs as FileReference).file)
  })
  return ids
}

/** What the host does to the text of the field. */
export type EditorHandle = {
  /** Focuses the field, with the caret where it was, or at the end. */
  focus(): void
  /** Names the files at the caret. */
  insertFiles(files: readonly DraftFile[]): void
  /** Takes each name of a file out of the text. */
  removeFile(key: string): void
  /**
   * Puts text before the text of the field. The caret, the selection and the
   * undo of the owner stay with the words that they had.
   */
  prepend(text: string): void
  /** Runs `then` at once, or after the letters that an input method composes. */
  afterComposing(then: () => void): void
}

/** ProseMirror reads the composed letters 20 ms after the end. */
const COMPOSED_MS = 50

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

const FILE_MARK = "\uE000"
const LEADING_FILES = /^\s*(?:\uE000\s*)+/

// The draft is one paragraph, so the text before the cursor in it is the
// text from the start of the draft.
function slash(editor: Editor): Match | null {
  const { empty, $from } = editor.state.selection
  if (!empty || !editor.isFocused) return null
  // The names of files before a command do not count: `message` of
  // ./draft-files.tsx leaves them out.
  const before = $from.parent
    .textBetween(0, $from.parentOffset, "", (node) =>
      node.type.name === "file" ? FILE_MARK : "\uFFFC",
    )
    .replace(LEADING_FILES, "")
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
  /**
   * Takes an Esc that no list of the editor took. Gives true when it did
   * something with it.
   */
  escape?(event: KeyboardEvent): boolean
  disabled: boolean
  placeholder: string
  label: string
  phone: boolean
  autoFocus?: boolean
  addFiles?(files: File[]): void
  /** The files of the draft, which the text names. */
  files?: DraftFiles
  handleRef?: React.Ref<EditorHandle>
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
  // The row that the owner moved to, by its key: the files come a moment after
  // the threads, and must not put another row under Enter.
  const [moved, setMoved] = React.useState<string | null>(null)
  const view = useFileViewer()
  const draftFiles = props.files
  const [chips, setChips] = React.useState<readonly ChipPlace[]>([])
  // The files that the text named after its last change.
  const named = React.useRef<ReadonlySet<string>>(new Set())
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
  const matches = useFileMatches(
    match?.kind === "reference" && !disabled ? match.query : null,
    props.findFiles,
    props.filesFolder,
  )
  // The files come first: the owner types a file name after `@`, as in Claude Code.
  const rows = [
    ...commands.map(({ name }) => name),
    ...matches.map(({ path }) => path),
    ...choices.map(({ id }) => id),
  ]
  const count = rows.length
  const active = moved === null ? 0 : Math.max(0, rows.indexOf(moved))
  const open = count > 0

  function pick(i: number) {
    if (!match || !editor.current) return
    const range = { from: match.from, to: match.to }
    const command = commands[i]
    const file = matches[i]
    const item = choices[i - matches.length]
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
    if (event.key === "Escape") {
      // The files of an `@` come late: the press is for the list that is
      // about to show, too.
      if (match !== null && (open || match.kind === "reference")) {
        setMatch(null)
        return true
      }
      return props.escape?.(event) ?? false
    }
    if (open && !event.shiftKey) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        const next =
          (active + (event.key === "ArrowDown" ? 1 : -1) + count) % count
        setMoved(rows[next] ?? null)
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
        current.current.props.files,
      )
      if (pos === undefined) instance.commands.insertContent(content)
      else instance.commands.insertContentAt(pos, content)
    }
    const instance = new Editor({
      element: anchor.current,
      extensions: [
        ...extensions,
        fileNode((place) => {
          setChips((all) => [...all, place])
          return () => setChips((all) => all.filter((one) => one !== place))
        }),
      ],
      injectCSS: false,
      content: draft(current.current.props.value, current.current.props.files),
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
      onUpdate: ({ editor }) => {
        const before = named.current
        const now = namedIn(editor)
        named.current = now
        const gone = [...before].filter((key) => !now.has(key))
        const back = [...now].filter((key) => !before.has(key))
        if (gone.length > 0 || back.length > 0)
          current.current.props.files?.named({ gone, back })
        current.current.props.onChange(editor.getText())
      },
      onSelectionUpdate: ({ editor }) => {
        setMatch(slash(editor) ?? mention(editor))
        setMoved(null)
      },
      onBlur: () => setMatch(null),
    })
    // A file goes in at the caret, also before the first focus.
    const { state } = instance
    instance.view.dispatch(state.tr.setSelection(Selection.atEnd(state.doc)))
    named.current = namedIn(instance)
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
      const doc = schema.nodeFromJSON(draft(value, current.current.props.files))
      instance.view.updateState(
        EditorState.create({ doc, selection: Selection.atEnd(doc), plugins }),
      )
      named.current = namedIn(instance)
      setMatch(null)
    }
    synced.current = value
  }, [value, disabled, open, menu, active, placeholder])

  React.useImperativeHandle(
    props.handleRef,
    () => ({
      // The view puts the caret in place at once. A focus of the element does
      // it later, and a letter would land at the start of the draft.
      focus: () => editor.current?.view.focus(),
      insertFiles(added) {
        const instance = editor.current
        if (!instance || added.length === 0) return
        // A file never takes the place of the words that are selected.
        const { doc, selection } = instance.state
        const at = selection.to
        const text = (a: number, b: number) =>
          doc.textBetween(a, b, "", "\uFFFC")
        const space: JSONContent = { type: "text", text: " " }
        const content = added.flatMap((file, i) =>
          i === 0 ? [chipNode(file)] : [space, chipNode(file)],
        )
        // The paragraph starts at 1. A name never sticks to a word.
        if (at > 1 && !/\s/.test(text(at - 1, at))) content.unshift(space)
        const end = doc.content.size - 1
        if (at >= end || !/\s/.test(text(at, at + 1))) content.push(space)
        instance.commands.insertContentAt(at, content)
        // The focus on a phone opens the keyboard over the page.
        if (!phone) instance.view.focus()
      },
      removeFile(key) {
        const instance = editor.current
        if (!instance) return
        const { doc, tr } = instance.state
        const size = doc.content.size - 1
        doc.descendants((node, pos) => {
          if (node.type.name !== "file") return
          if ((node.attrs as FileReference).file !== key) return
          const after = pos + node.nodeSize
          // The space that came with the name goes too.
          const spaced =
            after < size && doc.textBetween(after, after + 1) === " "
          tr.delete(
            tr.mapping.map(pos),
            tr.mapping.map(after + (spaced ? 1 : 0)),
          )
        })
        if (tr.docChanged) instance.view.dispatch(tr)
      },
      prepend(text) {
        const instance = editor.current
        if (!instance) return
        const { schema, tr } = instance.state
        const nodes = inline(text, current.current.props.files).map((node) =>
          schema.nodeFromJSON(node),
        )
        // The paragraph starts at 1. An undo of the owner takes back what the
        // owner did, and not this.
        instance.view.dispatch(
          tr.insert(1, nodes).setMeta("addToHistory", false),
        )
      },
      afterComposing(then) {
        const wait = () => {
          const view = editor.current?.view
          if (view?.composing !== true) {
            then()
            return
          }
          view.dom.addEventListener(
            "compositionend",
            () => setTimeout(wait, COMPOSED_MS),
            { once: true },
          )
        }
        wait()
      },
    }),
    [phone],
  )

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
      {chips.map((place) => {
        const file = draftFiles?.files.find((f) => f.key === place.file)
        if (draftFiles === undefined || file === undefined) return null
        return createPortal(
          <FileChip
            file={file}
            state={stateOf(file)}
            {...(file.problem === null ? {} : { reason: file.problem.text })}
            onClick={() => {
              if (file.problem?.gone === true) return
              if (file.problem !== null) draftFiles.retry(file.key)
              else
                view?.(
                  draftFiles.files.map(draftViewFile),
                  draftFiles.files.indexOf(file),
                )
            }}
          />,
          place.dom,
          place.id,
        )
      })}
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
                commands.length > 0 || matches.length > 0
                  ? "w-[min(32rem,calc(100vw-2rem))]"
                  : "w-72",
              )}
            >
              <div
                role="listbox"
                aria-label={
                  commands.length > 0
                    ? "Commands"
                    : matches.length > 0
                      ? "Files and threads"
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
                    onMouseMove={() => setMoved(command.name)}
                    onClick={() => pick(i)}
                  >
                    <CommandRow command={command} />
                  </button>
                ))}
                {matches.map((file, i) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={file.path}
                    id={`${menu}-${i}`}
                    role="option"
                    aria-selected={i === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setMoved(file.path)}
                    onClick={() => pick(i)}
                  >
                    <FileRow file={file} />
                  </button>
                ))}
                {choices.map((item, j) => (
                  <button
                    type="button"
                    tabIndex={-1}
                    key={item.id}
                    id={`${menu}-${matches.length + j}`}
                    role="option"
                    aria-selected={matches.length + j === active}
                    className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-ui aria-selected:bg-accent aria-selected:text-accent-foreground"
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => setMoved(item.id)}
                    onClick={() => pick(matches.length + j)}
                  >
                    <MessageSquareIcon className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate">{item.title}</span>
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
