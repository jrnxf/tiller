import * as React from "react"

/**
 * Text with a light that moves across it, for a live state. It draws the
 * sweep of the shadcn `shimmer` utility, but a copy of the text under a moving
 * band makes the light, and only `transform` moves. So Chrome runs it on the
 * compositor, with no style recalc in each frame (the CSS is in `index.css`).
 * The copy is hidden from screen readers and from a text selection. It stops
 * for reduced motion.
 */
export function Shimmer({
  children,
  as: Component = "span",
  className,
  duration = 2,
  strong = false,
}: {
  children: React.ReactNode
  as?: React.ElementType
  className?: string
  /** Seconds for one pass of the light. */
  duration?: number
  /**
   * Custom: the light is the full text color, not a faint tint of the text.
   * It shows on muted text, where the faint light is near to invisible.
   */
  strong?: boolean
}) {
  return (
    <Component
      data-slot="shimmer"
      data-strong={strong ? "" : undefined}
      className={className}
      style={
        {
          "--shimmer-duration": `${duration * 1000}ms`,
          ...(strong && { "--shimmer-color": "var(--color-foreground)" }),
        } as React.CSSProperties
      }
    >
      {children}
      <span data-slot="shimmer-light" aria-hidden="true">
        <span>
          <span>{children}</span>
        </span>
      </span>
    </Component>
  )
}
