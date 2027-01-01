import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { expectCliJsonFailure, runCli } from "../helpers/cli.js";
import { PROCESS_HEAVY_WINDOWS_TIMEOUT_MS } from "../helpers/test-timeouts.js";
import { afterEach, describe, expect, test } from "vitest";
import { cleanupTempDirs, createGitRepo, writeFactoryConfig } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("CLI argument validation", () => {
  test("rejects unknown options for a command", () => {
    const repo = createGitRepo();
    const result = runCli(["sync", "--chcek"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown option");
    expect(result.stderr).toContain("--chcek");
  });

  test("rejects a missing value for --verify-command", () => {
    const repo = createGitRepo();
    const result = runCli(["init", "--yes", "--verify-command"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("missing value for --verify-command");
  });

  test("rejects conflicting boolean flag pairs", () => {
    const repo = createGitRepo();
    const result = runCli(["init", "--yes", "--install-git-hooks", "--no-install-git-hooks"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("conflicting options");
  });

  test("rejects non-numeric port arguments", () => {
    const repo = createGitRepo();
    for (const bad of ["abc", " ", "1.5", "0"]) {
      const result = runCli(["port", "issue", bad], repo);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("positive integer");
    }
    const good = runCli(["port", "issue", "42"], repo);
    expect(good.status).toBe(0);
  });

  test("rejects irrelevant flags on issue subcommands instead of ignoring them", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["issue", "inspect", "5", "--to", "factory:draft"],
      ["issue", "inspect", "5", "--state", "factory:ready"],
      ["issue", "list", "--to", "factory:draft"],
      ["issue", "transition", "5", "--to", "factory:draft", "--state", "factory:ready"],
      ["issue", "mark-ready", "5", "--state", "factory:ready"],
      ["issue", "spec-check", "5", "--edit"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("unknown option");
    }
  });

  test("issue inspect validates the machine-output view value", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["issue", "inspect", "5", "--json", "--view", "everything"], repo);
    expect(result.status).toBe(1);
    const payload = JSON.parse(result.stderr) as { code?: string; message?: string };
    expect(payload.code).toBe("CLI_USAGE");
    expect(payload.message).toContain("--view");
    expect(payload.message).toContain("compact");
    expect(payload.message).toContain("full");
  });

  test("pr record-review validates flag values before repository environment lookup", () => {
    const repo = createGitRepo();
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const badHead = runCli(["pr", "record-review", "--issue", "42", "--head", "not-a-sha"], repo);
    expect(badHead.status).toBe(1);
    expect(badHead.stderr).toContain("[CLI_USAGE]");
    expect(badHead.stderr).toContain("--head");

    const badIssue = runCli(
      [
        "pr",
        "record-review",
        "--issue",
        "not-an-issue",
        "--head",
        sha,
        "--merge-base",
        sha,
        "--standards-findings",
        "0",
        "--spec-findings",
        "0",
      ],
      repo,
    );
    expect(badIssue.status).toBe(1);
    expect(badIssue.stderr).toContain("[CLI_USAGE]");
    expect(badIssue.stderr).toContain("--issue");
  });

  test("pr record-review emits a JSON error envelope for fatal errors under --json", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const sha = "0123456789abcdef0123456789abcdef01234567";
    for (const args of [
      ["pr", "record-review", "--json"],
      ["pr", "record-review", "--issue", "42", "--head", "not-a-sha", "--json"],
      [
        "pr",
        "record-review",
        "--issue",
        "not-an-issue",
        "--head",
        sha,
        "--merge-base",
        sha,
        "--standards-findings",
        "0",
        "--spec-findings",
        "0",
        "--json",
      ],
      ["pr", "--bogus", "record-review", "--json"],
    ]) {
      expectCliJsonFailure(runCli(args, repo), "CLI_USAGE");
    }
  });

  test("pr record-review validates integration review kind commit tuple flags", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const base = [
      "pr",
      "record-review",
      "--issue",
      "42",
      "--head",
      sha,
      "--merge-base",
      sha,
      "--standards-findings",
      "0",
      "--spec-findings",
      "0",
    ];
    for (const args of [
      [...base, "--kind", "invalid"],
      [...base, "--kind", "integration"],
      [...base, "--kind", "integration", "--first-parent", sha],
      [...base, "--kind", "integration", "--upstream", sha],
      [...base, "--kind", "integration", "--first-parent", sha, "--upstream", sha],
      [
        ...base,
        "--kind",
        "integration",
        "--first-parent",
        sha,
        "--upstream",
        sha,
        "--feature-head",
        sha,
      ],
      [
        ...base,
        "--first-parent",
        sha,
        "--upstream",
        sha,
        "--feature-head",
        sha,
        "--feature-merge-base",
        sha,
      ],
      [
        ...base,
        "--kind",
        "integration",
        "--first-parent",
        sha,
        "--upstream",
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        "--feature-head",
        sha,
        "--feature-merge-base",
        sha,
      ],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
    }
  });

  test("rejects unsupported PR machine-output detail levels before repository access", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["pr", "inspect", "5", "--detail", "verbose"],
      ["pr", "watch", "5", "--detail", "verbose"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("--detail must be full or compact");
    }
  });

  test("rejects PR machine-output detail without JSON mode before repository access", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["pr", "inspect", "5", "--detail", "compact"],
      ["pr", "inspect", "5", "--detail", "full"],
      ["pr", "watch", "5", "--detail", "compact"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("--detail requires --json");
    }
  });

  test("preserves JSON error envelopes when detail appears before the PR subcommand", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["pr", "--detail", "verbose", "inspect", "5", "--json"], repo);
    expect(result.status).toBe(1);
    const envelope = JSON.parse(result.stderr) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      schemaVersion: 1,
      type: "sfactory.error",
      code: "CLI_USAGE",
    });
    expect(envelope.message).toContain("--detail must be full or compact");
  });

  test("preserves JSON error envelopes when view appears before the issue subcommand", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["issue", "--view", "everything", "inspect", "5", "--json"], repo);
    expect(result.status).toBe(1);
    const envelope = JSON.parse(result.stderr) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      schemaVersion: 1,
      type: "sfactory.error",
      code: "CLI_USAGE",
    });
    expect(envelope.message).toContain("--view");
  });

  test("rejects irrelevant flags on pr subcommands instead of ignoring them", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["pr", "verify", "5", "--command", "npm test"],
      ["pr", "inspect", "5", "--command", "npm test"],
      ["pr", "record-review", "--command", "npm test"],
      ["pr", "approve", "5", "--json"],
      ["pr", "apply-risk-label", "5", "--command", "npm test"],
      ["pr", "exec", "5", "--to", "factory:draft"],
      ["pr", "watch", "5", "--command", "npm test"],
      ["pr", "merge-readiness", "5", "--command", "npm test"],
      ["pr", "approvals", "revoke", "5", "--dry-run"],
      ["pr", "approvals", "revoke", "5", "--include-malformed"],
      ["pr", "approvals", "list", "--dry-run"],
      ["pr", "approvals", "list", "--include-malformed"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("unknown option");
    }
  });
});

