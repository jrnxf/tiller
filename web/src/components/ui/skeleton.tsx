import { mergeProps } from "@base-ui/react/merge-props"
import { useRender } from "@base-ui/react/use-render"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "@/lib/utils"

import type React from "react"

const skeletonVariants = cva("animate-pulse motion-reduce:animate-none", {
  variants: {
    shape: {
      default: "rounded-md",
      // The 16px mark of a repository.
      mark: "rounded-[4px]",
      // The place chip of a thin row.
      chip: "rounded-[2px]",
    },
    tone: {
      default: "bg-muted",
      // On a row whose hover or mark color hides bg-muted.
      row: "bg-sidebar-foreground/10",
    },
  },
  defaultVariants: { tone: "default", shape: "default" },
})

/** A <div> by default. Inside phrasing content, pass `render={<span />}`. */
export function Skeleton({
  className,
  tone,
  shape,
  render,
  ...props
}: useRender.ComponentProps<"div"> &
  VariantProps<typeof skeletonVariants>): React.ReactElement {
  return useRender({
    defaultTagName: "div",
    props: mergeProps<"div">(
      {
        className: cn(skeletonVariants({ tone, shape }), className),
        "aria-hidden": true,
      },
      props,
    ),
    render,
    state: { slot: "skeleton" },
  })
}
