import { describe, expect, test } from "vitest";
import { handleCliOutputError, isEpipeError } from "../../src/cli/output-errors.js";

describe("CLI output error classification", () => {
  test("treats only EPIPE as benign downstream closure", () => {
    const epipe = Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
    expect(isEpipeError(epipe)).toBe(true);
    expect(() => handleCliOutputError(epipe)).not.toThrow();
  });

  test("does not swallow non-EPIPE output failures", () => {
    const failure = Object.assign(new Error("write EIO"), { code: "EIO" });
    expect(isEpipeError(failure)).toBe(false);
    expect(() => handleCliOutputError(failure)).toThrow("write EIO");
  });
});
