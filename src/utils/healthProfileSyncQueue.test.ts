import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import { createHealthProfile } from './healthProfile';
import type { PendingProfileSave } from './localSyncOutbox';

const queuedOps: PendingProfileSave[] = [];

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      isNativePlatform: () => true,
    },
  };
});

vi.mock('./googleDriveService', () => ({
  getValidGoogleAccessToken: vi.fn().mockResolvedValue('test-token'),
  getGoogleAccessToken: vi.fn().mockReturnValue('test-token'),
  trySilentRefresh: vi.fn().mockResolvedValue(null),
  getSignedInGoogleEmail: vi.fn().mockReturnValue('user@example.com'),
}));

vi.mock('./localSyncOutbox', () => ({
  supportsDurableOfflineQueue: () => true,
  localSyncOutbox: {
    listProfileSaves: vi.fn(async () => [...queuedOps]),
    enqueueProfileSave: vi.fn(async (accountEmail: string, profileFileId: string, profile: HealthProfile) => {
      const entry: PendingProfileSave = {
        id: `op-${queuedOps.length + 1}`,
        kind: 'profile_save',
        accountEmail,
        profileFileId,
        profile: { ...profile, syncPending: true },
        queuedAt: Date.now() + queuedOps.length,
      };
      queuedOps.push(entry);
      return entry;
    }),
    complete: vi.fn(async (_accountEmail: string, operationId: string) => {
      const idx = queuedOps.findIndex((op) => op.id === operationId);
      if (idx >= 0) queuedOps.splice(idx, 1);
    }),
  },
}));

import { flushPendingHealthProfileSaves, saveHealthProfile } from './healthDriveService';

function makeMember(id: string, name: string, profileFileId = `drive-${id}`): FamilyMember {
  return {
    id,
    name,
    driveFolderId: `folder-${id}`,
    profileFileId,
  };
}

function makeEvent(id: string, title: string) {
  return {
    id,
    sourceFileId: `src-${id}`,
    sourceFileName: `${id}.pdf`,
    type: 'test_result' as const,
    title,
    date: '2026-12-10',
    diagnoses: [],
    medications: [],
    metrics: [],
    recordedAt: '2026-12-10T08:00:00.000Z',
  };
}

describe('durable profile save queue', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    queuedOps.length = 0;
    vi.clearAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('merges duplicate queued saves into one remote write and isolates orphan members', async () => {
    const memberA = makeMember('a', 'An');
    const memberB = makeMember('b', 'Bình');
    const deletedMember = makeMember('deleted', 'Đã xóa', 'drive-deleted');

    const remoteProfiles = new Map<string, HealthProfile>([
      [memberA.profileFileId, createHealthProfile(memberA)],
      [memberB.profileFileId, createHealthProfile(memberB)],
    ]);
    const patchCounts = new Map<string, number>();

    queuedOps.push(
      {
        id: 'op-orphan',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: deletedMember.profileFileId,
        profile: { ...createHealthProfile(deletedMember), syncPending: true },
        queuedAt: 1,
      },
      {
        id: 'op-a-1',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: memberA.profileFileId,
        profile: { ...createHealthProfile(memberA), timeline: [makeEvent('ev-1', 'Xét nghiệm 1')], syncPending: true },
        queuedAt: 2,
      },
      {
        id: 'op-a-2',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: 'local_profile_a',
        profile: { ...createHealthProfile(memberA), timeline: [makeEvent('ev-2', 'Xét nghiệm 2')], syncPending: true },
        queuedAt: 3,
      },
      {
        id: 'op-b-1',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: memberB.profileFileId,
        profile: { ...createHealthProfile(memberB), timeline: [makeEvent('ev-3', 'Xét nghiệm 3')], syncPending: true },
        queuedAt: 4,
      },
    );

    globalThis.fetch = vi.fn(async (rawUrl: string, init?: RequestInit) => {
      const url = String(rawUrl);
      const match = /\/files\/([^?]+)/.exec(url);
      const fileId = match ? decodeURIComponent(match[1]) : '';
      if ((init?.method || 'GET') === 'GET' && remoteProfiles.has(fileId)) {
        return new Response(JSON.stringify(remoteProfiles.get(fileId)), {
          status: 200,
          headers: { etag: '"etag-1"' },
        });
      }
      if (init?.method === 'PATCH' && remoteProfiles.has(fileId)) {
        patchCounts.set(fileId, (patchCounts.get(fileId) || 0) + 1);
        const bodyText = init.body instanceof Blob ? await init.body.text() : String(init.body || '');
        const jsonPart = Array.from(
          bodyText.matchAll(/Content-Type: application\/json[^\r\n]*\r\n\r\n([\s\S]*?)\r\n--/g),
        ).map((m) => JSON.parse(m[1])).find((item) => 'timeline' in item);
        if (jsonPart) remoteProfiles.set(fileId, jsonPart);
        return new Response(JSON.stringify({ id: fileId }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    await expect(
      flushPendingHealthProfileSaves([memberA, memberB], 'user@example.com'),
    ).rejects.toThrow(/Đã xóa/);

    // Member A's duplicate + local_profile_a entries collapsed into ONE remote write
    expect(patchCounts.get(memberA.profileFileId)).toBe(1);
    expect(remoteProfiles.get(memberA.profileFileId)?.timeline.map((e) => e.id).sort())
      .toEqual(['ev-1', 'ev-2']);

    // Member B was NOT blocked by the orphan member
    expect(patchCounts.get(memberB.profileFileId)).toBe(1);
    expect(remoteProfiles.get(memberB.profileFileId)?.timeline.map((e) => e.id))
      .toEqual(['ev-3']);

    // Only the orphan entry remains in outbox (never silently deleted)
    expect(queuedOps.map((op) => op.id)).toEqual(['op-orphan']);
  });

  it('prunes superseded queued entries for the same profile after re-enqueueing merged snapshot', async () => {
    const member = makeMember('a', 'An');
    queuedOps.push(
      {
        id: 'old-1',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: member.profileFileId,
        profile: { ...createHealthProfile(member), timeline: [makeEvent('ev-1', 'Cũ 1')], syncPending: true },
        queuedAt: 1,
      },
      {
        id: 'old-2',
        kind: 'profile_save',
        accountEmail: 'user@example.com',
        profileFileId: member.profileFileId,
        profile: { ...createHealthProfile(member), timeline: [makeEvent('ev-2', 'Cũ 2')], syncPending: true },
        queuedAt: 2,
      },
    );

    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });

    const saved = await saveHealthProfile(member.profileFileId, {
      ...createHealthProfile(member),
      timeline: [makeEvent('ev-3', 'Mới 3')],
    });

    expect(saved.syncPending).toBe(true);
    expect(queuedOps).toHaveLength(1);
    expect(queuedOps[0].profile.timeline.map((e) => e.id).sort()).toEqual(['ev-1', 'ev-2', 'ev-3']);
  });
});
