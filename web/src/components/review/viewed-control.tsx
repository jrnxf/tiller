// "Viewed" at the end of the header of a file (review screen spec 3.7): a
// check box with its word, as one button.
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox"
import { CheckIcon } from "lucide-react"
import * as React from "react"

import { keyLabel, keyRow } from "@/lib/keys"
import { cn } from "@/lib/utils"

export function ViewedControl({
  name,
  viewed,
  disabled,
  onMark,
  className,
}: {
  /** The name of the file. */
  name: string
  viewed: boolean
  disabled: boolean
  /** `pointer`: a key made no press, and then nothing moves. */
  onMark: (viewed: boolean, pointer: boolean) => void
  className?: string
}) {
  const pointer = React.useRef(false)
  return (
    <CheckboxPrimitive.Root
      nativeButton
      // oxlint-disable-next-line jsx-a11y/control-has-associated-label -- the root passes its label to the button
      render={<button type="button" />}
      checked={viewed}
      // Not `disabled`, which drops the focus: a diff that does not load turns
      // the control off just after its press.
      readOnly={disabled}
      aria-disabled={disabled || undefined}
      data-disabled={disabled ? "" : undefined}
      // The click comes before the change. A key gives a click with no count.
      onClick={(event) => {
        pointer.current = event.detail > 0
      }}
      onCheckedChange={(on) => onMark(on, pointer.current)}
      aria-label={`Viewed: ${name}`}
      title={`${viewed ? "Take the mark off" : "Mark as viewed"} (${keyLabel(keyRow("review-viewed").chord)})`}
      data-slot="review-viewed"
      className={cn(
        "group/viewed flex h-6 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-xs font-medium text-muted-foreground outline-none select-none",
        "hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-checked:text-foreground data-disabled:pointer-events-none data-disabled:opacity-50",
        "transition-transform duration-120 active:scale-[0.97] motion-reduce:active:scale-100",
        className,
      )}
    >
      <span
        data-slot="review-tick"
        // oxlint-disable-next-line shadcn/no-arbitrary-values -- the corners of the check box of the app (ui/checkbox.tsx)
        className="flex size-4 items-center justify-center rounded-[4px] border border-input transition-colors group-data-checked/viewed:border-primary group-data-checked/viewed:bg-primary group-data-checked/viewed:text-primary-foreground dark:bg-input/30 dark:group-data-checked/viewed:bg-primary"
      >
        <CheckboxPrimitive.Indicator
          data-slot="checkbox-indicator"
          className="grid place-content-center"
        >
          <CheckIcon className="size-3.5" />
        </CheckboxPrimitive.Indicator>
      </span>
      Viewed
    </CheckboxPrimitive.Root>
  )
}
