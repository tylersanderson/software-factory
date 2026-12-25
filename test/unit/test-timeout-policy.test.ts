import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { describe, expect, test } from "vitest";
import {
  EXTENDED_PROCESS_TIMEOUT_AUDIT,
  PROCESS_HEAVY_WINDOWS_TIMEOUT_MS,
  REDUCED_SUBPROCESS_TIMEOUT_AUDIT,
  STANDARD_TEST_TIMEOUT_MS,
} from "../helpers/test-timeouts.js";

interface IntegrationTestRecord {
  file: string;
  title: string;
  line: number;
  timeoutText?: string;
  positionalTimeoutText?: string;
}

function isTestCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return expression.text === "test";
  if (ts.isPropertyAccessExpression(expression)) return isTestCallee(expression.expression);
  if (ts.isCallExpression(expression)) return isTestCallee(expression.expression);
  return false;
}

function isDescribeCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return expression.text === "describe";
  if (ts.isPropertyAccessExpression(expression)) return isDescribeCallee(expression.expression);
  if (ts.isCallExpression(expression)) return isDescribeCallee(expression.expression);
  return false;
}

function timeoutText(
  node: ts.CallExpression,
  sourceFile: ts.SourceFile,
): { timeoutText?: string; positionalTimeoutText?: string } {
  const options = node.arguments.find(ts.isObjectLiteralExpression);
  let objectTimeout: string | undefined;
  if (options) {
    for (const property of options.properties) {
      if (!ts.isPropertyAssignment(property)) continue;
      const name = property.name.getText(sourceFile);
      if (name === "timeout") objectTimeout = property.initializer.getText(sourceFile);
    }
  }
  const positional = node.arguments.slice(1).find(ts.isNumericLiteral);
  return {
    ...(objectTimeout ? { timeoutText: objectTimeout } : {}),
    ...(positional ? { positionalTimeoutText: positional.getText(sourceFile) } : {}),
  };
}

function integrationTests(file: string): IntegrationTestRecord[] {
  const absolute = path.resolve("test/integration", file);
  const source = ts.createSourceFile(
    absolute,
    readFileSync(absolute, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const records: IntegrationTestRecord[] = [];
  const relative = `test/integration/${file}`;

  function visit(node: ts.Node, describes: string[]): void {
    if (ts.isCallExpression(node) && isDescribeCallee(node.expression)) {
      const [nameArgument, ...rest] = node.arguments;
      const callback = [...node.arguments].reverse().find(ts.isFunctionLike);
      if (nameArgument && ts.isStringLiteralLike(nameArgument) && callback) {
        visit(callback, [...describes, nameArgument.text]);
        for (const argument of rest) {
          if (argument !== callback) ts.forEachChild(argument, (child) => visit(child, describes));
        }
        return;
      }
    }

    if (ts.isCallExpression(node) && isTestCallee(node.expression)) {
      const nameArgument = node.arguments.find(ts.isStringLiteralLike);
      const callback = [...node.arguments].reverse().find(ts.isFunctionLike);
      if (nameArgument && callback) {
        records.push({
          file: relative,
          title: [...describes, nameArgument.text].join(" > "),
          line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
          ...timeoutText(node, source),
        });
      }
    }
    ts.forEachChild(node, (child) => visit(child, describes));
  }

  visit(source, []);
  return records;
}

function allIntegrationTests(): IntegrationTestRecord[] {
  return readdirSync(path.resolve("test/integration"))
    .filter((file) => file.endsWith(".test.ts"))
    .sort()
    .flatMap((file) => integrationTests(file));
}

function key(file: string, title: string): string {
  return `${file}::${title}`;
}

describe("integration test timeout policy", () => {
  test("package scripts use the documented standard test timeout", () => {
    const packageJson = JSON.parse(readFileSync(path.resolve("package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    for (const script of ["test", "test:ci", "test:coverage"]) {
      const command = packageJson.scripts[script];
      expect(command, script).toBeDefined();
      const timeoutArguments = (command ?? "")
        .split(/\s+/)
        .filter((part) => part.startsWith("--testTimeout"));
      expect(timeoutArguments, script).toEqual([`--testTimeout=${STANDARD_TEST_TIMEOUT_MS}`]);
    }
    const docs = readFileSync(path.resolve("docs/testing-timeouts.md"), "utf8");
    expect(docs).toContain(`${STANDARD_TEST_TIMEOUT_MS / 1000} seconds`);
    expect(docs).toContain(`${PROCESS_HEAVY_WINDOWS_TIMEOUT_MS / 1000} seconds`);
  });

  test("explicit integration test timeouts are limited to audited process-heavy exceptions", () => {
    const records = allIntegrationTests();
    const extendedKeys = new Set(
      EXTENDED_PROCESS_TIMEOUT_AUDIT.map((entry) => key(entry.file, entry.title)),
    );

    for (const record of records) {
      expect(
        record.positionalTimeoutText,
        `${record.file}:${record.line} uses a positional timeout; use test options`,
      ).toBeUndefined();
      if (!record.timeoutText) continue;
      expect(
        record.timeoutText,
        `${record.file}:${record.line} must use the shared process-heavy timeout constant`,
      ).toBe("PROCESS_HEAVY_WINDOWS_TIMEOUT_MS");
      expect(
        extendedKeys.has(key(record.file, record.title)),
        `${record.file}:${record.line} has an undocumented explicit timeout: ${record.title}`,
      ).toBe(true);
    }

    for (const entry of EXTENDED_PROCESS_TIMEOUT_AUDIT) {
      const matches = records.filter(
        (record) => key(record.file, record.title) === key(entry.file, entry.title),
      );
      expect(matches, entry.title).toHaveLength(1);
      expect(matches[0]?.timeoutText, entry.title).toBe("PROCESS_HEAVY_WINDOWS_TIMEOUT_MS");
    }
  });

  test("reduced audit entries remain in the suite without explicit timeout exceptions", () => {
    const records = allIntegrationTests();
    for (const entry of REDUCED_SUBPROCESS_TIMEOUT_AUDIT) {
      const matches = records.filter(
        (record) => key(record.file, record.title) === key(entry.file, entry.title),
      );
      expect(matches, entry.title).toHaveLength(1);
      expect(matches[0]?.timeoutText, entry.title).toBeUndefined();
      expect(matches[0]?.positionalTimeoutText, entry.title).toBeUndefined();
    }
  });

  test("documentation records the hosted-platform audit evidence and disposition for every exception", () => {
    const docs = readFileSync(path.resolve("docs/testing-timeouts.md"), "utf8");
    for (const text of [
      "51845493647",
      "544 integration tests",
      "465 tests below 6 seconds",
      "60 tests from 6 to below 10 seconds",
      "19 tests at or above 10 seconds",
      "Windows is the limiting hosted platform",
      "ordinary hosted-runner variance is not a performance regression",
    ]) {
      expect(docs).toContain(text);
    }
    for (const [entries, disposition] of [
      [EXTENDED_PROCESS_TIMEOUT_AUDIT, "Extended — 60 seconds"],
      [REDUCED_SUBPROCESS_TIMEOUT_AUDIT, "Reduced — standard 20 seconds"],
    ] as const) {
      for (const entry of entries) {
        const row = docs.split("\n").find((line) => line.includes(entry.title));
        expect(row, entry.title).toBeDefined();
        expect(row, entry.title).toContain(disposition);
        expect(row, entry.title).toContain(entry.windowsMaxSeconds.toFixed(1));
        expect(row, entry.title).toContain(entry.rationale);
      }
    }
  });
});
