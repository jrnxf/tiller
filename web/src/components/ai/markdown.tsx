import * as React from "react"
import remarkBreaks from "remark-breaks"
import {
  Block,
  type BlockProps,
  type Components,
  defaultRemarkPlugins,
  Streamdown,
  type StreamdownProps,
} from "streamdown"

import { cn } from "@/lib/utils"

type Plugins = NonNullable<StreamdownProps["rehypePlugins"]>

// A list prop replaces streamdown's own list, so its defaults (GFM) stay
// first.
const remarkPlugins = Object.values(defaultRemarkPlugins)
// An agent writes one item per line with no blank line between, as a chat
// reply does, so a single line break shows as a break, not a space. The
// plugin works on the tree, so the block split and the repair of open
// Markdown while a reply streams work on the text as before, and code keeps
// its own lines.
const remarkPluginsWithBreaks = [...remarkPlugins, remarkBreaks]

// The text comes from an agent, so the page loads nothing from it: an image
// shows its text, and a link opens in a new tab with no referrer. Raw HTML
// in the text stays text: with no rehype-raw in the plugins, streamdown
// turns it into text.
//
// A closed Mermaid block goes to DiagramContext, when the app gives one.
//
// Each element streamdown styles itself is a plain element here. Its own
// elements add copy and download buttons, a Shiki code view, Mermaid and a
// link dialog, and they need its Tailwind classes. The app keeps its own
// look (markdownProse) instead.
const components: Components = {
  img: ({ alt }) => (
    <span className="rounded-sm bg-muted px-1 py-0.5 text-xs text-muted-foreground">
      {alt ? `Image: ${alt}` : "Image"}
    </span>
  ),
  // A wide table scrolls on its own, so the page does not scroll sideways.
  table: ({ node: _node, ...props }) => (
    <div className="my-3 overflow-x-auto">
      <table {...props} />
    </div>
  ),
  a: ({ href, children }) => (
    <MarkdownLink href={href}>{children}</MarkdownLink>
  ),
  blockquote: "blockquote",
  code: "code",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  h4: "h4",
  h5: "h5",
  h6: "h6",
  hr: "hr",
  li: "li",
  ol: "ol",
  p: "p",
  pre: CodeOrDiagram,
  section: "section",
  strong: "strong",
  sub: "sub",
  sup: "sup",
  tbody: "tbody",
  td: "td",
  th: "th",
  thead: "thead",
  tr: "tr",
  ul: "ul",
}

/**
 * Opens a file that a link names. The app gives it where a file can open
 * (the shell, for a thread of this Mac: "Open in", desktop shell issue 17).
 * With no value, a link to a file stays a plain link.
 */
export const FileLinkContext = React.createContext<
  ((target: { path: string; line?: number }) => void) | null
>(null)

/**
 * Draws the code of a closed Mermaid block. `block` is its code block. The
 * app gives it (components/diagram), and it must load nothing from the text
 * either. With no value, the block stays code.
 */
export const DiagramContext = React.createContext<
  ((code: string, block: React.ReactNode) => React.ReactNode) | null
>(null)

/**
 * The file and line of a link that names a local path (`web/a.ts`,
 * `./a.ts:12`, `/abs/a.ts#L12`), or null for a link of a scheme, a link
 * in the page, or a network path.
 */
