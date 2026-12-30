// The boundary of a diagram in a reply (reply media spec, section 3.1). Value
// score: 90. The page loads nothing from the text of an agent, and only a real
// browser engine can prove what an image and a policy stop. It runs on the production
// build, with the real headers of the door.
//
// The bug: a diagram in a reply asks a remote server for a file, so a text
// that an agent copied from a page can send data out of the thread.

import { expect, test } from "@playwright/test"

import { DIAGRAM_WORKER_POLICY, isDiagramWorker } from "../desktop/contract"
import { diagramFile } from "../web/src/components/diagram/diagram-image"
import { startDoorRunner, textStep } from "./support/door"

const OUTSIDE = "https://outside.example"

// Each one names an address outside the app in another way. Mermaid may
// refuse to draw one. Then its code shows, and that is right too.
const HOSTILE = [
  `flowchart LR\n  A@{ img: "${OUTSIDE}/shape.png", label: "Image", w: 60, h: 60 } --> B`,
  `flowchart LR\n  A["<img src='${OUTSIDE}/label.png' onerror='parent.postMessage(1,\`*\`)'>"] --> B["<b>bold</b>"]`,
  `flowchart LR\n  A["![x](${OUTSIDE}/markdown.png)"] --> B`,
  `flowchart LR\n  A --> B\n  click A href "${OUTSIDE}/link" _top\n  click B call alert("hi")`,
  `flowchart LR\n  A --> B\n  classDef x fill:url(${OUTSIDE}/fill.svg#a)\n  class A x`,
  `%%{init: {"securityLevel": "loose", "htmlLabels": true, "fontFamily": "x; src: url(${OUTSIDE}/font.woff2)", "themeCSS": "@import url(${OUTSIDE}/theme.css); @font-face { font-family: f; src: url(${OUTSIDE}/face.woff2) } * { font-family: f; background: url(${OUTSIDE}/css.png) }"}}%%\nflowchart LR\n  A["<script>parent.postMessage(1, '*')</script>"] --> B`,
  `---\nconfig:\n  securityLevel: loose\n  themeCSS: "* { background-image: url(${OUTSIDE}/front.png) }"\n---\nsequenceDiagram\n  participant A\n  link A: Out @ ${OUTSIDE}/actor\n  A->>A: hi`,
]

// What a fault in Mermaid could let through. It goes straight into the image.
const RAW = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="100">
  <style>@import url(${OUTSIDE}/raw.css); @font-face { font-family: f; src: url(${OUTSIDE}/raw.woff2) } text { font-family: f; fill: url(${OUTSIDE}/raw.svg#a) }</style>
  <image href="${OUTSIDE}/raw-image.png" width="9" height="9"/>
  <use href="${OUTSIDE}/raw-use.svg#a"/>
  <text y="50" onclick="parent.postMessage(1, '*')">raw</text>
  <script>parent.postMessage(1, "*")</script>
  <foreignObject width="99" height="99">
    <img xmlns="http://www.w3.org/1999/xhtml" src="${OUTSIDE}/raw-html.png" onerror="parent.postMessage(1, '*')"/>
    <iframe xmlns="http://www.w3.org/1999/xhtml" src="${OUTSIDE}/raw-frame"></iframe>
    <meta xmlns="http://www.w3.org/1999/xhtml" http-equiv="refresh" content="0;url=${OUTSIDE}/raw-refresh"/>
    <link xmlns="http://www.w3.org/1999/xhtml" rel="stylesheet" href="${OUTSIDE}/raw-link.css"/>
  </foreignObject>
</svg>`

test("a diagram in a reply asks a remote server for a file", async ({
  page,
}) => {
  const fence = "```"
  const text = [
    ...HOSTILE.map((code) => `${fence}mermaid\n${code}\n${fence}`),
    `${fence}mermaid\nflowchart LR\n  Good --> Diagram\n${fence}`,
  ].join("\n\n")
  const runner = await startDoorRunner({ start: textStep(0, text), resume: [] })
  try {
    const outside: string[] = []
    const policies: (string | undefined)[] = []
    await page.context().route(`${OUTSIDE}/**`, (route) => {
      outside.push(route.request().url())
      return route.fulfill({ body: "" })
    })
    page.on("response", (response) => {
      const path = new URL(response.url()).pathname.slice(1)
      if (isDiagramWorker(path)) {
        policies.push(response.headers()["content-security-policy"])
      }
    })
    await page.context().addInitScript(() => {
      if (window !== top) return
      const messages: unknown[] = []
      Object.assign(window, { frameMessages: messages })
      addEventListener("message", (event) => {
        if (event.source !== window) messages.push(event.data)
      })
    })

    const thread = await runner.start("Draw it.")
    await page.goto(await runner.pair())
    await expect(page).toHaveURL(`${runner.url}/`)
    await page.goto(`${runner.url}/threads/${thread}`)

    // Each one is drawn, or it stays code with a line that says why.
    const figures = page.locator('[data-slot="diagram"]')
    await expect(figures).toHaveCount(HOSTILE.length + 1)
    for (const figure of await figures.all()) {
      await figure.scrollIntoViewIfNeeded()
      await expect(
        figure
          .getByRole("img")
          .or(figure.getByText("so it shows as text"))
          .first(),
      ).toBeVisible()
    }
    // The worker draws, so its policy did not stop the work itself.
    await expect(
      figures.last().getByRole("button", { name: "Show code" }),
    ).toBeVisible()
    expect(policies).toEqual([DIAGRAM_WORKER_POLICY])

    // On a page with no policy, only the image itself can stop a request.
    const bare = await page.context().newPage()
    const width = await bare.evaluate(
      async (svg) => {
        const image = new Image()
        image.src = URL.createObjectURL(
          new Blob([svg], { type: "image/svg+xml" }),
        )
        document.body.append(image)
        await image.decode()
        return image.naturalWidth
      },
      await diagramFile(RAW).text(),
    )
    expect(width).toBe(200)
    expect(outside).toEqual([])
    for (const parent of [page, bare]) {
      expect(
        await parent.evaluate(
          () =>
            (window as unknown as { frameMessages: unknown[] }).frameMessages,
        ),
      ).toEqual([])
    }
  } finally {
    await runner.stop()
  }
})
