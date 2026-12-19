import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isRecord } from "../core/json-util.js";
import { CLI_BIN_NAME } from "../core/package-meta.js";

export const FACTORY_PACKAGE_SCRIPTS: Record<string, string> = {
  factory: CLI_BIN_NAME,
};

export interface PackageJsonScriptMerge {
  content: string;
  changed: boolean;
  conflicts: string[];
  notes?: string[];
}

export function mergePackageJsonWithFactoryScripts(
  projectRoot: string,
): PackageJsonScriptMerge | null {
  const packagePath = path.join(projectRoot, "package.json");
  if (!existsSync(packagePath)) return null;
  const currentContent = readFileSync(packagePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(currentContent);
  } catch {
    return {
      content: currentContent,
      changed: false,
      conflicts: ["package.json could not be parsed; factory aliases were not added"],
    };
  }
  if (!isRecord(parsed)) {
    return {
      content: currentContent,
      changed: false,
      conflicts: ["package.json is not a JSON object; factory aliases were not added"],
    };
  }

  const rawScripts = parsed.scripts;
  const scripts: Record<string, string> = {};
  if (rawScripts !== undefined) {
    if (
      !isRecord(rawScripts) ||
      Object.values(rawScripts).some((value) => typeof value !== "string")
    ) {
      return {
        content: currentContent,
        changed: false,
        conflicts: [
          "package.json scripts must be an object of strings; factory aliases were not added",
        ],
      };
    }
    Object.assign(scripts, rawScripts);
  }

  const missing: string[] = [];
  const mismatched: string[] = [];
  for (const [name, command] of Object.entries(FACTORY_PACKAGE_SCRIPTS)) {
    if (!(name in scripts)) missing.push(name);
    else if (scripts[name] !== command) mismatched.push(name);
  }

  if (mismatched.length > 0) {
    return {
      content: currentContent,
      changed: false,
      conflicts: [
        `package.json script(s) already exist with different values and will not be overwritten: ${mismatched.join(", ")}`,
      ],
    };
  }
  if (missing.length === 0) {
    return { content: currentContent, changed: false, conflicts: [] };
  }

  const mergedScripts = { ...scripts };
  for (const name of missing) mergedScripts[name] = FACTORY_PACKAGE_SCRIPTS[name]!;
  const merged = { ...parsed, scripts: mergedScripts };
  return {
    content: `${JSON.stringify(merged, null, 2)}\n`,
    changed: true,
    conflicts: [],
  };
}

export function removeFactoryScriptsFromPackageJson(
  projectRoot: string,
): PackageJsonScriptMerge | null {
  const packagePath = path.join(projectRoot, "package.json");
  if (!existsSync(packagePath)) return null;
  const currentContent = readFileSync(packagePath, "utf8");
  let parsed: unknown;
  try {
    parsed = JSON.parse(currentContent);
  } catch {
    return {
      content: currentContent,
      changed: false,
      conflicts: ["package.json could not be parsed; factory aliases were not removed"],
    };
  }
  if (!isRecord(parsed)) {
    return {
      content: currentContent,
      changed: false,
      conflicts: ["package.json is not a JSON object; factory aliases were not removed"],
    };
  }
  if (!isRecord(parsed.scripts)) return { content: currentContent, changed: false, conflicts: [] };
  const scripts: Record<string, unknown> = { ...parsed.scripts };
  let changed = false;
  const mismatched: string[] = [];
  for (const [name, command] of Object.entries(FACTORY_PACKAGE_SCRIPTS)) {
    if (scripts[name] === command) {
      delete scripts[name];
      changed = true;
    } else if (name in scripts) {
      mismatched.push(name);
    }
  }
  const customizationNotes = mismatched.map(
    (name) =>
      `package.json script '${name}' was customized and left in place; remove it manually if it is no longer needed`,
  );
  if (!changed) {
    return {
      content: currentContent,
      changed: false,
      conflicts: [],
      ...(customizationNotes.length > 0 ? { notes: customizationNotes } : {}),
    };
  }
  const merged: Record<string, unknown> = { ...parsed };
  if (Object.keys(scripts).length > 0) merged.scripts = scripts;
  else delete merged.scripts;
  return {
    content: `${JSON.stringify(merged, null, 2)}\n`,
    changed: true,
    conflicts: [],
    ...(customizationNotes.length > 0 ? { notes: customizationNotes } : {}),
  };
}
