// The production Worker of the relay, with its own config, in the local runtime
// of Cloudflare. Each request that it makes goes to `apple`, and none leaves
// this machine.
import {
  convertV4MiniflareOptions,
  Miniflare,
  type Request as MiniflareRequest,
  Response as MiniflareResponse,
} from "miniflare"
import { generateKeyPairSync } from "node:crypto"
import { join } from "node:path"
import { unstable_getMiniflareWorkerOptions as workerOptionsOf } from "wrangler"

export type LocalRelay = {
  url: URL
  /** The public half of the push key, to check a provider token. */
  applePublicKey: string
  /** What the relay wrote to its log. */
  log: string[]
  stop(): Promise<void>
}

async function bundled(entry: string): Promise<string> {
  const { logs, outputs, success } = await Bun.build({
    entrypoints: [entry],
    external: ["cloudflare:*"],
    conditions: ["workerd"],
  })
  const [output] = outputs
  if (!success || output === undefined) throw new AggregateError(logs)
  return output.text()
}

export async function startLocalRelay({
  apple,
  folder,
  secrets = {},
}: {
  apple(request: MiniflareRequest): Promise<MiniflareResponse>
  /** Where the objects keep their rows. */
  folder: string
  /** In place of the ones of a normal relay (`../src/env.ts`). */
  secrets?: Record<string, string>
}): Promise<LocalRelay> {
  const root = join(import.meta.dir, "..")
  const { modulesRules: _rules, ...options } = workerOptionsOf(
    join(root, "wrangler.jsonc"),
  ).workerOptions
  const pair = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  })
  const bindings = {
    APPLE_KEY: pair.privateKey,
    APPLE_KEY_ID: "EXAMPLEKEY",
    APPLE_TEAM_ID: "EXAMPLETEM",
    NEW_MACHINES: "on",
    ...secrets,
  }
  const log: string[] = []
  const runtime = new Miniflare({
    ...convertV4MiniflareOptions({
      ...options,
      modules: true,
      script: await bundled(join(root, "src/worker.ts")),
      bindings,
      outboundService: apple,
    }),
    resourcePersistencePath: folder,
    handleStructuredLogs: ({ message }) => log.push(message),
  })
  return {
    url: await runtime.ready,
    applePublicKey: pair.publicKey,
    log,
    stop: () => runtime.dispose(),
  }
}

export { MiniflareResponse as AppleResponse }
