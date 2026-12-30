// The diff of a step on a thread page (notes issue 05): a code block with
// the path, the counts, the layout toggle, the wrap toggle, the copy button
// and the expand control, then the rows of the gutter. The chat registry
// part (`chat/diff-block`) stays as it is: this card is the one of the app.
import { Toggle } from "@base-ui/react/toggle"
import { ToggleGroup } from "@base-ui/react/toggle-group"
import { Columns2Icon, Rows3Icon } from "lucide-react"
import * as React from "react"

import { type DiffPlace } from "./diff-anchor"
import { DiffRows, type DiffRowsProps } from "./diff-gutter"
import { useDiffLayout, type DiffLayout } from "./diff-layout"
import { placeFile, stepPlace } from "./step-file"
import { DiffCounts } from "@/components/chat/diff-block"
import { WrapToggle } from "@/components/chat/wrap-toggle"
import { useThreadView } from "@/components/thread/thread-view"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { useIsPhone } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"

import type { DiffView, StreamStep } from "@jrnxf/tiller/chat/client"

/**
 * The segmented control of the diff layout: unified or split. `noSplit`: why
 * the place has no room for the split layout now. The rows show unified
 * then, and the choice of the owner stays.
 */
export function DiffLayoutToggle({ noSplit }: { noSplit?: string }) {
  const [chosen, setLayout] = useDiffLayout()
  const layout = noSplit === undefined ? chosen : "unified"
  const item = (value: DiffLayout, label: string, Icon: typeof Rows3Icon) => {
    const off = value === "split" && noSplit !== undefined
    return (
      <Toggle
        value={value}
        aria-label={label}
        aria-disabled={off || undefined}
        title={off ? noSplit : label}
        className={cn(
          "flex h-5 w-6 items-center justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          layout === value
            ? "bg-muted text-foreground"
            : "text-muted-foreground",
          layout !== value && !off && "hover:text-foreground",
          off && "opacity-45",
        )}
      >
        <Icon aria-hidden className="size-3" />
      </Toggle>
    )
  }
  return (
    <ToggleGroup
      value={[layout]}
      onValueChange={(value: DiffLayout[]) => {
        const next = value[0]
        if (next !== undefined && noSplit === undefined) setLayout(next)
      }}
      aria-label="Diff layout"
      className="flex items-center rounded-md border p-0.5"
    >
      {item("unified", "Unified", Rows3Icon)}
      {item("split", "Split", Columns2Icon)}
    </ToggleGroup>
  )
}

export type DiffCardProps = {
  view: DiffView
  text: string
  /** The path of the file to show: from the root of the place. */
  file: string
  /** Where the diff comes from. With none, the lines take no notes. */
  place: DiffPlace | null
  /** The layout toggle in the header. The dialog has its own. */
  toggle?: boolean
  /** The control that opens the diff on a larger surface. */
  expand?: React.ReactNode
  /** The block keeps to a height and scrolls. The dialog block does not. */
  capped?: boolean
  afterAdd?: DiffRowsProps["afterAdd"]
}

/** A diff in a code block, with the numbers of the old and the new file. */
export function DiffCard({
  view,
  text,
  file,
  place,
  toggle = true,
  expand,
  capped = true,
  afterAdd,
}: DiffCardProps) {
  const [wrap, setWrap] = React.useState(false)
  const [chosen] = useDiffLayout()
  const phone = useIsPhone()
  // A phone has no room for two files side by side.
  const layout = phone ? "unified" : chosen
  // State, not a ref: the rows watch the box from an effect, and the effect
  // must run again when React attaches the box after the rows.
  const [scroller, setScroller] = React.useState<HTMLElement | null>(null)
  return (
    <CodeBlock data-slot="diff-block" size="sm">
      <CodeBlockHeader>
        <CodeBlockTitle>
          <FileName path={file} />
        </CodeBlockTitle>
        <CodeBlockActions>
          <DiffCounts view={view} className="meta-size" />
          {toggle && !phone && <DiffLayoutToggle />}
          <WrapToggle wrap={wrap} onChange={setWrap} />
          <CodeBlockCopyButton
            value={text}
            aria-label="Copy the diff"
            // oxlint-disable-next-line shadcn/no-restyle -- muted as the wrap toggle beside it and the diff block of the chat
            className="text-muted-foreground hover:text-foreground"
          />
          {expand}
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent
        ref={setScroller}
        wrap={wrap}
        className={cn(
          capped && "max-h-72",
          // The halves of a split row truncate, so the code takes the width
          // of the block, not the width of its longest line.
          layout === "split" && "*:data-[slot=code-block-code]:min-w-0",
        )}
      >
        <DiffRows
          lines={view.lines}
          layout={layout}
          place={place}
          afterAdd={afterAdd}
          windowed={capped}
          scroller={scroller}
        />
      </CodeBlockContent>
    </CodeBlock>
  )
}

/**
 * A path whose file name always shows: a long folder part truncates before
 * it, so a narrow block keeps the name of the file.
 */
function FileName({ path }: { path: string }) {
  const cut = path.lastIndexOf("/") + 1
  return (
    <span title={path} className="flex min-w-0 font-mono">
      {cut > 0 && (
        <span className="min-w-0 truncate">{path.slice(0, cut)}</span>
      )}
      <span className="shrink-0">{path.slice(cut)}</span>
    </span>
  )
}

/** The path to show and the place of the diff of a call, for its notes. */
export function useStepFile(
  step: StreamStep,
  path: string,
): { file: string; place: ReturnType<typeof stepPlace> } {
  const { log } = useThreadView()
  const { toolUseId } = step
  return React.useMemo(
    () => ({
      file: placeFile(log.entries, path),
      place: stepPlace(log.entries, toolUseId, path),
    }),
    [log.entries, toolUseId, path],
  )
}