describe("CLI positional argument validation", () => {
  test("rejects stray positionals on zero-positional commands", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["sync", "extra"],
      ["sync", "check"],
      ["doctor", "json"],
      ["uninstall", "now"],
      ["recover", "extra"],
      ["context", "extra"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("unexpected positional");
    }
  });

  test("`sfactory sync check` does not perform a mutating sync", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["sync", "check"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unexpected positional");
    // The historically dangerous case: nothing may be written.
    expect(existsSync(path.join(repo, ".factory", "manifest.json"))).toBe(false);
  });

  test("rejects excess positionals on numbered subcommands", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    for (const args of [
      ["worktree", "clean", "5", "extra-junk"],
      ["worktree", "status", "5", "extra"],
      ["worktree", "verify", "5", "extra"],
      ["worktree", "repair", "5", "extra"],
      ["worktree", "create", "5", "slug", "prefix", "fourth"],
      ["worktree", "create", "5", "extra", "--pr"],
      ["worktree", "list", "extra"],
      ["worktree", "prune", "extra"],
      ["issue", "inspect", "5", "extra"],
      ["issue", "list", "extra"],
      ["issue", "spec-check", "5", "extra"],
      ["issue", "transition", "5", "extra"],
      ["pr", "inspect", "5", "extra"],
      ["pr", "record-review", "extra"],
      ["pr", "approve", "5", "extra"],
      ["pr", "verify", "5", "extra"],
      ["pr", "watch", "5", "extra"],
      ["pr", "merge-readiness", "5", "extra"],
      ["pr", "apply-risk-label", "5", "extra"],
      ["pr", "approvals", "list", "extra"],
      ["pr", "approvals", "revoke", "5", "extra"],
      ["port", "issue", "3", "trailing"],
      ["port", "pr", "3", "trailing"],
      ["skill", "factory-run", "extra"],
      ["labels", "create", "extra"],
    ]) {
      const result = runCli(args, repo);
      expect(result.status, args.join(" ")).toBe(1);
      expect(result.stderr, args.join(" ")).toContain("[CLI_USAGE]");
      expect(result.stderr, args.join(" ")).toContain("unexpected positional");
    }
  });

  test("positional validation errors show only the offending command's help", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["sync", "extra"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("sfactory sync [--check]");
    // The full CLI help would include unrelated command usage lines.
    expect(result.stderr).not.toContain("sfactory worktree create");
  });

  test("legitimate positional arguments still parse", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    // These fail for environmental reasons (no gh / no remote), never with
    // an unexpected-positional usage error.
    for (const args of [
      ["worktree", "status", "5"],
      ["issue", "inspect", "5"],
      ["pr", "verify", "5"],
      ["port", "issue", "42"],
    ]) {
      const result = runCli(args, repo);
      expect(result.stderr, args.join(" ")).not.toContain("unexpected positional");
    }
    const skill = runCli(["skill", "factory-run"], repo);
    expect(skill.status).toBe(0);
    const unknown = runCli(["skill", "nope"], repo);
    expect(unknown.status).toBe(1);
    expect(unknown.stderr).toMatch(/Next: run '.* skill list' or '.* skill <name>'\./);
  });
});

