import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  downloadDriveFile,
  ensureDriveFolderAccess,
  deleteDriveFile,
  deleteDriveFamilyMember,
  fetchWorkspaceSyncVersionSnapshot,
  findExistingHealthWorkspace,
  isLocalFolderId,
  isMissingWorkspaceError,
  loadSharedAiResources,
  materializeLocalDriveMember,
  moveDriveFileToMember,
  openHealthWorkspace,
  openAssignedHealthWorkspace,
  reconcileOrphanRawFilesForWorkspace,
  resetDriveAuthExpiredDebounceForTest,
  resolveSingleFamilyManifestFile,
  saveSharedAiResources,
  stampHealthWorkspaceFolder,
  syncHealthWorkspaceMemberAssignments,
  trashOrUnlinkDriveFile,
  uploadRawHealthFile,
  updateDriveFamilyMember,
} from './healthDriveService';
import { trySilentRefresh } from './googleDriveService';
import { createHealthProfile } from './healthProfile';
import {
  findAdminWorkspaceRelay,
  listHealthWorkspaceAssignments,
  publishHealthWorkspaceAssignments,
  readHealthAssignedFolder,
  readHealthWorkspaceAssignment,
  removeHealthWorkspaceAssignment,
  registerHealthWorkspaceRelay,
  unregisterHealthWorkspace,
} from './workspaceShareRelay';

vi.mock('./workspaceShareRelay', () => ({
  findAdminWorkspaceRelay: vi.fn(),
  listHealthWorkspaceAssignments: vi.fn(),
  publishHealthWorkspaceAssignments: vi.fn(),
  readHealthAssignedFolder: vi.fn(),
  readHealthWorkspaceAssignment: vi.fn(),
  registerHealthWorkspaceRelay: vi.fn(),
  removeHealthWorkspaceAssignment: vi.fn(),
  unregisterHealthWorkspace: vi.fn(),
}));

vi.mock('./googleDriveService', () => ({
  getValidGoogleAccessToken: vi.fn().mockResolvedValue('test-token'),
  getGoogleAccessToken: vi.fn().mockReturnValue('test-token'),
  trySilentRefresh: vi.fn().mockResolvedValue(null),
  getSignedInGoogleEmail: vi.fn().mockReturnValue('user@example.com'),
}));

vi.mock('@capacitor/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@capacitor/core')>();
  return {
    ...actual,
    Capacitor: {
      ...actual.Capacitor,
      isNativePlatform: () => false,
    },
  };
});

