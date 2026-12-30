import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { runDoctor } from "../../src/cli/doctor.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { writeOperationJournal } from "../../src/sync/journal.js";
import {
  cleanupTempDirs,
  createGitRepo,
  git,
  installFakeGh,
  writeFactoryConfig,
} from "../helpers/git-fixture.js";
import { FACTORY_LABELS } from "../../src/cli/labels.js";
import {
  injectManagedFile,
  installManagedProject,
  readManagedManifest,
  setManifestVersion,
  writeManagedManifest,
  linkLocalSfactoryPackage,
} from "../helpers/managed-fixture.js";

afterEach(() => cleanupTempDirs());

function check(report: ReturnType<typeof runDoctor>, name: string) {
  const found = report.checks.find((item) => item.name === name);
  expect(found, name).toBeDefined();
  return found!;
}

function fakeLabelListHandler(): string {
  return `console.log(JSON.stringify(${JSON.stringify(
    FACTORY_LABELS.map((label) => ({ name: label.name })),
  )}));`;
}

function strictIsolatedConfig(): Record<string, unknown> {
  return {
    agents: { hooks: false },
    security: {
      lifecycleMode: "strict",
      prExecutionMode: "isolated",
      strictCommandPolicy: true,
    },
    isolation: { provider: "none" },
  };
}

