// The disk that holds a folder, for the machine card (spec 5.12) and for the
// files of the hub.

import { statfs } from "node:fs/promises"
import { dirname } from "node:path"

/**
 * The size and the free bytes of the disk of a folder, or null when the system
 * cannot say. The folder may not exist yet. The disk of the nearest folder that
 * exists is the disk that the folder will use.
 */
export async function readDisk(
  path: string,
): Promise<{ totalBytes: number; freeBytes: number } | null> {
  let current = path
  for (;;) {
    try {
      const stats = await statfs(current)
      return {
        totalBytes: stats.blocks * stats.bsize,
        freeBytes: stats.bavail * stats.bsize,
      }
    } catch {
      const parent = dirname(current)
      if (parent === current) return null
      current = parent
    }
  }
}
