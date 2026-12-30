// The document of the frame of a diagram (reply media spec, section 3.1). The
// frame has an empty sandbox: an opaque origin, no script at all, no form and
// no way out of the frame. The document starts with a policy of its own that
// lets nothing load. So the drawing can ask for nothing, whatever the text of
// the agent put in it, and it holds no code that could send a message.

/** The sandbox of the frame: nothing is allowed. */
export const DIAGRAM_SANDBOX = ""

const POLICY =
  "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"

/** The `srcdoc` for the SVG text of a drawing. */
export function diagramDocument(svg: string, dark: boolean): string {
  return [
    `<!doctype html><html><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${POLICY}">`,
    // The scheme of the page. With another one, the browser gives the frame
    // a background of its own.
    `<meta name="color-scheme" content="${dark ? "dark" : "light"}">`,
    `<style>html,body{margin:0;height:100%;overflow:hidden;background:none}`,
    `svg{display:block;width:100%!important;height:100%!important;max-width:none!important}`,
    // The text of a diagram can ask for an animated edge. Nothing here moves.
    `*,*::before,*::after{animation:none!important;transition:none!important}`,
    `</style></head><body inert>`,
    svg,
    `</body></html>`,
  ].join("")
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
