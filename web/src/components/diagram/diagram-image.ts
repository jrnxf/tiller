// The image of a drawn diagram (reply media spec, section 3.1). An SVG in an
// `<img>` runs no script, loads nothing from outside its own file, and is no
// document of the page. It also looks up no name: a sandboxed frame with a
// policy of `default-src 'none'` still did, for a nested frame, a
// `dns-prefetch` link and a `preconnect` link. The browser holds that rule,
// whatever the text of the agent put in the drawing.
//
// The file has a URL of this origin. As a page of its own, it would have the
// rights that the policy of the app leaves it. So nothing links to it, and the
// image takes no press, which also keeps it out of the menu of the browser.

/** The file of the image for the SVG text of a drawing. */
export function diagramFile(svg: string): Blob {
  // The text of a diagram can ask for an animated edge. Nothing here moves.
  const still = svg.replace(/<animate\b[^>]*\/>/g, "")
  const end = still.lastIndexOf("</svg>")
  return new Blob(
    [
      still.slice(0, end),
      "<style>*{animation:none!important;transition:none!important}</style>",
      still.slice(end),
    ],
    { type: "image/svg+xml" },
  )
}

const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&amp;": "&",
}

/** The title that the text of a diagram gives it (`accTitle`), or null. */
export function diagramTitle(svg: string): string | null {
  const title = /<title\b[^>]*>([^<]*)<\/title>/.exec(svg.slice(0, 4000))?.[1]
  const text = title
    ?.replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] ?? "")
    .trim()
  return text === undefined || text === "" ? null : text
}
