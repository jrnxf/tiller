import * as React from "react"

import { WrapToggle } from "./wrap-toggle"
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockLine,
  CodeBlockTitle,
} from "@/components/ui/code-block"
import { cn } from "@/lib/utils"

import type { DiffLine, DiffView } from "@jrnxf/tiller/chat/client"

/** "+5 −2": the lines that the write added and removed. */
export function DiffCounts({
  view,
  className,
}: {
  view: DiffView
  className?: string
}) {
  if (view.added === null || view.removed === null) return null
  // A zero count says nothing, so only a count above zero shows.
  if (view.added === 0 && view.removed === 0) return null
  return (
    <span className={cn("inline-flex gap-1 font-mono num", className)}>
      {view.added > 0 && <span className="text-pass">+{view.added}</span>}
      {view.removed > 0 && (
        <span className="text-destructive">−{view.removed}</span>
      )}
    </span>
  )
}

// A line with no number of its own keeps the column of the numbers.
const noNumber = "[counter-increment:none]! before:invisible"
const breakClass =
  "my-1.5 border-y border-dashed bg-subtle py-1 font-sans text-muted-foreground"

/** One line of a diff, in a code block with line numbers. */
export function DiffLineRow({ line }: { line: DiffLine }) {
  switch (line.kind) {
    case "gap":
      return (
        <CodeBlockLine className={cn(breakClass, noNumber)}>
          <span aria-hidden>⋯</span>
          <span className="sr-only">Lines with no change</span>
        </CodeBlockLine>
      )
    case "cut":
      return (
        <CodeBlockLine className={cn(breakClass, noNumber)}>
          The middle of the diff is cut here.
        </CodeBlockLine>
      )
    case "note":
      return (
        <CodeBlockLine
          className={cn("font-sans text-muted-foreground", noNumber)}
        >
          {line.text}
        </CodeBlockLine>
      )
    default:
      return (
        <CodeBlockLine
          variant={line.kind === "same" ? "default" : line.kind}
          // The counter of the code block shows the number of the new file.
          style={
            line.line === null ? undefined : { counterSet: `line ${line.line}` }
          }
          className={cn(
            "[counter-increment:none]!",
            line.kind === "added" && "bg-pass-fill/10 after:text-pass",
            line.line === null && "before:invisible",
          )}
        >
          {line.text}
        </CodeBlockLine>
      )
  }
}

/**
 * The diff block of a tool step (M4 8, E1). It uses the added and removed
 * lines of the code block of the app. The line numbers are those of the new
 * file, so a removed line has none.
 */
export function DiffBlock({ view, text }: { view: DiffView; text: string }) {
  const [wrap, setWrap] = React.useState(false)
  return (
    <CodeBlock data-slot="diff-block" size="sm" className="bg-background">
      <CodeBlockHeader>
        <CodeBlockTitle className="font-mono">{view.path}</CodeBlockTitle>
        <CodeBlockActions>
          <DiffCounts view={view} className="text-[0.6875rem]" />
          <WrapToggle wrap={wrap} onChange={setWrap} />
          <CodeBlockCopyButton
            value={text}
            aria-label="Copy the diff"
            className="text-muted-foreground hover:text-foreground"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent lineNumbers wrap={wrap} className="max-h-72">
        {view.lines.map((line, index) => (
          <DiffLineRow key={index} line={line} />
        ))}
      </CodeBlockContent>
    </CodeBlock>
  )
}
