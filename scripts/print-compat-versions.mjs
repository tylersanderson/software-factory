import { appendFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCrossPlatformProcess } from "./windows-process-utils.mjs";

function firstLine(command, args) {
  return runCrossPlatformProcess(command, args).trim().split(/\r?\n/, 1)[0];
}

const shellExecutable =
  process.platform === "win32"
    ? "pwsh"
    : process.env.GITHUB_ACTIONS === "true"
      ? "bash"
      : path.basename(process.env.SHELL ?? "bash");
const shellContext =
  process.env.GITHUB_ACTIONS === "true"
    ? process.platform === "win32"
      ? "pwsh (GitHub Actions default)"
      : "bash (GitHub Actions default)"
    : shellExecutable;
let shellVersion;
try {
  shellVersion = firstLine(shellExecutable, ["--version"]);
} catch {
  shellVersion = "version unavailable";
}
const lines = [
  `node: ${process.version}`,
  `npm: ${firstLine("npm", ["--version"])}`,
  `git: ${firstLine("git", ["--version"])}`,
  `os: ${os.type()} ${os.release()} (${process.platform})`,
  `arch: ${process.arch}`,
  `shell: ${shellContext}; ${shellVersion}`,
];
const output = `${lines.join("\n")}\n`;
process.stdout.write(output);
if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    `\n### Compatibility versions\n\n\`\`\`text\n${output}\`\`\`\n`,
  );
}