describe('resolveSingleFamilyManifestFile', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('uploadRawHealthFile', () => {
    const originalFetch = globalThis.fetch;
    const member = {
      id: 'member-upload',
      name: 'Family member',
      driveFolderId: 'raw-member-upload',
      profileFileId: 'profile-upload',
    };
    const operationId = 'aabbccdd-1122-3344-5566-77889900aabb';

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('reuses the existing Drive file for a retried upload operation', async () => {
      const existing = {
        id: 'drive-file-existing',
        name: 'old-ket-qua-210926-aabbccdd11223344.pdf',
        mimeType: 'application/pdf',
        createdTime: '2026-09-21T10:00:00.000Z',
        appProperties: { upload_operation_id: operationId.replace(/-/g, '') },
      };
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.includes('appProperties')) {
          return new Response(JSON.stringify({ files: [existing] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
          return new Response(JSON.stringify({ files: [existing] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.includes('/drive/v3/files/drive-file-existing?')) {
          const metadata = JSON.parse(String(init?.body)) as { name: string };
          return new Response(JSON.stringify({ ...existing, name: metadata.name }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected Drive request: ${url}`);
      });

      await expect(uploadRawHealthFile(
        member,
        new File(['pdf data'], 'ket-qua-210926.pdf', { type: 'application/pdf' }),
        operationId,
      )).resolves.toMatchObject({ ...existing, name: 'ket-qua-210926.pdf' });

      expect(globalThis.fetch).toHaveBeenCalledTimes(3);
      expect(String(vi.mocked(globalThis.fetch).mock.calls[0][0])).toContain('appProperties');
      expect(String(vi.mocked(globalThis.fetch).mock.calls[0][0])).toContain('upload_operation_id');
    });

    it('stores the upload operation ID on newly created Drive files', async () => {
      let uploadMetadata: Record<string, unknown> | undefined;
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
          return new Response(JSON.stringify({ files: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?')) {
          const body = await (init?.body as Blob).text();
          const metadata = body.match(/Content-Type: application\/json; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--/);
          uploadMetadata = metadata ? JSON.parse(metadata[1]) as Record<string, unknown> : undefined;
          return new Response(JSON.stringify({
            id: 'drive-file-created',
            name: 'ket-qua-210926-aabbccdd11223344.pdf',
            mimeType: 'application/pdf',
            createdTime: '2026-09-21T10:00:00.000Z',
          }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected Drive request: ${url}`);
      });

      const uploaded = await uploadRawHealthFile(
        member,
        new File(['pdf data'], 'ket-qua-210926-aabbccdd11223344.pdf', { type: 'application/pdf' }),
        operationId,
      );

      expect(uploaded.id).toBe('drive-file-created');
      expect(uploadMetadata?.appProperties).toEqual({
        app: 'com.suckhoegiadinh.app',
        upload_operation_id: operationId.replace(/-/g, ''),
      });
    });

    it('adds only a parenthesized sequence when another Drive file already has the desired name', async () => {
      let uploadedName = '';
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
          const isOperationLookup = url.includes('appProperties');
          return new Response(JSON.stringify({
            files: isOperationLookup
              ? []
              : [{
                  id: 'existing-file',
                  name: 'don-thuoc-041226.pdf',
                  mimeType: 'application/pdf',
                  createdTime: '2026-12-04T10:00:00.000Z',
                }],
          }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (url.startsWith('https://www.googleapis.com/upload/drive/v3/files?')) {
          const body = await (init?.body as Blob).text();
          const metadata = body.match(/Content-Type: application\/json; charset=UTF-8\r\n\r\n([\s\S]*?)\r\n--/);
          uploadedName = (JSON.parse(metadata?.[1] || '{}') as { name: string }).name;
          return new Response(JSON.stringify({
            id: 'drive-file-new',
            name: uploadedName,
            mimeType: 'application/pdf',
            createdTime: '2026-12-05T10:00:00.000Z',
          }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected Drive request: ${url}`);
      });

      const uploaded = await uploadRawHealthFile(
        member,
        new File(['pdf data'], 'don-thuoc-041226.pdf', { type: 'application/pdf' }),
        operationId,
      );

      expect(uploaded.name).toBe('don-thuoc-041226 (1).pdf');
      expect(uploadedName).toBe(uploaded.name);
    });
  });

  describe('deleteDriveFile', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = originalFetch;
      vi.unstubAllGlobals();
    });

    it('treats a missing Drive file as already deleted without requesting reauthorization', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));

      await expect(deleteDriveFile('missing-folder')).resolves.toBeUndefined();
      expect(eventTypes).not.toContain('google-drive-request-error');
    });

    it('continues to report actual Drive deletion errors', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Permission denied' } }), { status: 403 }),
      );

      await expect(deleteDriveFile('protected-folder')).rejects.toThrow('Permission denied');
      expect(eventTypes).toContain('google-drive-request-error');
    });
  });

  describe('syncHealthWorkspaceMemberAssignments', () => {
    const originalFetch = globalThis.fetch;
    const workspace = {
      rootFolderId: 'workspace-1',
      familyFileId: 'family-1',
      family: {
        schemaVersion: 1 as const,
        adminEmail: 'user@example.com',
        rawFilesFolderId: 'raw-1',
        profilesFolderId: 'profiles-1',
        members: [{
          id: 'member-1',
          name: 'Family member',
          role: 'other' as const,
          email: 'member@example.com',
          driveFolderId: 'raw-member-1',
          profileFileId: 'profile-1',
        }],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('grants family members Editor and preserves separate invitations', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([{
        rootFolderId: 'workspace-1',
        familyFileId: 'family-1',
        adminEmail: 'user@example.com',
        memberEmail: 'guest@example.com',
        role: 'VIEWER',
        updatedAt: 1,
      }, {
        rootFolderId: 'workspace-1',
        familyFileId: 'family-1',
        adminEmail: 'user@example.com',
        memberEmail: 'user@example.com',
        role: 'ADMIN',
        updatedAt: 1,
        source: 'family_member',
      }]);
      vi.mocked(publishHealthWorkspaceAssignments).mockResolvedValue();
      globalThis.fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
        permissions: [{
          id: 'member-permission',
          type: 'user',
          emailAddress: 'member@example.com',
          role: 'writer',
          permissionDetails: [{ inherited: false }],
        }],
      }), { status: 200 }));

      await syncHealthWorkspaceMemberAssignments(workspace);

      expect(publishHealthWorkspaceAssignments).toHaveBeenCalledWith(
        'workspace-1',
        'family-1',
        'user@example.com',
        expect.arrayContaining([
          {
            email: 'member@example.com',
            role: 'EDITOR',
            source: 'family_member',
          },
          {
            email: 'guest@example.com',
            role: 'VIEWER',
            source: undefined,
          },
        ]),
      );
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
      expect(removeHealthWorkspaceAssignment).not.toHaveBeenCalled();
    });

    it('rebuilds Firestore assignments from an empty collection using one Drive permission lookup', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([]);
      vi.mocked(publishHealthWorkspaceAssignments).mockResolvedValue();
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
        permissions: [{
          id: 'member-permission',
          type: 'user',
          emailAddress: 'member@example.com',
          role: 'writer',
          permissionDetails: [{ inherited: false }],
        }],
      }), { status: 200 }));

      await syncHealthWorkspaceMemberAssignments(workspace);

      expect(registerHealthWorkspaceRelay).toHaveBeenCalledWith(
        'workspace-1',
        'family-1',
        'user@example.com',
      );
      expect(publishHealthWorkspaceAssignments).toHaveBeenCalledWith(
        'workspace-1',
        'family-1',
        'user@example.com',
        [{
          email: 'member@example.com',
          role: 'EDITOR',
          source: 'family_member',
        }],
      );
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('revokes a removed member and removes the matching Firestore assignment', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([{
        rootFolderId: 'workspace-1',
        familyFileId: 'family-1',
        adminEmail: 'user@example.com',
        memberEmail: 'old@example.com',
        role: 'EDITOR',
        updatedAt: 1,
        source: 'family_member',
      }]);
      vi.mocked(publishHealthWorkspaceAssignments).mockResolvedValue();
      vi.mocked(removeHealthWorkspaceAssignment).mockResolvedValue();
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') return new Response(null, { status: 204 });
        return new Response(JSON.stringify({
          permissions: [{
            id: 'old-permission',
            type: 'user',
            emailAddress: 'old@example.com',
            role: 'writer',
            permissionDetails: [{ inherited: false }],
          }],
        }), { status: 200 });
      });

      await syncHealthWorkspaceMemberAssignments(
        { ...workspace, family: { ...workspace.family, members: [] } },
        ['old@example.com'],
      );

      expect(publishHealthWorkspaceAssignments).toHaveBeenCalledWith(
        'workspace-1',
        'family-1',
        'user@example.com',
        [],
      );
      expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      expect(removeHealthWorkspaceAssignment).toHaveBeenCalledWith('workspace-1', 'old@example.com');
    });

    it('reports incomplete revocation while removing the member assignment', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([{
        rootFolderId: 'workspace-1',
        familyFileId: 'family-1',
        adminEmail: 'user@example.com',
        memberEmail: 'old@example.com',
        role: 'EDITOR',
        updatedAt: 1,
        source: 'family_member',
      }]);
      vi.mocked(publishHealthWorkspaceAssignments).mockResolvedValue();
      vi.mocked(removeHealthWorkspaceAssignment).mockResolvedValue();
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'DELETE') {
          return new Response(JSON.stringify({ error: { message: 'Inherited permission' } }), { status: 403 });
        }
        return new Response(JSON.stringify({
          permissions: [{
            id: 'old-permission',
            type: 'user',
            emailAddress: 'old@example.com',
            role: 'writer',
            permissionDetails: [{ inherited: false }],
          }],
        }), { status: 200 });
      });

      await expect(syncHealthWorkspaceMemberAssignments(
        { ...workspace, family: { ...workspace.family, members: [] } },
        ['old@example.com'],
      )).rejects.toThrow('Chưa thu hồi hoàn tất quyền của thành viên đã gỡ');
      expect(removeHealthWorkspaceAssignment).toHaveBeenCalledWith('workspace-1', 'old@example.com');
    });

    it('blocks non-admins from editing or deleting existing members', async () => {
      const sharedWorkspace = {
        rootFolderId: 'workspace-1',
        familyFileId: 'family-1',
        family: {
          ...workspace.family,
          adminEmail: 'admin@example.com',
          members: [{
            id: 'member-1',
            name: 'Family member',
            email: 'member@example.com',
            role: 'other' as const,
            driveFolderId: 'member-folder',
            profileFileId: 'member-profile',
          }],
        },
      };

      await expect(updateDriveFamilyMember(sharedWorkspace, 'member-1', { name: 'Changed' }))
        .rejects.toThrow('Chỉ Admin của Workspace mới được chỉnh sửa thông tin thành viên.');
      await expect(deleteDriveFamilyMember(sharedWorkspace, 'member-1'))
        .rejects.toThrow('Chỉ Admin của Workspace mới được xóa thành viên.');
    });

    it('does not open a cached workspace for an email removed from family.json', async () => {
      const family = {
        schemaVersion: 1,
        adminEmail: 'admin@example.com',
        rawFilesFolderId: 'raw-folder',
        profilesFolderId: 'profiles-folder',
        members: [],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      };
      globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string) => {
        const url = new URL(rawUrl);
        if (url.pathname.endsWith('/family-1') && url.searchParams.get('alt') === 'media') {
          return new Response(JSON.stringify(family), { status: 200 });
        }
        if (url.pathname.endsWith('/family-1')) {
          return new Response(JSON.stringify({
            id: 'family-1',
            name: 'family.json',
            mimeType: 'application/json',
            parents: ['folder-1'],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          id: 'folder-1',
          name: 'Suc khoe gia dinh',
          mimeType: 'application/vnd.google-apps.folder',
        }), { status: 200 });
      });

      await expect(openHealthWorkspace('folder-1', 'family-1'))
        .rejects.toThrow('Email đang đăng nhập không còn trong danh sách thành viên Workspace.');
    });

    it('rejects with informative error when root folder is not found on Google Drive (404)', async () => {
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return new Response(JSON.stringify({
          error: { message: 'File not found: folder-missing', code: 404 },
        }), { status: 404 });
      });

      await expect(openHealthWorkspace('folder-missing'))
        .rejects.toThrow('Không tìm thấy kho dữ liệu (ID: folder-missing)');
    });

    it('rejects with informative error when root folder is in Google Drive trash', async () => {
      globalThis.fetch = vi.fn().mockImplementation(async () => {
        return new Response(JSON.stringify({
          id: 'folder-trashed',
          name: 'Suc khoe gia dinh',
          mimeType: 'application/vnd.google-apps.folder',
          trashed: true,
        }), { status: 200 });
      });

      await expect(openHealthWorkspace('folder-trashed'))
        .rejects.toThrow('đã bị chuyển vào Thùng rác trên Google Drive');
    });

    it('identifies missing workspace errors reliably across Vietnamese and English error messages', () => {
      expect(isMissingWorkspaceError(new Error('Không tìm thấy kho dữ liệu (ID: 1hUtslHKloCNZCugag_w8rRWZEltWXQMn). Nếu đây là kho được chia sẻ...'))).toBe(true);
      expect(isMissingWorkspaceError(new Error('File not found: 12345'))).toBe(true);
      expect(isMissingWorkspaceError(new Error('Google Drive trả về lỗi 404.'))).toBe(true);
      expect(isMissingWorkspaceError(new Error('Kho dữ liệu (ID: abc) đã bị chuyển vào Thùng rác trên Google Drive.'))).toBe(true);
      expect(isMissingWorkspaceError(new Error('Không có kết nối mạng'))).toBe(false);
    });

    it('does not publish the Firestore assignment when Drive permission verification fails', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([]);
      globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
        error: { message: 'permission denied' },
      }), { status: 403 }));

      await expect(syncHealthWorkspaceMemberAssignments(workspace)).rejects.toThrow(
        'Chưa thể xác nhận quyền Drive',
      );
      expect(publishHealthWorkspaceAssignments).not.toHaveBeenCalled();
    });

    it('reports Firestore invitation publishing failures instead of silently succeeding', async () => {
      vi.mocked(listHealthWorkspaceAssignments).mockResolvedValue([]);
      vi.mocked(publishHealthWorkspaceAssignments).mockRejectedValue(
        new Error('Firestore unavailable'),
      );
      globalThis.fetch = vi.fn().mockImplementation(async () => new Response(JSON.stringify({
        permissions: [{
          id: 'member-permission',
          type: 'user',
          emailAddress: 'member@example.com',
          role: 'writer',
          permissionDetails: [{ inherited: false }],
        }],
      }), { status: 200 }));

      await expect(syncHealthWorkspaceMemberAssignments(workspace)).rejects.toThrow(
        'family.json đã được cập nhật, nhưng chưa hoàn tất đồng bộ quyền Drive/Firestore: Firestore unavailable',
      );
    });

    it('serializes overlapping assignment syncs so the latest family email is published last', async () => {
      let resolveInitialRead!: (assignments: []) => void;
      const initialRead = new Promise<[]>(resolve => {
        resolveInitialRead = resolve;
      });
      vi.mocked(listHealthWorkspaceAssignments)
        .mockReturnValueOnce(initialRead)
        .mockResolvedValue([]);
      const publishedEmails: string[][] = [];
      vi.mocked(publishHealthWorkspaceAssignments).mockImplementation(
        async (_rootId, _familyFileId, _adminEmail, assignments) => {
          publishedEmails.push(assignments.map(({ email }) => email));
        },
      );
      let granted = false;
      globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          granted = true;
          return new Response(JSON.stringify({
            id: 'permission-new',
            type: 'user',
            emailAddress: 'member@example.com',
            role: 'writer',
            permissionDetails: [{ inherited: false }],
          }), { status: 200 });
        }
        return new Response(JSON.stringify({
          permissions: granted
            ? [{
                id: 'permission-new',
                type: 'user',
                emailAddress: 'member@example.com',
                role: 'writer',
                permissionDetails: [{ inherited: false }],
              }]
            : [],
        }), { status: 200 });
      });

      const initialWorkspace = {
        ...workspace,
        family: { ...workspace.family, members: [] },
      };
      const updatedWorkspace = {
        ...workspace,
        family: {
          ...workspace.family,
          members: [
            ...workspace.family.members,
            {
              id: 'member-2',
              name: 'New family member',
              email: 'member@example.com',
              role: 'other' as const,
              driveFolderId: 'raw-2',
              profileFileId: 'profile-2',
            },
          ],
        },
      };
      const initialSync = syncHealthWorkspaceMemberAssignments(initialWorkspace);
      const updatedSync = syncHealthWorkspaceMemberAssignments(updatedWorkspace);
      resolveInitialRead([]);
      await Promise.all([initialSync, updatedSync]);

      expect(publishedEmails).toEqual([[], ['member@example.com']]);
    });
  });

  describe('ensureDriveFolderAccess', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    describe('shared workspace connection', () => {
      const originalFetch = globalThis.fetch;

      afterEach(() => {
        globalThis.fetch = originalFetch;
      });

      it('stamps and verifies the Drive folder app property', async () => {
        let properties: Record<string, string> = {};
        globalThis.fetch = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
          if (init?.method === 'PATCH') {
            properties = JSON.parse(String(init.body)).appProperties;
          }
          return new Response(JSON.stringify({
            id: 'folder-1',
            name: 'Suc khoe gia dinh',
            mimeType: 'application/vnd.google-apps.folder',
            appProperties: properties,
          }), { status: 200 });
        });

        await stampHealthWorkspaceFolder('folder-1');

        const patch = vi.mocked(globalThis.fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
        expect(JSON.parse(String(patch?.[1]?.body)).appProperties).toEqual({
          app_id: 'com.suckhoegiadinh.app',
        });
        expect(patch).toBeDefined();
        expect(globalThis.fetch).toHaveBeenCalledTimes(2);
      });

      it('opens the assigned folder only after family.json confirms the member identity', async () => {
        let properties: Record<string, string> = {};
        const family = {
          schemaVersion: 1,
          adminEmail: 'admin@example.com',
          rawFilesFolderId: 'raw-folder',
          profilesFolderId: 'profiles-folder',
          members: [{
            id: 'member-1',
            name: 'Family member',
            email: 'user@example.com',
            role: 'other',
            driveFolderId: 'member-folder',
            profileFileId: 'profile-file',
          }],
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
        };
        globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string, init?: RequestInit) => {
          const url = new URL(rawUrl);
          if (url.pathname.endsWith('/family-1') && url.searchParams.get('alt') === 'media') {
            return new Response(JSON.stringify(family), { status: 200 });
          }
          if (url.pathname.endsWith('/family-1')) {
            return new Response(JSON.stringify({
              id: 'family-1',
              name: 'family.json',
              mimeType: 'application/json',
              parents: ['folder-1'],
            }), { status: 200 });
          }
          if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
            return new Response(JSON.stringify({
              files: [{
                id: 'family-1',
                name: 'family.json',
                mimeType: 'application/json',
                createdTime: '2026-01-01T00:00:00.000Z',
              }],
            }), { status: 200 });
          }
          if (init?.method === 'PATCH') {
            properties = JSON.parse(String(init.body)).appProperties;
          }
          return new Response(JSON.stringify({
            id: 'folder-1',
            name: 'Suc khoe gia dinh',
            mimeType: 'application/vnd.google-apps.folder',
            appProperties: properties,
          }), { status: 200 });
        });

        const workspace = await openAssignedHealthWorkspace({
          rootFolderId: 'folder-1',
          familyFileId: 'family-1',
          adminEmail: 'admin@example.com',
          memberEmail: 'user@example.com',
          role: 'EDITOR',
          updatedAt: 1,
        }, 'user@example.com');

        expect(workspace.family.members[0].email).toBe('user@example.com');
      });
    });

    it('updates and verifies a direct permission for the requested role', async () => {
      const permissions = [{
        id: 'permission-1',
        type: 'user',
        emailAddress: 'member@example.com',
        role: 'writer',
        permissionDetails: [{ inherited: false }],
      }];
      const methods: string[] = [];

      globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        methods.push(init?.method || 'GET');
        if (init?.method === 'PATCH') {
          permissions[0].role = JSON.parse(String(init.body)).role;
          return new Response(JSON.stringify(permissions[0]), { status: 200 });
        }
        if (url.includes('/permissions?')) {
          return new Response(JSON.stringify({ permissions }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      });

      await ensureDriveFolderAccess('folder-1', 'Member@example.com', 'VIEWER');

      expect(methods).toEqual(['GET', 'PATCH', 'GET']);
      expect(permissions[0].role).toBe('reader');
    });

    it('creates Drive permission without sending a notification email', async () => {
      let granted = false;
      const permission = {
        id: 'permission-new',
        type: 'user',
        emailAddress: 'member@example.com',
        role: 'writer',
        permissionDetails: [{ inherited: false }],
      };
      globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
        if (init?.method === 'POST') {
          granted = true;
          return new Response(JSON.stringify(permission), { status: 200 });
        }
        return new Response(JSON.stringify({
          permissions: granted ? [permission] : [],
        }), { status: 200 });
      });

      await ensureDriveFolderAccess('folder-1', 'member@example.com', 'EDITOR');

      const createRequest = vi.mocked(globalThis.fetch).mock.calls.find(
        ([, init]) => init?.method === 'POST',
      );
      expect(createRequest?.[0]).toContain('sendNotificationEmail=false');
    });

    it('rejects a workspace assignment addressed to another signed-in email', async () => {
      await expect(openAssignedHealthWorkspace({
        rootFolderId: 'folder-1',
        familyFileId: 'manifest-1',
        adminEmail: 'admin@example.com',
        memberEmail: 'other@example.com',
        role: 'EDITOR',
        updatedAt: 1,
      }, 'member@example.com')).rejects.toThrow('không khớp');
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('returns null when no family.json file is found', async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/files?')) {
        return new Response(JSON.stringify({ files: [] }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const result = await resolveSingleFamilyManifestFile('root-123');
    expect(result).toBeNull();
  });

  it('returns the single file directly if only one family.json exists', async () => {
    const singleFile = {
      id: 'file-single',
      name: 'family.json',
      mimeType: 'application/json',
      createdTime: '2026-11-10T00:00:00Z',
    };

    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/files?')) {
        return new Response(JSON.stringify({ files: [singleFile] }), { status: 200 });
      }
      return new Response('Not found', { status: 404 });
    });

    const result = await resolveSingleFamilyManifestFile('root-123');
    expect(result).toEqual(singleFile);
  });

  it('deduplicates multiple family.json files, keeping the one with most members and deleting duplicates', async () => {
    const fileEmpty = {
      id: 'file-empty-1',
      name: 'family.json',
      mimeType: 'application/json',
      createdTime: '2026-11-10T01:00:00Z',
      modifiedTime: '2026-11-10T01:00:00Z',
    };
    const fileEmpty2 = {
      id: 'file-empty-2',
      name: 'family.json',
      mimeType: 'application/json',
      createdTime: '2026-11-10T02:00:00Z',
      modifiedTime: '2026-11-10T02:00:00Z',
    };
    const fileWithMembers = {
      id: 'file-with-data',
      name: 'family.json',
      mimeType: 'application/json',
      createdTime: '2026-11-10T03:00:00Z',
      modifiedTime: '2026-11-10T03:00:00Z',
    };

    const deletedIds: string[] = [];

    globalThis.fetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') {
        const id = url.split('/files/')[1]?.split('?')[0] || '';
        deletedIds.push(id);
        return new Response(null, { status: 204 });
      }

      if (url.includes('/files?') && !url.includes('alt=media')) {
        return new Response(
          JSON.stringify({ files: [fileEmpty, fileWithMembers, fileEmpty2] }),
          { status: 200 },
        );
      }

      if (url.includes('/files/file-with-data?alt=media')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            adminEmail: 'user@example.com',
            rawFilesFolderId: 'raw-1',
            profilesFolderId: 'prof-1',
            members: [{ id: 'm1', name: 'Nguyen Van A' }, { id: 'm2', name: 'Le Thi B' }],
            createdAt: '2026-11-10T03:00:00Z',
            updatedAt: '2026-11-10T03:05:00Z',
          }),
          { status: 200 },
        );
      }

      if (url.includes('/files/file-empty-1?alt=media') || url.includes('/files/file-empty-2?alt=media')) {
        return new Response(
          JSON.stringify({
            schemaVersion: 1,
            adminEmail: 'user@example.com',
            rawFilesFolderId: 'raw-1',
            profilesFolderId: 'prof-1',
            members: [],
            createdAt: '2026-11-10T01:00:00Z',
            updatedAt: '2026-11-10T01:00:00Z',
          }),
          { status: 200 },
        );
      }

      return new Response('Not found', { status: 404 });
    });

    const result = await resolveSingleFamilyManifestFile('root-123');
    expect(result?.id).toBe('file-with-data');
    expect(deletedIds).toContain('file-empty-1');
    expect(deletedIds).toContain('file-empty-2');
    expect(deletedIds).not.toContain('file-with-data');
  });

  describe('findExistingHealthWorkspace', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      vi.clearAllMocks();
      vi.mocked(readHealthAssignedFolder).mockResolvedValue(null);
      vi.mocked(findAdminWorkspaceRelay).mockResolvedValue(null);
      vi.mocked(readHealthWorkspaceAssignment).mockResolvedValue(null);
      vi.mocked(registerHealthWorkspaceRelay).mockResolvedValue(undefined);
      vi.mocked(unregisterHealthWorkspace).mockResolvedValue(undefined);
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('does not unregister Firestore relay on transient network/auth errors', async () => {
      vi.mocked(findAdminWorkspaceRelay).mockResolvedValue({
        rootFolderId: 'relay-folder-1',
        familyFileId: 'relay-family-1',
      });
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'Backend Error' } }), { status: 500 }),
      );

      await findExistingHealthWorkspace();

      expect(unregisterHealthWorkspace).not.toHaveBeenCalled();
    });

    it('unregisters Firestore relay only when the indexed workspace returns 404/missing', async () => {
      vi.mocked(findAdminWorkspaceRelay).mockResolvedValue({
        rootFolderId: 'missing-folder-1',
        familyFileId: 'missing-family-1',
      });
      globalThis.fetch = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: { message: 'File not found: missing-folder-1' } }), { status: 404 }),
      );

      await findExistingHealthWorkspace();

      expect(unregisterHealthWorkspace).toHaveBeenCalledWith('missing-folder-1');
    });

    it('discovers Admin-owned stamped folders (without sharedWithMe filter) and picks the populated workspace', async () => {
      const queries: string[] = [];
      const emptyFamily = {
        schemaVersion: 1,
        adminEmail: 'user@example.com',
        rawFilesFolderId: 'raw-empty',
        profilesFolderId: 'prof-empty',
        members: [],
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-10-01T00:00:00Z',
      };
      const populatedFamily = {
        schemaVersion: 1,
        adminEmail: 'user@example.com',
        rawFilesFolderId: 'raw-real',
        profilesFolderId: 'prof-real',
        members: [
          { id: 'm1', name: 'Admin Member', role: 'other', email: 'user@example.com', driveFolderId: 'df1', profileFileId: 'pf1' },
        ],
        createdAt: '2026-10-02T00:00:00Z',
        updatedAt: '2026-11-10T00:00:00Z',
      };

      globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string) => {
        const url = new URL(rawUrl);
        if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
          const q = url.searchParams.get('q') || '';
          queries.push(q);
          if (q.includes('appProperties')) {
            return new Response(JSON.stringify({
              files: [
                { id: 'folder-empty', name: 'Suc khoe gia dinh', mimeType: 'application/vnd.google-apps.folder', appProperties: { app_id: 'com.suckhoegiadinh.app' } },
                { id: 'folder-real', name: 'Suc khoe gia dinh', mimeType: 'application/vnd.google-apps.folder', appProperties: { app_id: 'com.suckhoegiadinh.app' } },
              ],
            }), { status: 200 });
          }
          if (q.includes("'folder-empty' in parents")) {
            return new Response(JSON.stringify({
              files: [{ id: 'family-empty', name: 'family.json', mimeType: 'application/json' }],
            }), { status: 200 });
          }
          if (q.includes("'folder-real' in parents")) {
            return new Response(JSON.stringify({
              files: [{ id: 'family-real', name: 'family.json', mimeType: 'application/json' }],
            }), { status: 200 });
          }
        }
        if (url.pathname.endsWith('/folder-empty')) {
          return new Response(JSON.stringify({
            id: 'folder-empty',
            name: 'Suc khoe gia dinh',
            mimeType: 'application/vnd.google-apps.folder',
            appProperties: { app_id: 'com.suckhoegiadinh.app' },
          }), { status: 200 });
        }
        if (url.pathname.endsWith('/folder-real')) {
          return new Response(JSON.stringify({
            id: 'folder-real',
            name: 'Suc khoe gia dinh',
            mimeType: 'application/vnd.google-apps.folder',
            appProperties: { app_id: 'com.suckhoegiadinh.app' },
          }), { status: 200 });
        }
        if (url.pathname.endsWith('/family-empty') && url.searchParams.get('alt') === 'media') {
          return new Response(JSON.stringify(emptyFamily), { status: 200 });
        }
        if (url.pathname.endsWith('/family-empty')) {
          return new Response(JSON.stringify({ id: 'family-empty', name: 'family.json', mimeType: 'application/json', parents: ['folder-empty'] }), { status: 200 });
        }
        if (url.pathname.endsWith('/family-real') && url.searchParams.get('alt') === 'media') {
          return new Response(JSON.stringify(populatedFamily), { status: 200 });
        }
        if (url.pathname.endsWith('/family-real')) {
          return new Response(JSON.stringify({ id: 'family-real', name: 'family.json', mimeType: 'application/json', parents: ['folder-real'] }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      });

      const found = await findExistingHealthWorkspace();

      expect(queries[0]).toContain("appProperties has { key='app_id'");
      expect(queries[0]).not.toContain('sharedWithMe = true');
      expect(found?.rootFolderId).toBe('folder-real');
      expect(found?.family.members).toHaveLength(1);
      expect(registerHealthWorkspaceRelay).toHaveBeenCalledWith('folder-real', 'family-real', 'user@example.com');
    });
  });

  describe('fetchWorkspaceSyncVersionSnapshot & reconcileOrphanRawFilesForWorkspace', () => {
    const originalFetch = globalThis.fetch;
    const workspace = {
      rootFolderId: 'workspace-sync-1',
      familyFileId: 'family-sync-1',
      family: {
        schemaVersion: 1 as const,
        adminEmail: 'user@example.com',
        rawFilesFolderId: 'raw-root-1',
        profilesFolderId: 'profiles-root-1',
        members: [
          {
            id: 'member-1',
            name: 'Anh Tuấn',
            role: 'father',
            email: 'user@example.com',
            driveFolderId: 'raw-folder-1',
            profileFileId: 'profile-file-1',
          },
        ],
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    };

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('detects remote Drive changes using lightweight modifiedTime/version metadata requests', async () => {
      let profileModifiedTime = '2026-11-16T08:00:00.000Z';
      globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string) => {
        const url = new URL(rawUrl);
        if (url.pathname.endsWith('/family-sync-1')) {
          return new Response(JSON.stringify({
            id: 'family-sync-1',
            modifiedTime: '2026-11-16T07:00:00.000Z',
            version: '3',
          }), { status: 200 });
        }
        if (url.pathname.endsWith('/files')) {
          return new Response(JSON.stringify({
            files: [
              {
                id: 'profile-file-1',
                name: 'member-1.json',
                modifiedTime: profileModifiedTime,
                version: '5',
              },
            ],
          }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      });

      const firstSnapshot = await fetchWorkspaceSyncVersionSnapshot(workspace);
      const repeatSnapshot = await fetchWorkspaceSyncVersionSnapshot(workspace);
      expect(firstSnapshot.digest).toBe(repeatSnapshot.digest);

      profileModifiedTime = '2026-11-16T08:05:00.000Z';
      const changedSnapshot = await fetchWorkspaceSyncVersionSnapshot(workspace);
      expect(changedSnapshot.digest).not.toBe(firstSnapshot.digest);
      expect(globalThis.fetch).toHaveBeenCalledTimes(6);
    });

    it('detects orphan files in raw_files and appends them as pending sources into profile.sources', async () => {
      const existingProfile = {
        ...createHealthProfile(workspace.family.members[0]),
        sources: [
          {
            driveFileId: 'tracked-file-1',
            fileName: 'tracked.pdf',
            mimeType: 'application/pdf',
            uploadedAt: '2026-11-10T08:00:00.000Z',
            status: 'processed' as const,
          },
        ],
      };

      let savedBodyText = '';
      globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string, init?: RequestInit) => {
        const url = new URL(rawUrl);
        if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
          return new Response(JSON.stringify({
            files: [
              {
                id: 'tracked-file-1',
                name: 'tracked.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-10T08:00:00.000Z',
              },
              {
                id: 'orphan-file-99',
                name: 'phieu-kham-bi-sot.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-16T09:00:00.000Z',
                size: '45678',
                md5Checksum: 'abc123',
              },
            ],
          }), { status: 200 });
        }
        if (url.pathname.endsWith('/profile-file-1') && url.searchParams.get('alt') === 'media') {
          return new Response(JSON.stringify(existingProfile), {
            status: 200,
            headers: { etag: '"etag-1"' },
          });
        }
        if (url.pathname.endsWith('/profile-file-1') && init?.method === 'PATCH') {
          savedBodyText = typeof init.body === 'string'
            ? init.body
            : init.body instanceof Blob
              ? await init.body.text()
              : '';
          return new Response(JSON.stringify({
            id: 'profile-file-1',
            name: 'member-1.json',
            mimeType: 'application/json',
            createdTime: '2026-11-10T08:00:00.000Z',
          }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      });

      const onProgress = vi.fn();
      const result = await reconcileOrphanRawFilesForWorkspace(
        workspace,
        { 'member-1': existingProfile },
        undefined,
        onProgress,
      );

      expect(result.recoveredCount).toBe(1);
      expect(onProgress).toHaveBeenCalledWith({
        memberName: 'Anh Tuấn',
        currentMember: 1,
        totalMembers: 1,
      });
      expect(result.details).toEqual([
        {
          memberId: 'member-1',
          memberName: 'Anh Tuấn',
          fileId: 'orphan-file-99',
          fileName: 'phieu-kham-bi-sot.pdf',
        },
      ]);
      const reconciledSources = result.updatedProfiles['member-1'].sources;
      expect(reconciledSources.some((s) => s.driveFileId === 'orphan-file-99' && s.status === 'pending')).toBe(true);
      expect(savedBodyText).toContain('orphan-file-99');
    });

    it('trashes an untracked raw file only when Drive MD5 and size match a tracked source', async () => {
      const md5 = 'a'.repeat(32);
      const originalHash = 'b'.repeat(64);
      const existingProfile = {
        ...createHealthProfile(workspace.family.members[0]),
        sources: [{
          driveFileId: 'tracked-file-1',
          fileName: 'canonical.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-10T08:00:00.000Z',
          status: 'processed' as const,
          originalFileHash: originalHash,
        }, {
          driveFileId: 'tracked-file-duplicate',
          fileName: 'same-original-different-compression.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-11T08:00:00.000Z',
          status: 'processed' as const,
          originalFileHash: originalHash,
        }],
        timeline: [{
          id: 'event-1',
          sourceFileId: 'tracked-file-1',
          sourceFileName: 'canonical.pdf',
          type: 'test_result' as const,
          title: 'Kết quả xét nghiệm',
          date: '2026-11-10',
          diagnoses: [],
          medications: [],
          metrics: [],
          recordedAt: '2026-11-10T08:00:00.000Z',
        }],
      };
      let savedProfileText = '';
      const trashRequests: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation(async (rawUrl: string, init?: RequestInit) => {
        const url = new URL(rawUrl);
        if (url.pathname.endsWith('/files') && url.searchParams.has('q')) {
          return new Response(JSON.stringify({
            files: [
              {
                id: 'tracked-file-1',
                name: 'canonical.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-10T08:00:00.000Z',
                size: '1200',
                md5Checksum: md5,
              },
              {
                id: 'duplicate-file-2',
                name: 'duplicate.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-11T08:00:00.000Z',
                size: '1200',
                md5Checksum: md5,
              },
              {
                id: 'tracked-file-duplicate',
                name: 'same-original-different-compression.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-11T08:00:00.000Z',
                size: '1250',
                md5Checksum: 'c'.repeat(32),
              },
              {
                id: 'different-size-file-3',
                name: 'different-size.pdf',
                mimeType: 'application/pdf',
                createdTime: '2026-11-12T08:00:00.000Z',
                size: '1300',
                md5Checksum: md5,
              },
            ],
          }), { status: 200 });
        }
        if (
          ['/duplicate-file-2', '/tracked-file-duplicate'].some((id) => url.pathname.endsWith(id)) &&
          init?.method === 'PATCH'
        ) {
          trashRequests.push(url.pathname);
          return new Response(JSON.stringify({ trashed: true }), { status: 200 });
        }
        if (url.pathname.endsWith('/profile-file-1') && url.searchParams.get('alt') === 'media') {
          return new Response(JSON.stringify(existingProfile), {
            status: 200,
            headers: { etag: '"etag-1"' },
          });
        }
        if (url.pathname.endsWith('/profile-file-1') && init?.method === 'PATCH') {
          savedProfileText = typeof init.body === 'string'
            ? init.body
            : init.body instanceof Blob
              ? await init.body.text()
              : '';
          return new Response(JSON.stringify({
            id: 'profile-file-1',
            name: 'member-1.json',
            mimeType: 'application/json',
            createdTime: '2026-11-10T08:00:00.000Z',
          }), { status: 200 });
        }
        return new Response('Not found', { status: 404 });
      });

      const result = await reconcileOrphanRawFilesForWorkspace(workspace, {
        'member-1': existingProfile,
      });

      expect(result.deduplicatedCount).toBe(2);
      expect(result.deduplicatedFileIds).toEqual(
        expect.arrayContaining(['duplicate-file-2', 'tracked-file-duplicate']),
      );
      expect(trashRequests).toHaveLength(2);
      expect(result.updatedProfiles['member-1'].sources).toContainEqual(
        expect.objectContaining({
          driveFileId: 'duplicate-file-2',
          rawDeletedAt: expect.any(String),
          mergedIntoFileId: 'tracked-file-1',
          mergedDisposition: 'duplicate',
        }),
      );
      expect(result.updatedProfiles['member-1'].sources).toContainEqual(
        expect.objectContaining({
          driveFileId: 'different-size-file-3',
          status: 'pending',
        }),
      );
      expect(result.updatedProfiles['member-1'].sources).toContainEqual(
        expect.objectContaining({
          driveFileId: 'tracked-file-duplicate',
          rawDeletedAt: expect.any(String),
          mergedIntoFileId: 'tracked-file-1',
          mergedDisposition: 'duplicate',
        }),
      );
      expect(trashRequests).not.toContain('/files/different-size-file-3');
      expect(savedProfileText).toContain('duplicate-file-2');
    });
  });

  describe('trashOrUnlinkDriveFile', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = originalFetch;
      vi.unstubAllGlobals();
    });

    it('falls back to unlinking from shared folder or returns permission_denied without signaling Drive auth failure on 403', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });

      const permissionErrorBody = JSON.stringify({
        error: { message: 'The user does not have sufficient permissions for this file.' },
      });

      // 1. Trashing fails 403, removing from shared folder succeeds
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(permissionErrorBody, { status: 403 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'doc-1' }), { status: 200 }));

      await expect(trashOrUnlinkDriveFile('doc-1', 'folder-1')).resolves.toBe('unlinked');
      expect(eventTypes).not.toContain('google-drive-request-error');

      // 2. Both trashing and removing from folder return 403
      globalThis.fetch = vi
        .fn()
        .mockResolvedValueOnce(new Response(permissionErrorBody, { status: 403 }))
        .mockResolvedValueOnce(new Response(permissionErrorBody, { status: 403 }));

      await expect(trashOrUnlinkDriveFile('doc-2', 'folder-1')).resolves.toBe('permission_denied');
      expect(eventTypes).not.toContain('google-drive-request-error');
    });
  });

  describe('anti-domino local_folder_ protection and retry', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('rejects moving Drive files to an unmaterialized local_folder_ destination and retries transient DNS errors', async () => {
      expect(isLocalFolderId('local_folder_member_123')).toBe(true);
      expect(isLocalFolderId('drive_folder_abc')).toBe(false);

      await expect(
        moveDriveFileToMember('drive-file-1', {
          id: 'member-local',
          name: 'Vũ Thị Tú Anh',
          driveFolderId: 'local_folder_member_local',
          profileFileId: 'local_profile_member_local',
        }),
      ).rejects.toThrow(/chưa được khởi tạo/);

      // Simulate transient DNS drop followed by normal responses
      let metadataCalls = 0;
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        if (init?.method !== 'PATCH' && url.includes('fields=parents')) {
          metadataCalls += 1;
          if (metadataCalls === 1) {
            throw new Error('Unable to resolve host "www.googleapis.com": No address associated with hostname');
          }
          return new Response(JSON.stringify({ parents: ['staging-folder'] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        if (init?.method === 'PATCH') {
          return new Response(JSON.stringify({ id: 'drive-file-1', name: 'doc.pdf', mimeType: 'application/pdf', createdTime: '2026-12-05T00:00:00Z' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        throw new Error(`Unexpected request: ${url}`);
      });

      await expect(
        moveDriveFileToMember('drive-file-1', {
          id: 'member-real',
          name: 'Vũ Thị Tú Anh',
          driveFolderId: 'real-drive-folder',
          profileFileId: 'real-profile-file',
        }),
      ).resolves.toBeUndefined();
      expect(metadataCalls).toBe(2);
    });

    it('materializes a local_folder_ member onto Google Drive and updates family.json', async () => {
      const localMember = {
        id: 'member_tu_anh',
        name: 'Vũ Thị Tú Anh',
        driveFolderId: 'local_folder_member_tu_anh',
        profileFileId: 'local_profile_member_tu_anh',
      };
      const workspace = {
        rootFolderId: 'ws-root',
        familyFileId: 'family-file-id',
        family: {
          schemaVersion: 1 as const,
          adminEmail: 'user@example.com',
          rawFilesFolderId: 'raw-root-id',
          profilesFolderId: 'profiles-root-id',
          members: [localMember],
          createdAt: '2026-12-01T00:00:00Z',
          updatedAt: '2026-12-01T00:00:00Z',
        },
      };

      let familyReadCount = 0;
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (url.includes('/files/family-file-id?alt=media')) {
          familyReadCount += 1;
          return new Response(
            JSON.stringify({
              ...workspace.family,
              members: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json', etag: '"etag-1"' } },
          );
        }
        if (method === 'POST' && url.startsWith('https://www.googleapis.com/drive/v3/files?')) {
          return new Response(
            JSON.stringify({
              id: 'created-raw-folder-id',
              name: 'member_tu_anh',
              mimeType: 'application/vnd.google-apps.folder',
              createdTime: '2026-12-05T10:00:00Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (method === 'POST' && url.startsWith('https://www.googleapis.com/upload/drive/v3/files?')) {
          return new Response(
            JSON.stringify({
              id: 'created-profile-file-id',
              name: 'member_tu_anh.json',
              mimeType: 'application/json',
              createdTime: '2026-12-05T10:00:00Z',
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (method === 'PATCH' && url.includes('/upload/drive/v3/files/created-profile-file-id')) {
          return new Response(
            JSON.stringify({ id: 'created-profile-file-id', name: 'member_tu_anh.json', mimeType: 'application/json', createdTime: '2026-12-05T10:00:00Z' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        if (method === 'PATCH' && url.includes('/upload/drive/v3/files/family-file-id')) {
          return new Response(
            JSON.stringify({ id: 'family-file-id', name: 'family.json', mimeType: 'application/json', createdTime: '2026-12-01T00:00:00Z' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          );
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const result = await materializeLocalDriveMember(
        workspace,
        localMember,
        createHealthProfile(localMember),
      );
      expect(familyReadCount).toBe(2);
      expect(result.member.driveFolderId).toBe('created-raw-folder-id');
      expect(result.member.profileFileId).toBe('created-profile-file-id');
      expect(result.workspace.family.members).toHaveLength(1);
      expect(result.workspace.family.members[0].driveFolderId).toBe('created-raw-folder-id');
    });
  });

  describe('Drive 401 refresh and auth-expired event coalescing', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
      resetDriveAuthExpiredDebounceForTest();
      vi.mocked(trySilentRefresh).mockResolvedValue(null);
    });

    afterEach(() => {
      globalThis.fetch = originalFetch;
      vi.unstubAllGlobals();
    });

    it('retries downloadDriveFile cleanly after a 401 when silent refresh succeeds', async () => {
      vi.mocked(trySilentRefresh).mockResolvedValueOnce('fresh-token');
      const authHeaders: string[] = [];
      globalThis.fetch = vi.fn(async (_input, init) => {
        const headers = new Headers(init?.headers);
        authHeaders.push(headers.get('Authorization') || '');
        if (authHeaders.length === 1) {
          return new Response(null, { status: 401 });
        }
        return new Response('pdf-bytes', { status: 200 });
      });

      const blob = await downloadDriveFile('drive-file-1');
      expect(await blob.text()).toBe('pdf-bytes');
      expect(trySilentRefresh).toHaveBeenCalledWith(true, 'test-token');
      expect(authHeaders).toEqual(['Bearer test-token', 'Bearer fresh-token']);
    });

    it('coalesces concurrent 401 google-drive-auth-expired events into one emission', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });
      globalThis.fetch = vi.fn(async () => new Response(null, { status: 401 }));

      await Promise.allSettled([
        downloadDriveFile('doc-a'),
        downloadDriveFile('doc-b'),
        downloadDriveFile('doc-c'),
      ]);

      expect(eventTypes.filter((type) => type === 'google-drive-auth-expired')).toHaveLength(1);
    });

    it('rejects and signals auth expired when Drive still returns 401 after refresh', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });
      vi.mocked(trySilentRefresh).mockResolvedValueOnce('fresh-token');
      globalThis.fetch = vi.fn(async () => new Response(null, { status: 401 }));

      await expect(downloadDriveFile('doc-revoked')).rejects.toThrow(
        'Google Drive từ chối phiên hiện tại. Hãy đăng nhập lại để cấp quyền Drive.',
      );
      expect(eventTypes).toContain('google-drive-auth-expired');
    });

    it('marks non-auth Drive HTTP errors as isAuthError=false and skips request-error events on 412 conflicts', async () => {
      const dispatched: Array<{ type: string; detail?: unknown }> = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          dispatched.push({
            type: event.type,
            detail: (event as CustomEvent).detail,
          });
          return true;
        },
      });
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'The user does not have sufficient permissions for this file.' } }), { status: 403 }),
      );

      await expect(deleteDriveFile('acl-denied-doc')).rejects.toThrow('sufficient permissions');
      const requestError = dispatched.find((item) => item.type === 'google-drive-request-error');
      expect(requestError?.detail).toEqual({ status: 403, isAuthError: false });
      await Promise.resolve();
      await Promise.resolve();
      expect(dispatched.some((item) => item.type === 'google-drive-auth-expired')).toBe(false);

      dispatched.length = 0;
      globalThis.fetch = vi.fn().mockResolvedValueOnce(new Response(null, { status: 412 }));
      await expect(deleteDriveFile('conflict-doc')).rejects.toThrow();
      expect(dispatched.some((item) => item.type === 'google-drive-request-error')).toBe(false);
    });

    it('emits google-drive-auth-expired when a 403 body indicates insufficient OAuth scopes', async () => {
      const eventTypes: string[] = [];
      vi.stubGlobal('window', {
        dispatchEvent: (event: Event) => {
          eventTypes.push(event.type);
          return true;
        },
      });
      globalThis.fetch = vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              status: 'PERMISSION_DENIED',
              message: 'Request had insufficient authentication scopes.',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          }),
          { status: 403 },
        ),
      );

      await expect(deleteDriveFile('scope-missing-doc')).rejects.toThrow(/insufficient authentication scopes/i);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(eventTypes).toContain('google-drive-auth-expired');
    });
  });

  describe('loadSharedAiResources & saveSharedAiResources', () => {
    const originalFetch = globalThis.fetch;

    afterEach(() => {
      globalThis.fetch = originalFetch;
      vi.unstubAllGlobals();
    });

    it('persists independent analysisModel and summaryModel to Drive and loads legacy configs safely', async () => {
      const store = new Map<string, string>();
      const sessionMap = new Map<string, string>();
      vi.stubGlobal('localStorage', {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => {
          store.set(key, String(value));
        },
        removeItem: (key: string) => {
          store.delete(key);
        },
      });
      vi.stubGlobal('sessionStorage', {
        getItem: (key: string) => sessionMap.get(key) ?? null,
        setItem: (key: string, value: string) => {
          sessionMap.set(key, String(value));
        },
        removeItem: (key: string) => {
          sessionMap.delete(key);
        },
      });

      let savedPayload: Record<string, unknown> | null = null;
      globalThis.fetch = vi.fn(async (input, init) => {
        const url = String(input);
        const method = init?.method || 'GET';
        if (url.includes('/drive/v3/files?') && method === 'GET') {
          return new Response(
            JSON.stringify({ files: [{ id: 'ai-res-1', name: 'ai-resources.json', mimeType: 'application/json' }] }),
            { status: 200 },
          );
        }
        if (url.includes('/files/ai-res-1?alt=media')) {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              keys: ['AIzaSy-drive-key-1'],
              analysisModel: 'gemini-helium',
            }),
            { status: 200 },
          );
        }
        if (url.includes('/upload/drive/v3/files/ai-res-1') && method === 'PATCH') {
          const text = init?.body instanceof Blob ? await init.body.text() : String(init?.body || '');
          const parts = Array.from(
            text.matchAll(/Content-Type: application\/json[^\r\n]*\r\n\r\n([\s\S]*?)\r\n--/g),
          ).map((m) => JSON.parse(m[1]));
          savedPayload = parts.find((p) => 'schemaVersion' in p) || parts[parts.length - 1] || JSON.parse(text);
          return new Response(JSON.stringify({ id: 'ai-res-1' }), { status: 200 });
        }
        throw new Error(`Unexpected request: ${method} ${url}`);
      });

      const loadedLegacy = await loadSharedAiResources('ws-folder-1');
      expect(loadedLegacy).toEqual({
        keys: ['AIzaSy-drive-key-1'],
        analysisModel: 'gemini-helium',
        summaryModel: 'gemini-helium',
      });

      await saveSharedAiResources(
        'ws-folder-1',
        ['AIzaSy-drive-key-1', 'AIzaSy-drive-key-2'],
        'gemini-4-hydrogen',
        'gemini-3.5-flash-lite',
      );
      expect(savedPayload).toMatchObject({
        schemaVersion: 2,
        keys: ['AIzaSy-drive-key-1', 'AIzaSy-drive-key-2'],
        analysisModel: 'gemini-4-hydrogen',
        summaryModel: 'gemini-3.5-flash-lite',
      });
    });
  });
});

