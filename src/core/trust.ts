import type { FactoryConfig } from "./config.js";

export interface PrTrustInput {
  authorLogin?: string;
}

export function shouldRunPrSetup(config: FactoryConfig, pr: PrTrustInput): boolean {
  const policy = config.worktree.prSetup;
  if (policy === "always") return true;
  if (policy === "never") return false;
  return Boolean(pr.authorLogin && config.worktree.trustedPrAuthors.includes(pr.authorLogin));
}
