import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { inferCliPrefix } from "../../src/core/cli-invocation.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("inferCliPrefix", () => {
  test("uses the package script only when sfactory is a declared local dependency", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "0.1.0" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test.each(["dependencies", "devDependencies", "optionalDependencies"] as const)(
    "recognizes a declared sfactory entry in %s",
    (dependencyField) => {
      const repo = makeTempDir();
      writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({
          name: "consumer",
          scripts: { factory: "sfactory" },
          [dependencyField]: { sfactory: "0.1.0" },
        }),
      );

      expect(inferCliPrefix(repo)).toBe("npm run factory --");
    },
  );

  test("takes dependency declaration presence rather than requiring a truthy version spec", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test("ignores malformed dependency blocks instead of throwing", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "consumer", devDependencies: null }),
    );

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });

  test("uses the package-manager exec form for a local dependency without the script", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        packageManager: "pnpm@9.15.0",
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

    expect(inferCliPrefix(repo)).toBe("pnpm exec sfactory");
  });

  test("ignores the bare sfactory script when no local dependency is declared", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "consumer", scripts: { factory: "sfactory" } }),
    );

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });

  test("uses the locally built bin in an sfactory source checkout", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "sfactory",
        bin: { sfactory: "dist/cli.js" },
        scripts: { factory: "sfactory" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("node dist/cli.js");
  });

  test("prefers a declared dependency over source-checkout inference", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "sfactory",
        bin: { sfactory: "dist/cli.js" },
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "file:." },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test("uses the running package version for exact npx fallback without package.json", () => {
    const repo = makeTempDir();

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });
});
