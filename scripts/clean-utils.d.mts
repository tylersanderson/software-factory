export interface RemoveDirectoryRetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  rm?: (target: string | URL, options: { recursive: boolean; force: boolean }) => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export function isTransientRemovalError(error: unknown): boolean;
export function removeDirectoryWithRetries(
  target: string | URL,
  options?: RemoveDirectoryRetryOptions,
): Promise<void>;
