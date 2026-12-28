// The keepalive of the event streams at the door of a runner (no server spec
// 5.1), and how long the page waits for one. The door writes it, and the page
// reads it, so both read these numbers.

/** The door looks this often if a stream was quiet, and then writes. */
export const DOOR_KEEPALIVE_MS = 15_000

/**
 * A stream of the door with no byte for this long is lost: the machine lost
 * its power or its network, and no one closed the connection. A stream that
 * works is quiet for two keepalives at most, so this leaves one more.
 */
export const DOOR_SILENT_MS = 3 * DOOR_KEEPALIVE_MS
