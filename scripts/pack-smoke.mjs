import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = mkdtempSync(path.join(tmpdir(), "software-factory-pack-smoke-"));

function quoteShell(value) {
  const text = String(value);
  if (!/[\s"&|<>^()]/.test(text)) return text;
  return `"${text.replaceAll('"', '""')}"`;
}

function run(command, args, cwd, options = {}) {
  if (process.platform === "win32") {
    const rendered = [command, ...args].map(quoteShell).join(" ");
    const result = spawnSync(rendered, { cwd, encoding: "utf8", shell: true, ...options });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      throw new Error(`${rendered} failed in ${cwd}: ${result.stderr || result.stdout}`);
    }
    return result.stdout;
  }
  return execFileSync(command, args, { cwd, encoding: "utf8", ...options });
}

try {
  const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  if (packageJson.dependencies && Object.keys(packageJson.dependencies).length > 0) {
    throw new Error("package must not have runtime dependencies");
  }
  if (!existsSync(path.join(root, "dist", "cli.js"))) {
    throw new Error("dist/cli.js is missing; run npm run build first");
  }

  const packOutput = run("npm", ["pack", "--pack-destination", tmp], root);
  const tarball = packOutput
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .at(-1);
  if (!tarball || !tarball.endsWith(".tgz"))
    throw new Error(`could not determine npm pack tarball from output: ${packOutput}`);

  const consumer = path.join(tmp, "consumer");
  mkdirSync(consumer);
  writeFileSync(
    path.join(consumer, "package.json"),
    JSON.stringify({ name: "pack-smoke-consumer", private: true, type: "module" }, null, 2),
  );
  run(
    "npm",
    ["install", "--ignore-scripts", "--no-audit", "--no-fund", path.join(tmp, tarball)],
    consumer,
  );

  const binName = process.platform === "win32" ? "software-factory.cmd" : "software-factory";
  const binPath = path.join(consumer, "node_modules", ".bin", binName);
  if (!existsSync(binPath)) throw new Error(`installed bin missing: ${binPath}`);
  const version = run(binPath, ["--version"], consumer).trim();
  if (version !== packageJson.version)
    throw new Error(`version mismatch: expected ${packageJson.version}, got ${version}`);
  const help = run(binPath, ["--help"], consumer);
  if (!help.includes("worktree create")) throw new Error("installed CLI help is incomplete");

  const installedPackage = JSON.parse(
    readFileSync(
      path.join(consumer, "node_modules", "@tylersanderson", "software-factory", "package.json"),
      "utf8",
    ),
  );
  if (installedPackage.dependencies && Object.keys(installedPackage.dependencies).length > 0) {
    throw new Error("installed package unexpectedly has runtime dependencies");
  }
  for (const required of [
    "assets/skills/factory-run/SKILL.md",
    "assets/schema/factory-config.schema.json",
    "dist/hooks/guard-exec.js",
  ]) {
    if (
      !existsSync(
        path.join(consumer, "node_modules", "@tylersanderson", "software-factory", required),
      )
    ) {
      throw new Error(`packed artifact missing ${required}`);
    }
  }

  const fixture = path.join(tmp, "fixture-repo");
  mkdirSync(fixture);
  run("git", ["init", "-q", "-b", "main"], fixture);
  run("git", ["config", "user.email", "factory@example.com"], fixture);
  run("git", ["config", "user.name", "Factory Test"], fixture);
  writeFileSync(path.join(fixture, "README.md"), "# fixture\n");
  run("git", ["add", "README.md"], fixture);
  run("git", ["commit", "-qm", "initial"], fixture);
  run(
    binPath,
    [
      "init",
      "--yes",
      "--verify-command",
      "npm run verify",
      "--no-install-git-hooks",
      "--no-templates",
      "--skip-package-scripts",
    ],
    fixture,
  );
  const doctor = run(binPath, ["doctor", "--json"], fixture);
  if (!JSON.parse(doctor).ok) throw new Error(`doctor failed in packed fixture: ${doctor}`);
  if (!existsSync(path.join(fixture, ".factory/runtime/hooks/guard-exec.js"))) {
    throw new Error("packed fixture did not receive hook runtime");
  }

  console.log(`pack smoke passed: ${tarball}`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
