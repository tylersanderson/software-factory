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
