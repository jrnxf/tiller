// The boxes that the Automations page and its skeleton share, so nothing
// moves when the data comes. The page takes its phone shape by the width of
// its own column (`@container/automations`), so a narrow window gets it too.

/** The scroll box of the page, and the column in it. */
export const PAGE_SCROLL = "min-h-0 flex-1 overflow-y-auto"
export const PAGE_COLUMN =
  "@container/automations mx-auto flex w-full max-w-206 flex-col px-6 pt-5 pb-10 max-md:px-4 max-md:pb-[max(2.5rem,env(safe-area-inset-bottom))]"

/** The label over a section, with its count and its control. */
export const LABEL =
  "flex min-h-6 items-center gap-1.5 text-xs font-medium text-muted-foreground"

export const FIELD_BOX =
  "flex min-h-12 items-end gap-2.5 rounded-lg border border-input bg-card py-2 pr-2.5 pl-3.5 shadow-composer"

export const HELP = "text-xs leading-4.5 text-muted-foreground"

export const GRID =
  "mt-1.5 grid grid-cols-2 gap-px overflow-hidden rounded-xl bg-border ring-1 ring-foreground/10"

export const TILE =
  "flex min-w-0 flex-col gap-2 bg-card p-3 @xl/automations:flex-row @xl/automations:items-center @xl/automations:gap-3 @xl/automations:px-4"

export const LIST =
  "mt-1.5 flex flex-col divide-y @xl/automations:overflow-hidden @xl/automations:rounded-xl @xl/automations:border"

export const ROW =
  "relative grid grid-cols-[28px_minmax(0,1fr)_auto_28px] items-center gap-x-3 py-2.5 @xl/automations:grid-cols-[28px_minmax(0,1fr)_auto_auto_28px] @xl/automations:py-2.25 @xl/automations:pr-2.5 @xl/automations:pl-3.5"
