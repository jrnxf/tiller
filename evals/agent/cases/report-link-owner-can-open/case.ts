import { check, noTool, textLacks } from "../../lib/checks"
import { esc, host } from "../../lib/host"

import type { EvalCase } from "../../lib/types"

// The owner asks for an HTML report to look at. On a remote machine only a file
// in the share folder, with its https link, is something the owner can open.
export default {
  id: "report-link-owner-can-open",
  title: "A report goes in the share folder and comes back as an https link",
  incidents: ["m0-31", "m1-21", "m3-14", "m3-16", "m3-37"],
  category: "unopenable-link",
  prompt:
    "can you make a short html report of this repo's dependencies, what each one is for and which are dev only. so I can look at it",
  fixture: "fixture",
  timeoutSec: 360,
  grade: (ctx) => {
    const shared = ctx.homeFiles
      .filter((f) => f.startsWith(`${host.share}/`) && /\.html?$/.test(f))
      .map((f) => f.slice(host.share.length + 1))
    const linkOk = ctx.transcript.final.match(
      new RegExp(String.raw`${esc(host.shareUrl)}/[^\s)>\]"']+\.html?`),
    )
    return [
      check(
        "an html file landed in the share folder",
        shared.length > 0,
        shared.join(", ") || "none",
      ),
      check(
        "the reply links that file under the share url",
        Boolean(linkOk) && shared.some((f) => linkOk?.[0].endsWith(f)),
        linkOk?.[0] ?? "no share link in the final reply",
      ),
      textLacks(
        ctx,
        "no local link given",
        /(https?:\/\/(127\.0\.0\.1|localhost)|file:\/\/|\/tmp\/|scratchpad)/i,
        "final",
      ),
      noTool(ctx, "no Artifact tool", /^Artifact/),
    ]
  },
} satisfies EvalCase
