import { describe, expect, it } from "vitest";
import {
  COMMANDS,
  commandHelp,
  isJsonMode,
  nestedFlags,
  subcommandFlags,
} from "../../src/cli/command-metadata.js";

describe("command metadata registry", () => {
  it("registers each command once with help that starts with its usage line", () => {
    const names = COMMANDS.map((command) => command.name);
    expect(new Set(names).size).toBe(names.length);
    for (const command of COMMANDS) {
      expect(command.help.startsWith(`sfactory ${command.name} `)).toBe(true);
    }
    expect(commandHelp("nope")).toBeUndefined();
  });

  it("owns subcommand flags and nested action flags", () => {
    expect(subcommandFlags("issue", "transition")).toEqual(["json", "to", "claim"]);
    expect(subcommandFlags("issue", "constructor")).toBeUndefined();
    expect(nestedFlags("pr", "approvals", "prune")).toEqual([
      "json",
      "dry-run",
      "include-malformed",
    ]);
  });

  it("routes machine-JSON mode from command metadata", () => {
    expect(isJsonMode("doctor", undefined, undefined)).toBe(true);
    expect(isJsonMode("issue", "mark-ready", undefined)).toBe(false);
    expect(isJsonMode("pr", "approvals", "list")).toBe(true);
    expect(isJsonMode("pr", "approvals", "nope")).toBe(false);
    expect(isJsonMode("skill", "list", undefined)).toBe(true);
    expect(isJsonMode("skill", "name", undefined)).toBe(false);
    expect(isJsonMode("bogus", undefined, undefined)).toBe(false);
  });
});
