import { describe, expect, test, vi } from "vitest";
import { removeDirectoryWithRetries } from "../../scripts/clean-utils.mjs";

function removalError(code: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`simulated ${code}`), { code });
}

describe("removeDirectoryWithRetries", () => {
  test("retries intermittent ENOTEMPTY failures until removal succeeds", async () => {
    const failures = [removalError("ENOTEMPTY"), removalError("ENOTEMPTY")];
    const rm = vi.fn(async () => {
      const failure = failures.shift();
      if (failure) throw failure;
    });
    const sleep = vi.fn(async () => undefined);

    await removeDirectoryWithRetries("/tmp/example-dist", {
      rm,
      sleep,
      maxAttempts: 4,
      baseDelayMs: 10,
    });

    expect(rm).toHaveBeenCalledTimes(3);
    expect(rm).toHaveBeenCalledWith("/tmp/example-dist", { recursive: true, force: true });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 10);
    expect(sleep).toHaveBeenNthCalledWith(2, 20);
  });

  test("does not retry non-transient removal failures", async () => {
    const failure = removalError("EACCES");
    const rm = vi.fn(async () => {
      throw failure;
    });
    const sleep = vi.fn(async () => undefined);

    await expect(
      removeDirectoryWithRetries("/tmp/example-dist", { rm, sleep, maxAttempts: 4 }),
    ).rejects.toBe(failure);
    expect(rm).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test("still surfaces transient removal failures after the retry budget", async () => {
    const failure = removalError("EBUSY");
    const rm = vi.fn(async () => {
      throw failure;
    });
    const sleep = vi.fn(async () => undefined);

    await expect(
      removeDirectoryWithRetries("/tmp/example-dist", {
        rm,
        sleep,
        maxAttempts: 3,
        baseDelayMs: 10,
      }),
    ).rejects.toBe(failure);
    expect(rm).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });
});
