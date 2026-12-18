import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const projectRoot = path.resolve(process.argv[2] ?? "/repo");
const cli = path.join(projectRoot, "dist", "cli.js");
if (!existsSync(cli)) throw new Error(`built CLI is missing: ${cli}`);

function run(command, args, cwd, options = {}) {
  return execFileSync(command, args, { cwd, encoding: "utf8", ...options });
}

function runCli(args, cwd) {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `CLI ${args.join(" ")} failed in ${cwd} with ${result.status}:\n${result.stdout}\n${result.stderr}`,
    );
  }
  return result.stdout;
}

const gitVersion = run("git", ["--version"], projectRoot).trim();
if (!/^git version 2\.36\.6(?:\D|$)/.test(gitVersion)) {
  throw new Error(`minimum-git smoke expected git 2.36.6, got: ${gitVersion}`);
}
const nodeMajorMinor = process.versions.node.split(".").map(Number);
if (
  (nodeMajorMinor[0] ?? 0) < 22 ||
  ((nodeMajorMinor[0] ?? 0) === 22 && (nodeMajorMinor[1] ?? 0) < 14)
) {
  throw new Error(`minimum-git smoke requires Node 22.14 or newer, got ${process.version}`);
}

const parent = mkdtempSync(path.join(tmpdir(), "software-factory-minimum-git-"));
try {
  const repo = path.join(parent, "repo");
  mkdirSync(repo);
  run("git", ["init", "-q", "-b", "main"], repo);
  run("git", ["config", "user.email", "factory@example.com"], repo);
  run("git", ["config", "user.name", "Factory Test"], repo);
  writeFileSync(path.join(repo, "README.md"), "# minimum git smoke\n");
  run("git", ["add", "README.md"], repo);
  run("git", ["commit", "-qm", "initial"], repo);

  const porcelain = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], {
    cwd: repo,
  });
  if (!porcelain.includes(0)) {
    throw new Error("git worktree list --porcelain -z did not emit NUL separators");
  }

  const created = JSON.parse(
    runCli(["worktree", "create", "901", "minimum", "smoke", "--no-fetch", "--json"], repo),
  );
  if (created.status !== "created") {
    throw new Error(`expected created worktree, got ${created.status}`);
  }
  if (!existsSync(path.join(created.path, "README.md"))) {
    throw new Error(`created worktree is missing README.md: ${created.path}`);
  }

  const reused = JSON.parse(
    runCli(["worktree", "create", "901", "minimum", "smoke", "--no-fetch", "--json"], repo),
  );
  if (reused.status !== "reused" || reused.path !== created.path) {
    throw new Error(`expected idempotent reuse of ${created.path}, got ${reused.status}`);
  }

  runCli(["worktree", "clean", "901"], repo);
  if (existsSync(created.path)) {
    throw new Error(`worktree still exists after cleanup: ${created.path}`);
  }
  console.log(`minimum git smoke passed: ${gitVersion}, node ${process.version}`);
} finally {
  rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
