import { FactoryError } from "./errors.js";

export function parsePositiveInteger(
  value: string,
  label: string,
  errorCode: "INVALID_INPUT" | "CLI_USAGE" = "INVALID_INPUT",
): number {
  if (!/^\d+$/.test(value)) {
    throw new FactoryError(errorCode, `${label} must be a positive integer (got '${value}')`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new FactoryError(errorCode, `${label} must be a positive integer (got '${value}')`);
  }
  return parsed;
}
