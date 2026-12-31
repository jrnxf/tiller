// Each test name is the bug that it guards, as docs/testing.md asks.
import { expect, test } from "bun:test"

import { animationOf } from "./png.fixtures"
import { IMAGE_BLOCKS, IMAGE_FRAMES, wholeImage } from "./whole-image"

/** One small image of each type, as a browser or an encoder wrote it. */
const IMAGES = [
  {
    type: "png",
    size: [3, 2],
    base64:
      "iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAYAAACddGYaAAAAF0lEQVR4AWJiYGD4D8UMIA4jkAPCDAAAAAD///z8qJQAAAAGSURBVAMAKE4CBeu82ngAAAAASUVORK5CYII=",
  },
  {
    type: "jpeg",
    size: [3, 2],
    base64:
      "/9j/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z",
  },
  {
    type: "webp",
    size: [3, 2],
    base64: "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoDAAIAAUAmJaQAA3AA/v02aAA=",
  },
  {
    type: "gif",
    size: [1, 1],
    base64: "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  },
] as const

const bytesOf = (base64: string) =>
  new Uint8Array(Buffer.from(base64, "base64"))

test.each(IMAGES)(
  "a real $type is refused, or its copy keeps the bytes after its end",
  ({ size: [width, height], base64 }) => {
    const bytes = bytesOf(base64)
    const more = Buffer.concat([bytes, Buffer.from("SECRET=1\n")])
    const whole = { ok: true, bytes, width, height } as const
    expect(wholeImage(bytes)).toEqual(whole)
    expect(wholeImage(new Uint8Array(more))).toEqual(whole)
  },
)

test.each(IMAGES)(
  "a $type that is cut, or a header with other content, is an image",
  ({ type, base64 }) => {
    const bytes = bytesOf(base64)
    // Each length: no cut may throw, and none may pass.
    for (let length = 0; length < bytes.byteLength; length += 1) {
      expect(wholeImage(bytes.slice(0, length)).ok).toBe(false)
    }
    const header = Buffer.from(bytes.slice(0, 30))
    const other = Buffer.concat([header, Buffer.from("SECRET=1\n".repeat(99))])
    // A WebP says its length at the start, so its copy stops there.
    const result = wholeImage(new Uint8Array(other))
    const kept = result.ok ? result.bytes.byteLength : 0
    expect(kept).toBeLessThanOrEqual(type === "webp" ? bytes.byteLength : 0)
  },
)

// Bug: 10 MiB of empty frames blocked the runner for up to 0.3s.
test.each(["gif", "webp", "png"] as const)(
  "an animated %s of any number of frames is walked to its end",
  (type) => {
    expect(wholeImage(animationOf(type, IMAGE_FRAMES)).ok).toBe(true)
    expect(wholeImage(animationOf(type, IMAGE_FRAMES + 1))).toEqual({
      ok: false,
      problem: "frames",
    })
  },
)

// Bug: 10 MiB of empty APP1 segments blocked the runner for 0.5s.
test("a JPEG of any number of segments is walked to its end", () => {
  const jpeg = Buffer.from(bytesOf(IMAGES[1].base64))
  const withSegments = (count: number) => {
    const empty = Buffer.alloc(4 * count, Buffer.from("ffe10002", "hex"))
    const all = [jpeg.subarray(0, 2), empty, jpeg.subarray(2)]
    return new Uint8Array(Buffer.concat(all))
  }
  // The photo has a few segments of its own.
  expect(wholeImage(withSegments(IMAGE_BLOCKS - 20)).ok).toBe(true)
  expect(wholeImage(withSegments(IMAGE_BLOCKS))).toEqual({
    ok: false,
    problem: "broken",
  })
})

test("a photo that the camera turned holds a place of the wrong shape", () => {
  const jpeg = Buffer.from(bytesOf(IMAGES[1].base64))
  // EXIF with one tag: orientation 6, a turn of 90 degrees.
  const exif = Buffer.from(
    "ffe100224578696600004d4d002a00000008000101120003000000010006000000000000",
    "hex",
  )
  const photo = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)])
  expect(wholeImage(new Uint8Array(photo))).toMatchObject({
    ok: true,
    width: 2,
    height: 3,
  })
})
