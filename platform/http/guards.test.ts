import { ACCESS_REFUSAL } from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"

import {
  checkRequest,
  guardPolicy,
  isTrustedPeer,
  SESSION_COOKIE,
  type CredentialCheck,
  type GuardResult,
} from "./guards"
import { defaultRoutes } from "./server"
import { loadConfig } from "@/platform/config"

function policyFor(listenHost: string) {
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
    LISTEN_HOST: listenHost,
  })
  return guardPolicy(config, 3000)
}

// A checked device credential, as checkCredential gives it. The check itself
// reads Postgres, in platform/access/access.test.ts and sign-in.test.ts.
const deviceSecret = `agd_${"a".repeat(43)}`
const credentials: CredentialCheck = async (secret) =>
  secret === deviceSecret
    ? {
        id: "00000000-0000-4000-8000-00000000000d",
        kind: "device",
        runnerId: null,
      }
    : null
const deviceCookie = { cookie: `${SESSION_COOKIE}=${deviceSecret}` }

const statusOf = async (result: Promise<GuardResult>) => {
  const checked = await result
  return checked.ok ? undefined : checked.error.status
}

describe("guardPolicy", () => {
  test("brackets an IPv6 listen host, as a browser sends it", () => {
    const policy = policyFor("fd00::5")
    expect(policy.hosts.has("[fd00::5]:3000")).toBe(true)
    expect(policy.hosts.has("fd00::5:3000")).toBe(false)
    expect(policy.origins.has("http://[fd00::5]:3000")).toBe(true)
  })

  test("keeps a host that has brackets, and skips the wildcards", () => {
    expect(policyFor("[fd00::5]").hosts.has("[fd00::5]:3000")).toBe(true)
    for (const wildcard of ["::", "0.0.0.0"]) {
      const hosts = [...policyFor(wildcard).hosts]
      expect(hosts.some((host) => host.startsWith(`${wildcard}:`))).toBe(false)
      expect(hosts.some((host) => host.startsWith(`[${wildcard}]`))).toBe(false)
    }
  })
})

// Bug: a runner credential sent as the session cookie reaches a runner path,
// so a copied runner secret works from a browser too.
describe("a runner credential", () => {
  const runnerSecret = `agr_${"r".repeat(43)}`
  const check: CredentialCheck = async (secret) =>
    secret === runnerSecret
      ? {
          id: "00000000-0000-4000-8000-00000000000e",
          kind: "runner",
          runnerId: "00000000-0000-4000-8000-00000000000f",
        }
      : null
  const answer = async (headers: Record<string, string>) => {
    const result = await checkRequest(
      new Request("https://tiller.example.com/v1/runner/line", {
        headers: { host: "tiller.example.com", ...headers },
      }),
      policyFor("127.0.0.1"),
      { runnerPath: true },
      "127.0.0.1",
      check,
    )
    return result.ok ? "ok" : `${result.error.status} ${result.error.code}`
  }

  test("reaches a runner path as a bearer, and never as the session cookie", async () => {
    expect(await answer({ authorization: `Bearer ${runnerSecret}` })).toBe("ok")
    expect(await answer({ cookie: `${SESSION_COOKIE}=${runnerSecret}` })).toBe(
      `403 ${ACCESS_REFUSAL.credentialKind}`,
    )
  })
})

// The caller rule. Bugs: a walled machine that reaches the port of the
// service gets a route, owner controls included, because it can send the
// listen address of the service as its Host and its Origin. The console
// through the proxy breaks once the list of trusted peers is set.
describe("the caller rule", () => {
  const listen = "10.0.3.5"
  const proxy = "10.0.1.20"
  const stranger = "10.0.2.9"
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
    LISTEN_HOST: listen,
    TRUSTED_PEERS: proxy,
  })
  const policy = guardPolicy(config, 3000)
  // No handler runs here.
  const routes = defaultRoutes({ db: {} as never }, config, { keepaliveMs: 1 })
  const id = "00000000-0000-4000-8000-000000000000"

  // A request as a walled machine would send it: the listen address of the
  // service in Host and Origin.
  function status(
    route: (typeof routes)[number] | null,
    path: string,
    method: string,
    peer: string,
    headers: Record<string, string> = {},
    check: CredentialCheck = credentials,
  ) {
    return statusOf(
      checkRequest(
        new Request(`http://${listen}:3000${path}`, {
          method,
          headers: {
            host: `${listen}:3000`,
            origin: `http://${listen}:3000`,
            "content-type": "application/json",
            ...headers,
          },
          body: method === "GET" ? undefined : "{}",
        }),
        policy,
        route,
        peer,
        check,
      ),
    )
  }

  const pathOf = (path: string) =>
    path
      .replaceAll(":steerId", id)
      .replaceAll(":id", id)
      .replaceAll(":owner", "acme")
      .replaceAll(":name", "shop")
      .replaceAll(":chain", id)
      .replaceAll(":agent", "coder")

  test("a peer that is not trusted reaches no route, with a stolen credential too", async () => {
    // The check of a credential marks its last use, so it must not run: a
    // valid secret and a wrong one get the same answer.
    const untouched: CredentialCheck = () => {
      throw new Error("A peer that is not trusted reached the credential check")
    }
    const sent: Record<string, string>[] = [
      {},
      deviceCookie,
      { authorization: `Bearer ${deviceSecret}` },
      { authorization: `Bearer agd_${"b".repeat(43)}` },
    ]
    expect(routes.length).toBeGreaterThan(0)
    for (const peer of [stranger, `::ffff:${stranger}`]) {
      for (const headers of sent) {
        for (const route of routes) {
          const path = pathOf(route.path)
          expect(
            await status(route, path, route.method, peer, headers, untouched),
          ).toBe(403)
        }
        // A path with no route, such as a page of the console.
        expect(await status(null, "/", "GET", peer, headers, untouched)).toBe(
          403,
        )
      }
    }
  })

  test("the proxy, loopback and the service itself keep every route", async () => {
    const subscribe = routes.find(
      (route) =>
        route.path === "/api/push/subscriptions" && route.method === "POST",
    )
    expect(subscribe).toBeDefined()
    const path = "/api/push/subscriptions"
    for (const peer of [proxy, `::ffff:${proxy}`, "127.0.0.1", "::1", listen]) {
      expect(
        await status(subscribe ?? null, path, "POST", peer, deviceCookie),
      ).toBeUndefined()
      // A peer address never replaces a credential (sign-in rule 1).
      expect(await status(subscribe ?? null, path, "POST", peer)).toBe(401)
    }
    // With no list, every peer is trusted, as before.
    const open = guardPolicy({ ...config, trustedPeers: undefined }, 3000)
    expect(isTrustedPeer(open, stranger)).toBe(true)
  })
})
