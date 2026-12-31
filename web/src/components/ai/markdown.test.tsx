import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { DiagramContext, MarkdownText } from "./markdown"

// A code block shows its text in parts of 50 lines, each part a block.
const parts = /<span class="block">([^<]*)<\/span>/g

function render(text: string, streaming = false) {
  return renderToStaticMarkup(
    <MarkdownText text={text} streaming={streaming} />,
  ).replace(parts, "$1")
}

describe("MarkdownText", () => {
  // The bug: an agent reply makes the page load a remote file, run a
  // script, or open a link with the referrer of the page.
  test("loads nothing and runs nothing from the text", () => {
    const html = render(
      [
        "![a chart](https://example.com/chart.png)",
        "",
        "[docs](https://example.com/docs) and [run](javascript:alert(1))",
        "[data](data:text/html,x) and [up](../x)",
        "",
        '<img src="https://example.com/x.png" onerror="alert(1)">',
        "",
        '<script>alert(1)</script> <iframe src="https://example.com"></iframe>',
      ].join("\n"),
    )
    expect(html).not.toContain("<img")
    expect(html).not.toContain("<script")
    expect(html).not.toContain("<iframe")
    expect(html).not.toContain("javascript:")
    expect(html).toContain("Image: a chart")
    expect(html).toContain(
      '<a href="https://example.com/docs" target="_blank" rel="noreferrer">docs</a>',
    )
    expect(html).not.toContain("data:")
    expect(html).toContain('<a href="../x"')
    // Raw HTML stays text.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;")
  })

  // The bug: a Mermaid block that is still streaming draws a broken diagram,
  // or a closed one stays code in one of the ways that the text renders.
  test("only a closed Mermaid block is a diagram", () => {
    const codes = (text: string, props: { static?: boolean } = {}) => {
      const seen: string[] = []
      renderToStaticMarkup(
        <DiagramContext
          value={(code) => {
            seen.push(code)
            return null
          }}
        >
          <MarkdownText text={text} streaming={!props.static} {...props} />
        </DiagramContext>,
      )
      return seen
    }
    const code = "flowchart LR\n  A --> B"
    const listed = "- one\n\n  ```mermaid\n  flowchart LR\n    A --> B\n"
    const quoted = "> ```mermaid\n> flowchart LR\n>   A --> B\n"
    for (const whole of [false, true]) {
      const read = (text: string) => codes(text, { static: whole })
      expect(read(`Text\n\n\`\`\`mermaid\n${code}\n\`\`\`\n\nMore`)).toEqual([
        code,
      ])
      expect(read(`~~~~ Mermaid\n${code}\n~~~~`)).toEqual([code])
      expect(read(`${listed}  \`\`\`\n`)).toEqual([code])
      expect(read(`${quoted}> \`\`\`\n`)).toEqual([code])
      // Open, or closed by a shorter fence or by another mark.
      expect(read(`\`\`\`mermaid\n${code}`)).toEqual([])
      expect(read(`\`\`\`mermaid\n${code}\n\`\``)).toEqual([])
      expect(read(`\`\`\`\`mermaid\n${code}\n\`\`\``)).toEqual([])
      expect(read(`\`\`\`mermaid\n${code}\n~~~`)).toEqual([])
      expect(read(listed)).toEqual([])
      expect(read(quoted)).toEqual([])
      // Another language, and no code at all.
      expect(read(`\`\`\`mermaidish\n${code}\n\`\`\``)).toEqual([])
      expect(read("```mermaid\n\n```")).toEqual([])
    }
  })

  // The bug: the caret of a streaming reply shows in the wrong place, or
  // twice. Streamdown renders each block on its own, so each block has a
  // caret, and a CSS rule hides all but the one in the last element.
  test("a streaming reply has its caret at the end of its last block", () => {
    const html = render("# Plan\n\nFirst **step\n\n- one\n- tw", true)
    expect(html).toMatch(
      /<li>tw<span class="caret" data-slot="caret"><\/span><\/li>\s*<\/ul><\/div>$/,
    )
    expect(render("", true).match(/data-slot="caret"/g)).toHaveLength(1)
    expect(render("\n\n", true).match(/data-slot="caret"/g)).toHaveLength(1)
    expect(render("Done.\n\n- one")).not.toContain("caret")
  })

  // The bug: while a reply streams, a bare "`" shows for a frame or two
  // before the text of its code span arrives.
  test("a streaming reply shows no bare backtick before its code span forms", () => {
    const text = (html: string) => html.replace(/<[^>]*>/g, "")
    for (const partial of [
      "Wait 960s (`",
      "Call capText /`",
      "Run ``",
      "One `a` and `",
      "Two lines\nand `",
    ]) {
      expect(text(render(partial, true))).not.toContain("`")
    }
    // A backtick that is text, code or a fence stays.
    expect(render("Run `ls`", true)).toContain("<code>ls<")
    expect(render("Run `ls", true)).toContain("<code>ls<")
    expect(text(render("Run `a ``", true))).toContain("``")
    expect(text(render("```sh\nls `", true))).toContain("ls `")
    expect(text(render("Wait 960s (`", false))).toContain("`")
    expect(text(render("Escape it with \\`", true))).toContain("`")
  })

  // The bug: an agent writes one item per line with no blank line between,
  // and the reply shows them as one paragraph joined by spaces.
  test("a single line break in a reply shows as a line break", () => {
    const html = render("one\ntwo\nthree")
    expect(html).toContain("<p>one<br/>\ntwo<br/>\nthree</p>")
    // While it streams, the caret stays at the end of the last line.
    expect(render("one\ntwo\nthr", true)).toContain(
      'thr<span class="caret" data-slot="caret"></span></p>',
    )
    // Code keeps its own lines, with no break element in it.
    expect(render("```\na\nb\n```")).toContain("<code>a\nb\n</code>")
  })
  // The bug: while a table streams, its header shows as a line of raw pipes
  // until the divider row arrives, then turns into a table.
  test("a streaming table shows no raw pipes and grows by whole rows", () => {
    const text = (html: string) => html.replace(/<[^>]*>/g, "")
    const head = "Done.\n\n| Split | After |\n"
    for (const partial of [
      "Done.\n\n| Spl",
      head,
      `${head}| --- | -`,
      `${head}| --- | --- |\n| 1 | 1:0`,
    ]) {
      expect(text(render(partial, true))).not.toContain("|")
    }
    expect(render(`${head}| --- | --- |\n`, true)).toContain("<table")
    expect(text(render(`${head}| --- | --- |\n| 1 | 1:0`, true))).not.toContain(
      "1:0",
    )
    // Text after the table, and a finished reply, show in full.
    expect(
      text(render(`${head}| --- | --- |\n| 1 | 1:02 |\n\nAll`, true)),
    ).toContain("All")
    expect(text(render("Done.\n\n| Spl"))).toContain("| Spl")
  })

  // The bug: a code block in a reply shows other text, or loses its caret
  // or its fade, while it streams or after. With no rehype plugins of the
  // caller, a code block skips the Markdown parse, and a text that ends in
  // code skips the repair, so both paths must render the same page at each
  // step of the stream.
  test("a code block renders the same with no parse at each step", () => {
    const reply = [
      "Here is the file:\n\n```ts\nconst a = 1\n\n\tconst b = `x`\n````\n```\n",
      "\n~~~ c\\+\\+ meta\n```\n~~~~\n\n``` `text`\n\n   ```\nindented\n   ```\n",
      "\n```\n```   \nafter **bold\n```diff\n+a \n ctx  \n\n",
      `\n\n\`\`\`ts\n${"l\n".repeat(55)}\`\`\`\n`,
    ].join("")
    for (let end = 0; end <= reply.length; end++) {
      for (const [streaming, caret] of [
        [true, true],
        [true, false],
        [false, false],
      ] as const) {
        const props = {
          text: reply.slice(0, end),
          streaming,
          caret,
          fadeIn: !caret,
        }
        expect(
          renderToStaticMarkup(<MarkdownText {...props} />).replace(
            parts,
            "$1",
          ),
        ).toBe(
          renderToStaticMarkup(<MarkdownText {...props} rehypePlugins={[]} />),
        )
      }
    }
  })
})
