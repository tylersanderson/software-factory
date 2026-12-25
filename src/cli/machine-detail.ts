import { FactoryError } from "../core/errors.js";

export type PrMachineDetail = "full" | "compact";

export function parsePrMachineDetail(input: string | undefined): PrMachineDetail {
  if (input === undefined || input === "full" || input === "compact") return input ?? "full";
  throw new FactoryError("CLI_USAGE", "--detail must be full or compact");
}
