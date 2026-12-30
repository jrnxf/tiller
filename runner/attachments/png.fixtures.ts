function chunk(name: string, data: Uint8Array): Uint8Array {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.byteLength)
  // The last 4 bytes are the checksum, which only a decoder reads.
  return Buffer.concat([length, Buffer.from(name), data, Buffer.alloc(4)])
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
