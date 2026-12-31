import { PassThrough } from "node:stream";
import { expect, test } from "vitest";
import { openOperatorPrompt } from "../../src/cli/interactive.js";

test("openOperatorPrompt keeps buffered lines across sequential prompts", async () => {
  const input = new PassThrough();
  const out = new PassThrough();
  const prompt = openOperatorPrompt(input, out);
  input.write("ready\n  second \nthird\n");
  input.end();
  try {
    expect(await prompt.ask("q1: ")).toBe("ready");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await prompt.ask("q2: ")).toBe("second");
    expect(await prompt.ask("q3: ")).toBe("third");
    expect(await prompt.ask("q4: ")).toBe("");
  } finally {
    prompt.close();
  }
});
