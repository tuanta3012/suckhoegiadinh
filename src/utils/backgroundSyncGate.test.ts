import { describe, expect, it } from 'vitest';
import {
  canRunBackgroundSyncTask,
  computeTopBarSyncStatus,
  isHeavyAiTaskRunning,
  type TopBarSyncStatusInput,
} from './backgroundSyncGate';

const baseStatusInput: TopBarSyncStatusInput = {
  isCurrentWorkspaceUnavailable: false,
  isOnline: true,
  isSyncing: false,
  isLoading: false,
  isUploading: false,
  pendingLocalUploadCount: 0,
  hasPendingProfileSync: false,
  driveAuthorized: true,
  hasUserEmail: true,
  hasRemoteWorkspace: true,
};

describe('backgroundSyncGate', () => {
  it('keeps top-bar sync status as online during heavy AI analysis unless Drive sync or upload is active', () => {
    expect(computeTopBarSyncStatus(baseStatusInput)).toBe('online');

    expect(
      computeTopBarSyncStatus({
        ...baseStatusInput,
        pendingLocalUploadCount: 2,
      }),
    ).toBe('pending');

    expect(
      computeTopBarSyncStatus({
        ...baseStatusInput,
        isSyncing: true,
      }),
    ).toBe('syncing');

    expect(
      computeTopBarSyncStatus({
        ...baseStatusInput,
        isUploading: true,
      }),
    ).toBe('busy');

    expect(
      computeTopBarSyncStatus({
        ...baseStatusInput,
        isLoading: true,
      }),
    ).toBe('busy');
  });

  it('blocks background sync tasks while 4-layer analysis or refining is running', () => {
    const idleState = {
      isLoading: false,
      isSyncing: false,
      isUploading: false,
      isSummarizing: false,
      isRefining: false,
      isQueueActive: false,
      isStagingQueue: false,
      hasPendingIdentityResolution: false,
    };

    expect(canRunBackgroundSyncTask(idleState)).toBe(true);
    expect(isHeavyAiTaskRunning(idleState)).toBe(false);

    expect(
      canRunBackgroundSyncTask({
        ...idleState,
        isSummarizing: true,
      }),
    ).toBe(false);
    expect(
      isHeavyAiTaskRunning({
        isSummarizing: true,
        isRefining: false,
      }),
    ).toBe(true);

    expect(
      canRunBackgroundSyncTask({
        ...idleState,
        isRefining: true,
      }),
    ).toBe(false);

    expect(
      canRunBackgroundSyncTask({
        ...idleState,
        isQueueActive: true,
      }),
    ).toBe(false);
  });
});
