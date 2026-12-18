import { describe, expect, test } from "vitest";
import { compareProcessIdentity, processStartToken } from "../../src/core/process-liveness.js";

describe("compareProcessIdentity", () => {
  test("same token means the recorded process still holds the pid", () => {
    expect(compareProcessIdentity(123, "proc:100", () => "proc:100")).toBe("same");
  });

  test("a different token proves PID reuse", () => {
    expect(compareProcessIdentity(123, "proc:100", () => "proc:200")).toBe("different");
  });

  test("missing recorded or current token falls back to unknown", () => {
    expect(compareProcessIdentity(123, undefined, () => "proc:100")).toBe("unknown");
    expect(compareProcessIdentity(123, "proc:100", () => undefined)).toBe("unknown");
  });

  test("tokens are platform-namespaced strings compared exactly", () => {
    expect(compareProcessIdentity(123, "ps:Mon Jan 1", () => "proc:1")).toBe("different");
  });
});

describe("processStartToken", () => {
  test("captures a token for the current process on supported platforms", () => {
    if (process.platform === "linux" || process.platform === "darwin") {
      expect(processStartToken(process.pid)).toMatch(/^(proc|ps):/);
    }
  });

  test("returns undefined for invalid pids", () => {
    expect(processStartToken(0)).toBeUndefined();
    expect(processStartToken(-5)).toBeUndefined();
    expect(processStartToken(1.5)).toBeUndefined();
  });
});
