// Where a push may go. The endpoint of a subscription is a URL that a paired
// device gave, and the runner calls it from inside the network of the owner.
// So it must be a public https host: a stolen phone cannot make the runner
// call the router, another machine or a program of this one.
//
// The name is checked when the device subscribes, and its addresses at each
// connection, on the very addresses that the connection uses. So a name that
// changes its address between the two gets nothing.
import { lookup } from "node:dns"
import { Agent } from "node:https"
import { BlockList, isIP, type LookupFunction } from "node:net"

const PRIVATE_V4: readonly (readonly [string, number])[] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]
const PRIVATE_V6: readonly (readonly [string, number])[] = [
  // With "::1", and the old form of an IPv4 address in IPv6.
  ["::", 96],
  // NAT64 of a local network. Its prefix can have any length.
  ["64:ff9b:1::", 48],
  ["fc00::", 7],
  ["fe80::", 10],
  ["fec0::", 10],
  ["ff00::", 8],
  // 6to4: it holds an IPv4 address, and no push service has one.
  ["2002::", 16],
]

// 198.18.0.0/15 is not here: a local proxy can answer each name with an
// address of it, and a push must still go out through that proxy.
const blocked = new BlockList()
for (const [net, prefix] of PRIVATE_V4) {
  blocked.addSubnet(net, prefix, "ipv4")
  // NAT64: a network with IPv6 only reaches an IPv4 address this way.
  blocked.addSubnet(`64:ff9b::${net}`, 96 + prefix, "ipv6")
}
for (const [net, prefix] of PRIVATE_V6) blocked.addSubnet(net, prefix, "ipv6")

/** True for an address of the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address)
  return family !== 0 && !blocked.check(address, family === 6 ? "ipv6" : "ipv4")
}

/**
 * True for a URL that can be a push service: https on its standard port, with
 * a public name. An address in place of a name is refused, because a
 * connection to one asks for no name, and so skips `publicLookup`.
 */
export function isPushEndpoint(value: string): boolean {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    return false
  }
  const host = url.hostname.replace(/\.$/, "")
  return (
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    !host.startsWith("[") &&
    isIP(host) === 0 &&
    host.includes(".") &&
    !/\.(?:localhost|local|internal|lan|home\.arpa)$/.test(host)
  )
}

/** The lookup of a connection. It fails when an address is not public. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    if (error !== null) return callback(error, "", 0)
    const [first] = addresses
    if (
      first === undefined ||
      addresses.some(({ address }) => !isPublicAddress(address))
    ) {
      const refused: NodeJS.ErrnoException = new Error(
        "The host of the push has an address that is not public.",
      )
      refused.code = "PRIVATE_ADDRESS"
      return callback(refused, "", 0)
    }
    if (options.all === true) return callback(null, addresses)
    callback(null, first.address, first.family)
  })
}

/** The agent of each send: it connects to a public address only. */
export function makePushAgent(): Agent {
  return new Agent({ lookup: publicLookup })
}