describe("CLI structured failure codes", () => {
  test("surfaces malformed config with CONFIG_INVALID", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".factory", "config.json"), "{corrupt\n");
    const result = runCli(["sync", "--check"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[CONFIG_INVALID]");
  });

  test("surfaces sync conflicts with SYNC_CONFLICT", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(runCli(["sync"], repo).status).toBe(0);
    writeFileSync(path.join(repo, ".factory", "context.md"), "user edited\n");
    const result = runCli(["sync"], repo);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[SYNC_CONFLICT]");
  });
});

describe("CLI worktree output", () => {
  test("includes next and cleanup commands in active worktree JSON", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    const result = runCli(["worktree", "create", "42", "json output", "feat", "--json"], repo);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(payload.schemaVersion).toBe(1);
    expect(payload.type).toBe("sfactory.worktree-result");
    expect(payload.nextAction).toMatchObject({ skill: "factory-run", arguments: ["42"] });
    expect(payload.cleanupCommand).toBe(`npx --yes sfactory@${packageVersion()} worktree clean 42`);
    expect(payload.port).toBe(3101 + (42 % 90));
  });

  test("exposes worktree status as stable JSON", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    expect(runCli(["worktree", "create", "43", "status output", "feat"], repo).status).toBe(0);
    const result = runCli(["worktree", "status", "43", "--json"], repo);
    expect(result.status).toBe(0);
    const payload = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(payload.schemaVersion).toBe(1);
    expect(payload.type).toBe("sfactory.worktree-status");
    expect(payload.registered).toBe(true);
    expect(payload.copyComplete).toBe(true);
    expect(payload.setupComplete).toBe(true);
    expect(typeof payload.copySourceOid).toBe("string");
    expect(typeof payload.baseOid).toBe("string");
  });

  test("rejects branch deletion flag outside issue cleanup", () => {
    const repo = createGitRepo();
    const result = runCli(
      ["worktree", "create", "44", "bad flag", "feat", "--delete-branch"],
      repo,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("unknown option");
  });
});

