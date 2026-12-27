// How the poll of GitHub goes (event triggers spec 5.11 and 5.14): one line
// above the history of the detail view, and the Checks line of a receipt.
import { AgentLine } from "./detail-parts"
import { ReceiptRow, Text } from "./receipt-parts"
import { checksOf, readWords, troubleWords } from "@/api/event-state"
import { hubTime } from "@/api/hub-clock"
import { useClockValue } from "@/lib/clock"
import { cn } from "@/lib/utils"

import type { Automation } from "@jrnxf/tiller/chat/protocol"

import type { ShownFields } from "@/api/receipt-view"

/** "GitHub read 40s ago on This Mac", or what is wrong with the reads. */
export function GitHubRead({
  automation,
  runner,
}: {
  automation: Automation
  runner: string
}) {
  const words = useClockValue((now) =>
    readWords(automation, runner, hubTime(now)),
  )
  if (words === null) return null
  const trouble = typeof automation.eventTrouble === "string"
  return (
    <p
      data-panel="github-read"
      data-trouble={automation.eventTrouble ?? undefined}
      className={cn(
        "text-xs text-pretty wrap-break-word num",
        // A sentence gets a line of its own under the title.
        trouble ? "basis-full" : "ml-auto text-muted-foreground",
      )}
    >
      <AgentLine text={words} />
    </p>
  )
}

/** Where a time automation shows Next, one on an event shows this. */
export function ChecksRow({
  shown,
  runner,
}: {
  shown: ShownFields
  runner: string
}) {
  const trouble = useClockValue((now) =>
    troubleWords(shown, runner, hubTime(now)),
  )
  const { main, sub } = checksOf(shown, runner, trouble)
  return (
    <ReceiptRow label="Checks" part="checks">
      <span className={cn("num", shown.state === "active" && "font-medium")}>
        <Text>
          <AgentLine text={main} />
        </Text>
      </span>
      {sub !== null && (
        <span className="block text-muted-foreground num">
          <Text>
            <AgentLine text={sub} />
          </Text>
        </span>
      )}
    </ReceiptRow>
  )
}
