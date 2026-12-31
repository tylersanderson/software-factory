import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { createLabels, listLabelNames } from "../../src/cli/labels.js";
import {
  cleanupTempDirs,
  createGitRepo,
  installFakeGh,
  git,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("label listing", () => {
  test("passes --limit 1000 so repos with more than 30 labels are not truncated", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const recordPath = path.join(repo, "gh-args.log");
    const labels = Array.from({ length: 40 }, (_, index) => ({ name: `label-${index}` }));
    labels.push({ name: "bug" }, { name: "factory:ready" });
    const restore = installFakeGh(repo, {
      label: `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(recordPath)}, process.argv.slice(2).join(" ") + "\\n");
console.log(JSON.stringify(${JSON.stringify(labels)}));
process.exit(0);`,
    });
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
  });

  test("passes the configured provider remote repository to gh", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      provider: { type: "github", remote: "upstream", fetch: true },
    });
    git(repo, ["remote", "add", "upstream", "https://github.com/acme/widgets.git"]);
    const recordPath = path.join(repo, "gh-args.log");
    const restore = installFakeGh(repo, {
      label: `const fs = require("node:fs");
fs.appendFileSync(${JSON.stringify(recordPath)}, process.argv.slice(2).join(" ") + "\\n");
console.log("[]");`,
    });
    try {
      expect(listLabelNames(repo).ok).toBe(true);
      expect(readFileSync(recordPath, "utf8")).toContain("--repo acme/widgets");
    } finally {
      restore();
    }
  });

  test("createLabels treats factory labels beyond the first 30 as existing", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const labels = Array.from({ length: 35 }, (_, index) => ({ name: `label-${index}` }));
    labels.push({ name: "bug" }, { name: "factory:ready" });
    const restore = installFakeGh(repo, {
      label: `if (process.argv[2] === "list") {
  console.log(JSON.stringify(${JSON.stringify(labels)}));
  process.exit(0);
}
console.error("unexpected gh call: " + process.argv.slice(2).join(" "));
process.exit(1);`,
    });
    try {
      const actions = createLabels(repo, true);
      expect(actions).toContain("exists bug");
      expect(actions).toContain("exists factory:ready");
      expect(actions.some((action) => action.includes("create bug"))).toBe(false);
      expect(actions).toContain("would create maintenance");
      expect(actions).toContain("would create factory:failed");
    } finally {
      restore();
    }
  });

  test("dry-run distinguishes unknown remote label state", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const restore = installFakeGh(repo, { label: "process.exit(1);" });
    try {
      const actions = createLabels(repo, true);
      expect(actions[0]).toContain("remote label state unknown");
      expect(actions.some((action) => action === "would create bug")).toBe(false);
      expect(actions).toContain("would create if missing bug");
      expect(() => createLabels(repo, false)).toThrow(/unable to list existing labels/);
    } finally {
      restore();
    }
  });
});
