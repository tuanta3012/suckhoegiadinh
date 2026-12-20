import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import {
  canRunBackgroundSyncTask,
  computeTopBarSyncStatus,
  getPendingWorkspaceProfileMembers,
  hasPendingWorkspaceProfileSync,
  isHeavyAiTaskRunning,
  type TopBarSyncStatusInput,
} from './backgroundSyncGate';
import { createHealthProfile } from './healthProfile';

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

  it('scopes pending profile sync to active workspace members and ignores empty OCR buffer stubs', () => {
    const activeMember: FamilyMember = {
      id: 'm1',
      name: 'Nguyễn Văn A',
      driveFolderId: 'f1',
      profileFileId: 'p1',
    };
    const emptyBuffer: FamilyMember = {
      id: 'buf1',
      name: 'Hồ sơ đệm OCR',
      driveFolderId: 'local_folder_buf1',
      profileFileId: 'local_profile_buf1',
    };
    const deletedMember: FamilyMember = {
      id: 'old-deleted',
      name: 'Thành viên cũ',
      driveFolderId: 'f-old',
      profileFileId: 'p-old',
    };

    const profiles: Record<string, HealthProfile> = {
      [activeMember.id]: { ...createHealthProfile(activeMember), syncPending: false },
      [emptyBuffer.id]: { ...createHealthProfile(emptyBuffer), syncPending: true },
      [deletedMember.id]: { ...createHealthProfile(deletedMember), syncPending: true },
    };

    expect(getPendingWorkspaceProfileMembers([activeMember, emptyBuffer], profiles)).toEqual([]);
    expect(hasPendingWorkspaceProfileSync([activeMember, emptyBuffer], profiles)).toBe(false);

    profiles[emptyBuffer.id] = {
      ...profiles[emptyBuffer.id],
      sources: [{
        driveFileId: 'src-1',
        fileName: 'lab.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-12-20T00:00:00.000Z',
        status: 'pending',
      }],
      syncPending: true,
    };
    expect(getPendingWorkspaceProfileMembers([activeMember, emptyBuffer], profiles)).toEqual([emptyBuffer]);
    expect(hasPendingWorkspaceProfileSync([activeMember, emptyBuffer], profiles)).toBe(true);
  });
});
