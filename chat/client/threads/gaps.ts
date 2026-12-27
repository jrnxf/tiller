// The fields of a summary that the wire does not give yet: the gaps of
// desktop shell spec 5.24. The facts of protocol spec 5.17 (`stateSince`,
// `latestEvent`, `lastResult`, `lastCardAnswer`, `limit`) are on the wire
// now (`threadSummarySchema`). Each one is optional. A source that has one puts
// it on the summary, which is a loose object, and the band model and the
// needs-you set read it. When it is absent, they give the fallback of 5.24.
// The fixture summaries of the fake source fill them, so the screens draw
// each gap part in tests.
import type { ThreadSummary } from "../../protocol"

export type SummaryGaps = {
  /** The seen mark that the source holds: the last `seq` the owner saw. */
  seenSeq?: number
  /**
   * The pull requests of the thread, merged ones too. The wire carries them
   * now (`threadSummarySchema`). The fake source still sets them here.
   */
  pullRequests?: ThreadSummary["pullRequests"]
  /** The files in the place that are not committed. Null: none. */
  uncommitted?: { files: number; added: number; removed: number } | null
  /** The commits that wait to be pushed. Null: none. */
  toPush?: { commits: number; branch: string } | null
}

/** A summary of the wire, with the gap fields that its source has. */
export type ThreadRow = ThreadSummary & SummaryGaps
