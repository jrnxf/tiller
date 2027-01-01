import { makeDoorFetch } from "@shared/machine/door-fetch"

/** The `fetch` of the page to a door. A stream that is silent ends. */
export const doorFetch = makeDoorFetch((input, init) => fetch(input, init))
