import {
  ChevronRightIcon,
  DownloadIcon,
  FileCode2Icon,
  FileIcon,
  FileTextIcon,
  WrapTextIcon,
} from "lucide-react"
import * as React from "react"

import {
  useSuspenseAgentSource,
  useSuspenseAgentSourceFile,
} from "@/api/queries"
import { Button } from "@/components/ui/button"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipOverlay,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { loadHighlighter } from "@/lib/highlighter"
import { cn } from "@/lib/utils"

import type { ApiSourceFile } from "@platform/http/api-types"

/** Colored lines for the text, or null until the highlighter is ready. */
function useHighlighted(text: string | undefined, language: string | null) {
  const [result, setResult] = React.useState<{
    text: string
    language: string
    lines: React.ReactNode[][]
  } | null>(null)
  React.useEffect(() => {
    if (text === undefined || language === null) return
    let live = true
    void loadHighlighter(language).then((highlighter) => {
      if (live && highlighter) {
        setResult({ text, language, lines: highlighter.highlight(text).lines })
      }
    })
    return () => {
      live = false
    }
  }, [text, language])
  // Lines of an earlier text or language never show.
  if (result === null) return null
  return result.text === text && result.language === language
    ? result.lines
    : null
}

function download(path: string, text: string) {
  const url = URL.createObjectURL(
    new Blob([text], { type: "text/plain;charset=utf-8" }),
  )
  const link = document.createElement("a")
  link.href = url
  link.download = path.split("/").pop() ?? "file.txt"
  link.click()
  URL.revokeObjectURL(url)
}

