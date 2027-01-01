import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { syncProject } from "../../src/sync/sync-project.js";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { formatDoctorReport, runDoctor } from "../../src/cli/doctor.js";
import { writePrApprovalArtifact } from "../../src/core/pr-approvals.js";
import { writePrEscalationRecord } from "../../src/core/pr-escalations.js";
import { looksSensitiveEnvName } from "../../src/core/process-env.js";
import { cleanupTempDirs, createGitRepo, git, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

function check(report: ReturnType<typeof runDoctor>, name: string) {
  const found = report.checks.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

function writeStaleProjectDocsRuntime(runtimeRoot: string): void {
  const configPath = path.join(runtimeRoot, "core", "config.js");
  const current = readFileSync(configPath, "utf8");
  const marker = "projectDocs: validateProjectDocs(input),";
  expect(current).toContain(marker);
  writeFileSync(
    configPath,
    current.replace(marker, 'projectDocs: readStringArray(input.projectDocs, "projectDocs"),'),
  );
}

function writePreMarkerCompatibilityRuntime(runtimeRoot: string): void {
  const hookPath = path.join(runtimeRoot, "hooks", "host-hook.js");
  const current = readFileSync(hookPath, "utf8");
  const marker = "compatibility skew (${marker}):";
  expect(current).toContain(marker);
  writeFileSync(hookPath, current.replace(marker, "compatibility skew:"));
}

describe("doctor security checks", () => {
  test("accepts a tracked non-secret template copied to an ignored destination", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "API_TOKEN=<your-token-here>\n");
    writeFileSync(path.join(repo, ".gitignore"), ".env.local\n");
    git(repo, ["add", ".env.example", ".gitignore"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    expect(check(report, "copy file safety").ok).toBe(true);
  });

  test("warns for unignored copy destinations and untracked sources", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    const copySafety = check(report, "copy file safety");
    expect(copySafety.ok).toBe(false);
    expect(copySafety.detail).toContain("destination is not ignored");
    expect(copySafety.detail).toContain("source is not tracked");
  });

  test("warns when a copy source appears to contain a real secret", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "API_TOKEN=actual-secret-value-123\n");
    writeFileSync(path.join(repo, ".gitignore"), ".env.local\n");
    git(repo, ["add", ".env.example", ".gitignore"]);
    git(repo, ["commit", "-qm", "add env template"]);
    writeFactoryConfig(repo, {
      worktree: { copyFiles: [{ from: ".env.example", to: ".env.local" }] },
    });
    const report = runDoctor(repo);
    expect(check(report, "copy file safety").detail).toContain("non-placeholder secret");
  });

  test("warns for sensitive passEnv and explicit shell setup", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      worktree: {
        setupCommands: [{ shellCommand: "npm ci", passEnv: ["NPM_TOKEN"] }],
      },
    });
    const report = runDoctor(repo);
    expect(check(report, "setup environment").detail).toContain("NPM_TOKEN");
    expect(check(report, "setup shell usage").ok).toBe(false);
  });

  test("reports configured path scopes and includes scoped commands in safety posture", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      pathScopes: {
        "packages/app": {
          verifyCommand: { shellCommand: "npm --prefix packages/app run verify" },
          setupCommands: [{ shellCommand: "npm ci", passEnv: ["NPM_TOKEN"] }],
        },
        "packages/api": {
          verifyCommand: { executable: "make", args: ["-C", "packages/api", "verify"] },
        },
      },
    });
    const report = runDoctor(repo);
    const scopes = check(report, "path scopes");
    expect(scopes.ok).toBe(true);
    expect(scopes.detail).toContain("packages/api");
    expect(scopes.detail).toContain("packages/app");
    expect(scopes.detail).toContain("longest matching prefix");
    expect(check(report, "setup environment").detail).toContain("NPM_TOKEN");
    expect(check(report, "setup shell usage").ok).toBe(false);
  });

  test("probes generated host guard execution for configured targets", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: true, instructions: true },
    });
    const synced = syncProject(repo, { packageScripts: false });
    expect(synced.conflicts).toEqual([]);
    const report = runDoctor(repo);
    expect(check(report, "agent hook probe: claude").ok).toBe(true);
  });

  test("doctor distinguishes stale vendored runtime config skew and prints managed recovery guidance", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: {
        targets: ["claude", "devin", "windsurf"],
        hooks: true,
        skills: true,
        instructions: true,
      },
    });
    const synced = syncProject(repo, { packageScripts: false });
    expect(synced.conflicts).toEqual([]);
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writeFactoryConfig(repo, {
      agents: {
        targets: ["claude", "devin", "windsurf"],
        hooks: true,
        skills: true,
        instructions: true,
      },
      runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
      projectDocs: [
        "AGENTS.md",
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
          cue: "Compact deterministic cue.",
        },
      ],
    });

    const report = runDoctor(repo);
    for (const target of ["claude", "devin", "windsurf"]) {
      const guard = check(report, `agent hook probe: ${target}`);
      expect(guard.ok).toBe(false);
      expect(guard.detail).toContain("likely vendored runtime/config compatibility skew");
      expect(guard.detail).toContain("sfactory-config-compatibility=legacy-project-docs-boundary");
      if (process.platform === "win32") {
        expect(guard.detail).toContain("PowerShell");
        expect(guard.detail).toContain("Command Prompt (cmd)");
      } else {
        expect(guard.detail).toContain("POSIX shell (bash, zsh, or sh)");
        expect(guard.detail).toContain("cd '");
      }
      expect(guard.detail).toContain("--cwd");
      expect(guard.detail).toContain(" sync");
      expect(guard.detail).toContain("do not hand-edit .factory/runtime");
    }
    const session = check(report, "agent hook session probe: claude");
    expect(session.ok).toBe(false);
    expect(session.detail).toContain("vendored runtime/config compatibility skew");
  });

  test("doctor probes extended hooks for supported hosts and reports unsupported hosts cleanly", () => {
    const repo = createGitRepo();
    const config = {
      agents: { targets: ["devin", "claude", "codex"], hooks: true, skills: false },
      security: { lifecycleMode: "advisory", prExecutionMode: "host", extendedHooks: true },
    };
    writeFactoryConfig(repo, config);
    expect(syncProject(repo, { packageScripts: false }).conflicts).toEqual([]);
    const report = runDoctor(repo);
    for (const target of ["devin", "claude"]) {
      for (const kind of ["post-tool", "subagent-stop"]) {
        const probe = check(report, `agent hook ${kind} probe: ${target}`);
        expect(probe.ok, probe.detail).toBe(true);
      }
    }
    const unsupported = check(report, "agent extended hooks: codex");
    expect(unsupported.level).toBe("info");
    const auditFile = path.join(repo, ".factory", "audit", "audit.jsonl");
    const audit = existsSync(auditFile) ? readFileSync(auditFile, "utf8") : "";
    expect(audit).not.toContain("guard.posttool");
    expect(audit).not.toContain("guard.subagent-stop");
  });

  test("doctor recognizes legacy pre-marker compatibility guidance without parser-message matching", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: true, instructions: true },
    });
    const synced = syncProject(repo, { packageScripts: false });
    expect(synced.conflicts).toEqual([]);
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writePreMarkerCompatibilityRuntime(path.join(repo, ".factory", "runtime"));
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: true, instructions: true },
      runtimeCompatibility: { requiredFeatures: ["project-docs-object-form"] },
      projectDocs: [
        "AGENTS.md",
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
          cue: "Compact deterministic cue.",
        },
      ],
    });

    const report = runDoctor(repo);
    const guard = check(report, "agent hook probe: claude");
    expect(guard.ok).toBe(false);
    expect(guard.detail).toContain("likely vendored runtime/config compatibility skew");
    if (process.platform === "win32") {
      expect(guard.detail).toContain("PowerShell");
      expect(guard.detail).toContain("Command Prompt (cmd)");
    } else {
      expect(guard.detail).toContain("POSIX shell (bash, zsh, or sh)");
      expect(guard.detail).toContain("cd '");
    }
    expect(guard.detail).toContain("--cwd");
    expect(guard.detail).toContain(" sync");
    expect(guard.detail).toContain("do not hand-edit .factory/runtime");
  });

  test("doctor does not classify malformed projectDocs input as runtime compatibility skew", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const synced = syncProject(repo, { packageScripts: false });
    expect(synced.conflicts).toEqual([]);
    writeStaleProjectDocsRuntime(path.join(repo, ".factory", "runtime"));
    writeFactoryConfig(repo, {
      projectDocs: [
        {
          path: "docs/conditional.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
        },
      ],
    });

    const report = runDoctor(repo);
    const guard = check(report, "agent hook probe: devin");
    expect(guard.ok).toBe(false);
    expect(guard.detail).not.toContain("likely vendored runtime/config compatibility skew");
    expect(guard.detail).not.toContain("do not hand-edit .factory/runtime");
  });

  test("reports injected Windows UNC and long-path advisories without failing doctor", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "\\\\server\\share\\repo",
      representativeWorktreePath: `C:\\${"very-long-directory-name\\".repeat(12)}repo`,
      gitLongPaths: false,
    });
    const unc = check(report, "windows UNC path");
    const longPaths = check(report, "windows long paths");
    expect(unc.ok).toBe(false);
    expect(unc.required).toBe(false);
    expect(unc.detail).toContain("UNC path");
    expect(longPaths.ok).toBe(false);
    expect(longPaths.required).toBe(false);
    expect(longPaths.detail).toContain("core.longpaths");
  });

  test("parses git boolean forms for core.longpaths", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["config", "core.longpaths", "yes"]);
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: "C:\\src\\repo-wt-1",
    });
    expect(check(report, "windows long paths").ok).toBe(true);
  });

  test("uses the injected git long-path query for Windows compatibility output", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    let queried = false;
    const report = runDoctor(repo, {
      platform: "win32",
      checkoutPath: "C:\\src\\repo",
      representativeWorktreePath: "C:\\src\\repo-wt-1",
      readGitLongPaths: () => {
        queried = true;
        return true;
      },
    });
    expect(queried).toBe(true);
    expect(check(report, "windows long paths").ok).toBe(true);
  });

  test("warns explicitly for host execution and advisory lifecycle posture", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "advisory",
        prExecutionMode: "host",
        strictCommandPolicy: true,
      },
    });
    const report = runDoctor(repo);
    expect(check(report, "lifecycle enforcement").detail).toContain("advisory");
    expect(check(report, "PR execution mode").detail).toContain("host execution");
    expect(check(report, "PR execution mode").ok).toBe(false);
  });

  test("reports strict lifecycle, approval, isolation posture, and sensitive env names without values", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      security: {
        lifecycleMode: "strict",
        readyApprovers: ["human-operator"],
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
      isolation: { provider: "none" },
    });
    const variable = "FACTORY_TEST_SECRET_TOKEN";
    const value = "doctor-secret-value-that-must-not-leak";
    const prior = process.env[variable];
    process.env[variable] = value;
    try {
      const report = runDoctor(repo);
      expect(check(report, "lifecycle enforcement").detail).toContain("strict");
      expect(check(report, "lifecycle actor provenance").detail).toContain("human-operator");
      expect(check(report, "PR execution mode").detail).toContain("isolation");
      expect(check(report, "isolation provider").detail).toContain("none");
      const ambient = check(report, "ambient sensitive environment");
      expect(ambient.detail).toContain(variable);
      expect(JSON.stringify(report)).not.toContain(value);
      expect(check(report, "external merge enforcement").detail).toMatch(/unknown|verify/i);
    } finally {
      if (prior === undefined) delete process.env[variable];
      else process.env[variable] = prior;
    }
  });

  test("reports missing gh honestly with remediation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const bin = path.join(repo, "..", `${path.basename(repo)}-bin`);
    mkdirSync(bin, { recursive: true });
    const gitPath = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    symlinkSync(gitPath, path.join(bin, "git"));
    const priorPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      const gh = check(runDoctor(repo), "gh");
      expect(gh.ok).toBe(false);
      expect(gh.detail).not.toBe("gh executable available");
      expect(gh.detail).toContain("unavailable");
      expect(gh.remediation).toBeTruthy();
    } finally {
      process.env.PATH = priorPath;
    }
  });

  test("classifies agent connector variables separately from secret-like names", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    // Scrub ambient secret-like names (for example PGPASSWORD on windows
    // runners) so the assertions isolate the variables under test.
    const ambientPrior = new Map<string, string>();
    for (const name of Object.keys(process.env)) {
      if (!looksSensitiveEnvName(name)) continue;
      ambientPrior.set(name, process.env[name]!);
      delete process.env[name];
    }
    process.env.SSH_AUTH_SOCK = "/tmp/agent.sock";
    try {
      const report = runDoctor(repo);
      expect(check(report, "ambient sensitive environment").ok).toBe(true);
      const connector = check(report, "ambient agent connector environment");
      expect(connector.level).toBe("info");
      expect(connector.detail).toContain("SSH_AUTH_SOCK");
      process.env.NODE_AUTH_TOKEN = "x";
      const ambient = check(runDoctor(repo), "ambient sensitive environment");
      expect(ambient.ok).toBe(false);
      expect(ambient.detail).toContain("NODE_AUTH_TOKEN");
      expect(ambient.detail).not.toContain("SSH_AUTH_SOCK");
      expect(ambient.remediation).toBeTruthy();
    } finally {
      for (const name of Object.keys(process.env)) {
        if (looksSensitiveEnvName(name)) delete process.env[name];
      }
      for (const [name, value] of ambientPrior) process.env[name] = value;
    }
  });

  test("every actionable warn or fail check carries remediation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    const report = runDoctor(repo);
    const actionable = report.checks.filter((c) => c.level === "warn" || c.level === "fail");
    expect(actionable.length).toBeGreaterThan(0);
    for (const c of actionable) expect(c.remediation, c.name).toBeTruthy();
  });

  test("warns when core.hooksPath is checkout-controlled", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    const report = runDoctor(repo);
    const hooks = check(report, "git hooks trust");
    expect(hooks.ok).toBe(false);
    expect(hooks.detail).toContain("checkout-controlled");
  });
  test("exposes stable levels, summary counts, local overlay state, and actionable remediation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      verify: { passEnv: ["NPM_TOKEN"] },
    });
    writeFileSync(
      path.join(repo, ".factory", "config.local.json"),
      `${JSON.stringify({ schemaVersion: 1, provider: { fetch: false } }, null, 2)}
`,
    );
    const configPath = path.join(repo, ".factory", "config.json");
    const parsed = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    parsed.$schema = "../node_modules/sfactory/assets/schema/factory-config.schema.json";
    writeFileSync(
      configPath,
      `${JSON.stringify(parsed, null, 2)}
`,
    );

    const report = runDoctor(repo);
    const count = (level: "ok" | "info" | "warn" | "fail") =>
      report.checks.filter((item) => item.level === level).length;
    expect(report.summary).toEqual({
      ok: count("ok"),
      info: count("info"),
      warn: count("warn"),
      fail: count("fail"),
    });
    expect(check(report, "local config overlay").level).toBe("info");
    expect(check(report, "local config overlay").detail).toContain("provider.fetch");
    const verifyEnvironment = check(report, "verify environment");
    expect(verifyEnvironment.level).toBe("warn");
    expect(verifyEnvironment.detail).toContain("NPM_TOKEN");
    expect(check(report, "external merge enforcement").level).toBe("info");
    expect(check(report, "external CI requirement").level).toBe("info");
    expect(check(report, "lifecycle actor provenance").level).toBe("info");
    const schemaReference = check(report, "config schema reference");
    expect(schemaReference.level).toBe("warn");
    expect(schemaReference.remediation).toContain("sync --fix-schema");
    expect(formatDoctorReport(report)).toContain(
      `Doctor summary: ${report.summary.ok} ok, ${report.summary.info} info, ${report.summary.warn} warning(s), ${report.summary.fail} failure(s)`,
    );
  });

  test.skipIf(process.platform === "win32")(
    "approval hygiene reports symlinked containment without following it",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const outside = path.join(repo, "outside-approvals");
      mkdirSync(outside);
      writeFileSync(path.join(outside, "victim.json"), "{not json");
      symlinkSync(outside, path.join(repo, ".factory", "approvals"));

      const hygiene = check(runDoctor(repo), "approval artifact hygiene");
      expect(hygiene.ok).toBe(false);
      expect(hygiene.detail).toContain("contains a symlink");
      expect(hygiene.detail).not.toContain("victim.json");
    },
  );

  test("expired approval hygiene includes the prune command remediation", () => {
    const repo = createGitRepo();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    writeFactoryConfig(repo);
    writePrApprovalArtifact(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: "0123456789abcdef0123456789abcdef01234567",
      baseRefOid: "89abcdef0123456789abcdef0123456789abcdef",
      exceptionKinds: ["untrusted"],
      approvedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const hygiene = check(runDoctor(repo), "approval artifact hygiene");
    expect(hygiene.level).toBe("warn");
    expect(hygiene.detail).toContain("older than 7 days");
    expect(hygiene.remediation).toContain("npm run factory -- pr approvals prune");
  });

  test("escalation hygiene reports malformed and expired records", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writePrEscalationRecord(repo, {
      repository: "example/repo",
      prNumber: 55,
      headRefOid: "0123456789abcdef0123456789abcdef01234567",
      baseRefOid: "89abcdef0123456789abcdef0123456789abcdef",
      exceptionKinds: ["untrusted"],
      requestedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    });
    const escalationsDir = path.join(repo, ".factory", "escalations");
    writeFileSync(path.join(escalationsDir, "bad.json"), "{not json", { mode: 0o600 });

    const hygiene = check(runDoctor(repo), "escalation record hygiene");
    expect(hygiene.level).toBe("warn");
    expect(hygiene.detail).toContain("expired");
    expect(hygiene.detail).toContain("bad.json");
  });

  test.skipIf(process.platform === "win32")(
    "escalation hygiene reports symlinked containment without following it",
    () => {
      const repo = createGitRepo();
      writeFactoryConfig(repo);
      const outside = path.join(repo, "outside-escalations");
      mkdirSync(outside);
      writeFileSync(path.join(outside, "victim.json"), "{not json");
      symlinkSync(outside, path.join(repo, ".factory", "escalations"));

      const hygiene = check(runDoctor(repo), "escalation record hygiene");
      expect(hygiene.ok).toBe(false);
      expect(hygiene.detail).toContain("contains a symlink");
      expect(hygiene.detail).not.toContain("victim.json");
    },
  );
});
