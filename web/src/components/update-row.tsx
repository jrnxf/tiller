// The update row of the sidebar foot (desktop shell spec 5.21, issue 14): a
// quiet row "Restart to update", over the Settings row, when an update of
// the app is ready. It shows nothing while an update downloads, with no
// update, and in a browser.
import { RotateCwIcon } from "lucide-react"

import { navRow } from "@/components/thin-sidebar"
import { restartToUpdate, useUpdateState } from "@/lib/shell-update"

export function UpdateRow() {
  const update = useUpdateState()
  if (update.state !== "ready") return null
  return (
    <button
      type="button"
      data-slot="update-row"
      onClick={restartToUpdate}
      className={navRow}
      title={`Version ${update.version}`}
    >
      <RotateCwIcon aria-hidden />
      Restart to update
    </button>
  )
}
