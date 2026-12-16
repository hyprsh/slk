// The pictures of a thread's folder that a reply shows, which `GET /api/file`
// answers (host/main.ts). A path is judged as the permissions judge a tool's (host/gate.ts): by where it really
// leads, which must be in the folder and not in slk's data folder. Only the four kinds of picture every browser draws,
// by their bytes: an SVG can hold a script, and is not one of them.
import { closeSync, constants, fstatSync, openSync, type Stats, statSync } from "node:fs";
import { isDataFile, readFd, realTarget, toolPath, within } from "./gate.ts";

/** The largest picture that is answered. */
const mostPicture = 20 * 1024 * 1024;

/** The kind of picture `bytes` are, by how they begin, or nothing. */
function kindOf(bytes: Buffer): string | undefined {
  // A character for each byte.
  const text = bytes.toString("latin1", 0, 12);
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (text.startsWith("GIF87a") || text.startsWith("GIF89a")) return "image/gif";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return undefined;
}

/**
 * The picture at `path` in a thread that works in `folder`: relative to the folder, or absolute. Refused, with the
 * reason, when it leads outside the folder or into the data folder `home`, is not a file, is larger than 20 MB, or is
 * not a PNG, JPEG, GIF or WebP.
 */
export function picture(folder: string, home: string, path: string): { bytes: Uint8Array; type: string } {
  let real: string;
  let judged: Stats;
  try {
    real = realTarget(toolPath(folder, path));
    judged = statSync(real);
  } catch {
    throw new Error("No such picture.");
  }
  if (!within(real, folder) || isDataFile(real, home))
    throw new Error("Only pictures of the thread's folder are shown.");
  // Read once, by what is opened: not through a link in its place, and only the file that was judged, so that a folder
  // of the path that became a link since leads nowhere else.
  let file: number;
  try {
    file = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    throw new Error("No such picture.");
  }
  try {
    const found = fstatSync(file);
    if (!found.isFile() || found.dev !== judged.dev || found.ino !== judged.ino) throw new Error("No such picture.");
    if (found.size > mostPicture) throw new Error("The picture is over 20 MB.");
    const bytes = readFd(file, found.size);
    const type = kindOf(bytes);
    if (!type) throw new Error("Not a PNG, JPEG, GIF or WebP picture.");
    return { bytes, type };
  } finally {
    closeSync(file);
  }
}

/**
 * Which of `paths` are files of a thread that works in `folder`, judged as `picture` judges a path: where it really
 * leads, in the folder and not in the data folder `home`. For a reply's references.
 */
export function filesIn(folder: string, home: string, paths: readonly string[]): string[] {
  return [...new Set(paths)].filter((path) => {
    try {
      const real = realTarget(toolPath(folder, path));
      // A file first: a data folder's file under another name is looked for only among files of the folder.
      return statSync(real).isFile() && within(real, folder) && !isDataFile(real, home);
    } catch {
      return false;
    }
  });
}
