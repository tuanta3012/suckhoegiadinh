import { describe, expect, it, vi } from 'vitest';
import type { FamilyMember, HealthEvent, HealthProfile } from '../types';
import type { DriveFile, HealthDriveWorkspace } from './healthDriveService';
import { mergeHealthProfiles } from './healthProfile';
import { cleanupWorkspaceDuplicates } from './workspaceAuditService';

const member: FamilyMember = {
  id: 'member-1',
  name: 'Nguyen An',
  role: 'other',
  driveFolderId: 'member-folder',
  profileFileId: 'profile-file',
};

function createProfile(sources: HealthProfile['sources']): HealthProfile {
  const event: HealthEvent = {
    id: 'event-1',
    sourceFileId: 'file-1',
    sourceFileName: 'report.pdf',
    type: 'test_result',
    title: 'Kết quả khám',
    date: '2026-03-10',
    diagnoses: [],
    medications: [],
    metrics: [],
    recordedAt: '2026-03-10T08:00:00.000Z',
  };
  return {
    schemaVersion: 2,
    member,
    timeline: [event],
    sources,
    summary: { latestDiagnoses: [], latestMetrics: {} },
    createdAt: event.recordedAt,
    updatedAt: event.recordedAt,
  };
}

const workspace = {
  rootFolderId: 'workspace',
  familyFileId: 'family',
  family: { members: [member] },
} as HealthDriveWorkspace;

const makeSource = (driveFileId: string): HealthProfile['sources'][number] => ({
  driveFileId,
  fileName: 'report.pdf',
  mimeType: 'application/pdf',
  uploadedAt: '2026-03-10T08:00:00.000Z',
  status: 'processed',
  digitizedAt: '2026-03-10T08:05:00.000Z',
});

