import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export interface DeadProcessIdentity {
  pid: number;
  pidToken?: string;
}

export function deadProcessIdentity(): DeadProcessIdentity {
  const livenessModuleUrl = pathToFileURL(
    path.resolve(process.cwd(), "dist/core/process-liveness.js"),
  ).href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "--eval",
      `const { processStartToken } = await import(${JSON.stringify(livenessModuleUrl)});
console.log(JSON.stringify({ pid: process.pid, pidToken: processStartToken(process.pid) }));
`,
    ],
    { encoding: "utf8" },
  );
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`could not capture exited child process identity: ${child.stderr}`);
  }
  const parsed = JSON.parse(child.stdout) as DeadProcessIdentity;
  if (!Number.isInteger(parsed.pid) || parsed.pid <= 0) {
    throw new Error("could not capture an exited child PID");
  }
  return parsed;
}
