import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { validateConfig as validateConfigRaw } from "../../src/core/config.js";

function validateConfig(input: unknown): ReturnType<typeof validateConfigRaw> {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    return validateConfigRaw({ schemaVersion: 1, ...(input as Record<string, unknown>) });
  }
  return validateConfigRaw(input);
}

import {
  assertIsolationConfigured,
  containerRunArgs,
  hostContainerUser,
  executableAvailable,
  executeIsolatedCommand,
  probeIsolationProvider,
  commandConfigAsShellText,
} from "../../src/core/isolation.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "factory-isolation-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("isolation command construction", () => {
  test("maps the non-root host user into the container when provided", () => {
    const config = validateConfig({
      isolation: {
        provider: "docker",
        image: "node:22-bookworm-slim",
        network: "none",
        memory: "512m",
        pidsLimit: 128,
      },
    });
    const request = { command: "npm run verify", worktreeDir: "/repo/wt", passEnv: ["Z_SAFE"] };
    const withoutUser = containerRunArgs(config.isolation, request, "factory-test");
    const fallbackIdx = withoutUser.indexOf("--user");
    expect(fallbackIdx).toBeGreaterThan(-1);
    expect(withoutUser[fallbackIdx + 1]).toBe("65534:65534");
    expect(withoutUser).toContain("HOME=/factory-tmp");

    const withUser = containerRunArgs(
      config.isolation,
      request,
      "factory-test",
      undefined,
      "1000:1000",
    );
    const userIdx = withUser.indexOf("--user");
    expect(userIdx).toBeGreaterThan(-1);
    expect(withUser[userIdx + 1]).toBe("1000:1000");
    expect(withUser).toContain("HOME=/factory-tmp");

    // An operator-passed HOME wins over the container-default writable HOME.
    const homeOverride = containerRunArgs(
      config.isolation,
      { ...request, passEnv: ["HOME"] },
      "factory-test",
      undefined,
      "1000:1000",
    );
    expect(homeOverride).not.toContain("HOME=/factory-tmp");
    expect(homeOverride).toContain("--user");
    // Docker has no keep-id user namespace: plain numeric uid mapping applies.
    expect(withUser).not.toContain("--userns");
  });

  test("adds keep-id user namespace for podman so rootless remapping cannot subuid-own worktree files", () => {
    const config = validateConfig({
      isolation: {
        provider: "podman",
        image: "node:22-bookworm-slim",
        network: "none",
        memory: "512m",
        pidsLimit: 128,
      },
    });
    const args = containerRunArgs(
      config.isolation,
      { command: "npm run verify", worktreeDir: "/repo/wt" },
      "factory-test",
      undefined,
      "1000:1000",
    );
    const usernsIdx = args.indexOf("--userns");
    expect(usernsIdx).toBeGreaterThan(-1);
    expect(args[usernsIdx + 1]).toBe("keep-id");
    expect(args).toContain("--user");
    // Without a host user there is nothing to keep: no userns override.
    const rootArgs = containerRunArgs(
      config.isolation,
      { command: "npm run verify", worktreeDir: "/repo/wt" },
      "factory-test",
    );
    expect(rootArgs).not.toContain("--userns");
  });

  test("hostContainerUser returns undefined for root and a uid:gid pair otherwise", () => {
    const mapped = hostContainerUser();
    if (process.platform === "win32" || process.getuid?.() === 0) {
      expect(mapped).toBeUndefined();
    } else {
      expect(mapped).toMatch(/^\d+:\d+$/);
    }
  });

  test("constructs hardened Docker/Podman argv with no network, dropped capabilities, resource limits, and explicit env names", () => {
    const config = validateConfig({
      isolation: {
        provider: "docker",
        image: "node:22-bookworm-slim",
        network: "none",
        memory: "512m",
        pidsLimit: 128,
      },
    });
    const args = containerRunArgs(
      config.isolation,
      { command: "npm run verify", worktreeDir: "/repo/wt", passEnv: ["Z_SAFE", "A_SAFE"] },
      "factory-test",
    );
    expect(args).toEqual([
      "run",
      "--rm",
      "--name",
      "factory-test",
      "--network",
      "none",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--memory",
      "512m",
      "--memory-swap",
      "512m",
      "--pids-limit",
      "128",
      "--mount",
      'type=bind,"src=/repo/wt",dst=/workspace',
      "--workdir",
      "/workspace",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777",
      "--tmpfs",
      "/factory-tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777",
      "--read-only",
      "--user",
      "65534:65534",
      "--env",
      "HOME=/factory-tmp",
      "--env",
      "A_SAFE",
      "--env",
      "Z_SAFE",
      "node:22-bookworm-slim",
      "sh",
      "-lc",
      "npm run verify",
    ]);
  });

  test("honors configured tmpfs size on both writable container filesystems", () => {
    const config = validateConfig({
      isolation: { provider: "docker", image: "node:22-bookworm-slim", tmpfsSize: "128m" },
    });
    const args = containerRunArgs(
      config.isolation,
      { command: "true", worktreeDir: "/repo/wt" },
      "factory-test",
    );
    expect(args).toContain("/tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777");
    expect(args).toContain("/factory-tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777");
  });

  test("provider none fails closed before dynamic execution", () => {
    expect(() => assertIsolationConfigured(validateConfig({}))).toThrow(
      /isolation\.provider is none/,
    );
    const probe = probeIsolationProvider(validateConfig({}), tempDir());
    expect(probe.ok).toBe(false);
    expect(probe.state).toBe("none");
  });

  function writeFakeContainerProvider(
    root: string,
    executable: "docker" | "podman",
    behavior: { daemonOk?: boolean; inspect?: "local" | "missing" | "error" } = {},
  ): string {
    const bin = path.join(root, `${executable}-bin`);
    mkdirSync(bin, { recursive: true });
    const daemonExit = behavior.daemonOk === false ? 1 : 0;
    const inspect = behavior.inspect ?? "local";
    const script = `#!/bin/sh
case "$1" in
  --version)
    echo "${executable} version 0.0-test"
    exit 0
    ;;
  info)
    exit ${daemonExit}
    ;;
  image)
    if [ "$2" = "inspect" ]; then
      case "${inspect}" in
        local) exit 0 ;;
        missing) echo "No such image: fixture-image" >&2; exit 1 ;;
        *) echo "image metadata backend unavailable" >&2; exit 1 ;;
      esac
    fi
    if [ "$2" = "exists" ]; then
      case "${inspect}" in
        local) exit 0 ;;
        missing) exit 1 ;;
        *) echo "image metadata backend unavailable" >&2; exit 125 ;;
      esac
    fi
    ;;
esac
exit 0
`;
    const providerPath = path.join(bin, executable);
    writeFileSync(providerPath, script);
    chmodSync(providerPath, 0o755);
    return bin;
  }

  function probeWithOnlyPath<T>(bin: string, probe: () => T): T {
    const priorPath = process.env.PATH;
    process.env.PATH = bin;
    try {
      return probe();
    } finally {
      if (priorPath === undefined) delete process.env.PATH;
      else process.env.PATH = priorPath;
    }
  }

  test.skipIf(process.platform === "win32")(
    "container probing distinguishes missing client, inaccessible daemon, missing image, uninspectable image, and deferred pull",
    () => {
      const root = tempDir();
      const config = validateConfig({
        isolation: { provider: "docker", image: "fixture-image", pull: "missing" },
      });

      const emptyBin = path.join(root, "empty-bin");
      mkdirSync(emptyBin, { recursive: true });
      const missingClient = probeWithOnlyPath(emptyBin, () => probeIsolationProvider(config, root));
      expect(missingClient.ok).toBe(false);
      expect(missingClient.state).toBe("missing-client");
      expect(missingClient.detail).toContain("not installed or not on PATH");

      const offlineBin = writeFakeContainerProvider(root, "docker", { daemonOk: false });
      const offline = probeWithOnlyPath(offlineBin, () => probeIsolationProvider(config, root));
      expect(offline.ok).toBe(false);
      expect(offline.state).toBe("daemon-unavailable");
      expect(offline.detail).toContain("daemon or service is inaccessible");

      const missingBin = writeFakeContainerProvider(root, "docker", { inspect: "missing" });
      const deferred = probeWithOnlyPath(missingBin, () => probeIsolationProvider(config, root));
      expect(deferred.ok).toBe(true);
      expect(deferred.state).toBe("image-missing-deferred-pull");
      expect(deferred.detail).toContain("deferred pull");
      expect(deferred.detail).toContain("not proof");

      const neverConfig = validateConfig({
        isolation: { provider: "docker", image: "fixture-image", pull: "never" },
      });
      const missingNever = probeWithOnlyPath(missingBin, () =>
        probeIsolationProvider(neverConfig, root),
      );
      expect(missingNever.ok).toBe(false);
      expect(missingNever.state).toBe("image-missing");

      const errorBin = writeFakeContainerProvider(root, "docker", { inspect: "error" });
      const uninspectable = probeWithOnlyPath(errorBin, () => probeIsolationProvider(config, root));
      expect(uninspectable.ok).toBe(false);
      expect(uninspectable.state).toBe("image-uninspectable");
      expect(uninspectable.detail).toContain("could not be inspected");

      const localBin = writeFakeContainerProvider(root, "docker", { inspect: "local" });
      const local = probeWithOnlyPath(localBin, () => probeIsolationProvider(config, root));
      expect(local.ok).toBe(true);
      expect(local.state).toBe("image-local");
    },
  );

  test.skipIf(process.platform === "win32")(
    "podman probing uses documented image-exists exit codes for missing and uninspectable images",
    () => {
      const root = tempDir();
      const missingConfig = validateConfig({
        isolation: { provider: "podman", image: "fixture-image", pull: "missing" },
      });
      const neverConfig = validateConfig({
        isolation: { provider: "podman", image: "fixture-image", pull: "never" },
      });

      const missingBin = writeFakeContainerProvider(root, "podman", { inspect: "missing" });
      const deferred = probeWithOnlyPath(missingBin, () =>
        probeIsolationProvider(missingConfig, root),
      );
      expect(deferred.ok).toBe(true);
      expect(deferred.state).toBe("image-missing-deferred-pull");
      const missingNever = probeWithOnlyPath(missingBin, () =>
        probeIsolationProvider(neverConfig, root),
      );
      expect(missingNever.ok).toBe(false);
      expect(missingNever.state).toBe("image-missing");

      const errorBin = writeFakeContainerProvider(root, "podman", { inspect: "error" });
      const uninspectable = probeWithOnlyPath(errorBin, () =>
        probeIsolationProvider(missingConfig, root),
      );
      expect(uninspectable.ok).toBe(false);
      expect(uninspectable.state).toBe("image-uninspectable");

      const localBin = writeFakeContainerProvider(root, "podman", { inspect: "local" });
      const local = probeWithOnlyPath(localBin, () => probeIsolationProvider(missingConfig, root));
      expect(local.ok).toBe(true);
      expect(local.state).toBe("image-local");
    },
  );

  test("quotes bind-mount source as a CSV field so commas remain part of the path", () => {
    const config = validateConfig({
      isolation: { provider: "docker", image: "node:22-bookworm-slim" },
    });
    const args = containerRunArgs(
      config.isolation,
      { command: "true", worktreeDir: "/repo/weird,path" },
      "factory-test",
    );
    expect(args).toContain('type=bind,"src=/repo/weird,path",dst=/workspace');
  });

  test("custom runner probe validates executable availability without exposing values", () => {
    const root = tempDir();
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: process.execPath,
          args: ["{worktree}", "{command}"],
        },
      },
    });
    expect(executableAvailable(process.execPath, root)).toBe(true);
    const availableProbe = probeIsolationProvider(config, root);
    expect(availableProbe.ok).toBe(true);
    expect(availableProbe.detail).toContain("not proof of isolation strength");
    expect(executableAvailable(path.join(root, "missing-runner"), root)).toBe(false);
    const missing = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: path.join(root, "missing-runner"),
          args: ["{worktree}", "{command}"],
        },
      },
    });
    const probe = probeIsolationProvider(missing, root);
    expect(probe.ok).toBe(false);
    expect(probe.detail).toContain("not available");
  });

  test("custom runner receives exact substituted argv and filtered environment", () => {
    const root = tempDir();
    const capture = path.join(root, "capture.json");
    const script = path.join(root, "runner.cjs");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), hasToken: Boolean(process.env.SECRET_TOKEN), safe: process.env.SAFE_VALUE }));\n`,
    );
    process.env.SECRET_TOKEN = "secret-value";
    process.env.SAFE_VALUE = "safe-value";
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: process.execPath,
          args: [script, "--worktree", "{worktree}", "--command", "{command}"],
        },
      },
    });
    const result = executeIsolatedCommand(config, {
      command: "npm run verify",
      worktreeDir: root,
      passEnv: ["SAFE_VALUE"],
      timeoutSeconds: 5,
    });
    expect(result.result.status).toBe(0);
    const captured = JSON.parse(readFileSync(capture, "utf8")) as {
      argv: string[];
      cwd: string;
      hasToken: boolean;
      safe?: string;
    };
    expect(captured.argv).toEqual(["--worktree", root, "--command", "npm run verify"]);
    expect(captured.cwd).toBe(path.parse(process.cwd()).root);
    expect(captured.hasToken).toBe(false);
    expect(captured.safe).toBe("safe-value");
  });

  test.skipIf(process.platform === "win32")(
    "missing container provider executables fail as isolation unavailable",
    () => {
      const root = tempDir();
      const priorPath = process.env.PATH;
      process.env.PATH = path.join(root, "empty-bin");
      try {
        const config = validateConfig({
          isolation: { provider: "docker", image: "fixture-image" },
        });
        try {
          executeIsolatedCommand(config, {
            command: "true",
            worktreeDir: root,
            timeoutSeconds: 5,
          });
          expect.unreachable("missing container provider should not execute");
        } catch (error) {
          expect((error as { code?: string }).code).toBe("ISOLATION_UNAVAILABLE");
          expect((error as Error).message).toContain("docker");
        }
      } finally {
        if (priorPath === undefined) delete process.env.PATH;
        else process.env.PATH = priorPath;
      }
    },
  );

  test("missing custom runner executables fail as isolation unavailable", () => {
    const root = tempDir();
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: path.join(root, "missing-runner"),
          args: ["{worktree}", "{command}"],
        },
      },
    });
    try {
      executeIsolatedCommand(config, {
        command: "true",
        worktreeDir: root,
        timeoutSeconds: 5,
      });
      expect.unreachable("missing runner should not execute");
    } catch (error) {
      expect((error as { code?: string }).code).toBe("ISOLATION_UNAVAILABLE");
      expect((error as Error).message).toContain("runner executable");
      expect((error as Error).message).toContain("was not found");
    }
  });

  test.skipIf(process.platform === "win32")(
    "container cleanup runs after failure and timeout using a fake provider",
    () => {
      const root = tempDir();
      const bin = path.join(root, "bin");
      const log = path.join(root, "docker.log");
      writeFileSync(path.join(root, "placeholder"), "");
      chmodSync(path.join(root, "placeholder"), 0o600);
      writeFileSync(path.join(root, ".git"), "gitdir: /fixture/repo/.git/worktrees/fixture\n");
      mkdirSync(bin, { recursive: true });
      const docker = path.join(bin, "docker");
      writeFileSync(
        docker,
        `#!/bin/sh
