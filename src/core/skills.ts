/**
 * Canonical factory skill list. Lives in core (not agents/) so the hook
 * runtime closure can reference it for drift detection without pulling in the
 * adapter layer.
 */
export const FACTORY_SKILLS = [
  "factory-spec",
  "factory-run",
  "factory-triage",
  "factory-ci-repair",
  "factory-conflict-repair",
  "factory-review",
] as const;
export type FactorySkillName = (typeof FACTORY_SKILLS)[number];
