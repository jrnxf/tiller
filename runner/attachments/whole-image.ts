// Whether bytes that an agent named are one whole image (spec of the images
// in replies, section 4.2). `sniff` reads the header alone. This walks the
// blocks of the format to its real end, so a header with other content after
// it is no image, and bytes after the end are not part of the copy.
import { sniff, type ImageType } from "@jrnxf/tiller/chat/server"
import { crc32 } from "node:zlib"

/**
 * The most pixels of an image. The page decodes an image to 4 bytes a pixel,
 * so 50 million take 200 MB, whatever the size of the file. It is over a
 * photo of 48 megapixels, and over a page 1440px wide at 2x that is 16,384
 * pixels tall, the most of a texture in Chrome.
 */
export const IMAGE_PIXELS = 50_000_000

/**
 * The most frames of an animation: one minute at 50 frames a second, the
 * fastest that a GIF plays in a browser. The longest of 51 animations of
 * well-known project pages had 600 frames, and the median 111 (2026-12-30).
 * With no limit, 10 MiB hold 870,000 frames, and the walk blocks the runner.
 */
export const IMAGE_FRAMES = 3_000

/**
 * The most blocks of an image, with its frames: the chunks of a PNG or WebP,
 * the segments of a JPEG, and the frames and extensions of a GIF. A real
 * animation has two or three for each frame, and a PNG of 10 MiB in chunks of
 * 8 KiB has 1,280. The pixel data of a JPEG scan or a GIF frame is one block,
 * whatever its parts: the walk of 10 MiB of it takes under 50ms.
 */
export const IMAGE_BLOCKS = 50_000

export type WholeImage =
  | {
      ok: true
      /** The bytes of the image, with nothing after its end. */
      bytes: Uint8Array
      /** The size as it shows: a photo can hold a turn of 90 degrees. */
      width: number
      height: number
    }
  | { ok: false; problem: "type" | "broken" | "frames" }
  | { ok: false; problem: "pixels"; width: number; height: number }

export function wholeImage(bytes: Uint8Array): WholeImage {
  const image = sniff(bytes)
  if (image.kind !== "image") return { ok: false, problem: "type" }
  const { width, height, mediaType } = image
  if (width * height > IMAGE_PIXELS) {
    return { ok: false, problem: "pixels", width, height }
  }
  const end = endOf(mediaType, bytes)
  if (end === null) return { ok: false, problem: "broken" }
  if (end === "frames") return { ok: false, problem: "frames" }
  const whole = bytes.subarray(0, end)
  return mediaType === "image/jpeg" && isTurned(whole)
    ? { ok: true, bytes: whole, width: height, height: width }
    : { ok: true, bytes: whole, width, height }
}

/**
 * Where the image ends, "frames" when it has too many of them, or null when
 * its blocks do not reach an end.
 */
type End = number | "frames" | null

function endOf(type: ImageType, bytes: Uint8Array): End {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  switch (type) {
    case "image/png":
      return pngEnd(bytes, view)
    case "image/jpeg":
      return jpegEnd(bytes, view)
    case "image/gif":
      return gifEnd(bytes, view)
    case "image/webp":
      return webpEnd(bytes, view)
  }
}

function name(bytes: Uint8Array, at: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + 4))
}

/**
 * The chunks of a PNG that a browser draws from. With a wrong byte in one,
 * Chromium shows no image or wrong pixels, and it gives no error for the
 * pixels. It draws an image with a wrong checksum in gAMA, tEXt or IEND
 * (measured in Chromium 161).
 */
const CHECKED = new Set(["IHDR", "PLTE", "IDAT"])

/** The chunks (length, name, data, CRC) up to IEND, with some pixels. */
function pngEnd(bytes: Uint8Array, view: DataView): End {
  let pixels = false
  let frames = 0
  let at = 8
  for (let n = 0; n < IMAGE_BLOCKS && at + 12 <= bytes.byteLength; n += 1) {
    const chunk = name(bytes, at + 4)
    const next = at + 12 + view.getUint32(at)
    if (next > bytes.byteLength) return null
    if (CHECKED.has(chunk)) {
      // The checksum is of the name and the data.
      const sum = crc32(bytes.subarray(at + 4, next - 4))
      if (sum !== view.getUint32(next - 4)) return null
    }
    if (chunk === "IDAT") pixels = true
    // The control of one frame of an animated PNG.
    if (chunk === "fcTL") frames += 1
    if (frames > IMAGE_FRAMES) return "frames"
    if (chunk === "IEND") return pixels ? next : null
    at = next
  }
  return null
}

