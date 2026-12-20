import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { FACTORY_CONFIG_LINKED_SCHEMA_REF } from "../core/config.js";

const INSTALLED_SCHEMA_SUFFIX = "node_modules/sfactory/assets/schema/factory-config.schema.json";

/**
 * Locates the installed sfactory package's schema through real Node module
 * resolution from the project root, so hoisted monorepo layouts (where the
 * package physically lives in a parent node_modules) resolve exactly the way
 * runtime imports do. Returns null when the package is not installed.
 */
export function resolveInstalledSchemaPath(cwd: string): string | null {
  try {
    const requireFromProject = createRequire(path.join(cwd, "package.json"));
    const hookPath = requireFromProject.resolve("sfactory/hook");
    const packageRoot = sfactoryPackageRoot(hookPath);
    if (!packageRoot) return null;
    const schemaPath = path.join(packageRoot, "assets", "schema", "factory-config.schema.json");
    return existsSync(schemaPath) ? schemaPath : null;
  } catch {
    return null;
  }
}

/**
 * Walks up from a resolved sfactory module file to the nearest package.json
 * naming `sfactory`. Layout-independent: future packaging changes that move
 * the hook entrypoint deeper or shallower still resolve to the true package
 * root instead of a hard-coded `../../` assumption.
 */
function sfactoryPackageRoot(resolvedFile: string): string | null {
  let dir = path.dirname(resolvedFile);
  for (let depth = 0; depth < 8; depth += 1) {
    const manifestPath = path.join(dir, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          (parsed as { name?: unknown }).name === "sfactory"
        ) {
          return dir;
        }
      } catch {
        // Unparseable package.json: keep walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/**
 * POSIX-style relative reference, or null when no relative reference exists —
 * on Windows a target on a different drive cannot be expressed relatively, in
 * which case callers should fall back to the conventional default rather than
 * emit a malformed `./D:\...` reference.
 */
export function posixRelativeReference(fromDir: string, absoluteTarget: string): string | null {
  const relative = path.relative(fromDir, absoluteTarget);
  if (!relative || path.isAbsolute(relative)) return null;
  const posix = relative.split(path.sep).join("/");
  return posix.startsWith(".") ? posix : `./${posix}`;
}

/**
 * `$schema` reference for linked installations. Prefers the conventional
 * project-root `node_modules` reference; when the package is only resolvable
 * through hoisting, computes the correct relative reference for the actual
 * install location so editor validation works in monorepos too.
 */
export function linkedSchemaRefFor(cwd: string): string {
  // The suffix constant starts at `node_modules`, so joining it onto the
  // project root yields the conventional on-disk location directly.
  const conventional = path.join(cwd, ...INSTALLED_SCHEMA_SUFFIX.split("/"));
  if (existsSync(conventional)) return FACTORY_CONFIG_LINKED_SCHEMA_REF;
  const resolved = resolveInstalledSchemaPath(cwd);
  if (!resolved) return FACTORY_CONFIG_LINKED_SCHEMA_REF;
  return (
    posixRelativeReference(path.join(cwd, ".factory"), resolved) ?? FACTORY_CONFIG_LINKED_SCHEMA_REF
  );
}

/**
 * True when a `$schema` value is a relative reference to the installed
 * sfactory package schema, including hoisted-layout variants.
 */
export function isInstalledSchemaReference(schema: unknown): schema is string {
  return typeof schema === "string" && schema.endsWith(INSTALLED_SCHEMA_SUFFIX);
}
