import { cn } from "@/lib/utils"

/** "+12 −3": the lines that a change added and removed. */
export function Counts({
  added,
  removed,
  className,
}: {
  added: number
  removed: number
  className?: string
}) {
  return (
    <span className={cn("inline-flex gap-1 font-mono num", className)}>
      <span className="text-pass">+{added}</span>
      <span
        className={
          removed > 0 ? "text-destructive" : "text-muted-foreground/70"
        }
      >
        −{removed}
      </span>
    </span>
  )
}
