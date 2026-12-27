import { ACCESS_REFUSAL } from "@jrnxf/tiller/chat/protocol"
import { describe, expect, test } from "bun:test"

import { engineRoutes } from "./engine-routes"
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

// Bugs: a service with no token, or a wrong token, lets a machine answer a
// ticket list. A service with no token also locks the console out.
describe("the ticket API token", () => {
  const token = "0123456789abcdef".repeat(4)
  const base = {
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
  }
  const answer = (headers: Record<string, string>, ticketToken?: string) =>
    statusOf(
      checkRequest(
        new Request("https://tiller.example.com/api/ticket-lists/1/answer", {
          method: "POST",
          headers: {
            host: "tiller.example.com",
            "content-type": "application/json",
            ...headers,
          },
          body: "{}",
        }),
        guardPolicy(
          loadConfig({ ...base, TICKETS_API_TOKEN: ticketToken }),
          3000,
        ),
        { acceptsTicketToken: true },
        "127.0.0.1",
        credentials,
      ),
    )

  test("takes only the token that is set, in place of the Origin", async () => {
    expect(
      await answer({ authorization: `Bearer ${token}` }, token),
    ).toBeUndefined()
    expect(
      await answer({ authorization: `bearer ${token}` }, token),
    ).toBeUndefined()
    expect(await answer({ authorization: `Bearer ${token}0` }, token)).toBe(401)
    expect(await answer({ authorization: "Bearer" }, token)).toBe(401)
    expect(await answer({ authorization: `Basic ${token}` }, token)).toBe(401)
    expect(await answer({}, token)).toBe(401)
    expect(await answer(deviceCookie, token)).toBe(403)
  })

  test("with no token set, a bearer request gets 404 and the console goes on", async () => {
    expect(await answer({ authorization: `Bearer ${token}` })).toBe(404)
    expect(
      await answer({ origin: "https://tiller.example.com", ...deviceCookie }),
    ).toBeUndefined()
    expect(
      await answer({ authorization: `Bearer ${deviceSecret}` }),
    ).toBeUndefined()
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
// service gets every route, owner controls included, because it can send the
// listen address of the service as its Host and its Origin. The runs token
// reaches an owner control. The console through the proxy breaks once the
// list of trusted peers is set.
describe("the caller rule and the runs token", () => {
  const runsToken = "fedcba9876543210".repeat(4)
  const listen = "10.0.3.5"
  const proxy = "10.0.1.20"
  const stranger = "10.0.2.9"
  const config = loadConfig({
    DATABASE_URL: "postgres://user:pw@127.0.0.1:5432/tiller",
    PUBLIC_ORIGIN: "https://tiller.example.com",
    LISTEN_HOST: listen,
    RUNS_API_TOKEN: runsToken,
    TRUSTED_PEERS: proxy,
  })
  const policy = guardPolicy(config, 3000)
  const routes = defaultRoutes(
    {
      db: {} as never,
      // No handler runs here.
      engine: engineRoutes({
        config,
        registry: {} as never,
        db: {} as never,
        executor: { subscribeAll: () => () => undefined } as never,
      }),
    },
    config,
    { keepaliveMs: 1 },
  )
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

  test("a peer that is not trusted reaches the run, reminder, outcome, finding, proposal and host reading routes alone, and only with the token", async () => {
    const taken: string[] = []
    for (const route of routes) {
      const answered = await status(
        route,
        pathOf(route.path),
        route.method,
        stranger,
        {
          authorization: `Bearer ${runsToken}`,
        },
      )
      if (answered === undefined) taken.push(`${route.method} ${route.path}`)
    }
    expect(taken.toSorted()).toEqual([
      "DELETE /api/reminders/:id",
      "GET /api/agents/:id/outcomes",
      "GET /api/findings",
      "GET /api/findings/:id",
      "GET /api/machine",
      "GET /api/outcomes",
      "GET /api/push/devices",
      "GET /api/reminders",
      "GET /api/runs",
      "GET /api/runs/:id",
      "GET /api/runs/:id/events",
      "PATCH /api/findings/:id",
      "PATCH /api/reminders/:id",
      "POST /api/reminders",
      "POST /api/runs",
      "POST /api/runs/:id/cancel",
      "POST /api/runs/:id/follow-up",
      "POST /api/runs/:id/retry",
      "POST /api/runs/:id/steer",
      "POST /api/ticket-lists",
    ])
    for (const route of routes) {
      const path = pathOf(route.path)
      expect(await status(route, path, route.method, stranger)).toBeOneOf([
        401, 403,
      ])
      expect(
        await status(route, path, route.method, `::ffff:${stranger}`, {
          authorization: `Bearer ${runsToken}0`,
        }),
      ).toBeOneOf([401, 403])
    }
    // A path with no route, such as a page of the console.
    expect(await status(null, "/", "GET", stranger)).toBe(403)
    // A stolen device credential, from a peer that is not trusted. The
    // check of a credential marks its last use, so it must not run: a valid
    // secret and a wrong one get the same answer, and the runs token still
    // works.
    const runs = routes.find(
      (route) => route.method === "GET" && route.path === "/api/runs",
    )
    const untouched: CredentialCheck = () => {
      throw new Error("A peer that is not trusted reached the credential check")
    }
    const answers: (number | undefined)[] = []
    for (const headers of [
      { authorization: `Bearer ${deviceSecret}` },
      { authorization: `Bearer ${deviceSecret}`, ...deviceCookie },
      { authorization: `Bearer agd_${"b".repeat(43)}` },
    ]) {
      answers.push(
        await status(
          runs ?? null,
          "/api/runs",
          "GET",
          stranger,
          headers,
          untouched,
        ),
      )
    }
    expect(answers).toEqual([401, 401, 401])
    expect(
      await status(
        runs ?? null,
        "/api/runs",
        "GET",
        stranger,
        { authorization: `Bearer ${runsToken}` },
        untouched,
      ),
    ).toBeUndefined()
  })

  test("the runs token reaches no owner control, from a trusted peer too", async () => {
    for (const route of routes.filter((each) => !each.acceptsRunsToken)) {
      const path = pathOf(route.path)
      const headers = { authorization: `Bearer ${runsToken}` }
      expect(await status(route, path, route.method, proxy, headers)).toBe(403)
    }
  })

  test("the proxy, loopback and the service itself keep every route", async () => {
    const answer = routes.find(
      (route) => route.path === "/api/approvals/:id" && route.method === "POST",
    )
    expect(answer).toBeDefined()
    const path = `/api/approvals/${id}`
    for (const peer of [proxy, `::ffff:${proxy}`, "127.0.0.1", "::1", listen]) {
      expect(
        await status(answer ?? null, path, "POST", peer, deviceCookie),
      ).toBeUndefined()
      // A peer address never replaces a credential (sign-in rule 1).
      expect(await status(answer ?? null, path, "POST", peer)).toBe(401)
    }
    // With no list, every peer is trusted, as before.
    const open = guardPolicy({ ...config, trustedPeers: undefined }, 3000)
    expect(isTrustedPeer(open, stranger)).toBe(true)
  })
})
