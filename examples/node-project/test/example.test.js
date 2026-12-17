import test from "node:test";
import assert from "node:assert/strict";
import { normalizeIssueTitle } from "../src/example.js";

test("normalizes example issue titles", () => {
  assert.equal(normalizeIssueTitle("  add\tverification\n gate  "), "add verification gate");
});
