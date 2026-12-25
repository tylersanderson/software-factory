import { fileURLToPath } from "node:url";
import { removeDirectoryWithRetries } from "./clean-utils.mjs";

const distPath = fileURLToPath(new URL("../dist", import.meta.url));

try {
  await removeDirectoryWithRetries(distPath);
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`npm run clean failed while removing dist: ${message}`);
  process.exitCode = 1;
}
