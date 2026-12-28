// The document of a page frame (notes spec, section 5.5, the page frame
// boundary). The frame has an opaque origin, and it inherits the policy of
// the app: `script-src 'self'`. That `'self'` still passes each script file
// of the app origin, and an agent page may name one. So the document starts
// with a policy of its own, a fresh nonce for each document, and only the
// page layer gets that nonce. A script must pass both policies: the layer
// file runs, and an inline script or another file of the page does not.
//
// The layer also puts the nonce in each message, and the channel drops a
// message without it (page-messages.ts). No other window knows the nonce:
// a frame inside the page, another tab, or the next document of the frame.

/** The path of the page layer file in the web build (`web/public`). */
export const PAGE_LAYER_PATH = "/page-layer.js"

/**
 * A nonce of 128 random bits. `getRandomValues` works on plain http too,
 * where `randomUUID` does not.
 */
function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...bytes))
}

/** The document of one page frame. */
export type PageDocument = {
  /** The `srcdoc` of the frame. */
  srcdoc: string
  /** The nonce of the layer, which the channel of the frame checks. */
  nonce: string
}

/**
 * The document of a page frame: the policy, the page layer, then the HTML of
 * the agent page as it is. `layerUrl` is the layer file on the app origin.
 * Each call makes a new nonce, so two frames never share one.
 */
export function pageDocument(html: string, layerUrl: string): PageDocument {
  const nonce = newNonce()
  // The doctype keeps the page out of quirks mode: the doctype of the page
  // comes after the head has started, and the parser drops it. The layer
  // removes the policy meta before the parser reaches the page, so no style
  // of the page can read the nonce from its content. The policy stays in
  // force: a meta policy applies as the parser inserts the element, and its
  // removal does not lift it. The browser hides the nonce attribute of the
  // layer script only because the app sends its own policy as a header (the
  // door and the Mac app both do). A meta policy alone would leave that
  // attribute readable.
  const srcdoc = [
    "<!doctype html>",
    `<meta http-equiv="Content-Security-Policy" content="script-src 'nonce-${nonce}'">`,
    `<script nonce="${nonce}" src="${encodeURI(layerUrl)}"></script>`,
    html,
  ].join("")
  return { srcdoc, nonce }
}
