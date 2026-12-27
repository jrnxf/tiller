// The page layer (notes spec 5.5 and 7.4, issue 07). It runs in the frame
// of an agent page, the one script there with the nonce of the page. The
// frame has an opaque origin, so the layer reaches the app only by
// postMessage, and the app checks each message (page-messages.ts).
//
// The layer reports a pick: a text selection, or an element with the Pick
// switch of the app on (Shift adds more elements to the pick). It never
// asks the app to send a message: a pick only adds a note to the tray.
//
// Messages to the app, each with `source: "tiller-page-layer"` and the
// `nonce` of this script, which the app checks (page-document.ts):
//   { type: "ready" }   once, as the frame loads
//   { type: "gone" }    the document leaves the frame (pagehide)
//   { type: "pick", pick: { kind: "text", selector, tag, quote, prefix,
//     suffix, rect } }
//   { type: "pick", pick: { kind: "element", selector, tag, label, more,
//     rect } }
//   { type: "clear" }   the pick is gone
// Messages from the app, each with `source: "tiller-app"`:
//   { type: "pick-mode", on }   turns element pick on or off
//   { type: "reset" }           drops the pick, as a note took it
//
// A classic script: its top-level names live in the script scope of the
// frame, and no other script runs there (page-document.ts).
//
// The page is not trusted, also with no script. A named element clobbers a
// property of its form or of the document: `<input name="parentElement">`
// in a form, or `<img name="getSelection">`. So the layer reads the DOM
// only through the getters and methods of the prototypes, taken as it
// loads, and each walk up the tree stops after `DEPTH` steps. A selector
// tries a few `data-*` attributes and a few uniqueness checks at most, and
// a pick is built once: a scroll sends only its new rect.
"use strict"

const getter = (proto, name) => {
  const get = Object.getOwnPropertyDescriptor(proto, name)?.get
  if (get === undefined) throw new Error(`The DOM has no ${name}.`)
  return (target) => get.call(target)
}
const bound = (proto, name) => {
  const call = proto[name]
  return (target, ...args) => call.call(target, ...args)
}

const parentOf = getter(Node.prototype, "parentElement")
const textContentOf = getter(Node.prototype, "textContent")
const textOf = (node) => textContentOf(node) ?? ""
const nodeTypeOf = getter(Node.prototype, "nodeType")
const contains = bound(Node.prototype, "contains")
const localNameOf = getter(Element.prototype, "localName")
const idOf = getter(Element.prototype, "id")
const attributesOf = getter(Element.prototype, "attributes")
const childrenOf = getter(Element.prototype, "children")
const boxOf = bound(Element.prototype, "getBoundingClientRect")
const selectionOf = bound(Document.prototype, "getSelection")
const createRange = bound(Document.prototype, "createRange")
const querySelectorAll = bound(Document.prototype, "querySelectorAll")
const createElement = bound(Document.prototype, "createElement")
const removeNode = bound(Element.prototype, "remove")
const listen = bound(EventTarget.prototype, "addEventListener")
const bodyOf = getter(Document.prototype, "body")
const rootOf = getter(Document.prototype, "documentElement")
const body = () => bodyOf(document)
const root = () => rootOf(document)

const SOURCE = "tiller-page-layer"
// The caps of the pick, as in NOTE_LIMITS and page-messages.ts of the app.
// The app drops a message over a cap, so the layer cuts to the caps first.
const QUOTE = 500
const CONTEXT = 32
const LABEL = 120
const MORE = 50
const SELECTOR = 1000
// A data-* value longer than this is likely made at random, not a name.
const DATA_VALUE = 80
// The most steps of a walk up the tree.
const DEPTH = 256
// The most `data-*` attributes that one selector tries, and the most
// uniqueness checks of one selector. A page can give an element many
// attributes, and each check reads the whole document.
const DATA_TRIES = 8
const UNIQUE_TRIES = 32

// The nonce of this script, read once as it runs, before the parser reaches
// the page: no element of the page can clobber `currentScript` yet. Only
// this script has the nonce, and the app drops a message without it.
const NONCE = document.currentScript?.nonce ?? ""

// The policy meta names the nonce in its content, and a style of the page
// could read an attribute through a selector. So the layer removes the meta
// before the parser reaches the page. A policy from a meta stays in force
// after its element is gone (page-document.ts).
for (const meta of querySelectorAll(
  document,
  'meta[http-equiv="Content-Security-Policy" i]',
)) {
  removeNode(meta)
}
const post = (message) =>
  parent.postMessage({ source: SOURCE, nonce: NONCE, ...message }, "*")

post({ type: "ready" })

