import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../dist/core/config.js";
import { getCurrentBranch, getPrimaryCheckoutRoot, isLinkedWorktree } from "../dist/core/git.js";
import { evaluateExecCommand } from "../dist/core/guard.js";
import { isFactoryPrWorktreePath } from "../dist/core/worktree-paths.js";

const projectRoot = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const hostHookPath = path.join(projectRoot, "dist", "hooks", "host-hook.js");
const measurementBranch = "feat/guard-latency-measurement";
// Keep in sync with the nested-shell depth checks in src/core/guard.ts.
const nestedShellDepthLimit = 5;

function usage() {
  return [
    "usage: node scripts/measure-guard-latency.mjs [--iterations <count>] [--warmup <count>] [--json]",
    "Measures representative guard decisions in an offline temporary linked git worktree.",
    "Output identifies command classes only; it never prints fixture command lines.",
  ].join("\n");
}

function parseCount(args, index, name, minimum) {
  const raw = args[index + 1];
  if (!raw || !/^\d+$/.test(raw)) throw new Error(`${name} requires an integer`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > 1000) {
    throw new Error(`${name} must be between ${minimum} and 1000`);
  }
  return value;
}

function parseArgs(argv) {
  const options = { iterations: 30, warmup: 2, json: false, help: false };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--iterations") {
      options.iterations = parseCount(argv, index, "--iterations", 1);
      index++;
    } else if (arg.startsWith("--iterations=")) {
      const value = arg.slice("--iterations=".length);
      options.iterations = parseCount([arg, value], 0, "--iterations", 1);
    } else if (arg === "--warmup") {
      options.warmup = parseCount(argv, index, "--warmup", 0);
      index++;
    } else if (arg.startsWith("--warmup=")) {
      const value = arg.slice("--warmup=".length);
      options.warmup = parseCount([arg, value], 0, "--warmup", 0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return options;
}

function nestedShellCommand(payload, depth) {
  let command = payload;
  for (let index = 0; index < depth; index++) {
    command = `bash -c ${JSON.stringify(command)}`;
  }
  return command;
}

const fixtures = [
  {
    class: "allow.read-only",
    expected: true,
    command: "git status --short",
  },
  {
    class: "allow.branch-sensitive",
    expected: true,
    command: "git commit -m measurement",
  },
  {
    class: "deny.merge",
    expected: false,
    command: "gh pr merge 1",
  },
  {
    class: "deny.protected-push",
    expected: false,
    command: "git push origin main",
  },
  {
    class: "allow.nested-depth-limit",
    expected: true,
    command: nestedShellCommand("git status --short", nestedShellDepthLimit),
  },
  {
    class: "deny.nested-over-limit",
    expected: false,
    command: nestedShellCommand("git status --short", nestedShellDepthLimit + 1),
  },
];

function git(cwd, args) {
  execFileSync("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
}

function createFixtureCheckout() {
  const parent = realpathSync.native(mkdtempSync(path.join(tmpdir(), "sfactory-guard-latency-")));
  const primary = path.join(parent, "primary");
  const linked = path.join(parent, "linked");
  mkdirSync(primary, { recursive: true });
  git(primary, ["init", "-q", "-b", "main", "--template="]);
  git(primary, ["config", "user.email", "factory@example.com"]);
  git(primary, ["config", "user.name", "Factory Measurement"]);
  mkdirSync(path.join(primary, ".factory"), { recursive: true });
  writeFileSync(
    path.join(primary, ".factory", "config.json"),
    `${JSON.stringify({ schemaVersion: 1, baseBranch: "main", verifyCommand: "true" }, null, 2)}\n`,
  );
  writeFileSync(path.join(primary, "README.md"), "# guard latency fixture\n");
  git(primary, ["add", "README.md", ".factory/config.json"]);
  git(primary, ["commit", "-qm", "fixture"]);
  git(primary, ["branch", measurementBranch]);
  git(primary, ["worktree", "add", "-q", linked, measurementBranch]);
  return {
    primary,
    linked,
    cleanup() {
      rmSync(parent, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    },
  };
}

function roundMs(value) {
  return Math.round(value * 1000) / 1000;
}

function summarize(durations) {
  const sorted = [...durations].sort((left, right) => left - right);
  const quantile = (portion) =>
    sorted[Math.min(sorted.length - 1, Math.ceil(portion * sorted.length) - 1)];
  const mean = sorted.reduce((total, value) => total + value, 0) / sorted.length;
  return {
    min: roundMs(sorted[0]),
    mean: roundMs(mean),
    median: roundMs(quantile(0.5)),
    p95: roundMs(quantile(0.95)),
    max: roundMs(sorted[sorted.length - 1]),
  };
}

function measureOnce(measure) {
  const started = performance.now();
  const result = measure();
  return { duration: performance.now() - started, result };
}

function measureFixtures({ iterations, warmup, measure }) {
  const durations = fixtures.map(() => []);
  const outcomes = fixtures.map(() => []);
  for (let index = 0; index < warmup; index++) {
    for (const fixture of fixtures) measure(fixture);
  }
  for (let iteration = 0; iteration < iterations; iteration++) {
    for (const [fixtureIndex, fixture] of fixtures.entries()) {
      const sample = measureOnce(() => measure(fixture));
      durations[fixtureIndex].push(roundMs(sample.duration));
      outcomes[fixtureIndex].push(sample.result === true);
    }
  }
  return fixtures.map((fixture, index) => {
    const distinctOutcomes = new Set(outcomes[index]);
    const singleOutcome = distinctOutcomes.size === 1 ? outcomes[index][0] : undefined;
    return {
      class: fixture.class,
      expected: fixture.expected ? "allow" : "deny",
      observed: singleOutcome === undefined ? "mixed" : singleOutcome ? "allow" : "deny",
      ok: outcomes[index].every((outcome) => outcome === fixture.expected),
      durationsMs: durations[index],
      statsMs: summarize(durations[index]),
    };
  });
}

function measureBaseline({ iterations, warmup }) {
  for (let index = 0; index < warmup; index++) {
    spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  }
  const durations = [];
  for (let iteration = 0; iteration < iterations; iteration++) {
    const sample = measureOnce(() => {
      const result = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
      if (result.error) throw result.error;
      if (result.status !== 0) throw new Error("node startup baseline failed");
    });
    durations.push(roundMs(sample.duration));
  }
  return {
    class: "node-process-startup",
    durationsMs: durations,
    statsMs: summarize(durations),
  };
}

function endToEndRunner(linked) {
  return (fixture) => {
    const input = JSON.stringify({
      cwd: linked,
      tool_input: { command: fixture.command, workdir: linked },
    });
    const result = spawnSync(process.execPath, [hostHookPath, "devin", "guard"], {
      input,
      encoding: "utf8",
      env: { ...process.env, DEVIN_PROJECT_DIR: linked },
    });
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== 2) {
      throw new Error(`end-to-end hook exited with unexpected status ${result.status}`);
    }
    return result.status === 0;
  };
}

function measurementPayload(options, fixtureCheckout) {
  const config = loadConfig(fixtureCheckout.primary);
  const staticMeasure = (fixture) =>
    evaluateExecCommand(fixture.command, {
      workdir: fixtureCheckout.linked,
      config,
      resolveBranch: () => measurementBranch,
      resolveIsLinkedWorktree: () => true,
      resolveIsFactoryPrWorktree: () => false,
    }).allowed;

  const inProcessMeasure = (fixture) => {
    const primaryRoot = getPrimaryCheckoutRoot(fixtureCheckout.linked);
    const loadedConfig = loadConfig(primaryRoot);
    return evaluateExecCommand(fixture.command, {
      workdir: fixtureCheckout.linked,
      config: loadedConfig,
      resolveBranch: (directory) => getCurrentBranch(directory),
      resolveIsLinkedWorktree: (directory) => isLinkedWorktree(directory),
      resolveIsFactoryPrWorktree: (directory) =>
        isFactoryPrWorktreePath(directory, primaryRoot, loadedConfig),
    }).allowed;
  };

  return {
    schemaVersion: 1,
    type: "sfactory.guard-latency",
    generatedAt: new Date().toISOString(),
    platform: process.platform,
    arch: process.arch,
    node: process.version,
    iterations: options.iterations,
    warmup: options.warmup,
    fixture: {
      checkout: "linked-worktree",
      host: "devin",
      nestedShellDepthLimit,
    },
    baseline: measureBaseline(options),
    layers: [
      {
        name: "static-evaluation",
        results: measureFixtures({ ...options, measure: staticMeasure }),
      },
      {
        name: "in-process-hook",
        results: measureFixtures({ ...options, measure: inProcessMeasure }),
      },
      {
        name: "end-to-end-hook",
        results: measureFixtures({ ...options, measure: endToEndRunner(fixtureCheckout.linked) }),
      },
    ],
  };
}

function formatMs(value) {
  return value < 10 ? value.toFixed(2) : value.toFixed(1);
}

function formatStats(stats) {
  return `min ${formatMs(stats.min)} ms, median ${formatMs(stats.median)} ms, p95 ${formatMs(stats.p95)} ms, max ${formatMs(stats.max)} ms`;
}

function printHuman(payload) {
  console.log("Guard latency measurement");
  console.log(
    `Fixture: offline temporary linked git worktree; host wire format: ${payload.fixture.host}; iterations: ${payload.iterations}; warmup: ${payload.warmup}`,
  );
  console.log(
    `Baseline ${payload.baseline.class}: ${formatStats(payload.baseline.statsMs)} (${payload.iterations} samples)`,
  );
  for (const layer of payload.layers) {
    console.log("");
    console.log(layer.name);
    for (const result of layer.results) {
      console.log(
        `  ${result.class}  expected ${result.expected}, observed ${result.observed}, ${result.ok ? "ok" : "MISMATCH"}; ${formatStats(result.statsMs)}`,
      );
    }
  }
  console.log("");
  console.log("Run with --json for complete per-sample duration arrays.");
}

function outcomeMismatches(payload) {
  return payload.layers.flatMap((layer) =>
    layer.results.filter((result) => !result.ok).map((result) => `${layer.name}/${result.class}`),
  );
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 64;
    return;
  }
  if (options.help) {
    console.log(usage());
    return;
  }
  if (!existsSync(hostHookPath)) {
    console.error("built hook runtime is missing; run npm run build first");
    process.exitCode = 1;
    return;
  }

  const fixtureCheckout = createFixtureCheckout();
  try {
    const payload = measurementPayload(options, fixtureCheckout);
    if (options.json) console.log(JSON.stringify(payload, null, 2));
    else printHuman(payload);
    const mismatches = outcomeMismatches(payload);
    if (mismatches.length > 0) {
      console.error(`guard fixture outcome mismatch: ${mismatches.join(", ")}`);
      process.exitCode = 1;
    }
  } finally {
    fixtureCheckout.cleanup();
  }
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
