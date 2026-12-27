import { expect, test } from "bun:test"

import { removedPath } from "./removed-path"

// The bug: an old push message opens "No page at this URL".
test("an old link opens the removed page, and a page that stays does not", () => {
  const isRemoved = (link: string) =>
    removedPath(new URL(link, "https://tiller.example.com").pathname)
  const old = [
    "/agents",
    "/agents/echo?tab=store&key=feeds",
    "/overview#week",
    "/runs?state=failed",
    "/runs/0b1f?handoff=open",
    "/approve/0b1f",
    "/tickets#ticket-acme-web-12",
    "/known-issues?finding=12",
    "/schedule",
    "/repositories/acme/web",
  ]
  expect(old.filter((link) => !isRemoved(link))).toEqual([])
  const stay = [
    "/threads/0b1f",
    "/automations",
    "/repositories",
    "/repositories/acme/web/settings",
  ]
  expect(stay.filter(isRemoved)).toEqual([])
})
