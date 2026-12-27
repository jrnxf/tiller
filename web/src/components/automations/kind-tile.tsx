import { type LucideIcon } from "lucide-react"

import { cn } from "@/lib/utils"

/** The mark of an automation: a tile, or a bare icon for a reminder. */
export function KindTile({
  icon: Icon,
  look = "tile",
  className,
}: {
  icon: LucideIcon
  look?: "tile" | "bare" | "dashed"
  className?: string
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "grid size-7 shrink-0 place-items-center rounded-md border",
        look === "tile" && "bg-muted text-foreground",
        look === "bare" && "border-transparent text-muted-foreground",
        look === "dashed" &&
          "border-dashed border-border-strong text-muted-foreground",
        className,
      )}
    >
      <Icon className="size-3.75" />
    </span>
  )
}
