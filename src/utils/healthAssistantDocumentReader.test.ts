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
    const onProgress = vi.fn();
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Kết luận mô bệnh học: không thấy ung thư.'],
      contentIndexComplete: true,
      totalPages: 1,
      processedPages: 1,
    });

    const result = await prepareHealthAssistantProfiles(
      'Đọc nội dung file kết quả mô bệnh học dạ dày, có ung thư không?',
      [{ member, profile }],
      { canReadDriveSources: true, onProgress },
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
    expect(onProgress).toHaveBeenCalledWith({
      memberName: member.name,
      fileName: 'ket-qua-mo-benh-hoc.pdf',
      current: 1,
      total: 1,
    });
  });

  it('reads the full relevant attachment set when the question explicitly asks for all documents', async () => {
    const profile = makeProfile();
    const sources = Array.from({ length: 7 }, (_, index) => ({
      driveFileId: `attached-file-${index + 1}`,
      fileName: `tai-lieu-noi-soi-${index + 1}.pdf`,
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-27T08:00:00.000Z',
      status: 'pending' as const,
    }));
    profile.sources = sources;
    profile.timeline[0].title = 'Nội soi tiêu hóa';
    profile.timeline[0].additionalSources = sources.map(({ driveFileId, fileName }) => ({
      driveFileId,
      fileName,
    }));
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Kết luận nội soi.'],
      contentIndexComplete: true,
      totalPages: 1,
      processedPages: 1,
    });

    const result = await prepareHealthAssistantProfiles(
      'Đọc tất cả tài liệu gốc đính kèm sự kiện Nội soi tiêu hóa',
      [{ member, profile }],
      { canReadDriveSources: true },
    );

    expect(downloadDriveFileMock).toHaveBeenCalledTimes(8);
    expect(result.entries[0].profile.sources.every((source) => source.contentIndexComplete)).toBe(true);
  });

  it('does not OCR attached records while answering a general biopsy question', async () => {
    const result = await prepareHealthAssistantProfiles(
      'Sinh thiết là gì và thường được thực hiện như thế nào?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true },
    );
    const personalResult = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true },
    );

    expect(downloadDriveFileMock).not.toHaveBeenCalled();
    expect(extractHealthEventWithProgressMock).not.toHaveBeenCalled();
    expect(result.failures).toEqual([]);
    expect(personalResult.failures).toEqual([]);
  });

  it('reports an unreadable source when Drive access is unavailable', async () => {
    const result = await prepareHealthAssistantProfiles(
      'Đọc file kết quả mô bệnh học dạ dày, có ung thư không?',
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
      'Đọc nội dung file kết quả mô bệnh học dạ dày, có ung thư không?',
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
      'Đọc nội dung file kết quả mô bệnh học dạ dày, có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true },
    );

    expect(result.failures[0]?.message).toBe('Drive permission denied');
  });

  it('forwards AbortSignal to document OCR and rejects cleanly when cancelled', async () => {
    const controller = new AbortController();
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockImplementation(async (_file, _member, _cb, opts) => {
      expect(opts?.signal).toBe(controller.signal);
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });

    await expect(
      prepareHealthAssistantProfiles(
        'Đọc nội dung file kết quả mô bệnh học dạ dày, có ung thư không?',
        [{ member, profile: makeProfile() }],
        { canReadDriveSources: true, signal: controller.signal },
      ),
    ).rejects.toThrow();
  });

  it('auto-reads up to 2 unindexed files on personal queries when autoReadMissingEvidence is true and skips if already indexed or general', async () => {
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Kết luận mô bệnh học: viêm dạ dày mạn tính, không ác tính.'],
      contentIndexComplete: true,
      totalPages: 1,
      processedPages: 1,
    });

    // General medical knowledge query does NOT trigger auto-read even with autoReadMissingEvidence: true
    const generalResult = await prepareHealthAssistantProfiles(
      'Sinh thiết là gì và thường được thực hiện như thế nào?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true, autoReadMissingEvidence: true },
    );
    expect(downloadDriveFileMock).not.toHaveBeenCalled();
    expect(generalResult.failures).toEqual([]);

    // Personal query with missing OCR on relevant unindexed attachment auto-reads it
    const personalAutoResult = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: true, autoReadMissingEvidence: true },
    );
    expect(downloadDriveFileMock).toHaveBeenCalledOnce();
    expect(personalAutoResult.entries[0].profile.sources[0].contentIndexPages).toContain(
      'Kết luận mô bệnh học: viêm dạ dày mạn tính, không ác tính.',
    );

    // Once indexed OCR is already present, subsequent calls do NOT re-download
    vi.clearAllMocks();
    await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      personalAutoResult.entries,
      { canReadDriveSources: true, autoReadMissingEvidence: true },
    );
    expect(downloadDriveFileMock).not.toHaveBeenCalled();

    // When Drive is unavailable during implicit autoReadMissingEvidence, skip cleanly without failure noise
    const offlineAutoResult = await prepareHealthAssistantProfiles(
      'Kết quả mô bệnh học dạ dày có ung thư không?',
      [{ member, profile: makeProfile() }],
      { canReadDriveSources: false, autoReadMissingEvidence: true },
    );
    expect(downloadDriveFileMock).not.toHaveBeenCalled();
    expect(offlineAutoResult.failures).toEqual([]);
  });

  it('reads matching unindexed Drive sources for bare clinical topic queries when no indexed matches exist yet', async () => {
    const profile = makeProfile();
    profile.timeline = [];
    profile.sources = [{
      driveFileId: 'breast-cancer-pdf',
      fileName: 'ho-so-ung-thu-vu-2024.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2024-06-06T08:00:00.000Z',
      status: 'pending',
    }];
    downloadDriveFileMock.mockResolvedValue(new Blob(['pdf bytes'], { type: 'application/pdf' }));
    extractHealthEventWithProgressMock.mockResolvedValue({
      extracted: {},
      contentIndexPages: ['Ung thư vú phải cTisN0M0 đã phẫu thuật.'],
      contentIndexComplete: true,
      totalPages: 1,
      processedPages: 1,
    });

    const result = await prepareHealthAssistantProfiles(
      'ung thư vú',
      [{ member, profile }],
      { canReadDriveSources: true, autoReadMissingEvidence: true },
    );

    expect(downloadDriveFileMock).toHaveBeenCalledOnce();
    expect(result.entries[0].profile.sources[0].contentIndexPages).toContain(
      'Ung thư vú phải cTisN0M0 đã phẫu thuật.',
    );
  });
});
