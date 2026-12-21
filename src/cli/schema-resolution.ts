import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { FACTORY_CONFIG_LINKED_SCHEMA_REF } from "../core/config.js";

const INSTALLED_SCHEMA_SUFFIX = "node_modules/sfactory/assets/schema/factory-config.schema.json";

/**
 * Locates the installed sfactory package directory the way Node module
 * resolution finds it — the first `node_modules/sfactory` walking up from the
 * project root — but deliberately *without* realpathing. `require.resolve`
 * resolves symlinks, which escapes the node_modules layout for linked or
 * pnpm-installed packages: a corrected reference derived from the realpath
 * would point into a store path or a foreign checkout (potentially on another
 * Windows drive) instead of the stable, editor-visible `node_modules` path.
 * Walking the ancestry preserves exactly the layout editors resolve.
 */
export function findInstalledFactoryPackage(cwd: string): string | null {
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, "node_modules", "sfactory");
    const manifestPath = path.join(candidate, "package.json");
    if (existsSync(manifestPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          (parsed as { name?: unknown }).name === "sfactory"
        ) {
          return candidate;
        }
      } catch {
        // Unparseable package.json: not a usable install; keep walking up.
      }
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/**
 * Locates the installed sfactory package's schema, following hoisted monorepo
 * layouts exactly the way runtime imports do. Returns null when the package
 * is not installed.
 */
export function resolveInstalledSchemaPath(cwd: string): string | null {
  const packageDir = findInstalledFactoryPackage(cwd);
  if (!packageDir) return null;
  const schemaPath = path.join(packageDir, "assets", "schema", "factory-config.schema.json");
  return existsSync(schemaPath) ? schemaPath : null;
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
  if (typeof schema !== "string") return false;
  const normalized = schema.replaceAll("\\", "/");
  return (
    !normalized.startsWith("/") &&
    !/^[A-Za-z]:\//.test(normalized) &&
    !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(normalized) &&
    normalized.endsWith(INSTALLED_SCHEMA_SUFFIX)
  );
}
