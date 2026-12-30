import { CheckIcon, CopyIcon } from "lucide-react"
import * as React from "react"

import { Button } from "@/components/ui/button"

export function CopyAction({
  text,
  label = "Copy text",
  variant = "ghost",
}: {
  text: string
  label?: string
  variant?: "ghost" | "quiet"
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
      className="text-muted-foreground"
      onClick={() => {
        navigator.clipboard?.writeText(text).catch(() => {})
        setCopied(true)
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
    </Button>
  )
}
