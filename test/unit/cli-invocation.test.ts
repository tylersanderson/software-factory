import { writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  formatPrimaryCheckoutCommandGuidance,
  inferCliPrefix,
  renderOperatorPrimaryCheckoutCommand,
} from "../../src/core/cli-invocation.js";
import { packageVersion } from "../../src/core/package-meta.js";
import { cleanupTempDirs, makeTempDir } from "../helpers/git-fixture.js";

afterEach(() => cleanupTempDirs());

describe("inferCliPrefix", () => {
  test("uses the package script only when sfactory is a declared local dependency", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "0.1.0" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test.each(["dependencies", "devDependencies", "optionalDependencies"] as const)(
    "recognizes a declared sfactory entry in %s",
    (dependencyField) => {
      const repo = makeTempDir();
      writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({
          name: "consumer",
          scripts: { factory: "sfactory" },
          [dependencyField]: { sfactory: "0.1.0" },
        }),
      );

      expect(inferCliPrefix(repo)).toBe("npm run factory --");
    },
  );

  test("takes dependency declaration presence rather than requiring a truthy version spec", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test("ignores malformed dependency blocks instead of throwing", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "consumer", devDependencies: null }),
    );

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });

  test("uses the package-manager exec form for a local dependency without the script", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "consumer",
        packageManager: "pnpm@9.15.0",
        devDependencies: { sfactory: "0.1.0" },
      }),
    );
    writeFileSync(path.join(repo, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

    expect(inferCliPrefix(repo)).toBe("pnpm exec sfactory");
  });

  test("ignores the bare sfactory script when no local dependency is declared", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "consumer", scripts: { factory: "sfactory" } }),
    );

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });

  test("uses the locally built bin in an sfactory source checkout", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "sfactory",
        bin: { sfactory: "dist/cli.js" },
        scripts: { factory: "sfactory" },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("node dist/cli.js");
  });

  test("prefers a declared dependency over source-checkout inference", () => {
    const repo = makeTempDir();
    writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({
        name: "sfactory",
        bin: { sfactory: "dist/cli.js" },
        scripts: { factory: "sfactory" },
        devDependencies: { sfactory: "file:." },
      }),
    );

    expect(inferCliPrefix(repo)).toBe("npm run factory --");
  });

  test("uses the running package version for exact npx fallback without package.json", () => {
    const repo = makeTempDir();

    expect(inferCliPrefix(repo)).toBe(`npx --yes sfactory@${packageVersion()}`);
  });
});

describe("operator recovery command rendering", () => {
  test("renders POSIX shell commands with apostrophe and space-safe quoting", () => {
    expect(
      renderOperatorPrimaryCheckoutCommand(
        "/tmp/operator's primary",
        "node dist/cli.js",
        ["--cwd", "/tmp/work tree/child", "sync"],
        "posix",
      ),
    ).toBe(
      "cd '/tmp/operator'\\''s primary' && node dist/cli.js --cwd '/tmp/work tree/child' sync",
    );
  });

  test("quotes checkout and --cwd paths consistently even when shell-safe", () => {
    expect(
      renderOperatorPrimaryCheckoutCommand(
        "/tmp/primary",
        "node dist/cli.js",
        ["--cwd", "/tmp/worktree", "sync"],
        "posix",
      ),
    ).toBe("cd '/tmp/primary' && node dist/cli.js --cwd '/tmp/worktree' sync");
  });

  test("renders PowerShell commands with literal paths and doubled apostrophes", () => {
    expect(
      renderOperatorPrimaryCheckoutCommand(
        "C:\\src\\operator's primary",
        "node dist/cli.js",
        ["--cwd", "C:\\work tree\\child", "doctor"],
        "powershell",
      ),
    ).toBe(
      "try { Set-Location -LiteralPath 'C:\\src\\operator''s primary' -ErrorAction Stop; node dist/cli.js --cwd 'C:\\work tree\\child' doctor } catch { throw }",
    );
  });

  test("renders cmd commands with double-quoted paths and unescaped apostrophes", () => {
    expect(
      renderOperatorPrimaryCheckoutCommand(
        "C:\\src\\operator's primary",
        "node dist/cli.js",
        ["--cwd", "C:\\work tree\\child", "sync"],
        "cmd",
      ),
    ).toBe(
      'cd /d "C:\\src\\operator\'s primary" && node dist/cli.js --cwd "C:\\work tree\\child" sync',
    );
  });

  test("renders cmd percent signs using the production cmd escaping form", () => {
    expect(
      renderOperatorPrimaryCheckoutCommand(
        "C:\\src\\primary",
        "node dist/cli.js",
        ["--cwd", "C:\\work tree\\100%complete", "sync"],
        "cmd",
      ),
    ).toBe(
      'cd /d "C:\\src\\primary" && node dist/cli.js --cwd "C:\\work tree\\100%%cd:~,%complete" sync',
    );
  });

  test("uses only the POSIX shell form on non-Windows platforms", () => {
    const guidance = formatPrimaryCheckoutCommandGuidance(
      "/tmp/primary checkout",
      "node dist/cli.js",
      [
        ["--cwd", "/tmp/worktree checkout", "sync"],
        ["--cwd", "/tmp/worktree checkout", "doctor"],
      ],
      "darwin",
    );

    expect(guidance).toBe(
      "run exactly `cd '/tmp/primary checkout' && node dist/cli.js --cwd '/tmp/worktree checkout' sync` and then `cd '/tmp/primary checkout' && node dist/cli.js --cwd '/tmp/worktree checkout' doctor` from the trusted primary checkout in a POSIX shell (bash, zsh, or sh)",
    );
  });

  test("renders PowerShell and cmd alternatives on Windows", () => {
    const guidance = formatPrimaryCheckoutCommandGuidance(
      "C:\\src\\primary checkout",
      "node dist/cli.js",
      [["sync"]],
      "win32",
    );

    expect(guidance).toBe(
      "run the shell-appropriate command from the trusted primary checkout:\n" +
        "- PowerShell: `try { Set-Location -LiteralPath 'C:\\src\\primary checkout' -ErrorAction Stop; node dist/cli.js sync } catch { throw }`\n" +
        '- Command Prompt (cmd): `cd /d "C:\\src\\primary checkout" && node dist/cli.js sync`',
    );
  });
});
