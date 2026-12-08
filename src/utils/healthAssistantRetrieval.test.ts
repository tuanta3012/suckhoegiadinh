import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import {
  findRelevantUnindexedHealthSources,
  retrieveHealthAssistantEvidence,
} from './healthAssistantRetrieval';
import { createHealthProfile } from './healthProfile';

function makeProfile(id: string, name: string): { member: FamilyMember; profile: HealthProfile } {
  const member = { id, name } as FamilyMember;
  return { member, profile: createHealthProfile(member) };
}

describe('healthAssistantRetrieval', () => {
  it('finds details in older event fields and arbitrary nested JSON values', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'old-event',
      sourceFileId: 'old-file',
      sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
      type: 'test_result',
      title: 'Kết quả mô bệnh học',
      date: '2024-01-03',
      diagnoses: [],
      medications: [],
      metrics: [],
      extractedData: {
        'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
      },
      recordedAt: '2024-01-03T08:00:00.000Z',
    }];
    (entry.profile as HealthProfile & { assistantPrivateNotes: Record<string, string> })
      .assistantPrivateNotes = {
        customField: 'Ngừng thuốc do phát ban sau liều đầu tiên',
    };

    const evidence = retrieveHealthAssistantEvidence(
      'Kết luận mô bệnh học và phát ban sau uống thuốc là gì?',
      [entry],
    );

    expect(evidence.some((item) => item.excerpt.includes('nghịch sản độ thấp'))).toBe(true);
    expect(evidence.some((item) => item.excerpt.includes('phát ban sau liều đầu tiên'))).toBe(true);
  });

  it('retrieves OCR pages through event additionalSources and identifies the original document', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'summary-file',
      sourceFileName: 'phieu-kham.pdf',
      additionalSources: [{ driveFileId: 'pathology-file', fileName: 'ket-qua-mo-benh-hoc.pdf' }],
      type: 'test_result',
      title: 'Khám và sinh thiết',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = [{
      driveFileId: 'pathology-file',
      fileName: 'ket-qua-mo-benh-hoc.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-28T08:00:00.000Z',
      status: 'processed',
      totalPages: 1,
      processedPages: 1,
      contentIndexPages: [
        'Kết luận: viêm niêm mạc dạ dày mạn tính, teo tuyến mức độ nặng và chuyển sản ruột nặng; không thấy nghịch sản hoặc ung thư.',
      ],
      contentIndexComplete: true,
    }];

    const evidence = retrieveHealthAssistantEvidence(
      'Chuyển sản ruột và có ung thư không?',
      [entry],
    );
    const pathology = evidence.find((item) => item.sourceType === 'document');

    expect(pathology).toMatchObject({
      memberName: 'Vũ Thị Tú Anh',
      sourceTitle: 'ket-qua-mo-benh-hoc.pdf',
      date: '2026-11-27',
      completeness: 'complete',
    });
    expect(pathology?.excerpt).toContain('không thấy nghịch sản hoặc ung thư');
  });

  it('keeps cross-member evidence associated with the matching profile', () => {
    const selected = makeProfile('m1', 'Vũ Thị Tú Anh');
    const family = makeProfile('m2', 'Nguyễn Văn Tuấn');
    family.profile.summary.narrative = 'Dị ứng aspirin đã được ghi nhận.';

    const evidence = retrieveHealthAssistantEvidence(
      'Thành viên Nguyễn Văn Tuấn dị ứng thuốc gì?',
      [selected, family],
    );

    expect(evidence.some((item) =>
      item.memberName === 'Nguyễn Văn Tuấn' && item.excerpt.includes('Dị ứng aspirin'),
    )).toBe(true);
    expect(evidence.some((item) =>
      item.memberName === 'Vũ Thị Tú Anh' && item.excerpt.includes('Dị ứng aspirin'),
    )).toBe(false);
  });

  it('only proposes OCR fallback for unindexed documents relevant to the question', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'visit-file',
      sourceFileName: 'phieu-kham-da-day.pdf',
      additionalSources: [{ driveFileId: 'source-1', fileName: 'ket-qua-mo-benh-hoc.pdf' }],
      type: 'test_result',
      title: 'Sinh thiết dạ dày',
      date: '2026-11-27',
      diagnoses: ['Viêm dạ dày'],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = [
      {
        driveFileId: 'source-1',
        fileName: 'ket-qua-mo-benh-hoc.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-11-28T08:00:00.000Z',
        status: 'pending',
      },
      {
        driveFileId: 'source-2',
        fileName: 'don-thuoc-tim-mach.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-11-28T08:00:00.000Z',
        status: 'pending',
      },
    ];

    const candidates = findRelevantUnindexedHealthSources(
      'Kết quả sinh thiết dạ dày',
      [entry],
    );

    expect(candidates.map((item) => item.source.driveFileId)).toEqual(['source-1']);
  });
});
