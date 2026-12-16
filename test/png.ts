// A picture for the tests of what reads one.
import { deflateSync } from "node:zlib";

/**
 * An RGB picture of this size as a PNG file: a gradient, which is quick to make and small. With `noise` it is grainy,
 * as a photo is, so that a copy fitted for a model stays large too.
 */
export function png(width: number, height: number, noise = false) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  let seed = 1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = y * (1 + width * 3) + 1 + x * 3;
      seed = noise ? (seed * 1103515245 + 12345) & 0x7fffffff : 0;
      raw[at] = (x * 255) / width + (seed & 15);
      raw[at + 1] = (y * 255) / height + ((seed >> 4) & 15);
      raw[at + 2] = ((x + y) * 255) / (width + height);
    }
  }
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 1 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
