#!/usr/bin/env node
// Legacy Devin hook entrypoint retained for previously installed hook files.
// All behavior is the generic codec-driven host guard; this is a thin
// compatibility wrapper pinning the devin host.
import { isDirectExecution } from "./entrypoint.js";
import { parseHookPayload, readHookStdin, runHostGuard } from "./host-hook.js";

export async function runGuardExecCli(): Promise<number> {
  const raw = await readHookStdin();
  const parsed = parseHookPayload(raw);
  if (!parsed.ok) {
    const { writeFully } = await import("./stream-output.js");
    await writeFully(
      process.stdout,
      `${JSON.stringify({ decision: "block", reason: "software-factory guard unavailable: malformed hook JSON input" })}\n`,
    );
    return 2;
  }
  return runHostGuard("devin", parsed.payload);
}

if (isDirectExecution(import.meta.url)) {
  void runGuardExecCli().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