describe('cleanupWorkspaceDuplicates', () => {
  it('renames same-named Drive files and updates profile filenames by file ID', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10' },
      { id: 'file-2', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11' },
    ];
    let profile = createProfile([
      { ...makeSource('file-1'), fileName: 'report.pdf' },
      { ...makeSource('file-2'), fileName: 'report.pdf' },
    ]);
    const renameFile = vi.fn(async (_member, fileId: string, desiredName: string) => {
      expect(desiredName).toBe('report.pdf');
      return { ...rawFiles.find((file) => file.id === fileId)!, name: 'report (1).pdf' };
    });

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, updated) => {
        profile = updated;
        return updated;
      },
      async () => rawFiles,
      async () => undefined,
      undefined,
      undefined,
      renameFile,
    );

    expect(result.renamedRawFiles).toBe(1);
    expect(renameFile).toHaveBeenCalledTimes(1);
    expect(profile.sources.find((source) => source.driveFileId === 'file-2')?.fileName)
      .toBe('report (1).pdf');
  });

  it('does not delete files that only share a name and size', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', size: '100', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', size: '100', md5Checksum: 'b'.repeat(32) },
    ];
    const deleteFile = vi.fn();

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => createProfile([makeSource('file-1')]),
      async (_fileId, profile) => profile,
      async () => rawFiles,
      deleteFile,
    );

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('retains a supplementary vitals image when document and structured containment are unknown', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'checkup.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', size: '100', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'vitals.jpg', mimeType: 'image/jpeg', createdTime: '2026-03-10', size: '80', md5Checksum: 'b'.repeat(32) },
    ];
    const profile = createProfile([
      {
        ...makeSource('file-1'),
        fileName: 'checkup.pdf',
        contentIndexComplete: true,
        contentIndexPages: ['Hồ sơ khám sức khỏe tổng quát. Xét nghiệm glucose và cholesterol trong giới hạn tham chiếu.'],
      },
      {
        ...makeSource('file-2'),
        fileName: 'vitals.jpg',
        mimeType: 'image/jpeg',
        contentIndexComplete: true,
        contentIndexPages: ['Đo sinh hiệu: huyết áp 115/75, mạch 72 lần/phút, SpO2 98%.'],
      },
    ]);
    profile.timeline[0].sourceFileName = 'checkup.pdf';
    profile.timeline[0].metrics = [{ name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' }];
    profile.timeline[0].additionalSources = [{ driveFileId: 'file-2', fileName: 'vitals.jpg' }];
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-vitals',
      sourceFileId: 'file-2',
      sourceFileName: 'vitals.jpg',
      additionalSources: undefined,
      metrics: [],
      physicalExam: { bp_mmHg: '115/75', pulse_bpm: 72, spo2_percent: 98 },
    });
    const deleteFile = vi.fn();

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => rawFiles,
      deleteFile,
    );

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('retains both originals when OCR text only partially overlaps', async () => {
    const sharedText = 'Kết quả khám sức khỏe định kỳ của bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. ' +
      'Bác sĩ ghi nhận thông tin cơ sở y tế, xét nghiệm máu, nước tiểu, khoảng tham chiếu, tình trạng sức khỏe và hướng dẫn theo dõi.';
    const profile = createProfile([
      {
        ...makeSource('file-1'),
        contentIndexComplete: true,
        contentIndexPages: [`${sharedText} Phần bổ sung A ghi nhận chỉ số men gan và kết quả siêu âm ổ bụng.`],
      },
      {
        ...makeSource('file-2'),
        contentIndexComplete: true,
        contentIndexPages: [`${sharedText} Phần bổ sung B ghi nhận huyết áp, nhịp tim và lịch tái khám.`],
      },
    ]);
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-2',
      sourceFileId: 'file-2',
      sourceFileName: 'report.pdf',
    });
    const deleteFile = vi.fn();

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => [
        { id: 'file-1', name: 'report-a.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
        { id: 'file-2', name: 'report-b.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'b'.repeat(32) },
      ],
      deleteFile,
    );

    expect(deleteFile).not.toHaveBeenCalled();
    expect(profile.sources.every((source) => !source.rawDeletedAt)).toBe(true);
  });

  it('does not trash lab reports that share boilerplate but have different dates and results', async () => {
    const sharedBoilerplate = Array.from({ length: 1500 }, (_, index) => `recordfield${index}`).join(' ');
    const profile = createProfile([
      {
        ...makeSource('file-report-a'),
        fileName: 'report-a.pdf',
        contentIndexComplete: true,
        contentIndexPages: [
          `${sharedBoilerplate}Ngày lấy mẫu 14/06/2026. Uric acid 350 umol/L Creatinin 78 umol/L eGFR 95.`,
        ],
      },
      {
        ...makeSource('file-report-b'),
        fileName: 'report-b.pdf',
        contentIndexComplete: true,
        contentIndexPages: [
          `${sharedBoilerplate}Ngày lấy mẫu 10/08/2026. Uric acid 317 umol/L TSH 2.4 FT4 1.2 FT3 3.8.`,
        ],
      },
    ]);
    profile.timeline[0].sourceFileId = 'file-report-a';
    profile.timeline[0].sourceFileName = 'report-a.pdf';
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-report-b',
      sourceFileId: 'file-report-b',
      sourceFileName: 'report-b.pdf',
    });
    const deleteFile = vi.fn();

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => [
        { id: 'file-report-a', name: 'report-a.pdf', mimeType: 'application/pdf', createdTime: '2026-06-14', md5Checksum: 'a'.repeat(32) },
        { id: 'file-report-b', name: 'report-b.pdf', mimeType: 'application/pdf', createdTime: '2026-08-10', md5Checksum: 'b'.repeat(32) },
      ],
      deleteFile,
    );

    expect(result.deletedRawFiles).toBe(0);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(profile.sources.every((source) => !source.rawDeletedAt)).toBe(true);
  });

  it('keeps an OCR-contained source when its structured event date differs', async () => {
    const sharedText = 'Phiếu kết quả xét nghiệm tổng quát của bệnh nhân Nguyễn Văn An gồm glucose, creatinin, huyết áp, chẩn đoán và hướng dẫn theo dõi.';
    const profile = createProfile([
      {
        ...makeSource('file-parent'),
        fileName: 'parent.pdf',
        contentIndexComplete: true,
        contentIndexPages: [`${sharedText} Nội dung bổ sung của hồ sơ tổng quát và các kết quả chi tiết khác.`],
      },
      {
        ...makeSource('file-child'),
        fileName: 'child.pdf',
        contentIndexComplete: true,
        contentIndexPages: [sharedText],
      },
    ]);
    profile.timeline[0] = {
      ...profile.timeline[0],
      sourceFileId: 'file-parent',
      sourceFileName: 'parent.pdf',
      title: 'Kết quả xét nghiệm tổng quát',
      date: '2026-03-10',
      metrics: [{ name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' }],
    };
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-child',
      sourceFileId: 'file-child',
      sourceFileName: 'child.pdf',
      date: '2026-03-11',
    });
    const deleteFile = vi.fn();

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => [
        { id: 'file-parent', name: 'parent.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
        { id: 'file-child', name: 'child.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'b'.repeat(32) },
      ],
      deleteFile,
    );

    expect(result.deletedRawFiles).toBe(0);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(profile.sources.every((source) => !source.rawDeletedAt)).toBe(true);
  });

  it('does not delete a child when the parent OCR index omits source pages', async () => {
    const sharedText = 'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. ' +
      'Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít; bác sĩ hướng dẫn theo dõi.';
    const profile = createProfile([
      {
        ...makeSource('file-parent'),
        totalPages: 2,
        processedPages: 2,
        contentIndexComplete: true,
        contentIndexPages: [`${sharedText} Nội dung bổ sung của trang đầu.`],
      },
      {
        ...makeSource('file-child'),
        totalPages: 1,
        processedPages: 1,
        contentIndexComplete: true,
        contentIndexPages: [sharedText],
      },
    ]);
    profile.timeline[0].sourceFileId = 'file-parent';
    profile.timeline[0].sourceFileName = 'parent.pdf';
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-child',
      sourceFileId: 'file-child',
      sourceFileName: 'child.pdf',
    });
    const deleteFile = vi.fn();

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => [
        { id: 'file-parent', name: 'parent.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
        { id: 'file-child', name: 'child.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'b'.repeat(32) },
      ],
      deleteFile,
    );

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('trashes exact checksum duplicates only after the canonical OCR result is saved', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', size: '100', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'copy.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', size: '100', md5Checksum: 'a'.repeat(32) },
    ];
    const profile = createProfile([makeSource('file-1'), { ...makeSource('file-2'), fileName: 'copy.pdf' }]);
    const saveProfile = vi.fn(async (_fileId: string, value: HealthProfile) => value);
    const deleteFile = vi.fn(async () => undefined);

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      saveProfile,
      async () => rawFiles,
      deleteFile,
    );

    expect(deleteFile).toHaveBeenCalledWith('file-2');
    expect(saveProfile.mock.calls[0][1].timeline[0].sourceFileId).toBe('file-1');
    expect(saveProfile.mock.calls.at(-1)?.[1].sources.find((source) => source.driveFileId === 'file-2')?.rawDeletedAt)
      .toBeTruthy();
  });

  it('reports cleanup failures instead of returning a success-shaped result', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'copy.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'a'.repeat(32) },
    ];
    const deleteFile = vi.fn(async () => {
      throw new Error('Drive unavailable');
    });

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => createProfile([makeSource('file-1'), { ...makeSource('file-2'), fileName: 'copy.pdf' }]),
      async (_fileId, value) => value,
      async () => rawFiles,
      deleteFile,
    );

    expect(result.errors).toBe(1);
    expect(result.deletedRawFiles).toBe(0);
  });

  it('preserves metadata when cleaning multiple checksum groups in one profile', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'first.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'first-copy.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'a'.repeat(32) },
      { id: 'file-3', name: 'second.pdf', mimeType: 'application/pdf', createdTime: '2026-03-12', md5Checksum: 'b'.repeat(32) },
      { id: 'file-4', name: 'second-copy.pdf', mimeType: 'application/pdf', createdTime: '2026-03-13', md5Checksum: 'b'.repeat(32) },
    ];
    const profile = createProfile([
      makeSource('file-1'),
      { ...makeSource('file-2'), fileName: 'first-copy.pdf' },
      { ...makeSource('file-3'), fileName: 'second.pdf' },
      { ...makeSource('file-4'), fileName: 'second-copy.pdf' },
    ]);
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-2',
      sourceFileId: 'file-3',
      sourceFileName: 'second.pdf',
    });
    let savedProfile = profile;
    const deleteFile = vi.fn(async () => undefined);

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => savedProfile,
      async (_fileId, value) => {
        savedProfile = value;
        return value;
      },
      async () => rawFiles,
      deleteFile,
    );

    expect(deleteFile).toHaveBeenCalledTimes(2);
    expect(savedProfile.sources.find((source) => source.driveFileId === 'file-2')?.rawDeletedAt).toBeTruthy();
    expect(savedProfile.sources.find((source) => source.driveFileId === 'file-4')?.rawDeletedAt).toBeTruthy();
    expect(savedProfile.sources.find((source) => source.driveFileId === 'file-1')?.sourceContributions)
      .toEqual(expect.arrayContaining([expect.objectContaining({ fileName: 'first-copy.pdf' })]));
    expect(savedProfile.sources.find((source) => source.driveFileId === 'file-3')?.sourceContributions)
      .toEqual(expect.arrayContaining([expect.objectContaining({ fileName: 'second-copy.pdf' })]));
  });

  it('does not trash a duplicate when the provenance save is pending', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-1', name: 'report.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
      { id: 'file-2', name: 'copy.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'a'.repeat(32) },
    ];
    const pendingProfile = { ...createProfile([makeSource('file-1')]), syncPending: true };
    const deleteFile = vi.fn();

    await cleanupWorkspaceDuplicates(
      workspace,
      async () => createProfile([makeSource('file-1'), { ...makeSource('file-2'), fileName: 'copy.pdf' }]),
      async () => pendingProfile,
      async () => rawFiles,
      deleteFile,
    );

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it('keeps OCR-contained sources retryable when Drive denies deletion', async () => {
    const sharedText = 'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. ' +
      'Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít; bác sĩ hướng dẫn theo dõi.';
    let profile = createProfile([
      {
        ...makeSource('file-parent'),
        totalPages: 1,
        processedPages: 1,
        contentIndexComplete: true,
        contentIndexPages: [`${sharedText} Nội dung bổ sung của tài liệu đầy đủ hơn.`],
      },
      {
        ...makeSource('file-child'),
        totalPages: 1,
        processedPages: 1,
        contentIndexComplete: true,
        contentIndexPages: [sharedText],
      },
    ]);
    profile.timeline[0].sourceFileId = 'file-parent';
    profile.timeline[0].sourceFileName = 'parent.pdf';
    profile.timeline.push({
      ...profile.timeline[0],
      id: 'event-child',
      sourceFileId: 'file-child',
      sourceFileName: 'child.pdf',
    });
    const saveProfile = vi.fn(async (_fileId: string, value: HealthProfile) => {
      profile = value;
      return value;
    });
    const rawFiles: DriveFile[] = [
      { id: 'file-parent', name: 'parent.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'a'.repeat(32) },
      { id: 'file-child', name: 'child.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'b'.repeat(32) },
    ];

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      saveProfile,
      async () => rawFiles,
      async () => 'permission_denied',
    );

    const childSource = profile.sources.find((source) => source.driveFileId === 'file-child');
    expect(result.errors).toBe(1);
    expect(result.deletedRawFiles).toBe(0);
    expect(childSource?.rawDeletedAt).toBeUndefined();
    expect(childSource?.mergedIntoFileId).toBeUndefined();
    expect(profile.sources.find((source) => source.driveFileId === 'file-parent')?.sourceContributions)
      .toEqual(expect.arrayContaining([expect.objectContaining({ sourceDriveFileId: 'file-child' })]));
    expect(saveProfile).toHaveBeenCalledTimes(1);
  });

  it('merges events with structured containment but preserves raw when OCR text cannot prove file containment', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-lab', name: 'xet-nghiem-08-06.pdf', mimeType: 'application/pdf', createdTime: '2026-06-08T10:00:00Z', md5Checksum: 'c'.repeat(32) },
      { id: 'file-checkup', name: 'ho-so-2026.pdf', mimeType: 'application/pdf', createdTime: '2026-06-11T10:00:00Z', md5Checksum: 'd'.repeat(32) },
    ];
    const sharedMetrics = [
      { name: 'HBsAb định lượng', value: 1000, unit: 'IU/L' },
      { name: 'Định lượng Acid Uric', value: 933.88, unit: 'µmol/L' },
      { name: 'Định lượng HDL-C', value: 0.99, unit: 'mmol/L' },
      { name: 'PRO (Nước tiểu)', value: 0.15, unit: 'G/L' },
    ];
    const labEvent: HealthEvent = {
      id: 'ev-lab',
      sourceFileId: 'file-lab',
      sourceFileName: 'xet-nghiem-08-06.pdf',
      type: 'test_result',
      title: 'Phiếu kết quả xét nghiệm tổng quát',
      date: '2026-06-08',
      facility: 'Bệnh Viện Đại Học Y Dược TP.HCM - Phòng Khám Bệnh Viện Đại Học Y Dược 1',
      diagnoses: ['Z00.0 - Khám sức khỏe tổng quát'],
      medications: [],
      metrics: sharedMetrics,
      recordedAt: '2026-06-08T12:00:00.000Z',
    };
    const checkupEvent: HealthEvent = {
      id: 'ev-checkup',
      sourceFileId: 'file-checkup',
      sourceFileName: 'ho-so-2026.pdf',
      type: 'comprehensive_exam',
      title: 'Hồ sơ sức khỏe định kỳ năm 2026',
      date: '2026-06-11',
      facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
      diagnoses: ['Tăng acid uric máu', 'Đạm niệu (+)', 'Nang giáp keo hai thùy'],
      medications: [],
      metrics: [
        { name: 'HBsAb định lượng', value: 1000, unit: 'IU/L' },
        { name: 'Định lượng Acid Uric', value: 933.88, unit: 'µmol/L' },
        { name: 'Định lượng HDL-C', value: 0.99, unit: 'mmol/L' },
        { name: 'Tổng phân tích nước tiểu – PRO', value: 0.15, unit: 'G/L' },
        { name: 'Định lượng Glucose', value: 5.2, unit: 'mmol/L' },
      ],
      imagingResults: [{ modality: 'Siêu âm tuyến giáp', findings: 'Nang keo', conclusion: 'TIRADS 1' }],
      recordedAt: '2026-06-11T15:00:00.000Z',
    };
    let savedProfile: HealthProfile = {
      schemaVersion: 2,
      member,
      timeline: [labEvent, checkupEvent],
      sources: [
        { ...makeSource('file-lab'), fileName: 'xet-nghiem-08-06.pdf' },
        { ...makeSource('file-checkup'), fileName: 'ho-so-2026.pdf' },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: labEvent.recordedAt,
      updatedAt: checkupEvent.recordedAt,
    };
    const deleteFile = vi.fn(async () => undefined);

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => savedProfile,
      async (_fileId, value) => {
        savedProfile = value;
        return value;
      },
      async () => rawFiles,
      deleteFile,
    );

    expect(result.deletedRawFiles).toBe(0);
    expect(result.mergedEvents).toBe(1);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(savedProfile.timeline).toHaveLength(1);
    expect(savedProfile.timeline[0].type).toBe('comprehensive_exam');
    expect(savedProfile.timeline[0].title).toBe('Hồ sơ sức khỏe định kỳ năm 2026');
    expect(savedProfile.timeline[0].date).toBe('2026-06-11');
    expect(savedProfile.timeline[0].additionalSources?.map((s) => s.driveFileId)).toEqual(['file-lab']);
    expect(savedProfile.sources.find((s) => s.driveFileId === 'file-lab')?.rawDeletedAt).toBeUndefined();
  });

  it('merges same-day lab and prescription events, records deletedEvents tombstones, and prevents resurrection on Drive profile merge', async () => {
    const rawFiles: DriveFile[] = [
      { id: 'file-lab', name: 'lab-0902.jpg', mimeType: 'image/jpeg', createdTime: '2026-02-09T07:30:00Z', md5Checksum: 'e'.repeat(32) },
      { id: 'file-rx', name: 'rx-0902.jpg', mimeType: 'image/jpeg', createdTime: '2026-02-09T07:37:00Z', md5Checksum: 'f'.repeat(32) },
    ];
    const sharedMetrics = [
      { name: 'Định lượng HbA1c', value: 6.1, unit: '%' },
      { name: 'Định lượng Glucose', value: 6.33, unit: 'mmol/L' },
    ];
    const labEvent: HealthEvent = {
      id: 'ev-lab-split',
      sourceFileId: 'file-lab',
      sourceFileName: 'lab-0902.jpg',
      type: 'test_result',
      title: 'Phiếu kết quả xét nghiệm',
      date: '2026-02-09',
      facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
      doctorName: 'BS. Đặng Đồng Quốc Chí',
      diagnoses: ['E11 - Bệnh đái tháo đường không phụ thuộc insulin', 'I10 - Bệnh tăng huyết áp vô căn (nguyên phát)'],
      medications: [],
      metrics: sharedMetrics,
      recordedAt: '2026-02-09T07:35:00.000Z',
    };
    const rxEvent: HealthEvent = {
      id: 'ev-rx-main',
      sourceFileId: 'file-rx',
      sourceFileName: 'rx-0902.jpg',
      type: 'prescription',
      title: 'Đơn thuốc',
      date: '2026-02-09',
      facility: 'Bệnh viện Đại học Y Dược TP.HCM - Phòng khám Bệnh viện Đại học Y Dược 1',
      doctorName: 'BS. ThS.BS. Đặng Đồng Quốc Chí',
      diagnoses: ['I10 - Bệnh tăng huyết áp vô căn (nguyên phát)', 'E11 - Bệnh đái tháo đường không phụ thuộc insulin', 'E78.2 - Tăng lipid máu hỗn hợp'],
      medications: [{ name: 'METFORMIN HCL 850/SITAGLIPTIN 50', dosage: '50mg+850mg' }],
      metrics: sharedMetrics,
      nextFollowUp: '2026-05-09',
      recordedAt: '2026-02-09T07:40:00.000Z',
    };
    const remoteStaleProfile: HealthProfile = {
      schemaVersion: 2,
      member,
      timeline: [labEvent, rxEvent],
      sources: [
        { ...makeSource('file-lab'), fileName: 'lab-0902.jpg', fileHash: '1'.repeat(64) },
        {
          ...makeSource('file-rx'),
          fileName: 'rx-0902.jpg',
          fileHash: '2'.repeat(64),
          sourceContributions: [
            {
              fileName: 'lab-0902.jpg',
              fileHash: '1'.repeat(64),
              hashAlgorithm: 'sha256',
              uploadedAt: '2026-02-09T07:35:00.000Z',
              disposition: 'included',
              reason: 'Nội dung nằm trọn trong bản đầy đủ hơn',
              mergedIntoEventId: 'ev-lab-split',
            },
          ],
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: labEvent.recordedAt,
      updatedAt: rxEvent.recordedAt,
    };

    let currentProfile = remoteStaleProfile;
    const deleteFile = vi.fn(async () => undefined);

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => currentProfile,
      async (_fileId, incoming) => {
        // Mô phỏng hành vi saveHealthProfileRemote: luôn merge với bản cũ nhất trên Drive!
        currentProfile = mergeHealthProfiles(remoteStaleProfile, incoming);
        return currentProfile;
      },
      async () => rawFiles,
      deleteFile,
    );

    expect(result.mergedEvents).toBeGreaterThanOrEqual(1);
    expect(currentProfile.timeline).toHaveLength(1);
    expect(currentProfile.timeline[0].id).toBe('ev-rx-main');
    expect(currentProfile.timeline[0].type).toBe('prescription');
    expect(currentProfile.deletedEvents?.map((t) => t.id)).toContain('ev-lab-split');
    expect(
      currentProfile.sources.find((s) => s.driveFileId === 'file-rx')?.sourceContributions?.[0]?.mergedIntoEventId,
    ).toBe('ev-rx-main');
  });

  it.each([
    { orderLabel: 'fuller source first', sourceOrder: ['file-full', 'file-sub'] },
    { orderLabel: 'fuller source later', sourceOrder: ['file-sub', 'file-full'] },
  ])('cleans the contained source regardless of source order ($orderLabel)', async ({ sourceOrder }) => {
    const rawFiles: DriveFile[] = [
      { id: 'file-full', name: 'full.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', size: '200', md5Checksum: 'a'.repeat(32) },
      { id: 'file-sub', name: 'sub.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', size: '100', md5Checksum: 'b'.repeat(32) },
    ];
    const fullSource = {
      ...makeSource('file-full'),
      fileName: 'full.pdf',
      fileHash: 'a'.repeat(64),
      contentIndexComplete: true,
      contentIndexPages: [
        'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít. Bác sĩ kết luận sức khỏe ổn định, kê đơn thuốc và hẹn tái khám sau sáu tháng.',
      ],
    };
    const subSource = {
      ...makeSource('file-sub'),
      fileName: 'sub.pdf',
      fileHash: 'b'.repeat(64),
      contentIndexComplete: true,
      contentIndexPages: [
        'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít.',
      ],
    };
    let profile = createProfile(
      sourceOrder[0] === 'file-full' ? [fullSource, subSource] : [subSource, fullSource],
    );
    profile.timeline = [
      {
        ...profile.timeline[0],
        id: 'event-sub',
        sourceFileId: 'file-sub',
        sourceFileName: 'sub.pdf',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        metrics: [
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' },
          { name: 'HbA1c', standardKey: 'HBA1C', value: 5.4, unit: '%' },
        ],
      },
      {
        ...profile.timeline[0],
        id: 'event-full',
        sourceFileId: 'file-full',
        sourceFileName: 'full.pdf',
        type: 'comprehensive_exam',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        diagnoses: ['Khám sức khỏe tổng quát'],
        metrics: [
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' },
          { name: 'HbA1c', standardKey: 'HBA1C', value: 5.4, unit: '%' },
          { name: 'Acid Uric', standardKey: 'ACID_URIC', value: 380, unit: 'µmol/L' },
        ],
        recordedAt: '2026-03-10T09:00:00.000Z',
      },
    ];

    const deleteFile = vi.fn(async () => 'trashed' as const);
    const restoreFile = vi.fn();

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, updated) => {
        profile = updated;
        return updated;
      },
      async () => rawFiles,
      deleteFile,
      restoreFile,
    );

    expect(result.deletedRawFiles).toBe(1);
    expect(deleteFile).toHaveBeenCalledWith('file-sub');
    expect(restoreFile).not.toHaveBeenCalled();
    const mergedSub = profile.sources.find((s) => s.driveFileId === 'file-sub');
    expect(mergedSub).toMatchObject({
      mergedIntoFileId: 'file-full',
      mergedDisposition: 'included',
      rawDeletedAt: expect.any(String),
    });
    expect(profile.sources.find((s) => s.driveFileId === 'file-full')?.sourceContributions)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({
          sourceDriveFileId: 'file-sub',
          disposition: 'included',
        }),
      ]));
  });

  it('retries cleanup for a previously contained source after Drive access is restored', async () => {
    const contribution = {
      fileName: 'sub.pdf',
      fileHash: 'b'.repeat(64),
      hashAlgorithm: 'sha256' as const,
      uploadedAt: '2026-03-10T08:00:00.000Z',
      disposition: 'included' as const,
      reason: 'Nội dung nằm trọn trong tài liệu đầy đủ hơn',
      sourceDriveFileId: 'file-sub',
    };
    let profile = createProfile([
      {
        ...makeSource('file-full'),
        fileName: 'full.pdf',
        sourceContributions: [contribution],
        contentIndexComplete: true,
        contentIndexPages: [
          'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít. Kết luận sức khỏe ổn định.',
        ],
      },
      {
        ...makeSource('file-sub'),
        fileName: 'sub.pdf',
        mergedIntoFileId: 'file-full',
        mergedIntoFileName: 'full.pdf',
        mergedDisposition: 'included',
        mergedReason: contribution.reason,
        contentIndexComplete: true,
        contentIndexPages: [
          'Phiếu khám tổng quát bệnh nhân Nguyễn Văn An ngày 10 tháng 3 năm 2026. Glucose 5.2 mmol/L HbA1c 5.4 phần trăm Creatinin 78 micromol trên lít.',
        ],
      },
    ]);
    profile.timeline[0] = {
      ...profile.timeline[0],
      sourceFileId: 'file-full',
      sourceFileName: 'full.pdf',
      additionalSources: [{ driveFileId: 'file-sub', fileName: 'sub.pdf' }],
    };
    const rawFiles: DriveFile[] = [
      { id: 'file-full', name: 'full.pdf', mimeType: 'application/pdf', createdTime: '2026-03-11', md5Checksum: 'a'.repeat(32) },
      { id: 'file-sub', name: 'sub.pdf', mimeType: 'application/pdf', createdTime: '2026-03-10', md5Checksum: 'b'.repeat(32) },
    ];
    const deleteFile = vi.fn(async () => 'trashed' as const);

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, updated) => {
        profile = updated;
        return updated;
      },
      async () => rawFiles,
      deleteFile,
    );

    expect(result.deletedRawFiles).toBe(1);
    expect(deleteFile).toHaveBeenCalledExactlyOnceWith('file-sub');
    expect(profile.sources.find((source) => source.driveFileId === 'file-sub')?.rawDeletedAt).toBeTruthy();
  });

  it('does not retry cleanup of a previously merged source when its OCR evidence conflicts', async () => {
    const contribution = {
      fileName: 'sub.pdf',
      fileHash: 'b'.repeat(64),
      hashAlgorithm: 'sha256' as const,
      uploadedAt: '2026-03-10T08:00:00.000Z',
      disposition: 'included' as const,
      reason: 'Nội dung nằm trọn trong tài liệu đầy đủ hơn',
      sourceDriveFileId: 'file-sub',
    };
    const sharedBoilerplate = Array.from({ length: 1500 }, (_, index) => `recordfield${index}`).join(' ');
    const profile = createProfile([
      {
        ...makeSource('file-full'),
        fileName: 'full.pdf',
        sourceContributions: [contribution],
        contentIndexComplete: true,
        contentIndexPages: [
          `${sharedBoilerplate} Ngày lấy mẫu 10/08/2026 Uric acid 317 TSH 2.4 FT4 1.2 FT3 3.8`,
        ],
      },
      {
        ...makeSource('file-sub'),
        fileName: 'sub.pdf',
        mergedIntoFileId: 'file-full',
        mergedIntoFileName: 'full.pdf',
        mergedDisposition: 'included',
        mergedReason: contribution.reason,
        contentIndexComplete: true,
        contentIndexPages: [
          `${sharedBoilerplate} Ngày lấy mẫu 14/06/2026 Uric acid 350 Creatinin 78 eGFR 95`,
        ],
      },
    ]);
    profile.timeline[0] = {
      ...profile.timeline[0],
      sourceFileId: 'file-full',
      sourceFileName: 'full.pdf',
      additionalSources: [{ driveFileId: 'file-sub', fileName: 'sub.pdf' }],
    };
    const deleteFile = vi.fn();

    const result = await cleanupWorkspaceDuplicates(
      workspace,
      async () => profile,
      async (_fileId, value) => value,
      async () => [
        { id: 'file-full', name: 'full.pdf', mimeType: 'application/pdf', createdTime: '2026-08-10', md5Checksum: 'a'.repeat(32) },
        { id: 'file-sub', name: 'sub.pdf', mimeType: 'application/pdf', createdTime: '2026-06-14', md5Checksum: 'b'.repeat(32) },
      ],
      deleteFile,
    );

    expect(result.deletedRawFiles).toBe(0);
    expect(deleteFile).not.toHaveBeenCalled();
    expect(profile.sources.find((source) => source.driveFileId === 'file-sub')?.rawDeletedAt).toBeUndefined();
  });
});

