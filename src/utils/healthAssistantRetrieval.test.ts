import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import {
  SEARCH_INDEX_SCHEMA_VERSION,
  ensureHealthAssistantSearchIndex,
  findRelevantUnindexedHealthSources,
  retrieveAssistantMatchedEvents,
  retrieveHealthAssistantEvidence,
  retrieveRelevantHealthEvents,
  sanitizeHealthEventForAssistant,
} from './healthAssistantRetrieval';
import { createHealthProfile } from './healthProfile';

function makeProfile(id: string, name: string): { member: FamilyMember; profile: HealthProfile } {
  const member = { id, name } as FamilyMember;
  return { member, profile: createHealthProfile(member) };
}

describe('healthAssistantRetrieval', () => {
  it('bounds large matched events while retaining source references for chat verification', () => {
    const event = {
      id: 'event-1',
      sourceFileId: 'drive-source-id',
      sourceFileName: 'ket-qua-xet-nghiem.pdf',
      additionalSources: [{ driveFileId: 'additional-source-id', fileName: 'phu-luc.pdf' }],
      type: 'test_result' as const,
      title: 'Kết quả Ferritin',
      date: '2026-11-27',
      documentIssuedDate: '2026-11-28',
      diagnoses: ['Thiếu sắt'],
      medications: [],
      metrics: [{ name: 'Ferritin', value: 8, unit: 'ng/mL', refRange: '15–150 ng/mL', status: 'warning_low' as const }],
      notes: 'Ghi chú dài '.repeat(2_000),
      extractedData: Object.fromEntries(
        Array.from({ length: 60 }, (_, index) => [`field_${index}`, 'Chi tiết xét nghiệm '.repeat(80)]),
      ),
      recordedAt: '2026-11-28T08:00:00.000Z',
    };

    const sanitized = sanitizeHealthEventForAssistant(event);
    const serialized = JSON.stringify(sanitized);

    expect(serialized.length).toBeLessThanOrEqual(5_500);
    expect(sanitized).toMatchObject({
      sourceFileId: 'drive-source-id',
      sourceFileName: 'ket-qua-xet-nghiem.pdf',
      additionalSources: [{ driveFileId: 'additional-source-id', fileName: 'phu-luc.pdf' }],
      documentIssuedDate: '2026-11-28',
    });
  });

  it('selects only topic-relevant measurements for voice lookup', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'source-1',
      sourceFileName: 'ket-qua-xet-nghiem.pdf',
      type: 'test_result',
      title: 'Kết quả xét nghiệm',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [
        { name: 'Ferritin', value: 8, unit: 'ng/mL', status: 'warning_low' },
        { name: 'Glucose', value: 5.2, unit: 'mmol/L', status: 'normal' },
      ],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];

    const voiceDetails = retrieveAssistantMatchedEvents('Ferritin bao nhiêu?', [entry], 'voice');
    const chatDetails = retrieveAssistantMatchedEvents('Ferritin bao nhiêu?', [entry], 'chat');

    expect(voiceDetails[0].metrics).toEqual([
      expect.objectContaining({ name: 'Ferritin', value: 8, unit: 'ng/mL' }),
    ]);
    expect(JSON.stringify(voiceDetails)).not.toContain('Glucose');
    expect(chatDetails[0]).toMatchObject({
      sourceFileId: 'source-1',
      sourceFileName: 'ket-qua-xet-nghiem.pdf',
      metrics: expect.arrayContaining([expect.objectContaining({ name: 'Glucose' })]),
    });
  });

  it('does not substitute unrelated abnormal measurements for a missing voice topic', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'source-1',
      sourceFileName: 'vitamin-d.pdf',
      type: 'test_result',
      title: 'Kết quả Vitamin D',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [
        { name: 'Ferritin', value: 8, unit: 'ng/mL', status: 'warning_low' },
        { name: 'Huyết áp', value: '160/100', unit: 'mmHg', status: 'warning_high' },
      ],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];

    const details = retrieveAssistantMatchedEvents('Vitamin D bao nhiêu?', [entry], 'voice');
    expect(details).toHaveLength(1);
    expect(details[0]).not.toHaveProperty('metrics');
  });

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

  it('returns the complete older JSON event selected by indexed field matches', () => {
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
        detail: { margin: 'Diện cắt chân không còn tổn thương.' },
      },
      notes: 'Theo dõi định kỳ.',
      recordedAt: '2024-01-03T08:00:00.000Z',
    }];

    const matches = retrieveRelevantHealthEvents(
      'Kết luận mô bệnh học nói gì về diện cắt?',
      [entry],
    );

    expect(matches).toHaveLength(1);
    expect(matches[0].event).toMatchObject({
      title: 'Kết quả mô bệnh học',
      sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
      extractedData: {
        'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
        detail: { margin: 'Diện cắt chân không còn tổn thương.' },
      },
      notes: 'Theo dõi định kỳ.',
    });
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

    const biopsyEvidence = retrieveHealthAssistantEvidence(
      'Kết quả sinh thiết có dấu hiệu ung thư không?',
      [entry],
    );
    expect(biopsyEvidence.find((item) => item.sourceType === 'document')?.excerpt)
      .toContain('không thấy nghịch sản hoặc ung thư');
  });

  it('prioritizes every matching original report linked to a named event over more general documents', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    const attachedSources = [
      {
        driveFileId: 'pathology-011',
        fileName: 'ket-qua-xet-nghiem-mo-benh-hoc-011226.pdf',
        text: 'Kết quả xét nghiệm mô bệnh học. Kết luận phiếu thứ nhất: chuyển sản ruột.',
      },
      {
        driveFileId: 'pathology-021',
        fileName: 'ket-qua-xet-nghiem-mo-benh-hoc-021226.pdf',
        text: 'Kết quả xét nghiệm mô bệnh học. Kết luận phiếu thứ hai: không thấy tế bào ác tính.',
      },
      ...Array.from({ length: 14 }, (_, index) => ({
        driveFileId: `procedure-${index}`,
        fileName: `phieu-thu-thuat-noi-soi-${index}-271126.pdf`,
        text: 'Phiếu thủ thuật nội soi tiêu hóa ngày 27/11/2026. Kết luận: đã thực hiện thủ thuật.',
      })),
    ];
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'visit-file',
      sourceFileName: 'phieu-kham.pdf',
      additionalSources: attachedSources.map(({ driveFileId, fileName }) => ({ driveFileId, fileName })),
      type: 'test_result',
      title: 'Nội soi tiêu hóa',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = attachedSources.map(({ driveFileId, fileName, text }) => ({
      driveFileId,
      fileName,
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-27T08:00:00.000Z',
      status: 'processed',
      contentIndexPages: [text],
      contentIndexComplete: true,
    }));

    const evidence = retrieveHealthAssistantEvidence(
      'Tìm đọc hai kết quả xét nghiệm mô bệnh học đính kèm sự kiện Nội soi tiêu hóa ngày 27/11/2026 và nêu kết luận từng phiếu.',
      [entry],
    );
    const reportTitles = evidence
      .filter((item) => item.sourceType === 'document')
      .map((item) => item.sourceTitle);

    expect(reportTitles).toContain('ket-qua-xet-nghiem-mo-benh-hoc-011226.pdf');
    expect(reportTitles).toContain('ket-qua-xet-nghiem-mo-benh-hoc-021226.pdf');
    expect(evidence.find((item) => item.sourceTitle === 'ket-qua-xet-nghiem-mo-benh-hoc-021226.pdf'))
      .toMatchObject({ eventTitle: 'Nội soi tiêu hóa', date: '2026-11-27' });
  });

  it('represents all seven distinct documents attached to a matching event', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    const attachedSources = Array.from({ length: 7 }, (_, index) => ({
      driveFileId: `source-${index + 1}`,
      fileName: `tai-lieu-noi-soi-${index + 1}.pdf`,
    }));
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'visit-file',
      sourceFileName: 'phieu-kham.pdf',
      additionalSources: attachedSources,
      type: 'test_result',
      title: 'Nội soi tiêu hóa',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = attachedSources.map(({ driveFileId, fileName }, index) => ({
      driveFileId,
      fileName,
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-27T08:00:00.000Z',
      status: 'processed',
      contentIndexPages: [`Tài liệu gốc ${index + 1}: kết quả của sự kiện Nội soi tiêu hóa.`],
      contentIndexComplete: true,
    }));

    const evidence = retrieveHealthAssistantEvidence(
      'Liệt kê tất cả tài liệu gốc đính kèm sự kiện Nội soi tiêu hóa ngày 27/11/2026.',
      [entry],
    );
    const representedTitles = evidence
      .filter((item) => item.sourceType === 'document')
      .map((item) => item.sourceTitle);

    expect(new Set(representedTitles).size).toBe(7);
    expect(representedTitles).toEqual(expect.arrayContaining(attachedSources.map(({ fileName }) => fileName)));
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

  it('resolves an unindexed primary event file by its indexed name and date', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'primary-pathology-file',
      sourceFileName: 'ket-qua-mo-benh-hoc-271126.pdf',
      type: 'test_result',
      title: 'Kết quả mô bệnh học',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = [];

    const candidates = findRelevantUnindexedHealthSources(
      'Đọc nội dung file kết quả mô bệnh học ngày 27/11/2026.',
      [entry],
    );

    expect(candidates.map((item) => item.source)).toEqual([
      expect.objectContaining({
        driveFileId: 'primary-pathology-file',
        fileName: 'ket-qua-mo-benh-hoc-271126.pdf',
      }),
    ]);
  });

  it('uses original contribution filenames and event links to find a merged source', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-1',
      sourceFileId: 'original-pathology-file',
      sourceFileName: 'ket-qua-mo-benh-hoc-271126.pdf',
      type: 'test_result',
      title: 'Kết quả mô bệnh học',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    entry.profile.sources = [{
      driveFileId: 'merged-file',
      fileName: 'merged-medical-record.pdf',
      mimeType: 'application/pdf',
      uploadedAt: '2026-11-27T08:00:00.000Z',
      status: 'pending',
      sourceContributions: [{
        fileName: 'ket-qua-mo-benh-hoc-271126.pdf',
        fileHash: 'hash',
        hashAlgorithm: 'sha256',
        uploadedAt: '2026-11-27T08:00:00.000Z',
        disposition: 'included',
        mergedIntoEventId: 'event-1',
        sourceDriveFileId: 'original-pathology-file',
      }],
    }];

    const candidates = findRelevantUnindexedHealthSources(
      'Đọc nội dung file kết quả mô bệnh học ngày 27/11/2026.',
      [entry],
    );

    expect(candidates.map((item) => item.source.driveFileId)).toEqual(['merged-file']);
  });

  it('matches single-character clinical tokens cleanly without false positives across unrelated text', () => {
    const entry = makeProfile('m1', 'Trương Minh An');
    entry.profile.summary.bloodType = 'O';
    entry.profile.timeline = [
      {
        id: 'event-k',
        sourceFileId: 'lab-k',
        sourceFileName: 'dien-giai-do.pdf',
        type: 'test_result',
        title: 'Xét nghiệm điện giải đồ',
        date: '2026-11-27',
        diagnoses: [],
        medications: [],
        metrics: [{ name: 'K', value: 4.1, unit: 'mmol/L', status: 'normal' }],
        recordedAt: '2026-11-27T08:00:00.000Z',
      },
      {
        id: 'event-other',
        sourceFileId: 'other-file',
        sourceFileName: 'kham-tong-quat.pdf',
        type: 'medical_report',
        title: 'Khám tổng quát',
        date: '2026-11-20',
        diagnoses: ['Khỏe mạnh'],
        medications: [],
        metrics: [{ name: 'Glucose', value: 5.0, unit: 'mmol/L', status: 'normal' }],
        recordedAt: '2026-11-20T08:00:00.000Z',
      },
    ];

    const voiceK = retrieveAssistantMatchedEvents('Chỉ số K của An bao nhiêu?', [entry], 'voice');
    expect(voiceK[0].metrics).toEqual([expect.objectContaining({ name: 'K', value: 4.1 })]);

    const evidenceO = retrieveHealthAssistantEvidence('Nhóm máu O của An', [entry]);
    expect(evidenceO.some((item) => item.excerpt === 'O')).toBe(true);
  });

  it('retains imaging results, vaccinations, hospitalization, vitals, and pathology extractedData in voice lookup summaries', () => {
    const entry = makeProfile('m1', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [
      {
        id: 'event-img',
        sourceFileId: 'img-1',
        sourceFileName: 'sieu-am-tuyen-giap.pdf',
        type: 'imaging',
        title: 'Siêu âm tuyến giáp và nội trú',
        date: '2026-11-28',
        facility: 'Bệnh viện Bạch Mai',
        diagnoses: ['Nhân tuyến giáp'],
        medications: [{ name: 'Levothyroxine', dosage: '50 mcg' }],
        metrics: [],
        imagingResults: [
          {
            modality: 'Siêu âm',
            findings: 'Thùy phải có nhân giảm âm 6mm',
            conclusion: 'TIRADS 3',
          },
        ],
        vaccinations: [
          { vaccineName: 'Cúm mùa Vaxigrip', administeredDate: '2026-10-01' },
        ],
        hospitalization: {
          department: 'Nội tiết',
          treatmentSummary: 'Theo dõi nội khoa ổn định',
        },
        vitals: { bloodPressure: '120/80', heightCm: 160, weightKg: 54 },
        extractedData: { 'Giải phẫu bệnh': 'Tổn thương lành tính' },
        advice: 'Tái khám sau 6 tháng',
        recordedAt: '2026-11-28T08:00:00.000Z',
      },
    ];

    const voiceSummary = retrieveAssistantMatchedEvents('Siêu âm tuyến giáp thế nào?', [entry], 'voice');
    expect(voiceSummary).toHaveLength(1);
    expect(voiceSummary[0]).toMatchObject({
      facility: 'Bệnh viện Bạch Mai',
      imagingResults: [expect.objectContaining({ modality: 'Siêu âm', conclusion: 'TIRADS 3' })],
      vaccinations: [expect.objectContaining({ vaccineName: 'Cúm mùa Vaxigrip' })],
      hospitalization: expect.objectContaining({ department: 'Nội tiết' }),
      medications: [expect.objectContaining({ name: 'Levothyroxine' })],
      advice: 'Tái khám sau 6 tháng',
    });
  });

  it('restores a persisted index and rebuilds it when the source profile changes', async () => {
    const entry = makeProfile('member-cache', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [{
      id: 'event-cache',
      sourceFileId: 'cache-source',
      sourceFileName: 'ferritin.pdf',
      type: 'test_result',
      title: 'Kết quả Ferritin',
      date: '2026-11-27',
      diagnoses: [],
      medications: [],
      metrics: [{ name: 'Ferritin', value: 8, unit: 'ng/mL', status: 'warning_low' as const }],
      recordedAt: '2026-11-27T08:00:00.000Z',
    }];
    const persisted = new Map<string, string>();
    const cache = {
      async get(identity: string) {
        return persisted.get(identity) ?? null;
      },
      async set(identity: string, value: string) {
        persisted.set(identity, value);
      },
      clearMemory() {},
    };

    await ensureHealthAssistantSearchIndex([entry], cache);
    const firstIndex = JSON.parse(persisted.get(entry.member.id) || '{}') as {
      version: number;
      fingerprint: string;
      documents: Array<{ text: string }>;
    };
    expect(firstIndex.version).toBe(SEARCH_INDEX_SCHEMA_VERSION);
    expect(firstIndex.documents.some((document) => document.text.includes('Ferritin'))).toBe(true);

    // Mutating non-clinical fields should NOT change the clinical fingerprint or invalidate disk cache
    let writeCount = 0;
    const countingCache = {
      async get(identity: string) {
        return persisted.get(identity) ?? null;
      },
      async set(identity: string, value: string) {
        writeCount += 1;
        persisted.set(identity, value);
      },
      clearMemory() {},
    };
    const nonClinicalMutatedProfile: HealthProfile = {
      ...entry.profile,
      medicationLogs: { '2026-12-03': { med1: { taken: true, updatedAt: '2026-12-03T08:00:00.000Z' } } },
      updatedAt: '2026-12-03T09:00:00.000Z',
      deletedEvents: [{ id: 'deleted-1', deletedAt: '2026-12-03T09:00:00.000Z', secretNote: 'nội dung đã xóa' } as never],
    };
    await ensureHealthAssistantSearchIndex([{ member: entry.member, profile: nonClinicalMutatedProfile }], countingCache);
    expect(writeCount).toBe(0);
    expect(
      retrieveHealthAssistantEvidence('nội dung đã xóa', [{ member: entry.member, profile: nonClinicalMutatedProfile }]),
    ).toEqual([]);

    const updatedProfile: HealthProfile = {
      ...entry.profile,
      timeline: [
        ...entry.profile.timeline,
        {
          ...entry.profile.timeline[0],
          id: 'event-cycle',
          sourceFileId: 'cycle-source',
          sourceFileName: 'chu-ky.pdf',
          title: 'Theo dõi chu kỳ kinh nguyệt',
          notes: 'Hồ sơ ghi nhận chu kỳ kinh nguyệt gần nhất.',
          date: '2026-12-03',
          recordedAt: '2026-12-03T08:00:00.000Z',
        },
      ],
    };
    const updatedEntry = { member: entry.member, profile: updatedProfile };
    await ensureHealthAssistantSearchIndex([updatedEntry], cache);
    const secondIndex = JSON.parse(persisted.get(entry.member.id) || '{}') as {
      fingerprint: string;
      documents: Array<{ text: string }>;
    };
    expect(secondIndex.fingerprint).not.toBe(firstIndex.fingerprint);
    expect(secondIndex.documents.some((document) => document.text.includes('chu kỳ kinh nguyệt'))).toBe(true);

    const reloadedEntry = { member: entry.member, profile: { ...updatedProfile } };
    await ensureHealthAssistantSearchIndex([reloadedEntry], cache);
    expect(
      retrieveHealthAssistantEvidence('chu kỳ kinh nguyệt', [reloadedEntry])
        .some((item) => item.excerpt.includes('chu kỳ kinh nguyệt')),
    ).toBe(true);
  });

  it('indexes grouped clinical chunks, Vietnamese date formats, and medical synonyms cleanly', () => {
    const entry = makeProfile('member-clinical', 'Nguyễn Văn An');
    entry.profile.timeline = [
      {
        id: 'evt-liver',
        sourceFileId: 'liver-pdf',
        sourceFileName: 'xet-nghiem-290825.pdf',
        type: 'test_result',
        title: 'Xét nghiệm sinh hóa máu',
        date: '2025-08-29',
        diagnoses: ['Rối loạn lipid máu'],
        medications: [
          {
            name: 'Metformin',
            dosage: '500mg',
            frequency: '2 lần/ngày',
            timing: 'sau ăn',
          },
        ],
        metrics: [
          { name: 'ALT', value: 68, unit: 'U/L', refRange: '< 40', status: 'warning_high' },
          { name: 'HbA1c', value: 6.9, unit: '%', refRange: '4.0-5.6', status: 'warning_high' },
          { name: 'Triglyceride', value: 3.1, unit: 'mmol/L', status: 'warning_high' },
        ],
        recordedAt: '2025-08-29T08:00:00.000Z',
      },
      {
        id: 'evt-other',
        sourceFileId: 'other-pdf',
        sourceFileName: 'kham-gan.pdf',
        type: 'medical_report',
        title: 'Khám sàng lọc',
        date: '2024-01-10',
        diagnoses: [],
        medications: [],
        metrics: [],
        notes: 'Siêu âm gan thô nhẹ.',
        recordedAt: '2024-01-10T08:00:00.000Z',
      },
    ];

    // Grouped metric and medication excerpts retain full value/unit/dosage context
    const altEvidence = retrieveHealthAssistantEvidence('Chỉ số ALT', [entry]);
    expect(altEvidence.some((item) => item.excerpt.includes('ALT: 68 U/L'))).toBe(true);

    const medEvidence = retrieveHealthAssistantEvidence('Thuốc Metformin', [entry]);
    expect(medEvidence.some((item) => item.excerpt.includes('Metformin: liều 500mg'))).toBe(true);

    // Multi-format Vietnamese date matching (29/08/2025 matches ISO 2025-08-29)
    const dateEvidence = retrieveHealthAssistantEvidence('Xét nghiệm ngày 29/08/2025', [entry]);
    expect(dateEvidence.some((item) => item.date === '2025-08-29')).toBe(true);

    // Medical synonym matching
    const liverEvidence = retrieveHealthAssistantEvidence('Men gan thế nào?', [entry]);
    expect(liverEvidence.some((item) => item.excerpt.includes('ALT: 68 U/L'))).toBe(true);

    const diabetesEvidence = retrieveHealthAssistantEvidence('Tiểu đường ra sao?', [entry]);
    expect(diabetesEvidence.some((item) => item.excerpt.includes('HbA1c: 6.9 %'))).toBe(true);

    const lipidEvidence = retrieveHealthAssistantEvidence('Mỡ máu cao không?', [entry]);
    expect(lipidEvidence.some((item) => item.excerpt.includes('Triglyceride: 3.1 mmol/L'))).toBe(true);

    // Word-boundary protection for short 2-char token ("ăn" should not false-match "gan")
    const shortTokenOnly = retrieveHealthAssistantEvidence('chế độ ăn', [entry]);
    expect(shortTokenOnly.some((item) => item.excerpt.includes('Siêu âm gan'))).toBe(false);
  });

  it('deduplicates OCR pages once per unique driveFileId across multiple linked events', async () => {
    const entry = makeProfile('member-dedup', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [
      {
        id: 'evt-1',
        sourceFileId: 'shared-pdf',
        sourceFileName: 'ho-so-chung.pdf',
        type: 'test_result',
        title: 'Khám nội lần 1',
        date: '2026-10-01',
        diagnoses: [],
        medications: [],
        metrics: [],
        recordedAt: '2026-10-01T08:00:00.000Z',
      },
      {
        id: 'evt-2',
        sourceFileId: 'shared-pdf',
        sourceFileName: 'ho-so-chung.pdf',
        type: 'prescription',
        title: 'Khám nội lần 2',
        date: '2026-10-02',
        diagnoses: [],
        medications: [],
        metrics: [],
        recordedAt: '2026-10-02T08:00:00.000Z',
      },
    ];
    entry.profile.sources = [
      {
        driveFileId: 'shared-pdf',
        fileName: 'ho-so-chung.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-10-01T08:00:00.000Z',
        status: 'processed',
        contentIndexPages: ['Kết quả định lượng Vitamin B12 đạt mức bình thường.'],
        contentIndexComplete: true,
      },
      {
        driveFileId: 'shared-pdf',
        fileName: 'ho-so-chung.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-10-01T08:00:00.000Z',
        status: 'processed',
        contentIndexPages: ['Kết quả định lượng Vitamin B12 đạt mức bình thường.'],
        contentIndexComplete: true,
      },
    ];

    const persisted = new Map<string, string>();
    const cache = {
      async get(identity: string) {
        return persisted.get(identity) ?? null;
      },
      async set(identity: string, value: string) {
        persisted.set(identity, value);
      },
      clearMemory() {},
    };

    await ensureHealthAssistantSearchIndex([entry], cache);
    const saved = JSON.parse(persisted.get(entry.member.id) || '{}') as {
      documents: Array<{ sourceType: string; text: string }>;
    };
    const ocrMatches = saved.documents.filter(
      (doc) => doc.sourceType === 'document' && doc.text.includes('Vitamin B12'),
    );
    expect(ocrMatches).toHaveLength(1);
  });

  it('indexes menstrual cycles with Vietnamese keywords so first-turn menstrual queries succeed', () => {
    const entry = makeProfile('m-female', 'Vũ Thị Tú Anh');
    entry.member.gender = 'female';
    entry.profile.cycles = [
      {
        id: 'cycle-1',
        startDate: '2026-10-10',
        endDate: '2026-10-14',
        flowLevel: 'medium',
        symptoms: ['đau bụng nhẹ'],
        updatedAt: '2026-10-14T08:00:00.000Z',
      },
      {
        id: 'cycle-2',
        startDate: '2026-11-08',
        endDate: '2026-11-12',
        flowLevel: 'heavy',
        symptoms: ['mệt mỏi'],
        updatedAt: '2026-11-12T08:00:00.000Z',
      },
    ];
    entry.profile.cycleSettings = { defaultCycleLength: 29, defaultPeriodLength: 5 };

    const evidence = retrieveHealthAssistantEvidence(
      'Sức khỏe kinh nguyệt gần đây thế nào?',
      [entry],
    );
    expect(evidence.length).toBeGreaterThan(0);
    expect(evidence[0]).toMatchObject({
      sourceTitle: 'Theo dõi chu kỳ kinh nguyệt',
      date: '2026-11-08',
    });
    expect(evidence[0].excerpt).toContain('2026-11-08');
    expect(
      evidence.some(
        (item) =>
          item.sourceTitle === 'Lịch sử chu kỳ kinh nguyệt' &&
          item.excerpt.includes('2026-10-10'),
      ),
    ).toBe(true);
  });

  it('retains compound biomarkers like CA 15-3 inside large lab panels instead of truncating past 10 metrics', () => {
    const entry = makeProfile('m-large-panel', 'Vũ Thị Tú Anh');
    const fillerMetrics = Array.from({ length: 50 }, (_, idx) => ({
      name: `Sinh hóa thường quy ${idx + 1}`,
      value: 10 + idx,
      unit: 'U/L',
      status: 'normal' as const,
    }));
    entry.profile.timeline = [{
      id: 'evt-large',
      sourceFileId: 'panel-pdf',
      sourceFileName: 'kham-dinh-ky-080626.pdf',
      type: 'test_result',
      title: 'Khám sức khỏe định kỳ',
      date: '2026-06-08',
      diagnoses: [],
      medications: [],
      metrics: [
        ...fillerMetrics,
        {
          name: 'Định lượng CA 15 - 3 (Cancer Antigen 15- 3)',
          standardKey: 'CA_15_3',
          value: 18.05,
          unit: 'U/L',
          refRange: '< 28',
          status: 'normal',
        },
      ],
      recordedAt: '2026-06-08T08:00:00.000Z',
    }];

    const chatEvents = retrieveAssistantMatchedEvents('CA 15-3 bao nhiêu?', [entry], 'chat');
    const voiceEvents = retrieveAssistantMatchedEvents('CA 15-3 bao nhiêu?', [entry], 'voice');

    expect(chatEvents).toHaveLength(1);
    expect((chatEvents[0].metrics as Array<{ name: string }>)[0]?.name).toContain('CA 15 - 3');
    expect(voiceEvents[0].metrics).toEqual([
      expect.objectContaining({ name: 'Định lượng CA 15 - 3 (Cancer Antigen 15- 3)', value: 18.05 }),
    ]);
  });

  it('disambiguates Vietnamese diacritics, single-char Hepatitis B noise, and recency-ordered prescriptions', () => {
    const entry = makeProfile('m-vn-precision', 'Vũ Thị Tú Anh');
    entry.profile.timeline = [
      {
        id: 'evt-fungi',
        sourceFileId: 'src-fungi',
        sourceFileName: 'soi-tuoi-2024.pdf',
        type: 'test_result',
        title: 'Soi tươi dịch',
        date: '2024-06-01',
        diagnoses: [],
        medications: [],
        metrics: [{ name: 'TẾ BÀO NẤM DẠNG MEN', value: 'Âm tính', unit: '', status: 'normal' }],
        recordedAt: '2024-06-01T08:00:00.000Z',
      },
      {
        id: 'evt-pathology',
        sourceFileId: 'src-path',
        sourceFileName: 'mo-benh-hoc-2024.pdf',
        type: 'test_result',
        title: 'MÔ BỆNH HỌC',
        date: '2024-06-03',
        diagnoses: ['Carcinoma tuyến vú tại chỗ'],
        medications: [],
        metrics: [],
        recordedAt: '2024-06-03T08:00:00.000Z',
      },
      {
        id: 'evt-old-med',
        sourceFileId: 'src-med-old',
        sourceFileName: 'don-thuoc-2025.pdf',
        type: 'prescription',
        title: 'Đơn thuốc khám nội',
        date: '2025-12-01',
        diagnoses: ['Đái tháo đường'],
        medications: [{ name: 'Metformin', dosage: '500mg' }],
        metrics: [],
        recordedAt: '2025-12-01T08:00:00.000Z',
      },
      {
        id: 'evt-liver-lipid-hbv',
        sourceFileId: 'src-hbv',
        sourceFileName: 'xet-nghiem-080626.pdf',
        type: 'test_result',
        title: 'Xét nghiệm tổng quát 2026',
        date: '2026-06-08',
        diagnoses: [],
        medications: [],
        metrics: [
          { name: 'Đo hoạt độ ALT (GPT)', value: 35.2, unit: 'U/L', status: 'normal' },
          { name: 'Cholesterol toàn phần', value: 4.8, unit: 'mmol/L', status: 'normal' },
          { name: 'HBsAg miễn dịch tự động', value: 'NEG 0.882', unit: 'COI', status: 'normal' },
        ],
        recordedAt: '2026-06-08T08:00:00.000Z',
      },
      {
        id: 'evt-new-med',
        sourceFileId: 'src-med-new',
        sourceFileName: 'kham-da-day-041226.pdf',
        type: 'prescription',
        title: 'Niêm mạc dạ dày + virus H.pylori',
        date: '2026-12-04',
        diagnoses: ['Viêm dạ dày HP (+)'],
        medications: [{ name: 'Esomeprazol', dosage: '40mg' }],
        metrics: [],
        recordedAt: '2026-12-04T08:00:00.000Z',
      },
    ];

    const liverEvidence = retrieveHealthAssistantEvidence('chỉ số gan thận năm 2026', [entry]);
    expect(liverEvidence.some((item) => item.excerpt.includes('TẾ BÀO NẤM'))).toBe(false);
    expect(liverEvidence.some((item) => item.excerpt.includes('ALT'))).toBe(true);

    const lipidEvents = retrieveRelevantHealthEvents('mỡ máu cholesterol', [entry], 2);
    expect(lipidEvents[0].event.id).toBe('evt-liver-lipid-hbv');

    const hbvEvents = retrieveRelevantHealthEvents('viêm gan B', [entry], 2);
    expect(hbvEvents[0].event.id).toBe('evt-liver-lipid-hbv');

    const breastCancerEvents = retrieveRelevantHealthEvents('K vú', [entry], 2);
    expect(breastCancerEvents[0].event.id).toBe('evt-pathology');

    const recentMedEvents = retrieveRelevantHealthEvents('thuốc đang uống gần nhất', [entry], 2);
    expect(recentMedEvents[0].event.id).toBe('evt-new-med');
  });
});