export function localPathOf(
  href: string | undefined,
): { path: string; line?: number } | null {
  if (href === undefined || href === "") return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return null
  if (href.startsWith("#") || href.startsWith("?") || href.startsWith("//")) {
    return null
  }
  let rest = href
  let line: number | undefined
  const anchor = /#L(\d+)(?:-L?\d+)?$/.exec(rest)
  if (anchor !== null) {
    line = Number(anchor[1])
    rest = rest.slice(0, anchor.index)
  } else {
    const colon = /:(\d+)(?::\d+)?$/.exec(rest)
    if (colon !== null) {
      line = Number(colon[1])
      rest = rest.slice(0, colon.index)
    }
  }
  rest = rest.replace(/[?#].*$/, "")
  let path: string
  try {
    path = decodeURIComponent(rest)
  } catch {
    return null
  }
  if (path === "" || path.includes("\0")) return null
  return line === undefined || line < 1 ? { path } : { path, line }
}

// A link in the page (a footnote) stays in the tab. A link to a file
// (`web/a.ts:12`) opens it through FileLinkContext, when the app gives one.
function MarkdownLink({
  href,
  children,
}: {
  href: string | undefined
  children?: React.ReactNode
}) {
  const openPath = React.useContext(FileLinkContext)
  if (href?.startsWith("#") === true) return <a href={href}>{children}</a>
  const local = openPath === null ? null : localPathOf(href)
  if (openPath !== null && local !== null) {
    return (
      <button
        type="button"
        data-slot="markdown-file-link"
        className="cursor-pointer text-left underline underline-offset-3"
        onClick={() => openPath(local)}
      >
        {children}
      </button>
    )
  }
  return (
    <a href={safeHref(href)} target="_blank" rel="noreferrer">
      {children}
    </a>
  )
}

// Streamdown's default rehype plugins are rehype-raw, rehype-sanitize and
// rehype-harden. Raw HTML must stay text, so rehype-raw is out. Sanitize and
// harden are out too: they drop the source lines that the review marks read,
// and with no raw HTML the tree holds only Markdown elements. The link
// component checks the address instead.
const none: Plugins = []

// The schemes a link may use: the list of react-markdown. Streamdown's
// urlTransform passes every address through, so a javascript: link must stop
// here. The URL parser reads the scheme as the browser does: it drops a tab
// or a newline inside it. An address with no scheme (a path or #anchor)
// takes the scheme of the base.
const safeSchemes = new Set([
  "http:",
  "https:",
  "irc:",
  "ircs:",
  "mailto:",
  "xmpp:",
])
function safeHref(href: string | undefined) {
  if (href === undefined || !URL.canParse(href, "https://base.invalid/")) {
    return undefined
  }
  const { protocol } = new URL(href, "https://base.invalid/")
  return safeSchemes.has(protocol) ? href : undefined
}

// The link above opens the page itself, so streamdown's link dialog is off.
const noLinkDialog = { enabled: false }

// A fence line opens or closes a fenced code block: up to 3 spaces, then
// 3 or more backticks or tildes.
const fence = /^ {0,3}(`{3,}|~{3,})/

/**
 * Drops the backticks at the end of streaming text when they open a code
 * span that holds no text yet. Remend closes a code span only when text
 * follows its backticks, so "960s (`" painted a bare "`" until the next
 * chunk came. Runs after remend's own inline code handler.
 */
function dropEmptyCodeSpan(text: string): string {
  const run = /`+$/.exec(text)
  if (run === null) return text
  const before = text.slice(0, run.index)
  // An odd run of backslashes escapes the first backtick, so it is text.
  if ((/\\*$/.exec(before)?.[0].length ?? 0) % 2 === 1) return text
  const lines = before.split("\n")
  // Inside a fenced code block, a backtick is code text.
  let fenced: string | null = null
  for (const line of lines) {
    const mark = fence.exec(line)?.[1]
    if (mark === undefined) continue
    if (fenced === null) fenced = mark
    else if (mark[0] === fenced[0] && mark.length >= fenced.length) {
      fenced = null
    }
  }
  if (fenced !== null) return text
  // Three or more backticks at the start of a line open a fence.
  const line = lines.at(-1) ?? ""
  if (run[0].length >= 3 && line.trim() === "") return text
  // A code span ends at a blank line, so only the last paragraph counts.
  const block = before.split(/\n[ \t]*\n/).at(-1) ?? ""
  // Walk the code spans of the paragraph. A run of n backticks opens a span,
  // and the next run of exactly n closes it.
  let open = 0
  for (const match of block.matchAll(/\\[\s\S]|`+/g)) {
    const mark = match[0]
    if (mark[0] === "\\") continue
    if (open === 0) open = mark.length
    else if (mark.length === open) open = 0
  }
  return open === 0 ? before : text
}
const remendOptions = {
  handlers: [{ name: "dropEmptyCodeSpan", handle: dropEmptyCodeSpan }],
}

// The look of rendered Markdown. The caller sets the size and the color of
// the text.
const markdownProse = cn(
  // Streamdown puts space between its blocks. The margins below do that.
  "space-y-0 wrap-break-word",
  "[&>*:first-child]:mt-0 [&>*:last-child]:mb-0",
  "[&_h1]:mt-6 [&_h1]:mb-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h1]:tracking-tight",
  "[&_h2]:mt-6 [&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-semibold",
  "[&_h3]:mt-5 [&_h3]:mb-2 [&_h3]:text-sm [&_h3]:font-semibold",
  "[&_li]:my-1 [&_ol]:my-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-3 [&_ul]:my-3 [&_ul]:list-disc [&_ul]:pl-5",
  "[&_li>ol]:my-1 [&_li>ul]:my-1",
  "[&_blockquote]:my-3 [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_blockquote]:text-muted-foreground",
  "[&_hr]:my-6",
  "[&_a]:underline [&_a]:underline-offset-3",
  "[&_:not(pre)>code]:rounded [&_:not(pre)>code]:bg-muted [&_:not(pre)>code]:px-1 [&_:not(pre)>code]:py-0.5 [&_:not(pre)>code]:font-mono [&_:not(pre)>code]:text-ui [&_:not(pre)>code]:leading-none",
  "[&_figure]:my-3",
  "[&_pre]:my-3 [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:border [&_pre]:bg-subtle [&_pre]:p-3 [&_pre]:font-mono [&_pre]:text-xs [&_pre]:leading-5",
  "[&_table]:w-full [&_table]:border-collapse [&_table]:text-ui",
  "[&_th]:border-b [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-muted-foreground",
  "[&_td]:border-b [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top",
)

// The few fields of a HTML syntax tree node that the caret reads.
type Node = {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: Node[]
}

// Elements that hold no text, so the caret goes after them, not in them.
const voids = new Set(["br", "hr", "img", "input"])

/**
 * A rehype plugin that puts the caret at the end of the last text: in the
 * last item of a list, the last cell of a table or the last line of code.
 */
function caretAtEnd() {
  return (tree: Node) => {
    let parent = tree
    for (;;) {
      const last = (parent.children ?? []).findLast(
        (child) => !(child.type === "text" && child.value?.trim() === ""),
      )
      if (last?.type !== "element" || voids.has(last.tagName ?? "")) break
      parent = last
    }
    parent.children = [
      ...(parent.children ?? []),
      {
        type: "element",
        tagName: "span",
        properties: { className: ["caret"], dataSlot: "caret" },
        children: [],
      },
    ]
  }
}

// Streamdown renders each block of the text on its own, so each block gets a
// caret at its end. Only the caret of the last block shows: the caret in the
// last top-level element, or a caret that is the last element itself. A
// custom block parse would find the last block, but streamdown then repairs
// the whole text again for each chunk, not only the new part.
const streamingPlugins = new WeakMap<Plugins, Plugins>()
function withCaret(plugins: Plugins): Plugins {
  let found = streamingPlugins.get(plugins)
  if (found === undefined) {
    found = [...plugins, caretAtEnd]
    streamingPlugins.set(plugins, found)
  }
  return found
}
const lastCaretOnly =
  "[&>:not(:last-child)_.caret]:hidden [&>.caret:not(:last-child)]:hidden"

const closingFence = /^ {0,3}(`{3,}|~{3,})[ \t]*$/

/**
 * The fences and the text of a block that is one fenced code block, open or
 * closed, or null for any other block. It reads only a fence at the start
 * of the line. Remark reads every other case.
 */
function fencedCode(content: string): {
  fences: string
  value: string
  /** The block is closed, holds a text, and its language is `mermaid`. */
  mermaid: boolean
} | null {
  if (content.includes("\r")) return null
  const lines = content.split("\n")
  const open = /^(`{3,}|~{3,})(.*)$/.exec(lines[0] ?? "")
  const mark = open?.[1]
  if (mark === undefined) return null
  // A backtick in the info string of a backtick fence makes it text.
  if (mark[0] === "`" && open?.[2]?.includes("`") === true) return null
  let end = lines.length
  for (let at = 1; at < lines.length; at++) {
    const close = closingFence.exec(lines[at] ?? "")?.[1]
    if (
      close !== undefined &&
      close[0] === mark[0] &&
      close.length >= mark.length
    ) {
      end = at
      break
    }
  }
  const closed = end < lines.length
  if (!closed) {
    // An open fence runs to the end of the text, less its last line end.
    if (lines.length > 1 && lines.at(-1) === "") end -= 1
  } else if (lines.slice(end + 1).some((line) => line.trim() !== "")) {
    return null
  }
  const value = lines.slice(1, end).join("\n")
  return {
    fences: `${lines[0] ?? ""}\n${mark}`,
    value,
    mermaid: closed && isMermaid(open?.[2]) && value.trim() !== "",
  }
}

const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/gm

/**
 * True when the text ends inside a fenced code block. Remend repairs no
 * Markdown there: it only drops one space at the end.
 */
function endsInCode(text: string): boolean {
  let open: string | null = null
  for (const [, mark = "", info = ""] of text.matchAll(fenceLine)) {
    if (open === null) {
      if (mark[0] !== "`" || !info.includes("`")) open = mark
    } else if (
      mark[0] === open[0] &&
      mark.length >= open.length &&
      info.trim() === ""
    ) {
      open = null
    }
  }
  return open !== null
}

// Which code blocks are a diagram: a fenced block with the language
// `mermaid`, and only when its fence is closed. The text of an open one still
// comes, and half a diagram does not parse.

type PlacedNode = Node & {
  position?: { start: { offset?: number }; end: { offset?: number } }
}

/** Whether the info string of a fence names the language `mermaid`. */
function isMermaid(info: string | undefined): boolean {
  return /^\s*mermaid(?:\s|$)/i.test(info ?? "")
}

/** Whether the source of a fenced block ends with its closing fence. */
function isClosed(source: string): boolean {
  const mark = /^(`{3,}|~{3,})/.exec(source)?.[1]
  const last = source.split("\n").slice(1).at(-1)
  if (mark === undefined || last === undefined) return false
  // In a list or a quote, each line has the marks of its parents first.
  const close = /^[\s>]*(`{3,}|~{3,})\s*$/.exec(last)?.[1]
  return (
    close !== undefined && close[0] === mark[0] && close.length >= mark.length
  )
}

function textOf(node: Node): string {
  return node.type === "text"
    ? (node.value ?? "")
    : (node.children ?? []).map(textOf).join("")
}

/**
 * The code of the `pre` element `node` when it is a closed Mermaid block, or
 * null. `source` is the Markdown that the positions of the tree count in.
 */
function mermaidBlock(node: unknown, source: string): string | null {
  const pre = node as PlacedNode | undefined
  const code = pre?.children?.find((child) => child.tagName === "code")
  const names = code?.properties?.className
  if (code === undefined || !Array.isArray(names)) return null
  if (!names.some((name) => /^language-mermaid$/i.test(String(name)))) {
    return null
  }
  const start = pre?.position?.start.offset
  const end = pre?.position?.end.offset
  if (start === undefined || end === undefined) return null
  if (!isClosed(source.slice(start, end))) return null
  const text = textOf(code).replace(/\n$/, "")
  return text.trim() === "" ? null : text
}

// The Markdown that the positions of the syntax tree count in.
const Source = React.createContext("")

/**
 * A code block that remark reads: one in a list or a quote, or each one of a
 * text with the plugins of a caller. A closed Mermaid block is a diagram.
 */
function CodeOrDiagram({
  node,
  ...props
}: React.ComponentProps<"pre"> & { node?: unknown }) {
  const source = React.useContext(Source)
  const draw = React.useContext(DiagramContext)
  const code = mermaidBlock(node, source)
  const block = <pre {...props} />
  return code === null || draw === null ? block : draw(code, block)
}

// The text of the code block that a TextBlock renders.
const CodeValue = React.createContext("")

// The code element of a fenced code block, with the text of CodeValue.
// Its children are what the rehype plugins added, such as the caret.
function CodeText({
  node: _node,
  children,
  ...props
}: React.ComponentProps<"code"> & { node?: unknown }) {
  const value = React.useContext(CodeValue)
  const parts = React.useMemo(() => codeParts(value), [value])
  return (
    <code {...props}>
      {parts.map((part, index) => (
        <CodePart key={index} text={part} />
      ))}
      {children}
    </code>
  )
}

// Lines of code in one part. The browser lays out each part on its own, so
// a new line of a streaming code block lays out only the last part.
const PART_LINES = 50

/** The text of a code block in parts of PART_LINES lines, each with its line end. */
function codeParts(value: string): string[] {
  if (value === "") return []
  const text = `${value}\n`
  const parts: string[] = []
  let start = 0
  while (start < text.length) {
    let end = start
    for (let line = 0; line < PART_LINES && end < text.length; line++) {
      end = text.indexOf("\n", end) + 1
    }
    parts.push(text.slice(start, end))
    start = end
  }
  return parts
}

const CodePart = React.memo(function CodePart({ text }: { text: string }) {
  return <span className="block">{text}</span>
})

/**
 * A block of the text. Streamdown parses the last block again for each
 * chunk, so a code block that streams cost more with each line: 68ms a
 * chunk at 2,000 lines, on a CPU 4 times slower. Here a fenced code block
 * goes to streamdown as its two fences only, so the plugins still style its
 * pre and add the caret, and its text comes through CodeValue with no parse.
 */
const TextBlock = React.memo(function TextBlock(props: BlockProps) {
  const code = React.useMemo(() => fencedCode(props.content), [props.content])
  const draw = React.useContext(DiagramContext)
  const components = React.useMemo(
    () => ({ ...props.components, code: CodeText, pre: "pre" as const }),
    [props.components],
  )
  if (code === null) {
    return (
      <Source.Provider value={props.content}>
        <Block {...props} />
      </Source.Provider>
    )
  }
  const block = (
    <CodeValue.Provider value={code.value}>
      <Block {...props} content={code.fences} components={components} />
    </CodeValue.Provider>
  )
  return code.mermaid && draw !== null ? draw(code.value, block) : block
})

// Words fade in over 300ms, in the 150 to 600ms range of the streaming
// survey. They start at 40% (sd-wordIn in index.css), not 0, so the first
// word of a text shows at once where the live step was.
const fadeInWords = { animation: "wordIn", duration: 300, sep: "word" } as const

const tableRow = /^ {0,3}\|/
const tableDivider = /^ {0,3}\|?(?:\s*:?-+:?\s*\|)+\s*(?::?-+:?\s*)?$/

/**
 * Holds back table text while it streams: a row with no line end yet, and a
 * header row until its divider row ends. So the pipes never show as text, and
 * the table grows one whole row at a time.
 */
export function holdPartialTableRow(text: string): string {
  const lines = text.split("\n")
  // The last line has no line end yet (it is "" when the text ends in one).
  const partial = lines.pop() ?? ""
  if (partial !== "" && !tableRow.test(partial)) return text
  let kept = text.length - partial.length
  let first = lines.length
  while (first > 0 && tableRow.test(lines[first - 1] ?? "")) first--
  const rows = lines.slice(first)
  if (rows.length >= 2 && tableDivider.test(rows[1] ?? "")) {
    return text.slice(0, kept)
  }
  for (const row of rows) kept -= row.length + 1
  return text.slice(0, kept)
}

/**
 * Markdown text from an agent, rendered with GitHub's extensions (tables,
 * task lists, strikethrough). It loads nothing from the text and renders no
 * raw HTML. A closed Mermaid block shows as a diagram.
 *
 * While `streaming`, streamdown closes the Markdown that is not finished
 * yet (an open `**`, a code fence or a link), so the text does not show
 * raw and then change, and a caret blinks at the end of the text.
 */
export function MarkdownText({
  text,
  streaming = false,
  static: whole = false,
  breaks = true,
  caret = true,
  fadeIn = false,
  rehypePlugins,
  className,
}: {
  text: string
  streaming?: boolean
  /**
   * A single line break shows as a break, as in a chat reply (the default).
   * Off for a Markdown file, whose soft wraps are spaces, as GitHub shows a
   * file.
   */
  breaks?: boolean
  /**
   * Renders the text as one tree, not one tree for each block, so a rehype
   * plugin sees the whole text and its line numbers.
   */
  static?: boolean
  rehypePlugins?: Plugins
  /** A caret blinks at the end of the text while it streams. */
  caret?: boolean
  /** New words fade in while the text streams. */
  fadeIn?: boolean
  className?: string
}) {
  const held = streaming ? holdPartialTableRow(text) : text
  // Inside a code block, the repair would scan the whole text for each
  // chunk and change nothing but one space at the end. A plugin of the
  // caller sees the text that remend gives, as before.
  const plain = rehypePlugins === undefined
  const skipRepair = streaming && plain && endsInCode(held)
  const shown =
    skipRepair && held.endsWith(" ") && !held.endsWith("  ")
      ? held.slice(0, -1)
      : held
  return (
    <Source.Provider value={shown}>
      <Streamdown
        mode={whole ? "static" : "streaming"}
        parseIncompleteMarkdown={streaming && !skipRepair}
        remend={remendOptions}
        remarkPlugins={breaks ? remarkPluginsWithBreaks : remarkPlugins}
        rehypePlugins={
          streaming && caret
            ? withCaret(rehypePlugins ?? none)
            : (rehypePlugins ?? none)
        }
        animated={fadeIn ? fadeInWords : undefined}
        isAnimating={streaming && fadeIn}
        components={components}
        // A plugin of the caller must see each code block.
        BlockComponent={plain ? TextBlock : undefined}
        controls={false}
        linkSafety={noLinkDialog}
        className={cn(
          markdownProse,
          streaming && caret && lastCaretOnly,
          className,
        )}
      >
        {shown}
      </Streamdown>
      {/* No text yet, so no block holds the caret. */}
      {streaming && caret && text === "" && (
        <span className="caret" data-slot="caret" />
      )}
    </Source.Provider>
  )
}
