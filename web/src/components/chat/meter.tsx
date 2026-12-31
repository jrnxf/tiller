import { cn } from "@/lib/utils"

/** A bar from 0 to 100, with an optional mark at a cap. */
export function Meter({
  value,
  label,
  cap,
  className,
  tone = "neutral",
}: {
  value: number
  /** The name of the meter, for a screen reader. */
  label: string
  cap?: number
  className?: string
  /** `attn`: the value is near its end. */
  tone?: "neutral" | "live" | "attn"
}) {
  return (
    <span
      role="meter"
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={100}
      className={cn(
        "relative block h-1.5 w-full rounded-full bg-foreground/10",
        className,
      )}
    >
      <span
        className={cn(
          "absolute inset-y-0 left-0 rounded-full",
          tone === "neutral" && "bg-foreground/70",
          tone === "live" && "bg-live-dot",
          tone === "attn" && "bg-attn-dot",
        )}
        style={{ width: `${Math.min(100, value)}%` }}
      />
      {cap !== undefined && (
        <span
          title={`Budget: ${cap}%`}
          className="absolute -inset-y-1 w-px bg-foreground/50"
          style={{ left: `${cap}%` }}
        />
      )}
    </span>
  )
}
