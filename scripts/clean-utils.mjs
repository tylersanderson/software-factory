import { rm } from "node:fs/promises";

const transientRemovalErrorCodes = new Set(["EBUSY", "ENOTEMPTY", "EPERM"]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function isTransientRemovalError(error) {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    transientRemovalErrorCodes.has(error.code)
  );
}

export async function removeDirectoryWithRetries(target, options = {}) {
  const {
    maxAttempts = 5,
    baseDelayMs = 25,
    maxDelayMs = 200,
    rm: remove = rm,
    sleep: wait = sleep,
  } = options;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error("maxAttempts must be a positive integer");
  }

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await remove(target, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!isTransientRemovalError(error) || attempt === maxAttempts) throw error;
      await wait(Math.min(baseDelayMs * 2 ** (attempt - 1), maxDelayMs));
    }
  }
}
