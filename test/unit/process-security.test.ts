import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { sanitizeProcessOutput } from "../../src/core/output-safety.js";
import { buildSetupEnvironment, looksSensitiveEnvName } from "../../src/core/process-env.js";
import { runCommand, runGit, sanitizeGitEnvironment } from "../../src/core/git.js";
import { factoryErrorCode } from "../../src/core/errors.js";
import { cleanupTempDirs, createGitRepo, makeTempDir } from "../helpers/git-fixture.js";
import { runManagedProcess } from "../../src/core/setup-process.js";
import {
  quoteWindowsBatchArgument,
  quoteWindowsBatchCommand,
} from "../../src/core/structured-command.js";

describe("setup environment filtering", () => {
  test("keeps baseline variables and omits secrets by default", () => {
    const env = buildSetupEnvironment([], {
      PATH: "/usr/bin",
      HOME: "/home/test",
      GITHUB_TOKEN: "secret",
      SSH_AUTH_SOCK: "/tmp/agent",
      HTTP_PROXY: "http://user:pass@proxy",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/test");
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.SSH_AUTH_SOCK).toBeUndefined();
    expect(env.HTTP_PROXY).toBeUndefined();
  });

  test("passes only explicitly requested additional names", () => {
    const env = buildSetupEnvironment(["NPM_TOKEN"], {
      PATH: "/usr/bin",
      NPM_TOKEN: "secret",
      OTHER_SECRET: "secret",
    });
    expect(env.NPM_TOKEN).toBe("secret");
    expect(env.OTHER_SECRET).toBeUndefined();
  });

  test("passEnv names are exact rather than implicitly case-insensitive", () => {
    const env = buildSetupEnvironment(["npm_token"], {
      NPM_TOKEN: "secret",
      npm_token: "explicit",
    });
    expect(env.NPM_TOKEN).toBeUndefined();
    expect(env.npm_token).toBe("explicit");
  });

  test("identifies sensitive names for doctor warnings", () => {
    expect(looksSensitiveEnvName("GITHUB_TOKEN")).toBe(true);
    expect(looksSensitiveEnvName("API_KEY")).toBe(true);
    expect(looksSensitiveEnvName("PATH")).toBe(false);
  });
});

describe("process output sanitization", () => {
  test("redacts common token forms and control sequences", () => {
    const output = sanitizeProcessOutput(
      "\u001b[31mfail\u001b[0m\u202Etoken=abc12345678 Bearer abcdef123456789 ghp_abcdefghijklmnopqrstuvwxyz",
    );
    expect(output).not.toContain("\u001b");
    expect(output).not.toContain("\u202e");
    expect(output).not.toContain("abc12345678");
    expect(output).not.toContain("abcdef123456789");
    expect(output).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz");
    expect(output).toContain("[redacted]");
  });

  test("truncates large output while preserving the tail", () => {
    const output = sanitizeProcessOutput(`${"x".repeat(5000)}TAIL`, 100);
    expect(output).toContain("[truncated");
    expect(output.endsWith("TAIL")).toBe(true);
    expect(output.length).toBeLessThan(180);
  });

  test("redacts slack, openai-style, jwt, and private-key token forms", () => {
    const jwt = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c`;
    const output = sanitizeProcessOutput(
      `xoxb-123456789012-abcdefghijkl sk-abcdefghijklmnop12345678 ${jwt} -----BEGIN OPENSSH PRIVATE KEY-----`,
    );
    expect(output).not.toContain("xoxb-123456789012-abcdefghijkl");
    expect(output).not.toContain("sk-abcdefghijklmnop12345678");
    expect(output).not.toContain("SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c");
    expect(output).not.toContain("PRIVATE KEY");
    expect(output).toContain("[redacted]");
  });

  test("redacts complete PEM private key blocks including the body", () => {
    const pem = [
      "before",
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIBogIBAAJBAK7plussecretmaterial000",
      "moresecretbase64material111111",
      "-----END RSA PRIVATE KEY-----",
      "after",
    ].join("\n");
    const output = sanitizeProcessOutput(pem);
    expect(output).not.toContain("MIIBogIBAAJBAK7plussecretmaterial000");
    expect(output).not.toContain("moresecretbase64material111111");
    expect(output).not.toContain("PRIVATE KEY");
    expect(output).toContain("before");
    expect(output).toContain("after");
  });

  test("redacts truncated PEM bodies that never reach a footer", () => {
    const truncated =
      "log start\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAsecret\nAAAAsecret2";
    const output = sanitizeProcessOutput(truncated);
    expect(output).not.toContain("b3BlbnNzaC1rZXktdjEAAAAsecret");
    expect(output).not.toContain("AAAAsecret2");
    expect(output).toContain("log start");
  });

  test("redacts URL basic-auth passwords while retaining the username", () => {
    const output = sanitizeProcessOutput(
      "fatal: unable to access https://deploy:ghp_secretvalue123456@github.com/example/repo.git/",
    );
    expect(output).not.toContain("ghp_secretvalue123456");
    expect(output).toContain("https://deploy:[redacted]@github.com");
  });

  test("redacts quoted multiword secret values", () => {
    const doubleQuoted = sanitizeProcessOutput('PASSWORD="my secret phrase" trailing');
    expect(doubleQuoted).not.toContain("my secret phrase");
    expect(doubleQuoted).not.toContain("secret");
    const singleQuoted = sanitizeProcessOutput("API_KEY='multi word token' trailing");
    expect(singleQuoted).not.toContain("multi word token");
  });
});

describe("Windows batch command quoting", () => {
  test("quotes commands and arguments using cmd.exe-safe batch rules", () => {
    expect(quoteWindowsBatchCommand(String.raw`C:\tools\my tool.cmd`)).toBe(
      String.raw`"C:\tools\my tool.cmd"`,
    );
    expect(quoteWindowsBatchArgument("plain")).toBe('"plain"');
    expect(quoteWindowsBatchArgument("C:\\temp\\")).toBe('"C:\\temp\\\\"');
  });

  test("escapes percent expansion and embedded quotes for cmd.exe", () => {
    expect(quoteWindowsBatchArgument("%CMDCMDLINE:~-1%&calc.exe")).toBe(
      '"%%cd:~,%CMDCMDLINE:~-1%%cd:~,%&calc.exe"',
    );
    expect(quoteWindowsBatchArgument('a\\"b')).toBe('"a\\\\""b"');
  });

  test("rejects line breaks and unsafe executable spellings", () => {
    expect(() => quoteWindowsBatchArgument("line\nbreak")).toThrow(/line breaks/);
    expect(() => quoteWindowsBatchCommand('bad"command.cmd')).toThrow(/unsafe/);
    expect(() => quoteWindowsBatchCommand("trailing.cmd ")).toThrow(/unsafe/);
  });
});

describe("managed process runner packaging", () => {
  afterEach(() => cleanupTempDirs());

  test("uses a static compiled helper instead of evaluating embedded source", () => {
    const source = readFileSync("src/core/setup-process.ts", "utf8");
    expect(source).not.toContain("RUNNER_SCRIPT");
    expect(source).not.toContain('"--eval"');
    expect(source).not.toContain('"-e"');
    expect(source).toContain("setup-process-runner.js");
  });

  test("returns status and output from a static target script", () => {
    const dir = makeTempDir();
    const script = path.join(dir, "managed-target.mjs");
    writeFileSync(
      script,
      'process.stdout.write("managed out");process.stderr.write("managed err");process.exit(7);\n',
    );
    const result = runManagedProcess({
      command: process.execPath,
      args: [script],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(7);
    expect(result.stdout).toBe("managed out");
    expect(result.stderr).toBe("managed err");
    expect(result.timedOut).toBe(false);
  });

  test("preserves UTF-8 characters split across output chunks", () => {
    const dir = makeTempDir();
    const script = path.join(dir, "split-output.mjs");
    writeFileSync(
      script,
      `process.stdout.write(Buffer.from([0xe2]));
setTimeout(() => {
  process.stdout.write(Buffer.from([0x82, 0xac]));
}, 25);
`,
    );
    const result = runManagedProcess({
      command: process.execPath,
      args: [script],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("€");
  });

  test("bounds captured output to the tail", () => {
    const dir = makeTempDir();
    const script = path.join(dir, "large-output.mjs");
    writeFileSync(script, 'process.stdout.write(`${"x".repeat(70000)}TAIL`);\n');
    const result = runManagedProcess({
      command: process.execPath,
      args: [script],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 5000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout).toHaveLength(65_536);
    expect(result.stdout.endsWith("TAIL")).toBe(true);
  });

  test.skipIf(process.platform === "win32")(
    "force-kills descendants that survive SIGTERM after the direct child exits",
    async () => {
      const dir = makeTempDir();
      const pidFile = path.join(dir, "grandchild.pid");
      const grandchild = path.join(dir, "grandchild.mjs");
      const target = path.join(dir, "managed-target.mjs");
      writeFileSync(grandchild, 'process.on("SIGTERM",()=>{});setInterval(()=>{},1000);\n');
      writeFileSync(
        target,
        `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const child = spawn(process.execPath, [process.env.GRANDCHILD_SCRIPT], { stdio: "ignore" });
writeFileSync(process.env.PID_FILE, String(child.pid));
process.on("SIGTERM", () => process.exit(0));
setInterval(() => {}, 1000);
`,
      );
      const result = runManagedProcess({
        command: process.execPath,
        args: [target],
        cwd: process.cwd(),
        env: {
          ...buildSetupEnvironment([]),
          GRANDCHILD_SCRIPT: grandchild,
          PID_FILE: pidFile,
        },
        timeoutMs: 500,
      });
      expect(result.error).toBeUndefined();
      expect(result.timedOut).toBe(true);
      const grandchildPid = Number(readFileSync(pidFile, "utf8"));
      expect(Number.isInteger(grandchildPid)).toBe(true);

      let alive = true;
      try {
        for (let attempt = 0; attempt < 40 && alive; attempt += 1) {
          try {
            process.kill(grandchildPid, 0);
          } catch {
            alive = false;
          }
          if (alive) await new Promise((resolve) => setTimeout(resolve, 25));
        }
        expect(alive).toBe(false);
      } finally {
        try {
          if (alive) process.kill(grandchildPid, "SIGKILL");
        } catch {
          // The regression path may leave the descendant alive; the passing path does not.
        }
      }
    },
  );
});

describe("external command failures", () => {
  test("synchronous spawn failures are returned as structured process errors", () => {
    const result = runManagedProcess({
      command: "bad\0command",
      args: [],
      cwd: process.cwd(),
      env: {},
      timeoutMs: 1000,
    });
    expect(result.errorCode).toBe("ERR_INVALID_ARG_VALUE");
    expect(result.error?.message).not.toContain("setup process supervisor exited");
  });

  test("missing executables use a structured factory error code", () => {
    try {
      runCommand("sfactory-definitely-missing-command", [], process.cwd());
      expect.unreachable("missing command should throw");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("EXTERNAL_TOOL_MISSING");
    }
  });

  test("allowFailure returns a failed result when Windows executable resolution finds nothing", () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    expect(platform).toBeDefined();
    Object.defineProperty(process, "platform", { ...platform, value: "win32" });
    try {
      const result = runCommand("sfactory-definitely-missing-command", [], process.cwd(), {
        allowFailure: true,
        env: { PATH: "", PATHEXT: ".EXE" },
      });
      expect(result).toEqual({ ok: false, stdout: "", stderr: "", status: null });
    } finally {
      Object.defineProperty(process, "platform", platform as PropertyDescriptor);
    }
  });
});

describe("git environment sanitization", () => {
  afterEach(() => cleanupTempDirs());

  function withEnv<T>(key: string, value: string | undefined, run: () => T): T {
    const previous = process.env[key];
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
    try {
      return run();
    } finally {
      if (previous === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = previous;
      }
    }
  }

  test("strips GIT_* variables case-insensitively while keeping the rest", () => {
    const env = sanitizeGitEnvironment({
      PATH: "/usr/bin",
      HOME: "/home/test",
      GIT_DIR: "/evil/.git",
      GIT_WORK_TREE: "/evil",
      GIT_INDEX_FILE: "/evil/index",
      GIT_OBJECT_DIRECTORY: "/evil/objects",
      GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/evil'",
      GIT_CONFIG_COUNT: "1",
      GIT_SSH_COMMAND: "/evil/ssh",
      git_dir: "/evil-lowercase/.git",
      LEGIT_GIT_MIRROR: "untouched",
    });
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/test");
    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_OBJECT_DIRECTORY).toBeUndefined();
    expect(env.GIT_CONFIG_PARAMETERS).toBeUndefined();
    expect(env.GIT_CONFIG_COUNT).toBeUndefined();
    expect(env.GIT_SSH_COMMAND).toBeUndefined();
    expect(env.git_dir).toBeUndefined();
    expect(env.LEGIT_GIT_MIRROR).toBe("untouched");
  });

  test("ambient GIT_DIR does not redirect factory git operations", () => {
    const repo = createGitRepo("target");
    const missing = `${makeTempDir()}/missing-git-dir`;
    withEnv("GIT_DIR", missing, () => {
      // Without sanitization this fails with 'not a git repository' because
      // GIT_DIR overrides repository discovery even when cwd is a valid repo.
      const result = runGit(repo, ["rev-parse", "--is-inside-work-tree"]);
      expect(result.ok).toBe(true);
      expect(result.stdout.trim()).toBe("true");
    });
  });

  test("ambient GIT_CONFIG_PARAMETERS cannot inject git config", () => {
    const repo = createGitRepo();
    const injected = "'core.factorytestinjected'='evil'";
    withEnv("GIT_CONFIG_PARAMETERS", injected, () => {
      const result = runGit(repo, ["config", "--get", "core.factorytestinjected"], {
        allowFailure: true,
      });
      expect(result.ok).toBe(false);
      expect(result.stdout.trim()).toBe("");
    });
  });

  test("ambient count-based git config injection is stripped", () => {
    const repo = createGitRepo();
    const keys = ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"];
    const previous = keys.map((key) => process.env[key]);
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "core.factorytestinjected";
    process.env.GIT_CONFIG_VALUE_0 = "evil";
    try {
      const result = runGit(repo, ["config", "--get", "core.factorytestinjected"], {
        allowFailure: true,
      });
      expect(result.ok).toBe(false);
    } finally {
      keys.forEach((key, index) => {
        if (previous[index] === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = previous[index];
        }
      });
    }
  });

  test("explicitly provided env still carries intentional git config overrides", () => {
    const repo = createGitRepo();
    const env = sanitizeGitEnvironment(process.env);
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "core.factorytestinjected";
    env.GIT_CONFIG_VALUE_0 = "intentional";
    const result = runGit(repo, ["config", "--get", "core.factorytestinjected"], {
      env,
      allowFailure: true,
    });
    expect(result.ok).toBe(true);
    expect(result.stdout.trim()).toBe("intentional");
  });

  test("ambient GIT_WORK_TREE does not corrupt status output in a clean repo", () => {
    const repo = createGitRepo();
    const evilTree = makeTempDir();
    withEnv("GIT_WORK_TREE", evilTree, () => {
      const result = runGit(repo, ["status", "--porcelain"], { allowFailure: true });
      expect(result.ok).toBe(true);
      expect(result.stdout.trim()).toBe("");
    });
  });
});

describe("runCommand failure error codes", () => {
  test("git failures use GIT_OPERATION_FAILED", () => {
    const repo = createGitRepo();
    try {
      runCommand("git", ["definitely-not-a-git-subcommand"], repo);
      expect.unreachable();
    } catch (error) {
      expect(factoryErrorCode(error)).toBe("GIT_OPERATION_FAILED");
    }
  });

  test("non-git executable failures use COMMAND_FAILED rather than a git code", () => {
    // Regression: docker/podman/custom-runner failures were misattributed to
    // GIT_OPERATION_FAILED because runCommand hardcoded the git code.
    try {
      runCommand(process.execPath, ["-e", "process.exit(3)"], process.cwd());
      expect.unreachable();
    } catch (error) {
      expect(factoryErrorCode(error)).toBe("COMMAND_FAILED");
    }
  });
});
