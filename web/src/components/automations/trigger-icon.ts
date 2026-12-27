// The mark of an automation by what starts it: the clock, or its event.
import {
  CalendarClockIcon,
  CircleDotIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  TagIcon,
  type LucideIcon,
} from "lucide-react"

import { triggerOf } from "@/api/receipt-view"

import type {
  AutomationFields,
  GitHubEventName,
} from "@jrnxf/tiller/chat/protocol"

export const EVENT_ICONS: Record<GitHubEventName, LucideIcon> = {
  "pull_request.opened": GitPullRequestIcon,
  "issue.opened": CircleDotIcon,
  "label.added": TagIcon,
  "check.failed": GitBranchIcon,
}

export function triggerIcon(
  fields: Pick<AutomationFields, "trigger">,
): LucideIcon {
  const trigger = triggerOf(fields)
  return trigger?.kind === "event"
    ? EVENT_ICONS[trigger.event]
    : CalendarClockIcon
}
