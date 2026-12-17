import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  fetchNpmPackument,
  integrityToHex,
  latestStableMajorVersion,
  parsePinnedNpm,
  SUPPORTED_NPM_MAJOR,
} from "./release-tooling-utils.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const publishFile = path.join(root, ".github/workflows/publish.yml");

try {
  const workflow = readFileSync(publishFile, "utf8");
  const pinned = parsePinnedNpm(workflow);
  const packument = await fetchNpmPackument();
  const latest = latestStableMajorVersion(packument, SUPPORTED_NPM_MAJOR);
  const integrity = packument.versions?.[latest]?.dist?.integrity;
  if (!integrity) throw new Error(`registry metadata for npm ${latest} is missing dist integrity`);
  const digest = integrityToHex(integrity);
  const updated = workflow
    .replace(
      /NPM_RELEASE_VERSION:\s*"?[0-9]+\.[0-9]+\.[0-9]+"?/,
      `NPM_RELEASE_VERSION: "${latest}"`,
    )
    .replace(/NPM_RELEASE_SHA512:\s*"?[0-9a-f]{128}"?/, `NPM_RELEASE_SHA512: "${digest}"`);
  if (updated === workflow) {
    console.log(`release npm tooling already current: ${pinned.version}`);
  } else {
    writeFileSync(publishFile, updated);
    console.log(`updated release npm tooling: ${pinned.version} -> ${latest}`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
