#!/usr/bin/env node
// Repo-local Stage 4 audit helper (not part of the published sfactory CLI).
// Snapshots the verified live audit chain (.factory/audit/audit.jsonl) into
// the committed submission artifact audit/audit.jsonl, independently verifies
// the committed artifact, and deterministically regenerates reports. Chain
// verification logic is reused from the compiled sfactory core (dist/) — no
// hash-chain logic is duplicated here. Requires `npm run build` first.
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const AUDIT_REL = ".factory/audit/audit.jsonl";
const DEFAULT_SOURCE = join(repoRoot, AUDIT_REL);
const DEFAULT_DEST = join(repoRoot, "audit", "audit.jsonl");
const DEFAULT_REPORT = join(repoRoot, "reports", "e2e_report.md");

function loadCore() {
  const auditPath = join(repoRoot, "dist", "core", "audit.js");
  const analysisPath = join(repoRoot, "dist", "core", "audit-analysis.js");
  if (!existsSync(auditPath) || !existsSync(analysisPath)) {
    throw new Error("dist/ is missing; run `npm run build` first");
  }
  // Windows ESM loader requires file:// URLs for absolute paths.
  return Promise.all([
    import(pathToFileURL(auditPath).href),
    import(pathToFileURL(analysisPath).href),
  ]);
}

function fail(message, code = 2) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function opt(argv, flag) {
  return argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;
}

function refuseSymlink(file, label) {
  if (existsSync(file) && lstatSync(file).isSymbolicLink()) {
    fail(`refusing to read/write through symlink: ${label}`);
  }
}

// Verifies a jsonl file by staging it into a private temporary root as
// .factory/audit/audit.jsonl, so the exact same verifyAuditChain logic that
// guards the live log verifies the committed artifact.
function verifyFile(core, file) {
  const { verifyAuditChain } = core.audit;
  refuseSymlink(file, file);
  if (!existsSync(file)) fail(`audit file missing: ${file}`);
  const staging = mkdtempSync(join(tmpdir(), "stage4-audit-"));
  try {
    const dir = join(staging, ".factory", "audit");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(file, join(dir, "audit.jsonl"));
    return verifyAuditChain(staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function verifiedEntries(core, file) {
  const staging = mkdtempSync(join(tmpdir(), "stage4-audit-"));
  try {
    const dir = join(staging, ".factory", "audit");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    copyFileSync(file, join(dir, "audit.jsonl"));
    return core.analysis.readVerifiedAuditEntries(staging);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

async function main(argv) {
  const command = argv[0];
  if (!["snapshot", "verify", "report"].includes(command)) {
    process.stderr.write(
      "usage: stage4-audit.mjs snapshot [--source <path>] [--dest <path>] [--report <path>]\n" +
        "       stage4-audit.mjs verify [--file <path>] [--json]\n" +
        "       stage4-audit.mjs report [--file <path>] [--format md|json] [--output <path>]\n",
    );
    return 2;
  }
  const [audit, analysis] = await loadCore();
  const core = { audit, analysis };

  if (command === "verify") {
    const file = resolve(opt(argv, "--file") ?? DEFAULT_DEST);
    try {
      const result = verifyFile(core, file);
      const doc = { valid: true, entries: result.entries, file };
      if (argv.includes("--json")) process.stdout.write(`${JSON.stringify(doc)}\n`);
      else process.stdout.write(`valid: ${file} (${result.entries} entries)\n`);
      return 0;
    } catch (error) {
      if (argv.includes("--json")) {
        process.stdout.write(
          `${JSON.stringify({ valid: false, file, error: error.message, code: error.code ?? "AUDIT_CORRUPT" })}\n`,
        );
      } else {
        process.stderr.write(`invalid: ${error.message}\n`);
      }
      return 1;
    }
  }

  if (command === "report" || command === "snapshot") {
    const isSnapshot = command === "snapshot";
    const source = resolve(
      opt(argv, isSnapshot ? "--source" : "--file") ?? (isSnapshot ? DEFAULT_SOURCE : DEFAULT_DEST),
    );
    refuseSymlink(source, source);
    if (!existsSync(source)) fail(`audit source missing: ${source}`);
    let entries;
    try {
      entries = verifiedEntries(core, source);
    } catch (error) {
      fail(`refusing to use unverified audit chain: ${error.message}`, 1);
    }
    if (entries.length === 0) fail(`audit chain is empty: ${source}`, 1);

    if (isSnapshot) {
      const dest = resolve(opt(argv, "--dest") ?? DEFAULT_DEST);
      refuseSymlink(dest, dest);
      mkdirSync(dirname(dest), { recursive: true });
      copyFileSync(source, dest);
      process.stdout.write(`snapshot: ${source} -> ${dest} (${entries.length} entries)\n`);
    }

    const report = analysis.buildAuditReport(entries);
    const format = opt(argv, "--format") ?? "md";
    if (!["md", "json"].includes(format)) fail(`unknown format: ${format}`);
    const text =
      format === "md"
        ? analysis.formatAuditReportMarkdown(report)
        : `${JSON.stringify(report, null, 2)}\n`;
    const output =
      opt(argv, "--output") ??
      (isSnapshot ? opt(argv, "--report") : undefined) ??
      (isSnapshot || format === "md" ? DEFAULT_REPORT : undefined);
    if (output !== undefined) {
      const out = resolve(output);
      refuseSymlink(out, out);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, text);
      process.stdout.write(`report: ${out}\n`);
    } else {
      process.stdout.write(text);
    }
    return 0;
  }
  return 2;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  },
);
