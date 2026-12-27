import { repositoryLabel } from "@jrnxf/tiller/chat/client"
import { useQuery } from "@tanstack/react-query"
import { SquareDashedIcon } from "lucide-react"
import * as React from "react"

import { markHue, markLetters } from "@/api/mark-view"
import { markPath, repositoryMarksQuery } from "@/api/queries"
import { cn } from "@/lib/utils"

import type { ThreadPlace } from "@jrnxf/tiller/chat/protocol"
import type { RepositoryMarksResponse } from "@platform/http/api-types"

/**
 * True when the page has a hub, whose marks can have an image (desktop shell
 * spec 5.3, item 7). The shell sets it from its sources. With no hub, a mark
 * sends no request and shows its two letters. A page with no shell above it
 * is in the browser, where the service is the hub.
 */
export const MarkHubContext = React.createContext(true)

/**
 * The version of the image of a repository, or null when it has none. Each
 * mark reads the one list, so the page sends one request.
 */
function useMarkVersion(repository: string | undefined): string | null {
  const hub = React.useContext(MarkHubContext)
  const key = hub ? repository?.toLowerCase() : undefined
  const select = React.useCallback(
    (data: RepositoryMarksResponse) =>
      data.marks.find((mark) => mark.repository.toLowerCase() === key)
        ?.version ?? null,
    [key],
  )
  const { data = null } = useQuery({
    ...repositoryMarksQuery,
    select,
    enabled: key !== undefined,
  })
  return key === undefined ? null : data
}

/**
 * The mark of a repository, or of an agent with no repository, in a fixed
 * 16px box. With an image of the repository (an upload or an icon file of
 * the repository), the image takes the place of the letters once it has
 * loaded. Until then, and with no image, two letters on a color from a hash
 * of the name show: the browser draws them, with no request. The box never
 * changes size, so the row does not shift.
 *
 * The image is in an img tag only: an SVG from a repository is not trusted,
 * and an img tag runs no script of it.
 */
export function RepoMark({
  label,
  repository,
  className,
}: {
  /** The label of the place: `owner/name` or a folder name. */
  label: string
  /** `owner/name`, for the image. With none, the letters always show. */
  repository?: string
  className?: string
}) {
  const version = useMarkVersion(repository)
  // No version with no hub, so no image request either.
  const src =
    repository === undefined || version === null
      ? null
      : `${markPath(repository)}?v=${version}`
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
        "relative inline-flex size-4 shrink-0 items-center justify-center overflow-hidden repo-mark-box font-mono leading-none font-semibold tracking-tight",
        !shown && "repo-mark",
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
          width={16}
          height={16}
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded(src)}
          className={cn(
            "absolute inset-0 size-4 object-contain",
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
  className,
}: {
  place: ThreadPlace
  className?: string
}) {
  const label = repositoryLabel(place)
  if (label === null) {
    return (
      <SquareDashedIcon
        aria-hidden
        data-slot="no-project-mark"
        className={cn("size-4 shrink-0 text-muted-foreground", className)}
      />
    )
  }
  return (
    <RepoMark
      label={label}
      repository={place.repository}
      className={className}
    />
  )
}
