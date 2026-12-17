import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluatePinnedNpm, fetchNpmPackument, parsePinnedNpm } from "./release-tooling-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

try {
  const workflow = readFileSync(path.join(root, ".github/workflows/publish.yml"), "utf8");
  const pinned = parsePinnedNpm(workflow);
  const packument = await fetchNpmPackument();
  const result = evaluatePinnedNpm(packument, pinned);
  if (result.majorNotice) console.warn(result.majorNotice);
  if (result.state !== "current") {
    throw new Error(
      `${result.message}; run node scripts/update-release-tooling.mjs and review the change`,
    );
  }
  console.log(`release npm tooling is current: ${pinned.version}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
