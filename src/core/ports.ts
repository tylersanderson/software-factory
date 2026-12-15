export type FactoryWorkspace = "primary" | "issue" | "pr";

export function resolveFactoryPort(kind: FactoryWorkspace, number = 0): number {
  if (!Number.isInteger(number) || number < 0)
    throw new Error("number must be a non-negative integer");
  if (kind === "primary") return 3100;
  if (kind === "issue") return 3101 + (number % 90);
  return 3201 + (number % 90);
}
