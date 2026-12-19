import { defaultExclude, defineConfig } from "vitest/config";

const isGitHubActions = process.env.GITHUB_ACTIONS === "true";

export default defineConfig({
  test: {
    exclude: [...defaultExclude, "examples/**"],
    reporters: isGitHubActions ? ["default", "github-actions", "junit"] : ["default"],
    ...(isGitHubActions ? { outputFile: { junit: "junit.xml" } } : {}),
    coverage: {
      provider: "v8",
      autoAttachSubprocess: true,
      reporter: ["text", "lcov", "json-summary"],
      reportOnFailure: true,
      // Integration tests execute the built CLI and hook runtimes as
      // subprocesses. The coverage build (tsconfig.coverage.json) emits
      // sourcemaps even though release builds deliberately omit them, so
      // subprocess coverage of dist files remaps onto their src originals
      // and each unit of logic is measured exactly once. dist must remain
      // in the include list because vitest applies the filter to the
      // executing file before remapping; remapped entries report only
      // under their src paths. The enforced thresholds below form a
      // ratchet measured against the full-suite unified baseline
      // (lines 88.1, statements 86.8, functions 87.0, branches 77.9)
      // with headroom for subprocess-collection variance; the ratchet
      // should only be raised.
      include: ["src/**/*.ts", "dist/**/*.js"],
      thresholds: {
        lines: 86,
        statements: 85,
        functions: 86,
        branches: 76,
      },
    },
  },
});