echo "$@" >> ${log}
if [ "$1" = "image" ]; then exit 1; fi
if [ "$1" = "pull" ]; then exit 0; fi
if [ "$1" = "run" ]; then
  for arg in "$@"; do
    if [ "$arg" = "timeout-case" ]; then sleep 5; fi
  done
  exit 17
fi
if [ "$1" = "rm" ]; then exit 0; fi
exit 0
`,
      );
      chmodSync(docker, 0o755);
      const priorPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${priorPath ?? ""}`;
      try {
        const config = validateConfig({
          isolation: { provider: "docker", image: "fixture-image" },
        });
        const failed = executeIsolatedCommand(config, {
          command: "fail-case",
          worktreeDir: root,
          timeoutSeconds: 5,
        });
        expect(failed.result.status).toBe(17);
        const timedOut = executeIsolatedCommand(config, {
          command: "timeout-case",
          worktreeDir: root,
          timeoutSeconds: 1,
        });
        expect(timedOut.result.timedOut).toBe(true);
      } finally {
        if (priorPath === undefined) delete process.env.PATH;
        else process.env.PATH = priorPath;
      }
      const invocations = readFileSync(log, "utf8");
      expect((invocations.match(/^rm -f /gm) ?? []).length).toBe(2);
    },
  );

  test("custom runner substitution is single-pass so a worktree path cannot inject command text", () => {
    const root = tempDir();
    const capture = path.join(root, "capture.json");
    const script = path.join(root, "runner.cjs");
    writeFileSync(
      script,
      `require("node:fs").writeFileSync(${JSON.stringify(capture)}, JSON.stringify({ argv: process.argv.slice(2) }));\n`,
    );
    const config = validateConfig({
      isolation: {
        provider: "custom",
        customRunner: {
          executable: process.execPath,
          args: [script, "{worktree}", "{command}"],
        },
      },
    });
    // A worktree path containing the literal text `{command}` must pass
    // through unchanged: with chained replaceAll the `{command}` substring
    // inside the substituted worktree path would be replaced a second time.
    const trickyWorktree = path.join(root, "wt-{command}-inside");
    executeIsolatedCommand(config, {
      command: "real-command",
      worktreeDir: trickyWorktree,
      timeoutSeconds: 5,
    });
    const captured = JSON.parse(readFileSync(capture, "utf8")) as { argv: string[] };
    expect(captured.argv).toEqual([trickyWorktree, "real-command"]);
  });

  test.skipIf(process.platform === "win32")(
    "container .git mask is a neutral placeholder rather than a copy of host gitfile content",
    () => {
      const root = tempDir();
      const bin = path.join(root, "bin");
      const log = path.join(root, "docker.log");
      const maskCopy = path.join(root, "mask-copy");
      writeFileSync(path.join(root, ".git"), "gitdir: /secret/host/path/.git/worktrees/fixture\n");
      mkdirSync(bin, { recursive: true });
      const docker = path.join(bin, "docker");
      writeFileSync(
        docker,
        `#!/bin/sh
echo "$@" >> ${log}
if [ "$1" = "image" ]; then exit 0; fi
if [ "$1" = "run" ]; then
  for arg in "$@"; do
    case "$arg" in
      type=bind*dst=/workspace/.git*)
        src=$(printf '%s' "$arg" | sed -n 's/.*"src=\\([^"]*\\)".*/\\1/p')
        cat "$src" > ${maskCopy} 2>/dev/null || true
        ;;
    esac
  done
  exit 0
fi
exit 0
`,
      );
      chmodSync(docker, 0o755);
      const priorPath = process.env.PATH;
      process.env.PATH = `${bin}${path.delimiter}${priorPath ?? ""}`;
      try {
        const config = validateConfig({
          isolation: { provider: "docker", image: "fixture-image" },
        });
        executeIsolatedCommand(config, {
          command: "true",
          worktreeDir: root,
          timeoutSeconds: 5,
        });
      } finally {
        if (priorPath === undefined) delete process.env.PATH;
        else process.env.PATH = priorPath;
      }
      expect(readFileSync(maskCopy, "utf8")).toBe("# masked by sfactory\n");
      expect(readFileSync(maskCopy, "utf8")).not.toContain("/secret/host/path");
    },
  );

  test("structured setup commands are shell-quoted as a single container command string", () => {
    expect(
      commandConfigAsShellText({
        executable: "npm",
        args: ["run", "it's"],
        timeoutSeconds: 1,
        passEnv: [],
      }),
    ).toBe("'npm' 'run' 'it'\\''s'");
    expect(
      commandConfigAsShellText({ shellCommand: "make verify", timeoutSeconds: 1, passEnv: [] }),
    ).toBe("make verify");
  });
});
