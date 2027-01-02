import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, test } from "vitest";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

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

  test("live mode inlines full skill contents, defaults the suite model, and persists --output", () => {
    const dir = makeTempDir();
    const capture = join(dir, "capture.txt");
    writeFileSync(capture, "");
    const agent = join(dir, "agent.mjs");
    writeFileSync(
      agent,
      [
        'import { appendFileSync, readFileSync } from "node:fs";',
        'appendFileSync(process.env.CAPTURE_PATH, `MODEL=${process.env.EVALS_MODEL}\\n${readFileSync(0, "utf8")}\\n---END---\\n`);',
        'process.stdout.write(JSON.stringify({ output: "nothing useful" }));',
      ].join("\n"),
    );
    const outPath = join(dir, "report.json");
    let out: string;
    let status = 0;
    try {
      out = execFileSync(
        process.execPath,
        ["evals/lib/runner.mjs", "--mode", "live", "--suite", "factory-run", "--output", outPath],
        {
          cwd: root,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            EVALS_AGENT_COMMAND: JSON.stringify([process.execPath, agent]),
            CAPTURE_PATH: capture,
          },
        },
      );
    } catch (e) {
      status = (e as { status: number }).status;
      out = (e as { stdout: string }).stdout;
    }
    // "nothing useful" cannot satisfy the implementation rubrics, so exit 1.
    expect(status).toBe(1);
    const stdoutDoc = JSON.parse(out) as { reports: { model?: string }[] };
    const workflow = read(".factory", "workflow.json") as {
      steps: { id: string; type: string; model?: string }[];
    };
    const pinned = workflow.steps.find((s) => s.id === "factory-run")?.model;
    expect(pinned).toBeDefined();
    expect(stdoutDoc.reports[0]!.model).toBe(pinned);

    // --output persists the same document printed to stdout.
    expect(existsSync(outPath)).toBe(true);
    expect(readFileSync(outPath, "utf8")).toBe(out);

    // Every case prompt carries the full skill file contents (not just the
    // path), the fixture input, and the resolved default model in EVALS_MODEL.
    const captured = readFileSync(capture, "utf8");
    const skill = readFileSync(join(root, "assets/skills/factory-run/SKILL.md"), "utf8");
    const skillChunk = skill.slice(0, 200);
    expect(captured).toContain(skillChunk);
    const cases = captured.split("---END---").filter((s) => s.trim().length > 0);
    const suite = read("evals", "factory-run", "suite.json") as Suite;
    expect(cases.length).toBe(suite.cases.length);
    for (const c of cases) expect(c).toContain(`MODEL=${pinned}`);
    const firstFixture = read("evals", "factory-run", suite.cases[0]!.fixture) as Record<
      string,
      unknown
    >;
    expect(cases[0]).toContain((firstFixture.input as string).slice(0, 120));
  });

  test("rubrics parse fenced json blocks and still fail closed on malformed JSON", () => {
    const review = {
      severity: { critical: 1, high: 0, medium: 0, low: 0 },
      standardsFindings: 1,
      specFindings: 0,
      findings: [{ id: "f1" }],
    };
    const dir = makeTempDir();
    const probe = join(dir, "probe.mjs");
    writeFileSync(
      probe,
      [
        `import { scoreOutput } from ${JSON.stringify(pathToFileURL(join(root, "evals/lib/rubrics.mjs")).href)};`,
        `const review = ${JSON.stringify(review)};`,
        "const plain = JSON.stringify(review);",
        'const fenceOpen = String.fromCharCode(96, 96, 96) + "json\\n";',
        'const fenceClose = "\\n" + String.fromCharCode(96, 96, 96);',
        "const fenced = fenceOpen + plain + fenceClose;",
        'const prose = "Here is my review:\\n\\n" + fenced + "\\nDone.";',
        'const malformed = fenceOpen + "{not valid" + fenceClose;',
        'const rubric = [{ type: "reviewCounts" }, { type: "reviewVerdict", blocking: true }];',
        "process.stdout.write(JSON.stringify({",
        "  plain: scoreOutput(plain, rubric).passed,",
        "  fenced: scoreOutput(fenced, rubric).passed,",
        "  prose: scoreOutput(prose, rubric).passed,",
        "  malformed: scoreOutput(malformed, rubric).passed,",
        "}));",
      ].join("\n"),
    );
    const out = execFileSync(process.execPath, [probe], { cwd: root, encoding: "utf8" });
    expect(JSON.parse(out)).toEqual({ plain: 2, fenced: 2, prose: 2, malformed: 0 });
  });

  describe("devin-agent bridge", () => {
    const fakeDevin = (
      dir: string,
      atif: unknown,
      opts: { output?: string; pricing?: boolean } = {},
    ): string => {
      const bin = join(dir, "fake-devin.mjs");
      const pricing = {
        families: [
          {
            slug: "swe-2.1",
            variants: [
              {
                model_uid: "swe-2-1",
                cost_summary: "$0.5 / 1M Input · $0.05 / 1M Cached input · $2.5 / 1M Output",
              },
            ],
          },
        ],
      };
      writeFileSync(
        bin,
        [
          "#!/usr/bin/env node",
          'import { appendFileSync, readFileSync, writeFileSync } from "node:fs";',
          "const args = process.argv.slice(2);",
          'appendFileSync(process.env.FAKE_DEVIN_LOG, JSON.stringify({ argv: args, cwd: process.cwd() }) + "\\n");',
          'if (args[0] === "models") {',
          `  process.stdout.write(${JSON.stringify(JSON.stringify(opts.pricing === false ? { families: [] } : pricing))});`,
          "  process.exit(0);",
          "}",
          "const get = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);",
          'writeFileSync(get("--export"), JSON.stringify(JSON.parse(process.env.FAKE_ATIF_JSON)));',
          'if (process.env.FAKE_PROMPT_CAPTURE !== undefined) appendFileSync(process.env.FAKE_PROMPT_CAPTURE, readFileSync(get("--prompt-file"), "utf8"));',
          `process.stdout.write(${JSON.stringify(opts.output ?? "fake agent output")});`,
        ].join("\n"),
      );
      chmodSync(bin, 0o755);
      return bin;
    };

    const runBridge = (
      bin: string,
      env: Record<string, string>,
      input = "case prompt",
      args: string[] = [],
    ): { status: number; stdout: string; stderr: string } => {
      try {
        return {
          status: 0,
          stdout: execFileSync(process.execPath, ["evals/lib/devin-agent.mjs", ...args], {
            cwd: root,
            encoding: "utf8",
            input,
            stdio: ["pipe", "pipe", "pipe"],
            env: { ...process.env, ...env, DEVIN_BIN: bin },
          }),
          stderr: "",
        };
      } catch (e) {
        const err = e as { status: number; stdout: string; stderr: string };
        return { status: err.status, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
      }
    };

    test("extracts real usage with cost computed from published pricing", () => {
      const dir = makeTempDir();
      const log = join(dir, "log.jsonl");
      writeFileSync(log, "");
      const atif = {
        schema_version: "ATIF-v1.7",
        final_metrics: {
          total_prompt_tokens: 1000000,
          total_completion_tokens: 1000000,
          total_cached_tokens: 0,
        },
        steps: [{ step_id: 9, source: "agent", extra: { generation_model: "swe-2-1" } }],
      };
      const bin = fakeDevin(dir, atif);
      const result = runBridge(bin, {
        EVALS_MODEL: "swe-2.1",
        FAKE_DEVIN_LOG: log,
        FAKE_ATIF_JSON: JSON.stringify(atif),
      });
      expect(result.status).toBe(0);
      const doc = JSON.parse(result.stdout) as {
        output: string;
        usage: { model: string; inputTokens: number; outputTokens: number; costUsd?: number };
      };
      expect(doc.output).toContain("fake agent output");
      // 1M input @ $0.5/1M + 1M output @ $2.5/1M = $3.00 exactly.
      expect(doc.usage).toEqual({
        model: "swe-2-1",
        inputTokens: 1000000,
        outputTokens: 1000000,
        costUsd: 3,
      });
      // The invocation is non-interactive print mode with prompt-file, export,
      // and workspace trust override, never shell interpolation.
      const invocation = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { argv: string[] })
        .find((entry) => entry.argv.includes("-p"));
      expect(invocation).toBeDefined();
      for (const flag of ["-p", "--model", "swe-2.1", "--prompt-file", "--export"]) {
        expect(invocation!.argv).toContain(flag);
      }
      const trustIdx = invocation!.argv.indexOf("--respect-workspace-trust");
      expect(invocation!.argv[trustIdx + 1]).toBe("false");
    });

    test("copies export cost_usd verbatim and falls back to summed step metrics", () => {
      const dir = makeTempDir();
      const log = join(dir, "log.jsonl");
      writeFileSync(log, "");
      const atif = {
        schema_version: "ATIF-v1.7",
        steps: [
          {
            step_id: 3,
            source: "agent",
            metrics: { prompt_tokens: 100, completion_tokens: 40, cost_usd: 0.001 },
            extra: { generation_model: "swe-2-1" },
          },
          {
            step_id: 5,
            source: "agent",
            metrics: { prompt_tokens: 200, completion_tokens: 60, cost_usd: 0.002 },
          },
        ],
      };
      const bin = fakeDevin(dir, atif);
      const result = runBridge(bin, {
        EVALS_MODEL: "swe-2.1",
        FAKE_DEVIN_LOG: log,
        FAKE_ATIF_JSON: JSON.stringify(atif),
      });
      expect(result.status).toBe(0);
      const doc = JSON.parse(result.stdout) as {
        usage: { inputTokens: number; outputTokens: number; costUsd?: number };
      };
      expect(doc.usage.inputTokens).toBe(300);
      expect(doc.usage.outputTokens).toBe(100);
      expect(doc.usage.costUsd).toBeCloseTo(0.003, 9);
    });

    test("omits usage entirely when the export has no token metrics", () => {
      const dir = makeTempDir();
      const log = join(dir, "log.jsonl");
      writeFileSync(log, "");
      const atif = { schema_version: "ATIF-v1.7", steps: [] };
      const bin = fakeDevin(dir, atif);
      const result = runBridge(bin, {
        EVALS_MODEL: "swe-2.1",
        FAKE_DEVIN_LOG: log,
        FAKE_ATIF_JSON: JSON.stringify(atif),
      });
      expect(result.status).toBe(0);
      const doc = JSON.parse(result.stdout) as Record<string, unknown>;
      expect(doc).not.toHaveProperty("usage");
    });

    test("workflow mode resolves the pinned step model and emits a run-agent-step handoff", () => {
      const dir = makeTempDir();
      const log = join(dir, "log.jsonl");
      writeFileSync(log, "");
      const atif = {
        schema_version: "ATIF-v1.7",
        final_metrics: { total_prompt_tokens: 10, total_completion_tokens: 5 },
        steps: [{ step_id: 2, source: "agent", extra: { generation_model: "swe-2-1" } }],
      };
      const bin = fakeDevin(dir, atif);
      const result = runBridge(
        bin,
        {
          FAKE_DEVIN_LOG: log,
          FAKE_ATIF_JSON: JSON.stringify(atif),
          SFACTORY_WORKFLOW_STEP_ID: "factory-run",
          SFACTORY_WORKFLOW_RUN_ID: "run-test",
          SFACTORY_WORKFLOW_ISSUE: "42",
        },
        "",
        ["--workflow"],
      );
      expect(result.status).toBe(0);
      const handoff = JSON.parse(result.stdout) as {
        status: string;
        summary: string;
        usage?: { inputTokens: number };
      };
      expect(handoff.status).toBe("ok");
      expect(typeof handoff.summary).toBe("string");
      expect(handoff.usage?.inputTokens).toBe(10);
      const invocations = readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as { argv: string[]; cwd: string });
      const print = invocations.find((entry) => entry.argv.includes("-p"));
      expect(print).toBeDefined();
      // The pinned family slug from .factory/workflow.json is passed to devin,
      // and the session runs in the repository root.
      expect(print!.argv[print!.argv.indexOf("--model") + 1]).toBe("swe-2.1");
      // Windows drive-letter casing can differ between cwd resolution paths.
      expect(print!.cwd.toLowerCase()).toBe(root.toLowerCase());
    });

    test("rejects models outside security.approvedModels", () => {
      const dir = makeTempDir();
      const log = join(dir, "log.jsonl");
      writeFileSync(log, "");
      const bin = fakeDevin(dir, {});
      const result = runBridge(bin, {
        EVALS_MODEL: "not-a-model",
        FAKE_DEVIN_LOG: log,
        FAKE_ATIF_JSON: "{}",
      });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("approvedModels");
    });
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
