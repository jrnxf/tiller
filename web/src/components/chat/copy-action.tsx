import { CheckIcon, CopyIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export function CopyAction({
  text,
  label = "Copy text",
  variant = "ghost",
  className,
}: {
  text: string
  label?: string
  variant?: "ghost" | "quiet"
  className?: string
}) {
  const [copied, setCopied] = React.useState(false)
  React.useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <Button
      variant={variant}
      size="icon-xs"
      aria-label={copied ? "Copied" : label}
      className={cn("text-muted-foreground", className)}
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {})
        setCopied(true)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}