function Action({
  label,
  children,
  className,
  ...props
}: React.ComponentProps<typeof Button> & { label: string }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={label}
            className={cn(
              "text-muted-foreground hover:text-foreground",
              className,
            )}
            {...props}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

// The widths of the lines of the skeleton, as a share of the line, in the
// rhythm of an agent file: imports, a gap, then an indented object.
const SKELETON_LINES = [
  "w-1/2",
  "w-2/5",
  "",
  "w-9/20",
  "w-3/10",
  "w-3/5",
  "w-9/20",
  "w-13/20",
  "w-2/5",
  "",
  "w-1/2",
  "w-1/3",
  "w-7/10",
  "w-11/20",
  "w-3/10",
  "w-1/8",
] as const

// The rows of the skeleton tree: nested or not, and the width of the name.
const SKELETON_ROWS = [
  [false, "w-18"],
  [false, "w-24"],
  [false, "w-16"],
  [false, "w-20"],
  [false, "w-22"],
  [false, "w-18"],
  [true, "w-26"],
] as const

// The tree, the header and the code share these classes with the skeleton,
// so the folder takes the place of the skeleton and nothing moves. The block
// fills the height of the tab. The tree and the code each scroll inside it,
// so the page itself does not scroll. When the tab is narrow, the tree is a
// short strip above the code.
const blockClass = "@container min-h-0 flex-1 rounded-xl bg-background"
const layoutClass =
  "grid min-h-0 flex-1 grid-cols-1 grid-rows-[auto_minmax(0,1fr)] @2xl:grid-cols-[clamp(10rem,var(--tree-width,15rem),50%)_minmax(0,1fr)] @2xl:grid-rows-[minmax(0,1fr)]"
const treeClass =
  "grid max-h-40 min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-px overflow-y-auto scrollbar-thin border-b p-1.5 @2xl:col-start-1 @2xl:row-start-1 @2xl:max-h-none @2xl:border-e @2xl:border-b-0"
const paneClass =
  "flex min-h-0 min-w-0 flex-col @2xl:col-start-2 @2xl:row-start-1"
// The drag handle sits on the edge of the tree, in the same grid cell, so it
// needs no width math. A narrow block stacks the tree, so it has no handle.
const handleClass =
  "relative z-10 col-start-1 row-start-1 hidden w-2 translate-x-1/2 cursor-col-resize justify-self-end outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:bg-ring focus-visible:after:bg-ring data-dragging:after:bg-ring @2xl:block"
const rowClass =
  "flex h-7 w-full min-w-0 items-center gap-1 rounded-md ps-1 pe-1.5 text-start text-ui text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 aria-current:bg-accent aria-current:text-foreground [&_svg]:size-3.5 [&_svg]:shrink-0"
// The overlay of a cut name copies the spacing of a row, so the name does not
// move when it opens.
const rowOverlayClass =
  "flex items-center gap-1 ps-1 pe-1.5 text-ui [&_svg]:size-3.5 [&_svg]:shrink-0"
const headerClass = "px-4 pt-3.5 pb-2.5"
const titleClass =
  "min-w-0 text-[0.9375rem] font-normal [&_svg:not([class*='size-'])]:size-4.5 *:[svg]:me-2.5"
const actionsClass = "me-0 gap-0.5 [&_svg:not([class*='size-'])]:size-4"
const codeClass = "px-4 pb-4 text-ui"

// The rows of a folder sit one step in from the folder row.
const nestedClass = "flex flex-col gap-px ps-2"

/** The block of the tab, for the folder and for its skeleton. */
function SourceBlock(props: React.ComponentProps<typeof CodeBlock>) {
  return <CodeBlock className={blockClass} {...props} />
}

function CodeSkeleton() {
  return (
    <div
      className={cn(
        codeClass,
        "grid content-start overflow-hidden pt-2 font-mono",
      )}
    >
      {SKELETON_LINES.map((width, index) => (
        <div key={index} className="flex h-lh items-center gap-3">
          <span className="flex w-6 shrink-0 justify-end">
            <Skeleton className="h-3 w-4 opacity-60" />
          </span>
          {width !== "" && <Skeleton className={cn("h-3", width)} />}
        </div>
      ))}
    </div>
  )
}

/** The header of the open file: its icon and path, then its actions. */
function FileHeader({
  title,
  actions,
}: {
  title: React.ReactNode
  actions?: React.ReactNode
}) {
  return (
    <CodeBlockHeader className={headerClass}>
      <CodeBlockTitle className={titleClass}>{title}</CodeBlockTitle>
      {actions !== undefined && (
        <CodeBlockActions className={actionsClass}>{actions}</CodeBlockActions>
      )}
    </CodeBlockHeader>
  )
}

function HeaderSkeleton() {
  return (
    <FileHeader
      // The icon and the path, in the line of the title.
      title={
        <>
          <Skeleton className="me-2.5 inline-block size-4.5 rounded-sm align-middle" />
          <Skeleton className="inline-block h-3.5 w-44 align-middle" />
        </>
      }
      actions={[0, 1, 2].map((key) => (
        <span key={key} className="flex size-7 items-center justify-center">
          <Skeleton className="size-4 rounded-sm" />
        </span>
      ))}
    />
  )
}

// Each viewer can drag the tree wider. The width stays in this browser only.
const treeWidthKey = "tiller.source.tree-width"
const treeWidthMin = 160
const treeWidthStep = 16

function readTreeWidth(): number | undefined {
  try {
    const value = Number(localStorage.getItem(treeWidthKey))
    return Number.isFinite(value) && value >= treeWidthMin ? value : undefined
  } catch {
    return undefined
  }
}

function saveTreeWidth(width: number | undefined) {
  try {
    if (width === undefined) localStorage.removeItem(treeWidthKey)
    else localStorage.setItem(treeWidthKey, String(Math.round(width)))
  } catch {
    // A blocked storage only loses the width at the next load.
  }
}

// The value of --tree-width. With none, the grid falls back to 15rem.
function treeWidthValue(width: number | undefined): string | undefined {
  return width === undefined ? undefined : `${Math.round(width)}px`
}

// The width of the tree, and the most it can take. The tree is the first
// child of the layout, and the grid clamps it to half the layout.
function measureTree(handle: HTMLElement | null) {
  const layout = handle?.parentElement
  const tree = layout?.firstElementChild
  return {
    now: tree?.getBoundingClientRect().width ?? treeWidthMin,
    max: (layout?.getBoundingClientRect().width ?? 0) / 2,
  }
}

/**
 * The line between the tree and the code. A drag or the arrow keys change
 * the width of the tree, and a double-click sets it back to 15rem.
 */
function TreeHandle({
  width,
  onWidth,
}: {
  width: number | undefined
  onWidth: (width: number | undefined) => void
}) {
  const [dragging, setDragging] = React.useState(false)
  const handleRef = React.useRef<HTMLDivElement>(null)
  const start = React.useRef({ x: 0, width: 0 })
  const measure = () => measureTree(handleRef.current)
  const clamp = (value: number, max: number) =>
    Math.min(Math.max(value, treeWidthMin), Math.max(max, treeWidthMin))
  // A screen reader reads the width and its limit, so both follow the real
  // layout as the window or the drag changes it.
  const [size, setSize] = React.useState({ now: 240, max: 480 })
  React.useEffect(() => {
    const layout = handleRef.current?.parentElement
    const tree = layout?.firstElementChild
    if (!layout || !tree) return
    const handle = handleRef.current
    const observer = new ResizeObserver(() => {
      const next = measureTree(handle)
      setSize({ now: Math.round(next.now), max: Math.round(next.max) })
    })
    observer.observe(layout)
    observer.observe(tree)
    return () => observer.disconnect()
  }, [])
  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label="Width of the file tree"
      aria-valuemin={treeWidthMin}
      aria-valuemax={Math.max(size.max, treeWidthMin)}
      aria-valuenow={size.now}
      // oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a focusable separator with a value is the ARIA window splitter, and the arrow keys move it
      tabIndex={0}
      data-dragging={dragging ? "" : undefined}
      className={handleClass}
      onPointerDown={(event) => {
        event.preventDefault()
        event.currentTarget.setPointerCapture(event.pointerId)
        start.current = { x: event.clientX, width: measure().now }
        setDragging(true)
      }}
      onPointerMove={(event) => {
        if (!dragging) return
        const { x, width: from } = start.current
        onWidth(clamp(from + event.clientX - x, measure().max))
      }}
      onPointerUp={() => {
        setDragging(false)
        saveTreeWidth(width)
      }}
      onDoubleClick={() => {
        onWidth(undefined)
        saveTreeWidth(undefined)
      }}
      onKeyDown={(event) => {
        const step =
          event.key === "ArrowLeft"
            ? -treeWidthStep
            : event.key === "ArrowRight"
              ? treeWidthStep
              : 0
        if (step === 0) return
        event.preventDefault()
        const { now, max } = measure()
        const next = clamp(now + step, max)
        onWidth(next)
        saveTreeWidth(next)
      }}
    />
  )
}

