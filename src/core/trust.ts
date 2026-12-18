import type { FactoryConfig } from "./config.js";

export interface PrTrustInput {
  authorLogin?: string;
}

export type PrSetupDecision = { enabled: true } | { enabled: false; reason: string };
export type PrCheckoutDecision = { enabled: true } | { enabled: false; reason: string };

export interface PrCheckoutOptions {
  allowUntrusted?: boolean;
}

export function isTrustedPrAuthor(config: FactoryConfig, authorLogin: string | undefined): boolean {
  if (!authorLogin) return false;
  const normalizedAuthor = authorLogin.toLowerCase();
  return config.worktree.trustedPrAuthors.some(
    (trusted) => trusted.toLowerCase() === normalizedAuthor,
  );
}

export function evaluatePrCheckout(
  config: FactoryConfig,
  pr: PrTrustInput,
  options: PrCheckoutOptions = {},
): PrCheckoutDecision {
  const policy = config.worktree.prCheckout;
  if (policy === "never") return { enabled: false, reason: "prCheckout is never" };
  if (policy === "any-author") return { enabled: true };
  if (isTrustedPrAuthor(config, pr.authorLogin)) {
    return { enabled: true };
  }
  if (options.allowUntrusted === true) return { enabled: true };
  return {
    enabled: false,
    reason: `PR author is not in trustedPrAuthors${pr.authorLogin ? `: ${pr.authorLogin}` : ""}`,
  };
}

export function evaluatePrSetup(config: FactoryConfig, pr: PrTrustInput): PrSetupDecision {
  const policy = config.worktree.prSetup;
  if (policy === "always") return { enabled: true };
  if (policy === "never") return { enabled: false, reason: "prSetup is never" };
  if (isTrustedPrAuthor(config, pr.authorLogin)) {
    return { enabled: true };
  }
  return {
    enabled: false,
    reason: `PR author is not in trustedPrAuthors${pr.authorLogin ? `: ${pr.authorLogin}` : ""}`,
  };
}
