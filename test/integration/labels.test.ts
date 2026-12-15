import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createLabels, listLabelNames } from "../../src/cli/labels.js";
import {
  cleanupTempDirs,
  createGitRepo,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("label listing", () => {
  test.skipIf(process.platform === "win32")(
    "passes --limit 1000 so repos with more than 30 labels are not truncated",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const recordPath = path.join(repo, "gh-args.log");
      const labels = Array.from({ length: 40 }, (_, index) => ({ name: `label-${index}` }));
      labels.push({ name: "bug" }, { name: "factory:ready" });
      const restore = installFakeGh(
        repo,
        `echo "$@" >> "${recordPath.replaceAll("\\", "/")}"
echo '${JSON.stringify(labels)}'
exit 0`,
      );
      try {
        const result = listLabelNames(repo);
        expect(result.ok).toBe(true);
        expect(result.names.size).toBe(42);
        expect(result.names.has("label-39")).toBe(true);
        const recorded = readFileSync(recordPath, "utf8");
        expect(recorded).toContain("--limit 1000");
      } finally {
        restore();
      }
    },
  );

  test.skipIf(process.platform === "win32")(
    "createLabels treats factory labels beyond the first 30 as existing",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const labels = Array.from({ length: 35 }, (_, index) => ({ name: `label-${index}` }));
      labels.push({ name: "bug" }, { name: "factory:ready" });
      const restore = installFakeGh(
        repo,
        `if [[ "$1" == "label" && "$2" == "list" ]]; then echo '${JSON.stringify(labels)}'; exit 0; fi
echo "unexpected gh call: $@" >&2
exit 1`,
      );
      try {
        const actions = createLabels(repo, true);
        expect(actions).toContain("exists bug");
        expect(actions).toContain("exists factory:ready");
        expect(actions.some((action) => action.includes("create bug"))).toBe(false);
      } finally {
        restore();
      }
    },
  );
});
