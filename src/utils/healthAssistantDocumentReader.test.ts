import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';

const { downloadDriveFileMock, fileFromLocalSourceMock, extractHealthEventWithProgressMock } = vi.hoisted(() => ({
  downloadDriveFileMock: vi.fn(),
  fileFromLocalSourceMock: vi.fn(),
  extractHealthEventWithProgressMock: vi.fn(),
}));

vi.mock('./healthDriveService', () => ({
  downloadDriveFile: downloadDriveFileMock,
}));

vi.mock('./geminiService', () => ({
  extractHealthEventWithProgress: extractHealthEventWithProgressMock,
}));

vi.mock('./localSyncOutbox', () => ({
  fileFromLocalSource: fileFromLocalSourceMock,
}));

import {
  clearHealthAssistantDocumentOcrCacheForTests,
  prepareHealthAssistantProfiles,
} from './healthAssistantDocumentReader';
import { createHealthProfile } from './healthProfile';

const member = { id: 'm1', name: 'Vũ Thị Tú Anh' } as FamilyMember;

function makeProfile(): HealthProfile {
  const profile = createHealthProfile(member);
  profile.timeline = [{
    id: 'event-1',
    sourceFileId: 'visit-file',
    sourceFileName: 'phieu-kham-da-day.pdf',
    additionalSources: [{ driveFileId: 'pathology-file', fileName: 'ket-qua-mo-benh-hoc.pdf' }],
    type: 'test_result',
    title: 'Sinh thiết dạ dày',
    date: '2026-11-27',
    diagnoses: ['Viêm dạ dày'],
    medications: [],
    metrics: [],
    recordedAt: '2026-11-27T08:00:00.000Z',
  }];
  profile.sources = [{
    driveFileId: 'pathology-file',
    fileName: 'ket-qua-mo-benh-hoc.pdf',
    mimeType: 'application/pdf',
    uploadedAt: '2026-11-28T08:00:00.000Z',
    status: 'pending',
  }];
  return profile;
}

describe('healthAssistantDocumentReader', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearHealthAssistantDocumentOcrCacheForTests();
  });

  it('downloads and OCRs only a relevant unindexed source, adding its pages to the request profile', async () => {
    const profile = makeProfile();
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Kết luận mô bệnh học: không thấy ung thư.'],
      contentIndexComplete: true,
      totalPages: 1,
      processedPages: 1,
    });

    const result = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile }],
      { canReadDriveSources: true },
    );

    expect(downloadDriveFileMock).toHaveBeenCalledOnce();
    expect(extractHealthEventWithProgressMock).toHaveBeenCalledOnce();
    expect(result.entries[0].profile.sources[0]).toMatchObject({
      contentIndexPages: ['Kết luận mô bệnh học: không thấy ung thư.'],
      contentIndexComplete: true,
      status: 'processed',
    });
    expect(profile.sources[0].contentIndexPages).toBeUndefined();
    expect(result.failures).toEqual([]);
  });

  it('reports an unreadable source when Drive access is unavailable', async () => {
    const result = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: false },
    );

    expect(result.failures).toEqual([
      expect.objectContaining({
        memberName: member.name,
        fileName: 'ket-qua-mo-benh-hoc.pdf',
        message: 'Cần kết nối Google Drive để đọc tài liệu gốc.',
      }),
    ]);
    expect(downloadDriveFileMock).not.toHaveBeenCalled();
  });

  it('reads a relevant offline source from the local upload queue without Drive access', async () => {
    const profile = makeProfile();
    profile.sources[0].driveFileId = 'local_file_upload-1';
    fileFromLocalSourceMock.mockResolvedValue(new File(['pdf bytes'], 'ket-qua-mo-benh-hoc.pdf', {
      type: 'application/pdf',
    }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Kết luận mô bệnh học: không thấy ung thư.'],
      contentIndexComplete: true,
    });

    const result = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile }],
      { canReadDriveSources: false, localSourceOwnerKey: 'offline-owner' },
    );

    expect(fileFromLocalSourceMock).toHaveBeenCalledWith(
      'local_file_upload-1',
      'offline-owner',
    );
    expect(downloadDriveFileMock).not.toHaveBeenCalled();
    expect(result.entries[0].profile.sources[0].contentIndexPages).toContain(
      'Kết luận mô bệnh học: không thấy ung thư.',
    );
  });

  it('surfaces download and OCR errors instead of treating them as empty documents', async () => {
    downloadDriveFileMock.mockRejectedValue(new Error('Drive permission denied'));

    const result = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true },
    );

    expect(result.failures[0]?.message).toBe('Drive permission denied');
  });
});
