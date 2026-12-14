import type { FactoryConfig } from "./config.js";

export interface PrTrustInput {
  authorLogin?: string;
}

export type PrSetupDecision = { enabled: true } | { enabled: false; reason: string };

export function evaluatePrSetup(config: FactoryConfig, pr: PrTrustInput): PrSetupDecision {
  const policy = config.worktree.prSetup;
  if (policy === "always") return { enabled: true };
  if (policy === "never") return { enabled: false, reason: "prSetup is never" };
  if (pr.authorLogin && config.worktree.trustedPrAuthors.includes(pr.authorLogin)) {
    return { enabled: true };
  }
  return {
    enabled: false,
    reason: `PR author is not in trustedPrAuthors${pr.authorLogin ? `: ${pr.authorLogin}` : ""}`,
  };
}
