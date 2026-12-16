// `bun run remove-service`: stops slk's launchd agent and removes it and the executable that
// `bun run install-service` installed. The data folder (~/.slk: threads, token, logs) is left as it is. Safe to run
// again, and when nothing is installed. The same environment as the install chooses the paths and the label.
import { rmSync } from "node:fs";
import { servicePaths, unload } from "./install-service.ts";

const paths = servicePaths();
await unload(paths);
rmSync(paths.plist, { force: true });
rmSync(paths.binary, { force: true });
console.log(`Removed ${paths.label}, ${paths.plist} and ${paths.binary}. ${paths.data} is kept.`);