let picking = false
/**
 * The picked elements of an element pick, the first one first, as
 * `{ element, selector }`. The selector is worked out once, as the element
 * joins the pick: each one can read the whole document.
 */
let picked = []
/**
 * The last pick sent, sent again with a new rect when the page scrolls:
 * `{ pick, rect }`, with `rect()` the box of the pick now.
 */
let current = null

/** The tag of the pick, as the app shows it. */
const tagOf = (element) => localNameOf(element).toLowerCase()
/** The type selector of an element. An SVG name keeps its case. */
const typeOf = (element) => CSS.escape(localNameOf(element))

/**
 * A CSS selector of one element: its id or a stable data-* attribute
 * first, then a path of tags from the nearest ancestor with an id, or
 * from the body.
 */
const selectorOf = (element) => {
  let checks = UNIQUE_TRIES
  const unique = (selector) => {
    if (checks <= 0) return false
    checks -= 1
    try {
      return querySelectorAll(document, selector).length === 1
    } catch {
      return false
    }
  }
  const id = idOf(element)
  if (id !== "") {
    const selector = `#${CSS.escape(id)}`
    if (unique(selector)) return selector
  }
  let tries = 0
  for (const { name, value } of attributesOf(element)) {
    if (tries >= DATA_TRIES) break
    if (!name.startsWith("data-") || value === "") continue
    if (value.length > DATA_VALUE) continue
    tries += 1
    const selector = `${typeOf(element)}[${CSS.escape(name)}="${CSS.escape(value)}"]`
    if (unique(selector)) return selector
  }
  const parts = []
  const top = body()
  let node = element
  for (let depth = 0; node !== null && node !== top; depth += 1) {
    // A path this deep is cut. The app drops a selector over its cap.
    if (depth >= DEPTH) return parts.join(" > ")
    if (node !== element && idOf(node) !== "") {
      const nodeId = `#${CSS.escape(idOf(node))}`
      if (unique(nodeId)) {
        parts.unshift(nodeId)
        return parts.join(" > ")
      }
    }
    const parentNode = parentOf(node)
    if (parentNode === null) break
    const name = localNameOf(node)
    const same = [...childrenOf(parentNode)].filter(
      (child) => localNameOf(child) === name,
    )
    parts.unshift(
      same.length === 1
        ? typeOf(node)
        : `${typeOf(node)}:nth-of-type(${same.indexOf(node) + 1})`,
    )
    node = parentNode
  }
  parts.unshift("body")
  return parts.join(" > ")
}

const rectOf = (box) => ({
  x: box.left,
  y: box.top,
  width: box.width,
  height: box.height,
})

const send = (next) => {
  current = next
  if (next === null) post({ type: "clear" })
  else post({ type: "pick", pick: { ...next.pick, rect: next.rect() } })
}

// The outline of the element under the pointer, and of each picked one.
// The boxes hang on the root element, not the body, so a path selector
// from the body never counts them.
const box = (color) => {
  const element = createElement(document, "div")
  element.setAttribute("aria-hidden", "true")
  element.style.cssText = `position:fixed;pointer-events:none;z-index:2147483647;box-sizing:border-box;border:2px solid ${color};border-radius:2px;display:none`
  root().append(element)
  return element
}
const place = (element, target) => {
  if (target === null) {
    element.style.display = "none"
    return
  }
  const rect = boxOf(target)
  element.style.display = "block"
  element.style.left = `${rect.left}px`
  element.style.top = `${rect.top}px`
  element.style.width = `${rect.width}px`
  element.style.height = `${rect.height}px`
}
let hover = null
let hovered = null
let pickedBoxes = []
const drawPicked = () => {
  for (const element of pickedBoxes) element.remove()
  pickedBoxes = picked.map((entry) => {
    const element = box("#2563eb")
    place(element, entry.element)
    return element
  })
}

const elementPick = () => {
  const [first, ...rest] = picked
  const label = textOf(first.element).replace(/\s+/g, " ").trim()
  const more = rest
    .map((entry) => entry.selector)
    .filter((s) => s.length <= SELECTOR)
  return {
    pick: {
      kind: "element",
      selector: first.selector,
      tag: tagOf(first.element),
      label: label.slice(0, LABEL),
      ...(more.length > 0 ? { more } : {}),
    },
    rect: () => rectOf(boxOf(first.element)),
  }
}

