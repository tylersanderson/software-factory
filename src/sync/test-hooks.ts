/**
 * PRIVATE TEST SEAM — not part of the public package surface.
 *
 * This module exists solely so the repository's own fault-injection tests can
 * simulate interrupted/concurrent mutations in a child process (see
 * test/helpers/sync-process.ts). It is deliberately not exported from the
 * package root, is not documented for consumers, and must never gain
 * production behavior. The hooks are inert unless a process explicitly
 * installs them, so shipping the module is acceptable; the alternative
 * (environment-variable or file-based triggers) would be a worse production
 * backdoor than an inert deep-import.
 */
export interface SyncTestingHooks {
  afterLockAcquired?: () => void;
  afterOperationJournalWritten?: () => void;
}

let activeHooks: SyncTestingHooks | undefined;

export function setSyncTestingHooks(hooks: SyncTestingHooks | undefined): void {
  activeHooks = hooks;
}

export function getSyncTestingHooks(): SyncTestingHooks | undefined {
  return activeHooks;
}
