import { crc32 } from "node:zlib"

function chunk(name: string, data: Uint8Array): Uint8Array {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.byteLength)
  const named = Buffer.concat([Buffer.from(name), data])
  const sum = Buffer.alloc(4)
  sum.writeUInt32BE(crc32(named))
  return Buffer.concat([length, named, sum])
}

/**
 * A whole PNG for a test: the blocks of the format, with no real pixels.
 * `bytes` is the size of the file, or 0 for the smallest one.
 */
export function pngOf(width: number, height: number, bytes = 0): Uint8Array {
  const size = Buffer.alloc(13)
  size.writeUInt32BE(width, 0)
  size.writeUInt32BE(height, 4)
  // The signature, IHDR, IEND and the frame of IDAT take 57 bytes.
  const pixels = Buffer.alloc(Math.max(1, bytes - 57), width)
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", size),
      chunk("IDAT", pixels),
      chunk("IEND", new Uint8Array()),
    ]),
  )
}

const hex = (text: string) => Buffer.from(text, "hex")

/** A whole animation for a test: `frames` empty frames of one pixel. */
export function animationOf(
  type: "gif" | "webp" | "png",
  frames: number,
): Uint8Array {
  if (type === "png") {
    // The control of each frame goes after the signature and IHDR.
    const png = Buffer.from(pngOf(1, 1))
    const control = chunk("fcTL", Buffer.alloc(26))
    const controls = Buffer.alloc(control.byteLength * frames, control)
    return new Uint8Array(
      Buffer.concat([png.subarray(0, 33), controls, png.subarray(33)]),
    )
  }
  if (type === "gif") {
    const frame = hex("2c0000000001000100000200")
    return new Uint8Array(
      Buffer.concat([
        Buffer.from("GIF89a"),
        hex("01000100000000"),
        Buffer.alloc(frame.byteLength * frames, frame),
        hex("3b"),
      ]),
    )
  }
  const body = Buffer.concat([
    Buffer.from("WEBPVP8X"),
    hex("0a00000002000000000000000000"),
    Buffer.alloc(8 * frames, Buffer.from("ANMF\0\0\0\0")),
  ])
  const size = Buffer.alloc(4)
  size.writeUInt32LE(body.byteLength)
  return new Uint8Array(Buffer.concat([Buffer.from("RIFF"), size, body]))
}
