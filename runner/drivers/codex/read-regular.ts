import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from "node:fs"

/**
 * The text of the file at `path`, or null when it is not a regular file (a
 * FIFO, a device or a folder): a plain read of a FIFO blocks the runner until
 * a writer opens it, and a read of `/dev/zero` never ends. Codex refuses the
 * thread start for such a file too (`thread/start` fails with -32600). The
 * open follows links, as Codex does, and
 * does not block on a FIFO. The check reads the file that is open, so the
 * path cannot change between the check and the read.
 */
export function readRegular(path: string): string | null {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    return fstatSync(fd).isFile() ? readFileSync(fd, "utf8") : null
  } finally {
    try {
      closeSync(fd)
    } catch {
      // A failed close keeps the result: the file can only narrow trust.
    }
  }
}
