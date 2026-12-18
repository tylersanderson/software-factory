import readline from "node:readline/promises";
import { FactoryError } from "../core/errors.js";
import { stdin, stdout as output } from "node:process";

export function assertInteractiveTerminal(operation: string): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new FactoryError(
      "CLI_USAGE",
      `${operation} requires an interactive terminal so a human operator can review and confirm it explicitly`,
    );
  }
}

export async function askOperator(question: string): Promise<string> {
  const rl = readline.createInterface({ input: stdin, output });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
}
