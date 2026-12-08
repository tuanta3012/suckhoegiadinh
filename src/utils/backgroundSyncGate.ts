export type DashboardSyncStatus =
  | 'workspace_unavailable'
  | 'offline'
  | 'syncing'
  | 'busy'
  | 'pending'
  | 'drive_expired'
  | 'unlinked'
  | 'online';

export interface TopBarSyncStatusInput {
  isCurrentWorkspaceUnavailable: boolean;
  isOnline: boolean;
  isSyncing: boolean;
  isLoading: boolean;
  isUploading: boolean;
  pendingLocalUploadCount: number;
  hasPendingProfileSync: boolean;
  driveAuthorized: boolean;
  hasUserEmail: boolean;
  hasRemoteWorkspace: boolean;
}

export interface BackgroundSyncLockState {
  isLoading: boolean;
  isSyncing: boolean;
  isUploading: boolean;
  isSummarizing: boolean;
  isRefining: boolean;
  isQueueActive?: boolean;
  isStagingQueue?: boolean;
  hasPendingIdentityResolution?: boolean;
}

/**
 * Computes the top-bar Drive/network sync indicator.
 * Heavy local AI tasks (4-layer deep analysis / medical refinement) have dedicated UI
 * and must not hijack this indicator into showing "Đang xử lý".
 */
export function computeTopBarSyncStatus(input: TopBarSyncStatusInput): DashboardSyncStatus {
  if (input.isCurrentWorkspaceUnavailable) return 'workspace_unavailable';
  if (!input.isOnline) return 'offline';
  if (input.isSyncing) return 'syncing';
  if (input.isLoading || input.isUploading) return 'busy';
  if (input.pendingLocalUploadCount > 0 || input.hasPendingProfileSync) {
    return 'pending';
  }
  if (!input.driveAuthorized) {
    return input.hasUserEmail ? 'drive_expired' : 'offline';
  }
  if (!input.hasRemoteWorkspace) return 'unlinked';
  return 'online';
}

export function isHeavyAiTaskRunning(
  state: Pick<BackgroundSyncLockState, 'isSummarizing' | 'isRefining'>,
): boolean {
  return Boolean(state.isSummarizing || state.isRefining);
}

/**
 * Returns false whenever foreground I/O, uploads, Drive sync, or heavy AI tasks are active
 * so background polling, resume sync, calendar sync, and outbox drains defer until idle.
 */
export function canRunBackgroundSyncTask(state: BackgroundSyncLockState): boolean {
  return !(
    state.isLoading ||
    state.isSyncing ||
    state.isUploading ||
    state.isSummarizing ||
    state.isRefining ||
    Boolean(state.isQueueActive) ||
    Boolean(state.isStagingQueue) ||
    Boolean(state.hasPendingIdentityResolution)
  );
}
