// The renamed files of the review (review screen spec 3.4): the list has two
// rows for each, and the answers of the runner join them.
import * as React from "react"

import {
  type FileReads,
  keepFiles,
  keepOrigins,
  pairRenames,
  pathNow,
  type Renames,
} from "@/api/review"

import type { ChangedFile } from "@jrnxf/tiller/chat/client"

export type Paired = Renames & {
  /** The path that stands for a path now: the new one of a renamed file. */
  at: (path: string) => string
}

export function useRenames(
  files: readonly ChangedFile[],
  more: number,
  reads: FileReads,
): Paired {
  const pairs = React.useMemo(
    () => pairRenames({ files, more }, reads),
    [files, more, reads],
  )
  // Each answer pairs again, and most change no file.
  const [held, setHeld] = React.useState(pairs.files)
  const kept = keepFiles(held, pairs.files)
  if (kept !== held) setHeld(kept)
  const { more: left, moved, reads: drawn, claims } = pairs
  const [known, setKnown] = React.useState<ReadonlyMap<string, string>>(
    () => new Map(),
  )
  const origins = keepOrigins(known, moved)
  if (origins !== known) setKnown(origins)
  const at = React.useCallback(
    (path: string) => pathNow(path, { files: kept, moved }, origins),
    [kept, moved, origins],
  )
  return { files: kept, more: left, moved, reads: drawn, claims, at }
}
