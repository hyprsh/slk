// The host and the client both import this file, so it imports nothing.

/**
 * Characters that a command or a path can hold and that a reader cannot see as what they are: control characters (but
 * the line break and the tab), spaces that are not the space, and the ones that are invisible or turn the direction
 * of the text. A card draws them as their code point (web/permission.tsx), and a notification does not offer to allow
 * them (host/showable.ts), so that what the user reads is what runs.
 */
const unseen: readonly (readonly [number, number])[] = [
  [0x00, 0x08],
  [0x0b, 0x1f],
  [0x7f, 0xa0],
  [0xad, 0xad],
  [0x34f, 0x34f],
  [0x61c, 0x61c],
  [0x115f, 0x1160],
  [0x1680, 0x1680],
  [0x17b4, 0x17b5],
  [0x180b, 0x180f],
  // Spaces that look like a space and are not one to a shell, the invisible ones, and the turns of direction.
  [0x2000, 0x200f],
  [0x2028, 0x202f],
  [0x205f, 0x206f],
  [0x2800, 0x2800],
  [0x3000, 0x3000],
  [0x3164, 0x3164],
  [0xfe00, 0xfe0f],
  [0xfeff, 0xfeff],
  [0xffa0, 0xffa0],
  [0xfff0, 0xfffb],
  [0x1bca0, 0x1bca3],
  [0x1d173, 0x1d17a],
  [0xe0000, 0xe007f],
  [0xe0100, 0xe01ef],
];
export const isUnseen = (point: number) => unseen.some(([from, to]) => point >= from && point <= to);
