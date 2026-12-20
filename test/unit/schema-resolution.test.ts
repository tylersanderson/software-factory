import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  linkedSchemaRefFor,
  posixRelativeReference,
  resolveInstalledSchemaPath,
} from "../../src/cli/schema-resolution.js";
import { FACTORY_CONFIG_LINKED_SCHEMA_REF } from "../../src/core/config.js";

function installFakeSfactoryPackage(nodeModulesDir: string, hookLayout = "dist/hooks"): void {
  const packageRoot = path.join(nodeModulesDir, "sfactory");
  mkdirSync(path.join(packageRoot, hookLayout), { recursive: true });
  mkdirSync(path.join(packageRoot, "assets", "schema"), { recursive: true });
  writeFileSync(
    path.join(packageRoot, "package.json"),
    JSON.stringify({
      name: "sfactory",
      type: "module",
      exports: { "./hook": `./${hookLayout}/host-hook.js` },
    }),
  );
  writeFileSync(path.join(packageRoot, hookLayout, "host-hook.js"), "export {};\n");
  writeFileSync(path.join(packageRoot, "assets", "schema", "factory-config.schema.json"), "{}\n");
}

function projectRoot(): string {
  // require.resolve returns realpaths; realpath the fixture roots so path
  // comparisons are stable on macOS where /tmp symlinks into /private.
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "sfactory-schema-resolution-")));
  mkdirSync(path.join(root, ".factory"), { recursive: true });
  return root;
}

describe("resolveInstalledSchemaPath", () => {
  test("returns null when sfactory is not installed", () => {
    expect(resolveInstalledSchemaPath(projectRoot())).toBeNull();
  });

  test("resolves the schema for a project-root node_modules install", () => {
    const root = projectRoot();
    installFakeSfactoryPackage(path.join(root, "node_modules"));
    const resolved = resolveInstalledSchemaPath(root);
    expect(resolved).toBe(
      path.join(root, "node_modules", "sfactory", "assets", "schema", "factory-config.schema.json"),
    );
  });

  test("resolves the schema when the package is hoisted to a parent node_modules", () => {
    const parent = realpathSync(mkdtempSync(path.join(tmpdir(), "sfactory-schema-hoist-parent-")));
    const root = path.join(parent, "project");
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    installFakeSfactoryPackage(path.join(parent, "node_modules"));
    expect(resolveInstalledSchemaPath(root)).toBe(
      path.join(
        parent,
        "node_modules",
        "sfactory",
        "assets",
        "schema",
        "factory-config.schema.json",
      ),
    );
  });

  test("derives the package root by walking to the sfactory package.json rather than assuming the dist layout", () => {
    const root = projectRoot();
    // A deeper hook layout than the current dist/hooks: the walk-up derivation
    // must still locate the true package root.
    installFakeSfactoryPackage(path.join(root, "node_modules"), "dist/deep/nested/hooks");
    expect(resolveInstalledSchemaPath(root)).toBe(
      path.join(root, "node_modules", "sfactory", "assets", "schema", "factory-config.schema.json"),
    );
  });
});

describe("linkedSchemaRefFor", () => {
  test("uses the conventional reference when the package sits in the project-root node_modules", () => {
    const root = projectRoot();
    installFakeSfactoryPackage(path.join(root, "node_modules"));
    expect(linkedSchemaRefFor(root)).toBe(FACTORY_CONFIG_LINKED_SCHEMA_REF);
  });

  test("generates a corrected hoisted reference at generation time for monorepo layouts", () => {
    const parent = realpathSync(mkdtempSync(path.join(tmpdir(), "sfactory-schema-hoist-ref-")));
    const root = path.join(parent, "packages", "app");
    mkdirSync(root, { recursive: true });
    mkdirSync(path.join(root, ".factory"), { recursive: true });
    installFakeSfactoryPackage(path.join(parent, "node_modules"));
    // .factory/ sits three levels below the hoisted node_modules
    // (packages/app/.factory relative to the workspace root).
    expect(linkedSchemaRefFor(root)).toBe(
      "../../../node_modules/sfactory/assets/schema/factory-config.schema.json",
    );
  });

  test("falls back to the conventional reference when the package is not installed yet", () => {
    expect(linkedSchemaRefFor(projectRoot())).toBe(FACTORY_CONFIG_LINKED_SCHEMA_REF);
  });
});

describe("posixRelativeReference", () => {
  test("prefixes non-dot relatives with ./", () => {
    expect(posixRelativeReference("/a/b", "/a/b/c/schema.json")).toBe("./c/schema.json");
  });

  test("keeps dot-leading relatives as-is", () => {
    expect(posixRelativeReference("/a/b", "/a/schema.json")).toBe("../schema.json");
  });

  test("returns null when no relative reference exists", () => {
    // path.relative between unrelated roots yields an empty string only for
    // identical paths; the absolute-result case is Windows cross-drive, which
    // cannot be exercised directly on POSIX. Identical paths are the other
    // no-meaningful-reference case.
    expect(posixRelativeReference("/a/b", "/a/b")).toBeNull();
  });
});