/** The shape of the source block, for the Suspense boundary of the tab. */
export function SourceSkeleton() {
  return (
    <SourceBlock data-slot="agent-source-skeleton" aria-busy>
      <div
        className={layoutClass}
        style={
          {
            "--tree-width": treeWidthValue(readTreeWidth()),
          } as React.CSSProperties
        }
      >
        <div className={treeClass}>
          {SKELETON_ROWS.map(([nested, width], index) => (
            <div
              key={index}
              className={cn(
                "flex h-7 items-center gap-1 ps-1",
                nested && "ms-2",
              )}
            >
              {/* The chevron gap of a real file row, so nothing shifts. */}
              <span aria-hidden className="w-3 shrink-0" />
              <Skeleton className="size-3.5 rounded-sm" />
              <Skeleton className={cn("h-3", width)} />
            </div>
          ))}
        </div>
        <div className={paneClass}>
          <HeaderSkeleton />
          <CodeSkeleton />
        </div>
      </div>
    </SourceBlock>
  )
}

/* ------------------------------------------------------------------
   The tree of the folder.
------------------------------------------------------------------ */

type TreeFolder = {
  name: string
  folders: TreeFolder[]
  files: ApiSourceFile[]
}

/**
 * The files of the list as a tree, under the agent folder. In each folder
 * agent.ts comes first, then the other files, then the subfolders: the
 * module of the agent reads from the top, and its support folders follow.
 */