describe("init behavior", () => {
  const noninteractiveFlags = [
    "--yes",
    "--no-install-git-hooks",
    "--no-templates",
    "--skip-package-scripts",
  ];

  function readConfig(repo: string) {
    return validateConfigRaw(
      JSON.parse(readFileSync(path.join(repo, ".factory", "config.json"), "utf8")),
    );
  }

  test(
    "does not fall back to npm test when no verify script exists",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({ name: "consumer", scripts: { test: "node --test" } }),
      );
      const result = runCli(["init", ...noninteractiveFlags, "--no-agent-hooks"], repo);
      expect(result.status).toBe(0);
      expect(readConfig(repo).verifyCommand).toBe("");
      expect(result.stdout).toContain("Readiness gaps");
      expect(result.stdout).toContain("verify command");
      expect(result.stdout).toContain("set verifyCommand in .factory/config.json");
      expect(result.stdout).toContain("remote origin is not configured; label state unknown");
    },
  );

  test("--yes includes detected copy and setup defaults only with explicit opt-in flags", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");

    const included = runCli(
      [
        "init",
        ...noninteractiveFlags,
        "--verify-command",
        "npm run verify",
        "--copy-config",
        "--setup-commands",
      ],
      repo,
    );
    expect(included.status).toBe(0);
    expect(readConfig(repo).worktree.copyFiles).toHaveLength(1);
    expect(readConfig(repo).worktree.setupCommands).toHaveLength(1);
  });

  test("--yes alone does not silently enable detected copy or setup behavior", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");

    const result = runCli(
      ["init", ...noninteractiveFlags, "--verify-command", "npm run verify"],
      repo,
    );
    expect(result.status).toBe(0);
    expect(readConfig(repo).worktree.copyFiles).toEqual([]);
    expect(readConfig(repo).worktree.setupCommands).toEqual([]);
  });

  test("copy and setup opt-out flags omit detected defaults", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");

    const result = runCli(
      [
        "init",
        ...noninteractiveFlags,
        "--verify-command",
        "npm run verify",
        "--no-copy-config",
        "--no-setup-commands",
      ],
      repo,
    );
    expect(result.status).toBe(0);
    expect(readConfig(repo).worktree.copyFiles).toEqual([]);
    expect(readConfig(repo).worktree.setupCommands).toEqual([]);
  });

  test("rejects an ambiguous none-plus-host agents selection", () => {
    const repo = createGitRepo();
    const result = runCli(
      [
        "init",
        ...noninteractiveFlags,
        "--verify-command",
        "npm run verify",
        "--agents",
        "none,claude",
      ],
      repo,
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("'none' cannot be combined");
  });

  test("supports core-only noninteractive init", () => {
    const repo = createGitRepo();
    const result = runCli(
      ["init", ...noninteractiveFlags, "--verify-command", "npm run verify", "--agents", "none"],
      repo,
    );
    expect(result.status).toBe(0);
    expect(existsSync(path.join(repo, ".factory/context.md"))).toBe(true);
    expect(existsSync(path.join(repo, ".agents"))).toBe(false);
    expect(existsSync(path.join(repo, ".devin"))).toBe(false);
    expect(readConfig(repo).projectDocs).toEqual([]);
  });

  test("forced init backs up an existing config before replacement", () => {
    const repo = createGitRepo();
    expect(
      runCli(
        ["init", ...noninteractiveFlags, "--no-agent-hooks", "--verify-command", "npm run verify"],
        repo,
      ).status,
    ).toBe(0);
    const configPath = path.join(repo, ".factory", "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify({ schemaVersion: 1, baseBranch: "main", verifyCommand: "custom verify" }, null, 2)}\n`,
    );
    const result = runCli(
      [
        "init",
        ...noninteractiveFlags,
        "--no-agent-hooks",
        "--force",
        "--verify-command",
        "npm run verify",
      ],
      repo,
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Backed up previous config");
    expect(existsSync(path.join(repo, ".factory", "backups"))).toBe(true);
  });

  test("init accepts a custom provider remote and disables fetching explicitly", () => {
    const repo = createGitRepo();
    const result = runCli(
      [
        "init",
        ...noninteractiveFlags,
        "--verify-command",
        "npm run verify",
        "--remote",
        "upstream",
        "--no-fetch",
      ],
      repo,
    );
    expect(result.status).toBe(0);
    const config = readConfig(repo);
    expect(config.provider).toEqual({ type: "github", remote: "upstream", fetch: false });
  });

  test("detects pnpm setup commands instead of assuming npm", () => {
    const repo = createGitRepo();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        packageManager: "pnpm@9.15.0",
        scripts: { verify: "node test.js" },
      }),
    );
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
    const result = runCli(["init", ...noninteractiveFlags, "--setup-commands"], repo);
    expect(result.status).toBe(0);
    const config = readConfig(repo) as {
      verifyCommand: string;
      worktree: {
        setupCommands: { executable?: string; args?: string[]; ifFileExists?: string }[];
      };
    };
    expect(config.verifyCommand).toBe("pnpm run verify");
    expect(config.worktree.setupCommands[0]).toMatchObject({
      executable: "pnpm",
      args: ["install", "--frozen-lockfile"],
      ifFileExists: "pnpm-lock.yaml",
    });
  });

  test("interactive init offers detected copy and setup config without reprompting explicit verify", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, ".env.example"), "EXAMPLE=1\n");
    writeFileSync(path.join(repo, "package-lock.json"), "{}\n");

    const result = runCli(
      [
        "init",
        "--verify-command",
        "npm run verify",
        "--no-install-git-hooks",
        "--no-templates",
        "--skip-package-scripts",
      ],
      repo,
      "devin\nn\nn\n\nn\n",
    );
    expect(result.status).toBe(0);
    expect(result.stdout).not.toContain("Verification command");
    expect(result.stdout).toContain("Copy .env.example to .env.local");
    expect(result.stdout).toContain("Run npm ci");
    expect(result.stdout).toContain("Planned initialization:");
    expect(result.stdout).not.toContain("GitHub logins allowed to approve factory:ready");
    expect(readConfig(repo).worktree.copyFiles).toEqual([]);
    expect(readConfig(repo).worktree.setupCommands).toEqual([]);
    expect(readConfig(repo).security.readyApprovers).toEqual([]);
  });

  test("interactive advanced init prompts for ready approvers and records them explicitly", () => {
    const repo = createGitRepo();
    const result = runCli(
      [
        "init",
        "--advanced",
        "--no-agent-hooks",
        "--verify-command",
        "npm run verify",
        "--no-install-git-hooks",
        "--no-templates",
        "--skip-package-scripts",
      ],
      repo,
      "devin\n\n\n\nhuman-operator\nn\nn\n",
    );
    expect(result.status, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
    expect(result.stdout).toContain("GitHub logins allowed to approve factory:ready");
    expect(readConfig(repo).security.readyApprovers).toEqual(["human-operator"]);
  });

  test("interactive init fails clearly when input ends before answers are complete", () => {
    const repo = createGitRepo();
    const result = runCli(
      ["init", "--no-install-git-hooks", "--no-templates", "--skip-package-scripts"],
      repo,
      "",
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("[CLI_USAGE]");
    expect(result.stderr).toContain("interactive input ended before init completed");
    expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(false);
  });

  test("init writes the editor schema URL to generated config", () => {
    const repo = createGitRepo();
    const result = runCli(["init", ...noninteractiveFlags], repo);
    expect(result.status).toBe(0);
    const config = JSON.parse(readFileSync(path.join(repo, ".factory/config.json"), "utf8")) as {
      $schema?: string;
      schemaVersion?: unknown;
    };
    expect(config.schemaVersion).toBe(1);
    expect(config.$schema).toBe("./config.schema.json");
  });

  test("init explains why the factory alias is skipped without a local dependency", () => {
    const repo = createGitRepo();
    writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "consumer" }));

    const result = runCli(
      [
        "init",
        "--yes",
        "--no-install-git-hooks",
        "--no-templates",
        "--verify-command",
        "npm run verify",
      ],
      repo,
    );

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Notes:");
    expect(result.stdout).toContain("factory alias was not added");
    expect(result.stdout).toContain("not a local dependency");
    expect(
      JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8")).scripts,
    ).toBeUndefined();
  });

  test("dry-run output says what would happen without claiming initialization", () => {
    const repo = createGitRepo();
    const result = runCli(
      ["init", ...noninteractiveFlags, "--dry-run", "--verify-command", "npm run verify"],
      repo,
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Dry run");
    expect(result.stdout).toContain("would initialize");
    expect(result.stdout).toContain("No files or git configuration were changed");
    expect(result.stdout).not.toContain("Initialized sfactory config");
    expect(existsSync(path.join(repo, ".factory", "config.json"))).toBe(false);
  });
});

