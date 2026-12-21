import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  isInstalledSchemaReference,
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

  test("resolves through the symlinked node_modules path rather than the realpath", () => {
    // Symlinked installs (npm link, pnpm): require.resolve realpaths out of
    // the node_modules layout entirely, so a reference derived from it would
    // point at a store path or foreign checkout — potentially a different
    // Windows drive, where no relative reference exists at all. The reference
    // must use the stable, editor-visible symlinked location instead.
    const root = projectRoot();
    const elsewhere = realpathSync(mkdtempSync(path.join(tmpdir(), "sfactory-schema-real-")));
    installFakeSfactoryPackage(path.join(elsewhere, "pkg-parent"));
    const target = path.join(elsewhere, "pkg-parent", "sfactory");
    mkdirSync(path.join(root, "node_modules"), { recursive: true });
    symlinkSync(
      target,
      path.join(root, "node_modules", "sfactory"),
      process.platform === "win32" ? "junction" : "dir",
    );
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

describe("isInstalledSchemaReference", () => {
  test("accepts only relative installed-package schema references", () => {
    expect(
      isInstalledSchemaReference(
        "../node_modules/sfactory/assets/schema/factory-config.schema.json",
      ),
    ).toBe(true);
    expect(
      isInstalledSchemaReference(
        "/tmp/node_modules/sfactory/assets/schema/factory-config.schema.json",
      ),
    ).toBe(false);
    expect(
      isInstalledSchemaReference(
        "https://example.com/node_modules/sfactory/assets/schema/factory-config.schema.json",
      ),
    ).toBe(false);
    expect(
      isInstalledSchemaReference(
        "C:/x/node_modules/sfactory/assets/schema/factory-config.schema.json",
      ),
    ).toBe(false);
  });
});