export function buildTree(folder: string, files: readonly ApiSourceFile[]) {
  const root: TreeFolder = { name: folder, folders: [], files: [] }
  for (const file of files) {
    const parts = file.path.slice(folder.length + 1).split("/")
    let node = root
    for (const part of parts.slice(0, -1)) {
      let next = node.folders.find((item) => item.name === part)
      if (!next) {
        next = { name: part, folders: [], files: [] }
        node.folders.push(next)
      }
      node = next
    }
    node.files.push(file)
  }
  const sort = (node: TreeFolder) => {
    node.files.sort((a, b) => {
      const first =
        Number(nameOf(b.path) === "agent.ts") -
        Number(nameOf(a.path) === "agent.ts")
      return first || a.path.localeCompare(b.path)
    })
    node.folders.sort((a, b) => a.name.localeCompare(b.name))
    for (const child of node.folders) sort(child)
  }
  sort(root)
  return root
}

function nameOf(path: string) {
  return path.slice(path.lastIndexOf("/") + 1)
}

function FileGlyph({ file }: { file: ApiSourceFile }) {
  if (!file.viewable) return <FileIcon aria-hidden />
  if (file.language === null || file.language === "markdown") {
    return <FileTextIcon aria-hidden />
  }
  return <FileCode2Icon aria-hidden />
}

/**
 * One file of the tree. A long name loses its end, as in the VS Code
 * explorer. Only a cut name shows its full name, in an overlay on the row
 * that grows over the code to its right.
 */
function FileRow({
  file,
  selected,
  onSelect,
}: {
  file: ApiSourceFile
  selected: boolean
  onSelect: (path: string) => void
}) {
  const nameRef = React.useRef<HTMLSpanElement>(null)
  const [open, setOpen] = React.useState(false)
  const name = nameOf(file.path)
  const inner = (
    <>
      {/* The width of a chevron, so a file lines up with a folder name. */}
      <span aria-hidden className="w-3 shrink-0" />
      <FileGlyph file={file} />
    </>
  )
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        const element = nameRef.current
        setOpen(
          next && element !== null && element.scrollWidth > element.clientWidth,
        )
      }}
    >
      <TooltipTrigger
        delay={0}
        closeDelay={0}
        render={
          <button
            type="button"
            data-slot="agent-source-file"
            data-path={file.path}
            aria-label={name}
            aria-current={selected ? "true" : undefined}
            className={cn(rowClass, !file.viewable && "italic")}
            onClick={() => onSelect(file.path)}
          />
        }
      >
        {inner}
        <span ref={nameRef} className="truncate font-mono text-xs">
          {name}
        </span>
      </TooltipTrigger>
      <TooltipOverlay>
        <span
          aria-hidden
          className={cn(rowOverlayClass, !file.viewable && "italic")}
        >
          {inner}
          <span className="font-mono text-xs whitespace-nowrap">{name}</span>
        </span>
      </TooltipOverlay>
    </Tooltip>
  )
}

function TreeRows({
  node,
  selected,
  onSelect,
}: {
  node: TreeFolder
  selected: string
  onSelect: (path: string) => void
}) {
  return (
    <>
      {node.files.map((file) => (
        <FileRow
          key={file.path}
          file={file}
          selected={file.path === selected}
          onSelect={onSelect}
        />
      ))}
      {node.folders.map((folder) => (
        <Collapsible key={folder.name} defaultOpen>
          <CollapsibleTrigger
            render={
              <button
                type="button"
                data-slot="agent-source-folder"
                aria-label={`${folder.name}/`}
                className={cn(rowClass, "group")}
              />
            }
          >
            <ChevronRightIcon
              aria-hidden
              className="size-3! transition-transform group-data-panel-open:rotate-90"
            />
            <span className="truncate font-mono text-xs">{folder.name}/</span>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <div className={nestedClass}>
              <TreeRows node={folder} selected={selected} onSelect={onSelect} />
            </div>
          </CollapsibleContent>
        </Collapsible>
      ))}
    </>
  )
}

/* ------------------------------------------------------------------
   One file.
------------------------------------------------------------------ */