describe("repo-root normalization", () => {
  test(
    "init and doctor operate on the repository root when run from a subdirectory",
    { timeout: PROCESS_HEAVY_WINDOWS_TIMEOUT_MS },
    () => {
      const repo = createGitRepo();
      const nested = path.join(repo, "src", "deep");
      mkdirSync(nested, { recursive: true });
      const init = runCli(
        [
          "init",
          "--yes",
          "--verify-command",
          "npm run verify",
          "--no-install-git-hooks",
          "--no-templates",
          "--skip-package-scripts",
        ],
        nested,
      );
      expect(init.status).toBe(0);
      expect(existsSync(path.join(repo, ".factory/config.json"))).toBe(true);
      expect(existsSync(path.join(repo, ".factory", "operation-journal.json"))).toBe(false);
      expect(existsSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"))).toBe(true);
      expect(existsSync(path.join(nested, ".factory/config.json"))).toBe(false);

      const doctor = runCli(["doctor", "--json"], nested);
      expect(doctor.status).toBe(0);
      expect((JSON.parse(doctor.stdout) as { ok: boolean }).ok).toBe(true);
    },
  );

  test("init outside a git repository still fails", () => {
    const dir = path.dirname(createGitRepo());
    const outside = path.join(dir, "outside-repo");
    mkdirSync(outside, { recursive: true });
    const result = runCli(["init", "--yes"], outside);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not inside a git repository");
  });
});
