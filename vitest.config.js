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
      include: ["src/**/*.ts", "dist/**/*.js"],
    },
  },
});
