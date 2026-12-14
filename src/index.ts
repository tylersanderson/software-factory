export { DEFAULT_CONFIG, loadConfig, validateConfig } from "./core/config.js";
export type { FactoryConfig } from "./core/config.js";
export {
  branchTypeFromLabels,
  issueBranchName,
  issueWorktreeName,
  prWorktreeName,
  slugify,
} from "./core/slug.js";
export { resolveFactoryPort } from "./core/ports.js";
