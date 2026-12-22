/**
 * Host integration filesystem layout constants. Lives in core so the hook
 * runtime closure can perform structural drift detection without importing
 * the adapter layer. `src/agents/adapters.ts` consumes these constants as the
 * single source of truth for host hook paths and skill roots.
 */
export const HOST_HOOK_PATHS = {
    devin: ".devin/hooks.v1.json",
    claude: ".claude/settings.json",
    codex: ".codex/hooks.json",
    cursor: ".cursor/hooks.json",
    windsurf: ".windsurf/hooks.json",
    gemini: ".gemini/settings.json",
};
export const HOST_SKILL_ROOTS = {
    devin: [".agents/skills"],
    claude: [".claude/skills"],
    codex: [".agents/skills"],
    cursor: [".agents/skills"],
    windsurf: [".windsurf/skills"],
    gemini: [".gemini/skills"],
    manual: [".agents/skills"],
};
