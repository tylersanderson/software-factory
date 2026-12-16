import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mkdtempSync } from "node:fs";
import { afterEach, describe, expect, test, vi } from "vitest";
import { removeEmptyParents, writeFileAtomic } from "../../src/sync/write-files.js";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, randomUUID: vi.fn(actual.randomUUID) };
});

const randomUUIDMock = vi.mocked(randomUUID);
const COLLISION_UUID = "00000000-0000-0000-0000-000000000001";
const UNIQUE_UUID = "00000000-0000-0000-0000-000000000002";

const dirs: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "write-files-test-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("writeFileAtomic", () => {
  test("writes content atomically", () => {
    const dir = tempDir();
    const target = path.join(dir, "out.txt");
    writeFileAtomic(target, "hello\n");
    expect(readFileSync(target, "utf8")).toBe("hello\n");
  });

  test("retries with a new temp name after an existing-file collision", () => {
    const dir = tempDir();
    const target = path.join(dir, "out.txt");
    randomUUIDMock.mockReturnValueOnce(COLLISION_UUID).mockReturnValueOnce(UNIQUE_UUID);
    const collision = `${target}.tmp-${process.pid}-${COLLISION_UUID}`;
    writeFileSync(collision, "preexisting\n");
    writeFileAtomic(target, "hello\n");
    expect(readFileSync(target, "utf8")).toBe("hello\n");
    expect(readFileSync(collision, "utf8")).toBe("preexisting\n");
  });

  test.skipIf(process.platform === "win32")(
    "does not follow a preexisting temp symlink collision",
    () => {
      const dir = tempDir();
      const target = path.join(dir, "out.txt");
      const secret = path.join(dir, "secret.txt");
      writeFileSync(secret, "secret\n");
      randomUUIDMock.mockReturnValueOnce(COLLISION_UUID).mockReturnValueOnce(UNIQUE_UUID);
      symlinkSync(secret, `${target}.tmp-${process.pid}-${COLLISION_UUID}`);
      writeFileAtomic(target, "hello\n");
      expect(readFileSync(target, "utf8")).toBe("hello\n");
      expect(readFileSync(secret, "utf8")).toBe("secret\n");
    },
  );

  test("cleans up the temp file when the rename fails", () => {
    const dir = tempDir();
    const target = path.join(dir, "out.txt");
    // A non-empty directory at the target path makes renameSync fail on POSIX.
    mkdirSync(path.join(target, "nested"), { recursive: true });
    writeFileSync(path.join(target, "nested", "keep.txt"), "x");
    expect(() => writeFileAtomic(target, "hello\n")).toThrow();
    const leftovers = readdirSync(dir).filter((name) => name.includes(".tmp-"));
    expect(leftovers).toEqual([]);
  });
});

describe("removeEmptyParents", () => {
  test("removes empty parents up to but not including the root", () => {
    const dir = tempDir();
    const root = path.join(dir, "managed");
    const deep = path.join(root, "a", "b");
    mkdirSync(deep, { recursive: true });
    removeEmptyParents(root, deep);
    expect(existsSync(path.join(root, "a"))).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  test("never removes sibling directories sharing a path prefix", () => {
    const dir = tempDir();
    const root = path.join(dir, "managed");
    const sibling = path.join(dir, "managed-evil");
    mkdirSync(path.join(root, "a"), { recursive: true });
    mkdirSync(sibling, { recursive: true });
    removeEmptyParents(root, path.join(root, "a"));
    expect(existsSync(root)).toBe(true);
    expect(existsSync(sibling)).toBe(true);
  });
});
