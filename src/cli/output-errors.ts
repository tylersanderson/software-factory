function errorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export function isEpipeError(error: unknown): boolean {
  return errorCode(error) === "EPIPE";
}

export function handleCliOutputError(error: unknown): void {
  if (isEpipeError(error)) return;
  throw error;
}

export function installCliOutputErrorHandlers(): void {
  process.stdout.on("error", handleCliOutputError);
  process.stderr.on("error", handleCliOutputError);
}
