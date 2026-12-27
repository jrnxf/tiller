// The form that makes or changes an automation (automations spec 5.15), with
// the stable ids `new-automation` and `edit-automation`. A plain placeholder
// until issue 15 fills it.
import { PageHeader } from "@/components/page"

import type { AutomationFormStart } from "@/api/automation-form-start"

export function AutomationFormScreen({
  id,
  start,
}: {
  /** The automation to change. Null: a new one. */
  id: string | null
  /** What the screen before it hands over. Null: a link, or a blank form. */
  start: AutomationFormStart | null
}) {
  return (
    <div
      data-screen={id === null ? "new-automation" : "edit-automation"}
      data-automation={id ?? undefined}
      data-start={start === null ? undefined : "sentence"}
      className="flex h-full min-h-0 flex-col"
    >
      <PageHeader title={id === null ? "New automation" : "Edit automation"} />
    </div>
  )
}
