// The relay on a test address, with a fake Apple (./apple.ts). Only this entry
// can send to another host than Apple, and the production config does not know
// it. The address of the fake one is a variable of the deploy.
import { makeRelay } from "../src/relay"

import type { Env } from "../src/env"

export { Machine } from "../src/machine"

export default {
  fetch(request, env) {
    const hosts = { sandbox: env.FAKE_APPLE, production: env.FAKE_APPLE }
    return makeRelay(hosts).fetch(request, env)
  },
} satisfies ExportedHandler<Env & { FAKE_APPLE: string }>
