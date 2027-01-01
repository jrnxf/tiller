// Keeps the line that the owner reads at its place while the files change
// (review screen spec 3.5). The browser keeps an element at its place, but a
// diff that changes writes its new lines into the rows that are there. So
// this part looks up the line before React changes the page, and puts it
// back after, before the frame draws.
import * as React from "react"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

import type { FileReads } from "@/api/review"

/** What the page shows. Another value of a part can move the lines. */
export type Shown = {
  /** Each file of the view, also one that the filter hides. */
  all: readonly ChangedFile[]
  order: readonly ChangedFile[]
  reads: FileReads
}

type Props = Shown & {
  /** Finds the line at the top. Gives what puts it back, or null. */
  hold: (before: Shown, after: Shown) => (() => void) | null
  /** Changes when the rows take another shape: the layout, wrap, width. */
  shape: string
  /** The same for another shape of the same rows. */
  holdShape: (shown: Shown) => (() => void) | null
  children: React.ReactNode
}

// Only a class gets a call between the render and the change of the page.
export class KeepLine extends React.Component<Props> {
  override getSnapshotBeforeUpdate(before: Props) {
    const { order, reads, hold, shape, holdShape } = this.props
    if (before.order !== order || before.reads !== reads)
      return hold(before, this.props)
    return before.shape === shape ? null : holdShape(before)
  }

  override componentDidUpdate(
    _props: Props,
    _state: unknown,
    putBack: (() => void) | null,
  ) {
    putBack?.()
  }

  override render() {
    return this.props.children
  }
}