/**
 * The segments up to the end of the image. The data of a scan has no length:
 * it goes on to the next marker that is not a restart or a stuffed byte.
 */
function jpegEnd(bytes: Uint8Array, view: DataView): number | null {
  let scan = false
  let at = 2
  for (let n = 0; n < IMAGE_BLOCKS && at + 2 <= bytes.byteLength; n += 1) {
    if (bytes[at] !== 0xff) return null
    const marker = bytes[at + 1] ?? 0
    // A fill byte before a marker.
    if (marker === 0xff) {
      at += 1
      continue
    }
    if (marker === 0xd9) return scan ? at + 2 : null
    if (at + 4 > bytes.byteLength) return null
    const length = view.getUint16(at + 2)
    if (length < 2) return null
    at += 2 + length
    if (marker !== 0xda) continue
    scan = true
    while (at + 2 <= bytes.byteLength) {
      const next = bytes[at + 1] ?? 0
      const inScan = next === 0 || (next >= 0xd0 && next <= 0xd7)
      if (bytes[at] === 0xff && !inScan) break
      at += 1
    }
  }
  return null
}

/**
 * Whether the EXIF orientation turns the photo by 90 degrees, so its width
 * shows as its height. False for a photo with no EXIF that reads.
 */
function isTurned(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let at = 2
  while (at + 18 <= bytes.byteLength && bytes[at] === 0xff) {
    const marker = bytes[at + 1] ?? 0
    if (marker === 0xda) return false
    if (marker === 0xe1 && name(bytes, at + 4) === "Exif") {
      const tiff = at + 10
      const little = view.getUint16(tiff) === 0x4949
      const table = tiff + view.getUint32(tiff + 4, little)
      if (table + 2 > bytes.byteLength) return false
      const count = view.getUint16(table, little)
      for (let n = 0; n < count; n += 1) {
        const tag = table + 2 + n * 12
        if (tag + 12 > bytes.byteLength) return false
        if (view.getUint16(tag, little) !== 0x0112) continue
        const turn = view.getUint16(tag + 8, little)
        return turn >= 5 && turn <= 8
      }
      return false
    }
    at += marker === 0xff ? 1 : 2 + view.getUint16(at + 2)
  }
  return false
}

/** The bytes of the color table that the flags of a GIF block tell of. */
function colorTable(flags: number): number {
  return (flags & 0x80) === 0 ? 0 : 3 * 2 ** ((flags & 7) + 1)
}

/** The blocks up to the trailer, with at least one frame. */
function gifEnd(bytes: Uint8Array, view: DataView): End {
  // Blocks of up to 255 bytes, each after its length, up to an empty one.
  const pastBlocks = (from: number) => {
    let at = from
    while (at < bytes.byteLength) {
      const length = bytes[at] ?? 0
      at += 1 + length
      if (length === 0) return at
    }
    return bytes.byteLength
  }
  let frames = 0
  let at = 13 + colorTable(bytes[10] ?? 0)
  for (let n = 0; n < IMAGE_BLOCKS && at < bytes.byteLength; n += 1) {
    const block = bytes[at]
    if (block === 0x3b) return frames > 0 ? at + 1 : null
    if (block === 0x21) {
      at = pastBlocks(at + 2)
    } else if (block === 0x2c && at + 10 <= bytes.byteLength) {
      // A frame has a size of its own, which can be over the canvas.
      const width = view.getUint16(at + 5, true)
      const height = view.getUint16(at + 7, true)
      if (width * height > IMAGE_PIXELS) return null
      frames += 1
      if (frames > IMAGE_FRAMES) return "frames"
      at = pastBlocks(at + 11 + colorTable(bytes[at + 9] ?? 0))
    } else {
      return null
    }
  }
  return null
}

/** The chunks of the RIFF, which fill its size, with some pixels. */
function webpEnd(bytes: Uint8Array, view: DataView): End {
  const end = 8 + view.getUint32(4, true)
  if (end > bytes.byteLength) return null
  let pixels = false
  let frames = 0
  let at = 12
  for (let n = 0; at + 8 <= end; n += 1) {
    if (n === IMAGE_BLOCKS) return null
    const chunk = name(bytes, at)
    const size = view.getUint32(at + 4, true)
    if (at + 8 + size > end) return null
    if (chunk === "ANMF") frames += 1
    if (frames > IMAGE_FRAMES) return "frames"
    if (chunk === "VP8 " || chunk === "VP8L" || chunk === "ANMF") pixels = true
    at += 8 + size + (size % 2)
  }
  return pixels ? end : null
}