const textPick = (range) => {
  // A triple click ends the range at the start of the next block, so the
  // element of the pick is the smallest one around the start of the range
  // that holds the whole quote.
  const quote = range.toString().trim()
  const start = range.startContainer
  const top = body() ?? root()
  let target =
    (nodeTypeOf(start) === Node.ELEMENT_NODE ? start : parentOf(start)) ?? top
  for (
    let depth = 0;
    depth < DEPTH && target !== top && !textOf(target).includes(quote);
    depth += 1
  ) {
    const up = parentOf(target)
    if (up === null) break
    target = up
  }
  const text = textOf(target)
  let lead = 0
  if (contains(target, start)) {
    const before = createRange(document)
    before.selectNodeContents(target)
    before.setEnd(start, range.startOffset)
    lead = before.toString().length
  }
  const found = text.indexOf(quote, lead)
  const at = found === -1 ? Math.max(text.indexOf(quote), 0) : found
  const kept = quote.slice(0, QUOTE)
  return {
    pick: {
      kind: "text",
      selector: selectorOf(target),
      tag: tagOf(target),
      quote: kept,
      prefix: text.slice(Math.max(at - CONTEXT, 0), at),
      suffix: text.slice(at + kept.length, at + kept.length + CONTEXT),
    },
    rect: () => {
      // The rect of the last line with text: a triple click adds an empty
      // one.
      const rects = [...range.getClientRects()].filter((r) => r.width > 0)
      return rectOf(rects.at(-1) ?? range.getBoundingClientRect())
    },
  }
}

const reportSelection = () => {
  if (picking) return
  const selection = selectionOf(document)
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0 ||
    selection.toString().trim() === ""
  ) {
    if (current !== null) send(null)
    return
  }
  send(textPick(selection.getRangeAt(0)))
}

const clearPick = () => {
  picked = []
  drawPicked()
  selectionOf(document)?.removeAllRanges()
  if (current !== null) send(null)
}

const setPicking = (on) => {
  if (on === picking) return
  clearPick()
  picking = on
  if (on) {
    hover = box("#60a5fa")
    root().style.cursor = "crosshair"
  } else {
    hover?.remove()
    hover = null
    hovered = null
    root().style.cursor = ""
  }
}

// A pointer down and up ends a mouse selection. A key ends a keyboard
// one. A selection change with no button down covers the rest.
let pointerDown = false
listen(document, "pointerdown", () => {
  pointerDown = true
})
listen(document, "pointerup", () => {
  pointerDown = false
  setTimeout(reportSelection)
})
listen(document, "selectionchange", () => {
  if (!pointerDown) reportSelection()
})

// In pick mode a press picks an element and does nothing else: no link
// opens, no form sends, no text is selected.
const block = (event) => {
  if (!picking) return
  event.preventDefault()
  event.stopPropagation()
}
for (const type of ["pointerdown", "mousedown", "mouseup", "dblclick"]) {
  listen(document, type, block, true)
}
listen(
  document,
  "pointermove",
  (event) => {
    if (!picking || hover === null) return
    const target = event.target instanceof Element ? event.target : null
    hovered = target === root() ? null : target
    place(hover, hovered)
  },
  true,
)
listen(
  document,
  "click",
  (event) => {
    if (!picking) return
    block(event)
    const target = event.target
    if (!(target instanceof Element)) return
    if (target === root()) return
    const join = () => ({ element: target, selector: selectorOf(target) })
    if (event.shiftKey && picked.length > 0) {
      const at = picked.findIndex((entry) => entry.element === target)
      if (at > 0) picked.splice(at, 1)
      else if (at === -1 && picked.length <= MORE) picked.push(join())
    } else {
      picked = [join()]
    }
    drawPicked()
    send(elementPick())
  },
  true,
)
listen(document, "keydown", (event) => {
  if (event.key === "Escape") clearPick()
})

// The rect of a pick moves with the page: send the pick again, once a
// frame at most.
let queued = false
const follow = () => {
  if (queued) return
  queued = true
  requestAnimationFrame(() => {
    queued = false
    if (picking) drawPicked()
    if (hover !== null) place(hover, hovered)
    if (current !== null) send(current)
  })
}
addEventListener("scroll", follow, true)
addEventListener("resize", follow)
// The frame loads another document (a link, a meta refresh). The app closes
// the channel when this message comes, which can be before the next load.
// The next document has no nonce, so the app drops its messages also when
// this one does not come.
addEventListener("pagehide", () => post({ type: "gone" }))

addEventListener("message", (event) => {
  // Only the app that holds the frame may steer the layer.
  if (event.source !== parent) return
  const data = event.data
  if (typeof data !== "object" || data === null) return
  if (data.source !== "tiller-app") return
  if (data.type === "pick-mode") setPicking(data.on === true)
  if (data.type === "reset") clearPick()
})
