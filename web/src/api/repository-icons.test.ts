import { afterEach, beforeEach, expect, jest, test } from "bun:test"

import { holdIconUrl, ICON_URL_KEEP_MS, iconUrl } from "./repository-icons"

beforeEach(() => {
  jest.useFakeTimers()
})

afterEach(() => {
  jest.useRealTimers()
})

/** True when the bytes behind a blob URL can still be read. */
const opens = (url: string | null) =>
  fetch(url ?? "").then(
    () => true,
    () => false,
  )

// Bug: the page keeps the file of each repository of each machine until it
// closes. Or one row that leaves the list breaks the icon of the other rows.
test("the URL of an icon lives as long as a mark shows it", async () => {
  const icon = new Blob(["<svg/>"], { type: "image/svg+xml" })
  const leaveFirst = holdIconUrl(icon)
  const leaveSecond = holdIconUrl(icon)
  const url = iconUrl(icon)

  leaveFirst()
  jest.advanceTimersByTime(ICON_URL_KEEP_MS)
  expect(iconUrl(icon)).toBe(url)
  expect(await opens(url)).toBe(true)

  // A row that scrolls away and back keeps the same URL.
  leaveSecond()
  jest.advanceTimersByTime(ICON_URL_KEEP_MS - 1)
  const leaveAgain = holdIconUrl(icon)
  jest.advanceTimersByTime(ICON_URL_KEEP_MS)
  expect(iconUrl(icon)).toBe(url)

  leaveAgain()
  jest.advanceTimersByTime(ICON_URL_KEEP_MS)
  expect(iconUrl(icon)).toBeNull()
  expect(await opens(url)).toBe(false)
})
