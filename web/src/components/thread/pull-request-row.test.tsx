import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { PullRequestRow } from "./pull-request-row"

import type { PullRequestLine } from "@jrnxf/tiller/chat/client"

const line: PullRequestLine = {
  how: "opened",
  repository: "acme/widgets",
  number: 421,
  title: "Fix the login check",
  url: "https://github.com/acme/widgets/pull/421",
}

// The bug: a `pr.link` entry is data in the log, and a `javascript:` url in
// it became a link that runs a script on a click.
test("a pull request row with a javascript: url runs a script on a click", () => {
  const linked = renderToStaticMarkup(<PullRequestRow line={line} />)
  expect(linked).toContain('href="https://github.com/acme/widgets/pull/421"')

  // The client model gives no url for any link that is not https.
  const plain = renderToStaticMarkup(
    <PullRequestRow line={{ ...line, url: null }} />,
  )
  expect(plain).not.toContain("<a")
  expect(plain).not.toContain("href")
  expect(plain).toContain("Fix the login check")
})
