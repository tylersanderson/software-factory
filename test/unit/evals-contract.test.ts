import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const root = process.cwd();
const read = (...p: string[]): unknown => JSON.parse(readFileSync(join(root, ...p), "utf8"));

interface Case {
  id: string;
  category: string;
  fixture: string;
  rubric: { type: string }[];
}
interface Suite {
  schemaVersion: number;
  suite: string;
  skill: string;
  cases: Case[];
}

const suites = [
  ["factory-spec", "assets/skills/factory-spec/SKILL.md", 6],
  ["factory-run", "assets/skills/factory-run/SKILL.md", 6],
  ["factory-review", "assets/skills/factory-review/SKILL.md", 6],
  ["workflow", ".factory/workflow.json", 4],
] as const;

describe("evals workspace contract", () => {
  test.each(suites)("%s suite references %s with >= %i valid cases", (name, skill, min) => {
    const suite = read("evals", name, "suite.json") as Suite;
    expect(suite.schemaVersion).toBe(1);
    expect(suite.skill).toBe(skill);
    expect(existsSync(join(root, skill))).toBe(true);
    expect(suite.cases.length).toBeGreaterThanOrEqual(min);
    expect(new Set(suite.cases.map((c) => c.id)).size).toBe(suite.cases.length);
    for (const c of suite.cases) {
      expect(c.rubric.length).toBeGreaterThan(0);
      const fx = read("evals", name, c.fixture) as Record<string, unknown>;
      expect(fx.caseId).toBe(c.id);
      for (const key of ["input", "golden", "negative"]) expect(typeof fx[key]).toBe("string");
      expect(fx).not.toHaveProperty("score");
      expect(fx).not.toHaveProperty("usage");
    }
  });

  test("workspace is isolated from the root package", () => {
    const evalsPkg = read("evals", "package.json") as { private: boolean; dependencies?: unknown };
    expect(evalsPkg.private).toBe(true);
    expect(evalsPkg.dependencies).toBeUndefined();
    expect(existsSync(join(root, "evals", "README.md"))).toBe(true);
    const rootPkg = read("package.json") as { files: string[] };
    expect(JSON.stringify(rootPkg)).not.toContain("evals");
  });

  test("offline runner validates all suites deterministically", () => {
    const out = execFileSync("node", ["evals/lib/runner.mjs", "--mode", "fixture", "--all"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, EVALS_AGENT_COMMAND: undefined },
    });
    const { reports } = JSON.parse(out) as { reports: { pass: boolean; suite: string }[] };
    expect(reports.map((r) => r.suite)).toEqual(suites.map((s) => s[0]));
    expect(reports.every((r) => r.pass)).toBe(true);
  });

  test("live mode rejects unapproved models and reports usage honestly", () => {
    const run = (model: string, cmd: string[]) => {
      try {
        return {
          status: 0,
          out: execFileSync(
            "node",
            ["evals/lib/runner.mjs", "--mode", "live", "--suite", "factory-run", "--model", model],
            {
              cwd: root,
              encoding: "utf8",
              stdio: ["ignore", "pipe", "pipe"],
              env: { ...process.env, EVALS_AGENT_COMMAND: JSON.stringify(cmd) },
            },
          ),
        };
      } catch (e) {
        const err = e as { status: number; stdout: string; stderr: string };
        return { status: err.status, out: err.stdout + err.stderr };
      }
    };
    const bad = run("not-a-model", ["cat"]);
    expect(bad.status).toBe(2);
    expect(bad.out).toContain("approvedModels");
    const live = run("swe-2.1", ["node", "-e", "process.stdout.write('nothing useful')"]);
    expect(live.status).toBe(1);
    const report = (JSON.parse(live.out) as { reports: { cases: Record<string, unknown>[] }[] })
      .reports[0]!;
    for (const c of report.cases) {
      expect(c.usageUnavailable).toBe(true);
      expect(c).not.toHaveProperty("usage");
      expect(typeof c.score === "number" || c.score === null).toBe(true);
    }
  });

  test("npm tarball excludes evals/", () => {
    const args = ["pack", "--dry-run", "--json", "--ignore-scripts"];
    const cli = process.env.npm_execpath;
    const out =
      cli !== undefined && /\.c?js$/.test(cli)
        ? execFileSync(process.execPath, [cli, ...args], { cwd: root, encoding: "utf8" })
        : execFileSync("npm", args, {
            cwd: root,
            encoding: "utf8",
            shell: process.platform === "win32",
          });
    const [pack] = JSON.parse(out) as { files: { path: string }[] }[];
    expect(pack!.files.some((f) => f.path.startsWith("evals/"))).toBe(false);
  });
});
