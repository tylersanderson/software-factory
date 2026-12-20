export interface ExecutionSensitiveMatch {
  path: string;
  reason: string;
}

const EXACT = new Map<string, string>([
  ["package.json", "package scripts or dependency metadata can execute during install/build"],
  ["package-lock.json", "dependency lockfile controls install-time dependency content"],
  ["npm-shrinkwrap.json", "dependency lockfile controls install-time dependency content"],
  ["pnpm-lock.yaml", "dependency lockfile controls install-time dependency content"],
  ["yarn.lock", "dependency lockfile controls install-time dependency content"],
  ["bun.lock", "dependency lockfile controls install-time dependency content"],
  ["bun.lockb", "dependency lockfile controls install-time dependency content"],
  ["makefile", "build entrypoint executes project-controlled commands"],
  ["gnumakefile", "build entrypoint executes project-controlled commands"],
  ["justfile", "task runner executes project-controlled commands"],
  ["dockerfile", "container build definition controls execution environment"],
  ["compose.yaml", "container composition controls execution environment"],
  ["compose.yml", "container composition controls execution environment"],
  ["docker-compose.yml", "container composition controls execution environment"],
  ["docker-compose.yaml", "container composition controls execution environment"],
  ["requirements.txt", "Python dependency metadata controls install-time content"],
  ["pyproject.toml", "Python build/dependency metadata can control install and build execution"],
  ["poetry.lock", "Python dependency lockfile controls install-time content"],
  ["uv.lock", "Python dependency lockfile controls install-time content"],
  ["cargo.toml", "Rust build/dependency metadata controls build execution"],
  ["cargo.lock", "Rust dependency lockfile controls build-time content"],
  ["go.mod", "Go dependency metadata controls build-time content"],
  ["go.sum", "Go dependency metadata controls build-time content"],
  ["pom.xml", "Maven build metadata controls build execution"],
  ["build.gradle", "Gradle build metadata controls build execution"],
  ["build.gradle.kts", "Gradle build metadata controls build execution"],
  ["settings.gradle", "Gradle build metadata controls build execution"],
  ["settings.gradle.kts", "Gradle build metadata controls build execution"],
  ["gemfile", "Ruby dependency metadata controls install-time content"],
  ["gemfile.lock", "Ruby dependency lockfile controls install-time content"],
  ["composer.json", "Composer dependency metadata can execute install hooks"],
  ["composer.lock", "Composer dependency lockfile controls install-time content"],
  ["go.work", "Go workspace metadata controls build-time module resolution"],
  ["go.work.sum", "Go workspace metadata controls build-time content"],
  ["deno.json", "Deno dependency/task metadata can control execution"],
  ["deno.jsonc", "Deno dependency/task metadata can control execution"],
  ["deno.lock", "Deno dependency lockfile controls install-time content"],
  ["pipfile", "Python dependency metadata controls install-time content"],
  ["pipfile.lock", "Python dependency lockfile controls install-time content"],
  ["pdm.lock", "Python dependency lockfile controls install-time content"],
  ["setup.py", "Python setup metadata is executable during installation or build"],
  ["setup.cfg", "Python setup metadata controls installation and build execution"],
  ["renovate.json", "dependency automation metadata controls update execution"],
  ["renovate.json5", "dependency automation metadata controls update execution"],
  [".renovaterc", "dependency automation metadata controls update execution"],
  [".renovaterc.json", "dependency automation metadata controls update execution"],
  [".renovaterc.json5", "dependency automation metadata controls update execution"],
  ["taskfile.yml", "task runner executes project-controlled commands"],
  ["taskfile.yaml", "task runner executes project-controlled commands"],
  ["taskfile.dist.yml", "task runner executes project-controlled commands"],
  ["taskfile.dist.yaml", "task runner executes project-controlled commands"],
  ["gradlew", "build wrapper executable controls verification execution"],
  ["gradlew.bat", "build wrapper executable controls verification execution"],
  ["mvnw", "build wrapper executable controls verification execution"],
  ["mvnw.cmd", "build wrapper executable controls verification execution"],
  [
    "gradle-wrapper.properties",
    "build wrapper metadata controls downloader and distribution execution",
  ],
  [
    "maven-wrapper.properties",
    "build wrapper metadata controls downloader and distribution execution",
  ],
  [".npmrc", "npm configuration can alter lifecycle-script and registry behavior"],
  [".yarnrc", "Yarn configuration can alter install and execution behavior"],
  [".yarnrc.yml", "Yarn configuration can select executable code or alter install behavior"],
  [".pnpmrc", "pnpm configuration can alter install and lifecycle behavior"],
  ["pnpm-workspace.yaml", "pnpm workspace metadata controls package installation"],
  [".bunfig.toml", "Bun configuration can alter install and execution behavior"],
  [".envrc", "directory-entry environment scripts execute automatically in some shells"],
  [".mise.toml", "toolchain metadata can execute directory-entry hooks"],
  ["mise.toml", "toolchain metadata can execute directory-entry hooks"],
  [".bazelrc", "Bazel configuration controls build execution"],
  ["workspace", "Bazel workspace metadata controls build execution"],
  ["workspace.bazel", "Bazel workspace metadata controls build execution"],
  ["module.bazel", "Bazel module metadata controls build execution"],
  ["cmakelists.txt", "CMake build metadata controls build execution"],
  ["meson.build", "Meson build metadata controls build execution"],
  ["build.rs", "Rust build scripts execute during compilation"],
  ["rakefile", "Rake tasks execute project-controlled commands"],
  [".gitmodules", "submodule metadata controls fetched and checked-out content"],
  [".gitattributes", "git attributes can select checkout filters and drivers"],
  [".mcp.json", "MCP configuration controls agent tool servers"],
]);

const PREFIXES: Array<[string, string]> = [
  [".github/workflows/", "CI workflow metadata controls remote execution"],
  [".github/actions/", "reusable CI action metadata controls execution"],
  [".husky/", "git hook metadata controls local execution"],
  [".githooks/", "git hook metadata controls local execution"],
  [".cargo/", "Cargo configuration controls compiler wrappers, linkers, and runners"],
  ["scripts/", "project scripts commonly execute during build or verification"],
  ["tools/", "project tooling commonly executes during build or verification"],
];

const EXTENSIONS: Array<[string, string]> = [
  [".config.js", "tool configuration is executable JavaScript"],
  [".config.cjs", "tool configuration is executable JavaScript"],
  [".config.mjs", "tool configuration is executable JavaScript"],
  [".config.ts", "tool configuration may control execution-sensitive tooling"],
];

export function assessExecutionSensitivePaths(filePaths: string[]): ExecutionSensitiveMatch[] {
  const matches: ExecutionSensitiveMatch[] = [];
  for (const original of filePaths) {
    const normalized = original.replaceAll("\\", "/").replace(/^\.\/+/, "");
    const lower = normalized.toLowerCase();
    const basename = lower.split("/").pop() ?? lower;
    const exactReason = EXACT.get(basename) ?? EXACT.get(lower);
    if (exactReason) {
      matches.push({ path: original, reason: exactReason });
      continue;
    }
    const prefix = PREFIXES.find(([value]) => lower.startsWith(value));
    if (prefix) {
      matches.push({ path: original, reason: prefix[1] });
      continue;
    }
    const extension = EXTENSIONS.find(([value]) => lower.endsWith(value));
    if (extension) matches.push({ path: original, reason: extension[1] });
  }
  const seen = new Set<string>();
  return matches.filter((match) => {
    const key = `${match.path}\0${match.reason}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