describe("doctor readiness matrix", () => {
  test("issue workflow readiness passes without a PR isolation provider when issue prerequisites are ready", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: fakeLabelListHandler() });
    installManagedProject(repo, strictIsolatedConfig());
    try {
      const report = runDoctor(repo, {}, { workflow: "issue" });
      expect(report.workflow).toMatchObject({ name: "issue", ok: true, blockers: [] });
      expect(report.ok).toBe(true);
      expect(check(report, "issue workflow readiness").level).toBe("ok");
      expect(report.workflow?.notes.join("\n")).toContain("issue inspect");
    } finally {
      restore();
    }
  });

  test("PR triage workflow reports provider none as a blocker while unscoped doctor remains compatible", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: fakeLabelListHandler() });
    installManagedProject(repo, strictIsolatedConfig());
    try {
      const unscoped = runDoctor(repo);
      expect(unscoped.ok).toBe(true);
      expect(unscoped.workflow).toBeUndefined();

      const report = runDoctor(repo, {}, { workflow: "pr-triage" });
      expect(report.ok).toBe(false);
      expect(report.workflow?.name).toBe("pr-triage");
      expect(report.workflow?.ok).toBe(false);
      expect(report.workflow?.blockers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "isolation provider",
            detail: expect.stringContaining("isolation.provider is none"),
          }),
        ]),
      );
      expect(report.workflow?.notes.join("\n")).toContain("pr inspect");
      expect(report.workflow?.notes.join("\n")).toContain("approval");
      expect(check(report, "PR triage workflow readiness").level).toBe("fail");
    } finally {
      restore();
    }
  });

  test("issue workflow readiness elevates unavailable GitHub label state to a workflow blocker", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: "process.exit(1);" });
    installManagedProject(repo, strictIsolatedConfig());
    try {
      const report = runDoctor(repo, {}, { workflow: "issue" });
      expect(report.ok).toBe(false);
      expect(report.workflow?.blockers).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "labels" })]),
      );
    } finally {
      restore();
    }
  });

  test("PR triage workflow elevates missing factory labels to a workflow blocker", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: 'console.log("[]");' });
    installManagedProject(repo, strictIsolatedConfig());
    try {
      const report = runDoctor(repo, {}, { workflow: "pr-triage" });
      expect(report.ok).toBe(false);
      expect(report.workflow?.blockers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "labels",
            detail: expect.stringContaining("missing:"),
            remediation: expect.stringContaining("labels create"),
          }),
        ]),
      );
    } finally {
      restore();
    }
  });

  test.skipIf(process.platform === "win32")(
    "PR triage workflow treats a permitted deferred image pull as a caveat rather than proof",
    () => {
      const repo = createGitRepo();
      const restore = installFakeGh(repo, { label: fakeLabelListHandler() });
      installManagedProject(repo, {
        security: {
          lifecycleMode: "strict",
          prExecutionMode: "isolated",
          strictCommandPolicy: true,
        },
        isolation: { provider: "docker", image: "fixture-image" },
      });
      const bin = path.join(repo, "fake-container-bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(
        path.join(bin, "docker"),
        `#!/bin/sh
case "$1" in
  --version) exit 0 ;;
  info) exit 0 ;;
  image)
    if [ "$2" = "inspect" ]; then
      echo "No such image: fixture-image" >&2
      exit 1
    fi
    ;;
esac
exit 0
`,
      );
      chmodSync(path.join(bin, "docker"), 0o755);
      const priorPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${priorPath ?? ""}`;
      try {
        const report = runDoctor(repo, {}, { workflow: "pr-triage" });
        expect(report.ok).toBe(true);
        expect(report.workflow?.ok).toBe(true);
        expect(report.workflow?.notes.join("\n")).toContain("deferred pull");
        expect(check(report, "isolation provider").detail).toContain("not proof");
      } finally {
        if (priorPath === undefined) delete process.env.PATH;
        else process.env.PATH = priorPath;
        restore();
      }
    },
  );

  test("PR triage workflow notes when configured setup commands may execute PR-controlled code", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: fakeLabelListHandler() });
    installManagedProject(repo, {
      security: {
        lifecycleMode: "strict",
        prExecutionMode: "isolated",
        strictCommandPolicy: true,
      },
      worktree: { prSetup: "always" },
    });
    try {
      const report = runDoctor(repo, {}, { workflow: "pr-triage" });
      expect(report.workflow?.notes.join("\n")).toContain("worktree.prSetup is always");
    } finally {
      restore();
    }
  });

  test("PR triage workflow reports disabled checkout, host execution, and checkout-controlled hooks as blockers", () => {
    const repo = createGitRepo();
    const restore = installFakeGh(repo, { label: fakeLabelListHandler() });
    installManagedProject(repo, {
      security: {
        lifecycleMode: "strict",
        prExecutionMode: "host",
        strictCommandPolicy: true,
      },
      worktree: { prCheckout: "never" },
    });
    git(repo, ["config", "core.hooksPath", ".githooks"]);
    try {
      const report = runDoctor(repo, {}, { workflow: "pr-triage" });
      expect(report.ok).toBe(false);
      expect(report.workflow?.blockers).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ name: "PR checkout policy" }),
          expect.objectContaining({ name: "PR execution mode" }),
          expect.objectContaining({ name: "git hooks trust" }),
        ]),
      );
    } finally {
      restore();
    }
  });

  test("malformed config fails config validation and managed-file evaluation", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo);
    writeFileSync(path.join(repo, ".factory/config.json"), "{corrupt\n");

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    expect(check(report, "config valid").ok).toBe(false);
    expect(check(report, "config valid").detail).toContain("Failed to parse");
    expect(check(report, "managed files").ok).toBe(false);
  });

  test("approval artifact hygiene reports invalid files, broad permissions, and unreadable layouts without crashing", () => {
    const repo = createGitRepo();
    installManagedProject(repo, { agents: { hooks: false } });

    // No approvals at all: the check passes with the absent-directory detail.
    let report = runDoctor(repo);
    expect(check(report, "approval artifact hygiene").detail).toBe("no approval artifacts present");

    // An unreadable layout (a regular file where the directory belongs) is a
    // reported problem, not a doctor crash or a misattributed config failure.
    writeFileSync(path.join(repo, ".factory", "approvals"), "not a directory");
    report = runDoctor(repo);
    const unreadable = check(report, "approval artifact hygiene");
    expect(unreadable.ok).toBe(false);
    expect(unreadable.detail).toContain("not a directory");
    // Later checks still ran, proving the hygiene probe did not crash doctor.
    expect(report.checks.some((item) => item.name === "strict command policy")).toBe(true);

    // Invalid and permission-broad artifacts are both reported.
    rmSync(path.join(repo, ".factory", "approvals"), { force: true });
    mkdirSync(path.join(repo, ".factory", "approvals"), { recursive: true });
    writeFileSync(path.join(repo, ".factory", "approvals", "bad.json"), "{corrupt");
    writeFileSync(path.join(repo, ".factory", "approvals", "stray.txt"), "x");
    report = runDoctor(repo);
    const invalid = check(report, "approval artifact hygiene");
    expect(invalid.ok).toBe(false);
    expect(invalid.detail).toContain("bad.json");
    expect(invalid.detail).toContain("stray.txt");
  });

  test("empty verifyCommand is a required readiness failure", () => {
    const repo = createGitRepo();
    installManagedProject(repo, { verifyCommand: "" });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const verify = check(report, "verify command");
    expect(verify.ok).toBe(false);
    expect(verify.required).toBe(true);
  });

  test("missing generated runtime/context is reported as managed drift", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    rmSync(path.join(repo, ".factory/runtime/hooks/host-hook.js"), { force: true });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const managed = check(report, "managed files");
    expect(managed.ok).toBe(false);
    expect(managed.detail).toContain("stale or missing");
  });

  test("user-modified managed content is reported as a managed-file conflict", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeFileSync(path.join(repo, ".factory/context.md"), "user edit\n");

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    expect(check(report, "managed files").detail).toContain("modified after installation");
  });

  test("an interrupted operation journal is surfaced as an optional recovery warning", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeOperationJournal(repo, "sync", ["create .factory/context.md"]);

    const report = runDoctor(repo);
    const journal = check(report, "operation journal");
    expect(journal.ok).toBe(false);
    expect(journal.required).toBe(false);
    expect(journal.detail).toContain("interrupted sync");
    expect(report.ok).toBe(true);
  });

  test("missing configured host hook files are required failures", () => {
    const repo = createGitRepo();
    writeFactoryConfig(repo, {
      agents: { targets: ["claude"], hooks: true, skills: false, instructions: false },
    });

    const report = runDoctor(repo);
    expect(report.ok).toBe(false);
    const hook = check(report, "agent hooks: claude");
    expect(hook.ok).toBe(false);
    expect(hook.required).toBe(true);
  });

  test("PR trust policy warnings distinguish empty trusted authors and unsafe any-author", () => {
    const emptyTrusted = createGitRepo("repo-empty-trust");
    installManagedProject(emptyTrusted, {
      agents: { hooks: false },
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prCheckout: "trusted-authors",
        prSetup: "never",
        trustedPrAuthors: [],
      },
    });
    const emptyReport = runDoctor(emptyTrusted);
    expect(check(emptyReport, "PR triage readiness").ok).toBe(false);
    expect(check(emptyReport, "PR triage readiness").detail).toContain("trustedPrAuthors is empty");
    expect(check(emptyReport, "PR triage readiness").detail).not.toContain("docs/configuration.md");

    const anyAuthor = createGitRepo("repo-any-author");
    installManagedProject(anyAuthor, {
      agents: { hooks: false },
      worktree: {
        copyFiles: [],
        setupCommands: [],
        prCheckout: "any-author",
        prSetup: "trusted-authors",
        trustedPrAuthors: [],
      },
    });
    const anyReport = runDoctor(anyAuthor);
    expect(check(anyReport, "PR checkout trust").ok).toBe(false);
    expect(check(anyReport, "PR setup trust").ok).toBe(false);
  });

  test("missing project documentation is an optional warning", () => {
    const repo = createGitRepo("repo-missing-docs");
    installManagedProject(repo, { projectDocs: ["docs/missing.md"] });

    const report = runDoctor(repo);
    const docs = check(report, "project documentation");
    expect(docs.ok).toBe(false);
    expect(docs.required).toBe(false);
    expect(docs.detail).toContain("docs/missing.md");
    expect(report.ok).toBe(true);
  });

  test("missing on-demand project documentation is reported by path", () => {
    const repo = createGitRepo("repo-missing-conditional-docs");
    installManagedProject(repo, {
      projectDocs: [
        {
          path: "docs/conditional-missing.md",
          retrieval: "on-demand",
          trigger: "the documented condition occurs",
          cue: "Compact deterministic cue.",
        },
      ],
    });

    const report = runDoctor(repo);
    const docs = check(report, "project documentation");
    expect(docs.ok).toBe(false);
    expect(docs.detail).toContain("docs/conditional-missing.md");
    expect(report.ok).toBe(true);
  });

  test("managed install provenance reports matching and stale installer versions", () => {
    const repo = createGitRepo("repo-provenance");
    installManagedProject(repo, { agents: { hooks: false } });

    const current = runDoctor(repo);
    const matching = check(current, "managed install provenance");
    expect(matching.ok).toBe(true);
    expect(matching.detail).toContain(packageVersion());

    setManifestVersion(repo, "0.0.0");
    const stale = runDoctor(repo);
    const provenance = check(stale, "managed install provenance");
    expect(provenance.ok).toBe(true);
    expect(provenance.detail).toContain("0.0.0");
    expect(provenance.detail).toContain(packageVersion());
    expect(provenance.detail).toContain("match the current package content");
  });

  test("a stale manifest hash for an unchanged managed file is validation drift", () => {
    const repo = createGitRepo("repo-stale-manifest-hash");
    installManagedProject(repo);
    const managedPath = ".agents/skills/factory-run/SKILL.md";
    const originalContent = readFileSync(path.join(repo, managedPath), "utf8");
    const manifest = readManagedManifest(repo);
    manifest.files[managedPath] = "0".repeat(64);
    writeManagedManifest(repo, manifest);

    const report = runDoctor(repo);
    const managedFiles = check(report, "managed files");
    expect(managedFiles.ok).toBe(false);
    expect(managedFiles.required).toBe(true);
    expect(managedFiles.detail).toContain("metadata/hash drift");
    expect(managedFiles.detail).not.toContain("stale or missing");
    expect(readFileSync(path.join(repo, managedPath), "utf8")).toBe(originalContent);
  });

  test("managed install provenance fails when content drifted after a version change", () => {
    const repo = createGitRepo("repo-provenance-drift");
    installManagedProject(repo);
    injectManagedFile(repo, ".factory/runtime/core/obsolete.js", "old managed runtime\n", {
      version: "0.0.0",
    });

    const report = runDoctor(repo);
    const provenance = check(report, "managed install provenance");
    expect(provenance.ok).toBe(false);
    expect(provenance.required).toBe(true);
    expect(provenance.detail).toContain("0.0.0");
    expect(provenance.detail).toContain(packageVersion());
    expect(provenance.detail).toContain(`npx --yes sfactory@${packageVersion()} sync`);
  });

  test("wrong managed manifest package identity is a required provenance failure", () => {
    const repo = createGitRepo("repo-wrong-provenance");
    installManagedProject(repo);
    const manifest = readManagedManifest(repo);
    manifest.package = "@tylersanderson/forked-sfactory";
    writeFileSync(
      path.join(repo, ".factory", "manifest.json"),
      `${JSON.stringify(manifest, null, 2)}
`,
    );

    const report = runDoctor(repo);
    const provenance = check(report, "managed install provenance");
    expect(provenance.ok).toBe(false);
    expect(provenance.required).toBe(true);
    expect(provenance.detail).toContain("rather than sfactory");
  });

  test("stale factory editor schema is an optional warning", () => {
    const repo = createGitRepo("repo-stale-schema");
    installManagedProject(repo, {
      $schema:
        "https://raw.githubusercontent.com/tylersanderson/software-factory/v0.0.1/assets/schema/factory-config.schema.json",
    });

    const report = runDoctor(repo);
    const schema = check(report, "editor schema");
    expect(schema.ok).toBe(false);
    expect(schema.required).toBe(false);
    expect(schema.detail).toContain("versioned remote schema URL");
    expect(report.ok).toBe(true);
  });

  test("missing editor schema is an optional warning", () => {
    const repo = createGitRepo("repo-missing-schema");
    installManagedProject(repo, { $schema: undefined });

    const report = runDoctor(repo);
    const schema = check(report, "editor schema");
    expect(schema.ok).toBe(false);
    expect(schema.required).toBe(false);
    expect(schema.detail).toContain("config has no $schema");
    expect(report.ok).toBe(true);
  });
});

describe("install-mode doctor coverage", () => {
  test("vendored Node project with sfactory dependency gets a linked-mode adoption hint", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "consumer", devDependencies: { sfactory: "0.1.0" } }),
    );
    const report = runDoctor(repo);
    const hint = check(report, "install mode");
    expect(hint.ok).toBe(true);
    expect(hint.required).toBe(false);
    expect(hint.detail).toContain('consider "installMode": "linked"');
  });

  test("vendored project without sfactory dependency gets no adoption hint", () => {
    const repo = createGitRepo();
    installManagedProject(repo);
    const report = runDoctor(repo);
    expect(check(report, "install mode").detail).toBe(
      "vendored mode (self-contained managed files)",
    );
  });

  test("linked project with hoisted-only package resolution gets a corrected schema reference", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: false, skills: false, instructions: false },
    });
    // Config uses the conventional project-root reference (as init writes it).
    const configPath = path.join(repo, ".factory", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    config.$schema = "../node_modules/sfactory/assets/schema/factory-config.schema.json";
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    // Simulate hoisting: sfactory exists only in a PARENT node_modules, not
    // the project root's — real resolution still finds it.
    linkLocalSfactoryPackage(repo, path.dirname(repo));
    const report = runDoctor(repo);
    const schema = check(report, "editor schema");
    expect(schema.ok).toBe(false);
    expect(schema.detail).toContain("resolves through hoisting");
    expect(schema.detail).toContain("update $schema to");
  });

  test("linked project with conventional install passes editor schema validation", () => {
    const repo = createGitRepo();
    installManagedProject(repo, {
      installMode: "linked",
      agents: { targets: ["devin"], hooks: false, skills: false, instructions: false },
    });
    linkLocalSfactoryPackage(repo);
    const configPath = path.join(repo, ".factory", "config.json");
    const config = JSON.parse(readFileSync(configPath, "utf8")) as Record<string, unknown>;
    config.$schema = "../node_modules/sfactory/assets/schema/factory-config.schema.json";
    writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);
    const report = runDoctor(repo);
    const schema = check(report, "editor schema");
    expect(schema.ok).toBe(true);
    expect(schema.detail).toContain("installed sfactory package schema");
  });
});
