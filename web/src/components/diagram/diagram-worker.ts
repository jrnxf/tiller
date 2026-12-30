// The worker that draws a Mermaid diagram as SVG text (reply media spec,
// section 3.1). Mermaid 13 needs no page: it measures text with an
// OffscreenCanvas. It does not run in a sandboxed frame, because a busy one
// blocks the thread of the app (3s of 3s measured in Chromium), and a worker
// does not. The app can end it at any time.
//
// The text of a diagram comes from an agent. The build makes this one file
// with no import on demand, and its server gives it a policy with no network
// (DIAGRAM_WORKER_POLICY of desktop/contract.ts). The page checks each answer
// (diagram-renderer.ts).

import mermaid, { type MermaidConfig } from "mermaid"

/** The colors of the app, each one as `#rrggbb`. */
export type DiagramColors = {
  dark: boolean
  background: string
  node: string
  soft: string
  line: string
  text: string
  muted: string
  fail: string
  /** The fills of the parts of a chart. `text` is readable on each one. */
  parts: string[]
}

export type DiagramRequest = { id: number; code: string; colors: DiagramColors }

/** Why no diagram came: the text has an error, or the diagram is too large. */
export type DiagramFault = "invalid" | "large"

export type DiagramAnswer =
  | { type: "ready" }
  | { type: "drawn"; id: number; svg: string; width: number; height: number }
  | { type: "failed"; id: number; fault: DiagramFault }

// At these limits no frame of the page takes 40ms or more (1000 edges on 50
// nodes in Chromium on a 12-core machine).
// The defaults of Mermaid are 5,000 edges and 4,000,000 characters.
const LIMITS = {
  maxSourceLength: 50_000,
  maxEdges: 1000,
  maxNodes: 1000,
  maxOutputLength: 1_000_000,
}

function configOf(colors: DiagramColors): MermaidConfig {
  const { parts, text } = colors
  const twelve = Array.from(
    { length: 12 },
    (_, index) => parts[index % parts.length] ?? colors.node,
  )
  const texts = twelve.map(() => text)
  return {
    startOnLoad: false,
    // Only `stricter` refuses each address outside the app.
    securityLevel: "stricter",
    limits: LIMITS,
    // The text of a diagram cannot leave the look of the app.
    secure: ["theme", "themeVariables", "darkMode", "fontFamily", "fontSize"],
    output: { cssVariables: false },
    // Closer than the default of 50, so more of them fit the column.
    flowchart: { nodeSpacing: 32, rankSpacing: 32, padding: 10 },
    gantt: { fontSize: 13, sectionFontSize: 13, barHeight: 24 },
    theme: "base",
    themeVariables: {
      darkMode: colors.dark,
      background: colors.background,
      fontSize: "14px",
      primaryColor: colors.node,
      primaryTextColor: text,
      primaryBorderColor: colors.line,
      secondaryColor: colors.soft,
      tertiaryColor: colors.soft,
      lineColor: colors.muted,
      textColor: text,
      noteBkgColor: colors.soft,
      noteTextColor: text,
      noteBorderColor: colors.line,
      clusterBkg: colors.background,
      clusterBorder: colors.line,
      edgeLabelBackground: colors.background,
      rowOdd: colors.node,
      rowEven: colors.soft,
      sectionBkgColor: colors.soft,
      sectionBkgColor2: colors.soft,
      altSectionBkgColor: colors.background,
      gridColor: colors.line,
      pieStrokeColor: colors.background,
      pieOuterStrokeColor: colors.line,
      pieOuterStrokeWidth: "1px",
      pieTitleTextSize: "16px",
      critBkgColor: colors.fail,
      critBorderColor: colors.fail,
      critTextColor: text,
      cScale: twelve,
      cScaleInv: twelve.map(() => colors.line),
      cScaleLabel: texts,
      seriesColorArray: twelve,
      plotColorArray: twelve,
      git: twelve.slice(0, 8),
      gitBranchLabel: texts.slice(0, 8),
    },
  } as MermaidConfig
}

const TICK = 14
// The mean width of a letter of a date for its size, with some room.
const LETTER = 0.6
const TICK_GAP = 8

/**
 * The dates of a Gantt chart at the size of its other text. Mermaid fixes them
 * at 10px, which is 8px in a drawing at its smallest scale. A date that has no
 * room next to the one before it goes, and its line stays.
 */
function readableDates(svg: string): string {
  let end = -Infinity
  let last = -Infinity
  return svg.replace(
    /(<g class="tick"[^>]*><line [^>]*\/>)(<text x="([\d.]+)"[^>]*? font-size=")10("[^>]*>([^<]*)<\/text>)/g,
    (_, line: string, open: string, x: string, close: string, text: string) => {
      const at = Number(x)
      const half = (text.length * TICK * LETTER) / 2
      // A second axis starts at the left again.
      if (at <= last) end = -Infinity
      last = at
      if (at - half < end) return line
      end = at + half + TICK_GAP
      return `${line}${open}${TICK}${close}`
    },
  )
}

const answer = (message: DiagramAnswer) => postMessage(message)

async function draw({ id, code, colors }: DiagramRequest) {
  try {
    mermaid.initialize(configOf(colors))
    const { svg, width, height } = await mermaid.render("diagram", code)
    answer({ type: "drawn", id, svg: readableDates(svg), width, height })
  } catch (error) {
    const large = (error as { code?: unknown } | null)?.code === "LIMIT"
    answer({ type: "failed", id, fault: large ? "large" : "invalid" })
  }
}

addEventListener("message", (event: MessageEvent<DiagramRequest>) => {
  void draw(event.data)
})
answer({ type: "ready" })
