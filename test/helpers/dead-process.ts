import { spawnSync } from "node:child_process";

export interface DeadProcessIdentity {
  pid: number;
  pidToken: string;
}

export function deadProcessIdentity(): DeadProcessIdentity {
  const child = spawnSync(process.execPath, ["-e", ""], { encoding: "utf8" });
  if (child.error) throw child.error;
  if (child.status !== 0) {
    throw new Error(`could not spawn an exited child process: ${child.stderr}`);
  }
  if (!Number.isInteger(child.pid) || child.pid <= 0) {
    throw new Error("could not capture an exited child PID");
  }
  return { pid: child.pid, pidToken: "test:exited-process" };
}
