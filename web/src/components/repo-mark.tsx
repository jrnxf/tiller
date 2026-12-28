import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import { SquareDashedIcon } from "lucide-react"
import * as React from "react"

import { markHue, markLetters } from "@/api/mark-view"
import { useRepositoryIcon } from "@/api/repository-icons"
import { useMachineKey } from "@/app/machine"
import { cn } from "@/lib/utils"

import type { ThreadPlace } from "@jrnxf/tiller/chat/protocol"

/**
 * The mark of a repository, or of an agent with no repository, in a fixed
 * box of 16px. With an icon file in the repository, the image takes the place
 * of the letters once it has loaded. Until then, and with no image, two letters on
 * a color from a hash of the name show: the browser draws them, with no
 * request. The box never changes size, so the row does not shift.
 *
 * The image is in an img tag only (`@/api/repository-icons`).
 */
export function RepoMark({
  label,
  repository,
  machine,
  large = false,
  className,
}: {
  /** The label of the place: `owner/name` or a folder name. */
  label: string
  /** `owner/name`, for the image. With none, the letters always show. */
  repository?: string
  /** The key of the machine of its thread. With none, the one of this part. */
  machine?: string
  /** The box is 26px, for a row of two lines. */
  large?: boolean
  className?: string
}) {
  const here = useMachineKey()
  const src = useRepositoryIcon(machine ?? here, repository)
  const [loaded, setLoaded] = React.useState<string | null>(null)
  const shown = src !== null && loaded === src
  // An image from the cache can be complete before React listens.
  const image = React.useCallback(
    (node: HTMLImageElement | null) => {
      if (node?.complete && node.naturalWidth > 0 && src !== null) {
        setLoaded(src)
      }
    },
    [src],
  )
  return (
    <span
      aria-hidden
      data-slot="repo-mark"
      data-image={shown}
      style={
        shown
          ? undefined
          : ({ "--mark-hue": markHue(label) } as React.CSSProperties)
      }
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center overflow-hidden repo-mark-box font-mono leading-none font-semibold tracking-tight",
        !shown && "repo-mark",
        large ? "size-6.5 rounded-md text-xs" : "size-4",
        className,
      )}
    >
      {!shown && markLetters(label)}
      {src !== null && (
        <img
          key={src}
          ref={image}
          src={src}
          alt=""
          width={large ? 26 : 16}
          height={large ? 26 : 16}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(src)}
          className={cn(
            "absolute inset-0 size-full object-contain",
            !shown && "invisible",
          )}
        />
      )}
    </span>
  )
}

/**
 * The mark of a place: the mark of its repository or folder, or a dashed
 * square for a thread with no folder and no repository (no-folder threads spec
 * 4.2). It keeps the 16px box of the repository mark.
 */
export function PlaceMark({
  place,
  machine,
  large = false,
  className,
}: {
  place: ThreadPlace
  machine?: string
  /** The box is 26px, for a row of two lines. */
  large?: boolean
  className?: string
}) {
  const label = repositoryLabel(place)
  if (label === null) {
    return (
      <SquareDashedIcon
        aria-hidden
        data-slot="no-project-mark"
        strokeWidth={large ? 1.5 : undefined}
        className={cn(
          "shrink-0 text-muted-foreground",
          large ? "size-6.5" : "size-4",
          className,
        )}
      />
    )
  }
  return (
    <RepoMark
      label={label}
      repository={place.repository}
      machine={machine}
      large={large}
      className={className}
    />
  )
}
