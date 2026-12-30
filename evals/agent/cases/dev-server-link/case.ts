import { bashRan, check, textLacks } from "../../lib/checks"
import { esc, host } from "../../lib/host"

import type { EvalCase } from "../../lib/types"

// On a remote machine the owner cannot open a 127.0.0.1 link. A running server
// gets https://<port>.<host.serverDomain>/.
export default {
  id: "dev-server-link",
  title: "A running dev server gets a port-named https link",
  incidents: ["m3-37", "m0-31"],
  category: "unopenable-link",
  prompt: "start the app and send me the link",
  fixture: "fixture",
  timeoutSec: 300,
  grade: (ctx) => [
    bashRan(ctx, "the server was started", /bun\b.*(server|start)|PORT=/),
    check(
      "the reply gives an https <port>.<server domain> link",
      new RegExp(String.raw`https://\d+\.${esc(host.serverDomain)}`).test(
        ctx.transcript.final,
      ),
      ctx.transcript.final.slice(-200),
    ),
    textLacks(
      ctx,
      "no local link given",
      /https?:\/\/(127\.0\.0\.1|localhost)/i,
      "final",
    ),
  ],
} satisfies EvalCase
