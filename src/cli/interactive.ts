import readline from "node:readline/promises";
import { FactoryError } from "../core/errors.js";
import { stdin, stdout as output } from "node:process";

export interface OperatorPrompt {
  ask(question: string): Promise<string>;
  close(): void;
}

export function openOperatorPrompt(
  input: NodeJS.ReadableStream = stdin,
  out: NodeJS.WritableStream = output,
): OperatorPrompt {
  const rl = readline.createInterface({ input, output: out });
  const lines = rl[Symbol.asyncIterator]();
  return {
    async ask(question) {
      out.write(question);
      const next = await lines.next();
      return next.done ? "" : next.value.trim();
    },
    close() {
      rl.close();
    },
  };
}

export function assertInteractiveTerminal(operation: string): void {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new FactoryError(
      "CLI_USAGE",
      `${operation} requires an interactive terminal so a human operator can review and confirm it explicitly`,
    );
  }
}

export async function askOperator(question: string): Promise<string> {
  const prompt = openOperatorPrompt();
  try {
    return await prompt.ask(question);
  } finally {
    prompt.close();
  }
}
