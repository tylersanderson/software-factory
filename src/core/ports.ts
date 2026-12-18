import type { PortsConfig } from "./config.js";
import { FactoryError } from "./errors.js";

export type FactoryWorkspace = "primary" | "issue" | "pr";

const DEFAULT_PORT_VALUES: PortsConfig = {
  primary: 3100,
  issueBase: 3101,
  prBase: 3201,
  modulo: 90,
};

export function resolveFactoryPort(
  kind: FactoryWorkspace,
  number = 0,
  ports: PortsConfig = DEFAULT_PORT_VALUES,
): number {
  if (!Number.isInteger(number) || number < 0)
    throw new FactoryError("INVALID_INPUT", "number must be a non-negative integer");
  if (kind === "primary") return ports.primary;
  if (kind === "issue") return ports.issueBase + (number % ports.modulo);
  return ports.prBase + (number % ports.modulo);
}
