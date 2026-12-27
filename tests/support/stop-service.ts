// The service process of platform/main.test.ts: platform/main.ts with its
// stop on a signal.
import { join } from "node:path"

import { startService, stopOnSignals } from "@/platform/main"

const service = await startService({
  env: process.env,
  staticDir: join(import.meta.dir, "../../web/dist"),
  log: (line) => console.log(line),
})
console.log(`ready ${service.url} recovered=`)
stopOnSignals(service, { log: (line) => console.log(line) })
