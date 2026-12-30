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

/** What each kind of drawing is, in words. The key is Mermaid's own name. */
const KINDS: Partial<Record<string, string>> = {
  architecture: "Architecture diagram",
  block: "Block diagram",
  c4: "C4 diagram",
  classDiagram: "Class diagram",
  er: "Entity relationship diagram",
  flowchart: "Flowchart",
  gantt: "Gantt chart",
  gitGraph: "Git graph",
  ishikawa: "Fishbone diagram",
  journey: "User journey",
  kanban: "Kanban board",
  mindmap: "Mind map",
  packet: "Packet diagram",
  pie: "Pie chart",
  quadrantChart: "Quadrant chart",
  radar: "Radar chart",
  requirement: "Requirement diagram",
  sankey: "Sankey diagram",
  sequence: "Sequence diagram",
  stateDiagram: "State diagram",
  timeline: "Timeline",
  treemap: "Treemap",
  venn: "Venn diagram",
  wardley: "Wardley map",
  xychart: "Chart",
}

/** The markup of the title that shows in a drawing, or an empty string. */
function shown(svg: string): string {
  // In a class diagram, a title is the name of one class.
  if (svg.includes('aria-roledescription="classDiagram"')) return ""
  const start = /class="[\w-]*title(?:text)?"[^>]{0,999}>/i.exec(svg)
  if (start === null) return ""
  const from = start.index + start[0].length
  const end = svg.indexOf("</text>", from)
  return end === -1 ? "" : svg.slice(from, Math.min(end, from + 2000))
}

/**
 * The name of a drawing for a screen reader: its kind, and its title when it
 * has one (`accTitle`, or the title that shows in the drawing).
 */
export function diagramName(svg: string): string {
  const kind = /\baria-roledescription="([^"]*)"/.exec(svg)?.[1] ?? ""
  const text = (
    /<title id="diagram-title">([^<]*)</.exec(svg)?.[1] ?? shown(svg)
  )
    .replace(/<[^>]*>/g, "")
    .replace(/&(?:lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity] ?? "")
    .trim()
  const name = KINDS[kind] ?? "Diagram"
  return text === "" ? name : `${name}: ${text}`
}
