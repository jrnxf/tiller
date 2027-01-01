// The text of a pairing code and its link (sign-in spec 5.3). It uses no
// `node:` module, so the web app and the phone app read it too.

export const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
export const CODE_LENGTH = 12

/** The page of the door that a pairing link opens. */
export const PAIR_PATH = "/pair"

/** The code in groups of four, as a screen shows it: `K7M2-9QXA-P4TB`. */
export function formatPairingCode(code: string): string {
  return code.match(/.{1,4}/g)?.join("-") ?? code
}

/**
 * Reads a typed code. Ignores case, dashes and spaces, and reads `O` as `0`
 * and `I` and `L` as `1`. Returns the code in the form that `makePairingCode`
 * gives, or null when it is not one.
 */
export function readPairingCode(typed: string): string | null {
  const code = typed
    .toUpperCase()
    .replaceAll(/[\s-]/g, "")
    .replaceAll("O", "0")
    .replaceAll(/[IL]/g, "1")
  if (code.length !== CODE_LENGTH) return null
  for (const character of code) {
    if (!CODE_ALPHABET.includes(character)) return null
  }
  return code
}

/**
 * The link of a pairing: `https://<origin>/pair#<code>`. The code sits in
 * the fragment, which a browser does not send to the server.
 */
export function pairingLink(origin: string, code: string): string {
  const link = new URL(PAIR_PATH, origin)
  link.hash = code
  return link.href
}