function FileView({ agentId, path }: { agentId: string; path: string }) {
  const { data } = useSuspenseAgentSourceFile(agentId, path)
  const { text, language } = data
  const lines = useHighlighted(text, language)
  const [wrap, setWrap] = React.useState(false)
  const plain = text.replace(/\n$/, "").split("\n")
  return (
    <>
      <FileHeader
        title={
          <>
            <FileCode2Icon />
            <span className="truncate">{path}</span>
          </>
        }
        actions={
          <>
            <Action
              label={wrap ? "Do not wrap lines" : "Wrap lines"}
              aria-pressed={wrap}
              className="aria-pressed:bg-muted aria-pressed:text-foreground"
              onClick={() => setWrap((value) => !value)}
            >
              <WrapTextIcon />
            </Action>
            <Action label="Download" onClick={() => download(path, text)}>
              <DownloadIcon />
            </Action>
            <CodeBlockCopyButton
              value={text}
              size="icon-sm"
              className="text-muted-foreground hover:text-foreground"
            />
          </>
        }
      />
      <CodeBlockContent lineNumbers wrap={wrap} className={codeClass}>
        {plain.map((line, index) => (
          <CodeBlockLine key={index}>
            {lines?.[index]?.length ? lines[index] : line}
          </CodeBlockLine>
        ))}
      </CodeBlockContent>
    </>
  )
}

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  return bytes < 1024 * 1024
    ? `${Math.ceil(bytes / 1024)} KiB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

/** A binary file or a file too large to show: its name and its size only. */
function NotShown({ file }: { file: ApiSourceFile }) {
  return (
    <>
      <FileHeader
        title={
          <>
            <FileIcon />
            <span className="truncate">{file.path}</span>
          </>
        }
      />
      <p className="px-4 pt-2 pb-5 text-ui text-muted-foreground">
        This file is binary or larger than 256 KiB ({size(file.size)}), so it
        does not show here.
      </p>
    </>
  )
}

/* ------------------------------------------------------------------
   The tab.
------------------------------------------------------------------ */

/**
 * The folder of an agent, as the service loaded it: a tree of its files and
 * the open file. agent.ts opens first. It suspends until the list is in, so
 * its parent gives it a Suspense boundary.
 */
export function AgentSource({
  agentId,
  file,
  onFile,
}: {
  agentId: string
  /** The open file. With no value, agent.ts. */
  file?: string
  onFile?: (path: string) => void
}) {
  const { data: source } = useSuspenseAgentSource(agentId)
  const [own, setOwn] = React.useState<string | undefined>(undefined)
  const wanted = file ?? own
  const open =
    source.files.find((item) => item.path === wanted) ??
    source.files.find((item) => item.path === source.entry)
  const select = (path: string) => {
    setOwn(path)
    onFile?.(path)
  }
  const [treeWidth, setTreeWidth] = React.useState(readTreeWidth)
  const tree = React.useMemo(
    () => buildTree(source.folder, source.files),
    [source],
  )
  // A link can open a file far down the tree, so its row scrolls into view.
  const nav = React.useRef<HTMLElement>(null)
  const openPath = open?.path
  React.useEffect(() => {
    if (openPath === undefined) return
    for (const row of nav.current?.querySelectorAll("[data-path]") ?? []) {
      if (row.getAttribute("data-path") === openPath) {
        row.scrollIntoView({ block: "nearest" })
      }
    }
  }, [openPath])
  return (
    <SourceBlock data-slot="agent-source">
      <div
        className={layoutClass}
        style={
          { "--tree-width": treeWidthValue(treeWidth) } as React.CSSProperties
        }
      >
        <nav ref={nav} aria-label="Files of the agent" className={treeClass}>
          <TreeRows node={tree} selected={open?.path ?? ""} onSelect={select} />
        </nav>
        <TreeHandle width={treeWidth} onWidth={setTreeWidth} />
        <div className={paneClass}>
          {open === undefined ? null : open.viewable ? (
            // A new boundary for each file, so its skeleton shows at once
            // and the tree stays.
            <React.Suspense
              key={open.path}
              fallback={
                <>
                  <HeaderSkeleton />
                  <CodeSkeleton />
                </>
              }
            >
              <FileView agentId={agentId} path={open.path} />
            </React.Suspense>
          ) : (
            <NotShown file={open} />
          )}
        </div>
      </div>
    </SourceBlock>
  )
}
