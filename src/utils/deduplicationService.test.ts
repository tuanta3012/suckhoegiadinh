import { describe, it, expect } from 'vitest';
import {
  areDoctorsCompatible,
  cleanAndDeduplicateEventData,
  isStructuredEventSafelyContained,
  compareStructuredEventContainment,
  consolidateTimelineEvents,
  detectDuplicateEvent,
  detectDuplicateFile,
  mergeHealthEvents,
  normalizeDoctorName,
  normalizeMedicalText,
  normalizeMedicationName,
  normalizeMetricName,
  preserveOrganizedEventClinicalData,
} from './deduplicationService';
import type { HealthEvent, HealthProfile } from '../types';

describe('Deduplication Service', () => {
  describe('Text Normalization', () => {
    it('normalizes medical text correctly', () => {
      expect(normalizeMedicalText('Viêm Họng Cấp.')).toBe('viêm họng cấp');
      expect(normalizeMedicalText('  Tăng  huyết áp:   ')).toBe('tăng huyết áp');
    });

    it('normalizes medication names stripping dosage suffixes', () => {
      expect(normalizeMedicationName('Amlodipin 5mg')).toBe('amlodipin');
      expect(normalizeMedicationName('Panadol Extra 500mg')).toBe('panadol extra');
      expect(normalizeMedicationName('Augmentin 1g')).toBe('augmentin');
    });

    it('normalizes metric names', () => {
      expect(normalizeMetricName('HA tâm thu')).toBe('huyết áp tâm thu');
      expect(normalizeMetricName('Huyết Áp Tâm Trương')).toBe('huyết áp tâm trương');
      expect(normalizeMetricName('Đường huyết mao mạch')).toContain('đường huyết');
    });
  });

  describe('Inner-event Deduplication', () => {
    it('removes duplicate diagnoses within an event', () => {
      const event: Partial<HealthEvent> = {
        diagnoses: ['Viêm phế quản cấp', 'viêm phế quản cấp.', 'Tăng huyết áp', 'Tăng huyết áp'],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.diagnoses).toHaveLength(2);
      expect(cleaned.diagnoses).toEqual(['Viêm phế quản cấp', 'Tăng huyết áp']);
    });

    it('deduplicates equivalent AST diagnoses and keeps the fuller wording', () => {
      const event: Partial<HealthEvent> = {
        diagnoses: ['Tăng AST (GOT) đơn độc nhẹ', 'Tăng hoạt độ AST (GOT)'],
      };

      expect(cleanAndDeduplicateEventData(event).diagnoses).toEqual(['Tăng AST (GOT) đơn độc nhẹ']);
    });

    it('deduplicates diagnoses by ICD-10 code and normalizes medical spelling variants', () => {
      const event: Partial<HealthEvent> = {
        diagnoses: [
          'Bệnh tăng huyết áp vô căn (nguyên phát) (I10)',
          'Bệnh đái tháo đường không phụ thuộc insuline (E11)',
          'Tăng lipid máu hỗn hợp (E78.2)',
          'Bệnh đái tháo đường không phụ thuộc insulin (E11)',
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.diagnoses).toHaveLength(3);
      expect(cleaned.diagnoses).toContain('Bệnh tăng huyết áp vô căn (nguyên phát) (I10)');
      expect(cleaned.diagnoses).toContain('Bệnh đái tháo đường không phụ thuộc insulin (E11)');
      expect(cleaned.diagnoses).toContain('Tăng lipid máu hỗn hợp (E78.2)');
    });

    it('prefers the explicit fasting glucose row and flags conflicting glucose values for review', () => {
      const cleaned = cleanAndDeduplicateEventData({
        metrics: [
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 6.01, unit: 'mmol/L' },
          { name: 'Định lượng Glucose lúc đói', standardKey: 'GLUCOSE', value: 4.21, unit: 'mmol/L' },
        ],
      });

      expect(cleaned.metrics).toHaveLength(1);
      expect(cleaned.metrics?.[0]).toMatchObject({
        standardKey: 'GLUCOSE',
        value: 4.21,
        needsReview: true,
        reviewNote: expect.stringContaining('6.01 mmol/L'),
      });
    });

    it('removes duplicate medications, keeping richer details', () => {
      const event: Partial<HealthEvent> = {
        medications: [
          { name: 'Amlodipin', dosage: '5mg' },
          { name: 'Amlodipin 5mg', dosage: '5mg', frequency: '1 viên sáng', duration: '30 ngày' },
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.medications).toHaveLength(1);
      expect(cleaned.medications![0].frequency).toBe('1 viên sáng');
      expect(cleaned.medications![0].duration).toBe('30 ngày');
    });

    it('deduplicates complex compound medications with brand names and redundant dosages', () => {
      const event: Partial<HealthEvent> = {
        medications: [
          {
            name: 'Sitagliptin + metformin (SITA-MET 50/1000) 50mg + 1000mg',
            dosage: '50mg + 1000mg',
            quantity: '60 Viên',
            frequency: 'Mỗi ngày 1 lần, mỗi lần 1 Viên',
            duration: '60 ngày',
          },
          {
            name: 'Ezetimibe + Atorvastatin (JAPET) 10mg + 20mg',
            dosage: '10mg + 20mg',
            quantity: '60 Viên',
            frequency: 'Mỗi ngày 1 lần, mỗi lần 1 Viên',
            duration: '60 ngày',
          },
          {
            name: 'Sitagliptin + Metformin (SITA-MET 50/1000)',
            dosage: '50mg + 1000mg',
            frequency: '1 lần/ngày',
            duration: '60 days',
          },
          {
            name: 'Ezetimibe + Atorvastatin (JAPET)',
            dosage: '10mg + 20mg',
            frequency: '1 lần/ngày',
            duration: '60 days',
          },
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.medications).toHaveLength(2);

      const sitamet = cleaned.medications?.find((m) => m.name.includes('SITA-MET'));
      expect(sitamet).toBeDefined();
      expect(sitamet?.name).toBe('Sitagliptin + Metformin (SITA-MET 50/1000)');
      expect(sitamet?.quantity).toBe('60 Viên');
      expect(sitamet?.frequency).toBe('Mỗi ngày 1 lần, mỗi lần 1 Viên');
      expect(sitamet?.duration).toBe('60 ngày');

      const japet = cleaned.medications?.find((m) => m.name.includes('JAPET'));
      expect(japet).toBeDefined();
      expect(japet?.name).toBe('Ezetimibe + Atorvastatin (JAPET)');
      expect(japet?.quantity).toBe('60 Viên');
    });

    it('deduplicates STRADIRAS and eye drops with percentages', () => {
      const event: Partial<HealthEvent> = {
        medications: [
          {
            name: 'Sitagliptin + Metformin (STRADIRAS 50/850mg)',
            dosage: '50mg + 850mg',
            frequency: '1 lần/ngày',
            duration: '60 ngày',
          },
          {
            name: 'Sitagliptin + metformin (STRADIRAS 50/850MG) 50mg + 850mg',
            dosage: '50mg + 850mg',
            frequency: '1 lần/ngày',
            duration: '60 ngày',
          },
          {
            name: 'Natri Hyaluronat (SANLEIN EYE DROP 0.1% 5ML) 0.1% 5ML',
            dosage: '1 giọt/lần',
          },
          {
            name: 'Natri Hyaluronat (SANLEIN EYE DROP 0.1% 5ML)',
            dosage: '1 giọt/lần',
          },
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.medications).toHaveLength(2);
      expect(cleaned.medications![0].name).toBe('Sitagliptin + Metformin (STRADIRAS 50/850mg)');
      expect(cleaned.medications![1].name).toBe('Natri Hyaluronat (SANLEIN EYE DROP 0.1% 5ML)');
    });

    it('deduplicates concatenated and repeated doctor advice clauses', () => {
      const event: Partial<HealthEvent> = {
        advice:
          'Hạn chế ăn dầu mỡ, chất béo, nội tạng động vật. Uống đủ nước (2000-2500ml/ngày), tăng cường ăn rau xanh. Hạn chế ăn dầu mỡ, chất béo, nội tạng động vật. Uống đủ nước (2000-2500ml/ngày).',
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.advice).toBe(
        'Hạn chế ăn dầu mỡ, chất béo, nội tạng động vật. Uống đủ nước (2000-2500ml/ngày), tăng cường ăn rau xanh.'
      );
    });

    it('removes duplicate metrics', () => {
      const event: Partial<HealthEvent> = {
        metrics: [
          { name: 'Huyết áp tâm thu', value: 120, unit: 'mmHg' },
          { name: 'HA tâm thu', value: 125, unit: 'mmHg' },
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.metrics).toHaveLength(1);
      expect(cleaned.metrics![0].value).toBe(120);
    });

    it('retains numeric-string and qualitative metrics instead of dropping them', () => {
      const event: Partial<HealthEvent> = {
        metrics: [
          { name: 'Định lượng 25-OH Vitamin D [Huyết Thanh]', value: '26' as any, unit: '' },
          { name: 'Đạm', standardKey: 'URINE_PRO', value: 'Có phát hiện / Dương Tính', unit: '' },
        ],
      };
      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.metrics).toEqual([
        { name: 'Định lượng 25-OH Vitamin D [Huyết Thanh]', value: 26, unit: '' },
        { name: 'Đạm', standardKey: 'URINE_PRO', value: 'Có phát hiện / Dương Tính', unit: '' },
      ]);
    });

    it('merges generic and branded medications sharing active ingredients and deduplicates VS 2H / ESR 2H', () => {
      const event: Partial<HealthEvent> = {
        medications: [
          {
            name: 'Dapagliflozin (DAPAPRIM 5MG)',
            dosage: '5mg',
            quantity: '30 Viên',
            frequency: '1 lần/ngày',
          },
          {
            name: 'Dapagliflozin',
            dosage: '5mg',
            duration: '30 ngày',
          },
          {
            name: 'Sitagliptin + Metformin (SITOMET BD 50/850)',
            dosage: '50mg + 850mg',
            quantity: '60 Viên',
          },
          {
            name: 'Sitagliptin + Metformin',
            dosage: '50mg + 850mg',
            frequency: 'Sáng 1 viên, Chiều 1 viên',
          },
          {
            name: 'Ezetimibe + Simvastatin (VASITIMB 10/20MG)',
            dosage: '10mg + 20mg',
          },
          {
            name: 'Ezetimib + Simvastatin',
            dosage: '10mg + 20mg',
            timing: 'Uống tối',
          },
        ],
        metrics: [
          { name: 'Máu lắng 2h (VS 2h)', value: 20, unit: 'mm', refRange: '< 25' },
          { name: 'ESR 2h', value: 20, unit: 'mm' },
        ],
      };

      const cleaned = cleanAndDeduplicateEventData(event);
      expect(cleaned.medications).toHaveLength(3);
      expect(cleaned.medications![0].name).toBe('Dapagliflozin (DAPAPRIM 5MG)');
      expect(cleaned.medications![0].duration).toBe('30 ngày');
      expect(cleaned.medications![1].name).toBe('Sitagliptin + Metformin (SITOMET BD 50/850)');
      expect(cleaned.medications![1].frequency).toBe('Sáng 1 viên, Chiều 1 viên');
      expect(cleaned.medications![2].name).toBe('Ezetimibe + Simvastatin (VASITIMB 10/20MG)');
      expect(cleaned.medications![2].timing).toBe('Uống tối');

      expect(cleaned.metrics).toHaveLength(1);
      expect(cleaned.metrics![0].value).toBe(20);
      expect(cleaned.metrics![0].refRange).toBe('< 25');
    });
  });

  describe('Document / File Duplicate Detection', () => {
    const mockProfile: HealthProfile = {
      schemaVersion: 1,
      member: {
        id: 'mem_1',
        name: 'Nguyễn Văn A',
        driveFolderId: 'folder_1',
        profileFileId: 'prof_1',
      },
      timeline: [
        {
          id: 'ev_1',
          sourceFileId: 'file_drive_1',
          sourceFileName: 'don-thuoc-tai-mui-hong.pdf',
          type: 'prescription',
          title: 'Khám tai mũi họng',
          date: '2026-03-10',
          diagnoses: ['Viêm tai giữa'],
          medications: [],
          metrics: [],
          recordedAt: '2026-03-10T08:00:00Z',
        },
      ],
      sources: [
        {
          driveFileId: 'file_drive_1',
          fileName: 'don-thuoc-tai-mui-hong.pdf',
          fileSize: 102400,
          fileHash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
          mimeType: 'application/pdf',
          uploadedAt: '2026-03-10T08:00:00Z',
          status: 'processed',
        },
      ],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2026-03-10T08:00:00Z',
      updatedAt: '2026-03-10T08:00:00Z',
    };

    it('detects duplicate file by matching hash and size', () => {
      const match = detectDuplicateFile(
        { name: 'don-thuoc-tai-mui-hong.pdf', size: 102400 },
        'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
        mockProfile
      );
      expect(match).not.toBeNull();
      expect(match?.isExactContentMatch).toBe(true);
      expect(match?.linkedEvent?.title).toBe('Khám tai mũi họng');
    });

    it('detects the same original document when PDF preprocessing changes its stored hash', () => {
      const originalHash = 'abcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcdefabcd';
      const profileWithOriginalHash: HealthProfile = {
        ...mockProfile,
        sources: [{ ...mockProfile.sources[0], originalFileHash: originalHash }],
      };

      const match = detectDuplicateFile(
        { name: 'document-copy.pdf', size: 102400 },
        '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        profileWithOriginalHash,
        undefined,
        originalHash,
      );

      expect(match?.existingSource.driveFileId).toBe('file_drive_1');
      expect(match?.isExactContentMatch).toBe(true);
    });

    it('prefers the processed linked source among same-hash copies', () => {
      const hash = 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890';
      const pendingSource = {
        ...mockProfile.sources[0],
        driveFileId: 'file-pending',
        fileHash: hash.toUpperCase(),
        status: 'pending' as const,
        digitizedAt: undefined,
      };
      const processedSource = {
        ...mockProfile.sources[0],
        driveFileId: 'file-processed',
        fileHash: hash,
        status: 'processed' as const,
        digitizedAt: '2026-03-10T09:00:00Z',
      };
      const profileWithSameHashCopies: HealthProfile = {
        ...mockProfile,
        sources: [pendingSource, processedSource],
        timeline: [{
          ...mockProfile.timeline[0],
          sourceFileId: 'file-processed',
        }],
      };

      const match = detectDuplicateFile({ name: 'copy.pdf', size: 102400 }, hash, profileWithSameHashCopies);

      expect(match?.existingSource.driveFileId).toBe('file-processed');
      expect(match?.linkedEvent?.sourceFileId).toBe('file-processed');
    });

    it('returns null for non-duplicate file', () => {
      const match = detectDuplicateFile(
        { name: 'xet-nghiem-mau.pdf', size: 204800 },
        'different_hash_987654321',
        mockProfile
      );
      expect(match).toBeNull();
    });

    it('does not treat a matching filename as proof of duplicate content', () => {
      const match = detectDuplicateFile(
        { name: 'don-thuoc-tai-mui-hong.pdf', size: 102400 },
        '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
        mockProfile,
      );
      expect(match).toBeNull();
    });

    it('detects exact re-upload of a file previously absorbed into canonical sourceContributions', () => {
      const absorbedHash = '9999999999999999999999999999999999999999999999999999999999999999';
      const profileWithContribution: HealthProfile = {
        ...mockProfile,
        sources: [
          {
            ...mockProfile.sources[0],
            sourceContributions: [
              {
                fileName: 'Xet nghiem mau 2026 tuanta.pdf',
                fileHash: absorbedHash,
                hashAlgorithm: 'sha256',
                uploadedAt: '2026-11-16T00:47:50.000Z',
                disposition: 'included',
                reason: 'Nội dung là một phần nằm trọn trong tài liệu đầy đủ hơn',
                mergedIntoEventId: 'ev_1',
              },
            ],
          },
        ],
      };

      const match = detectDuplicateFile(
        { name: 'Xet nghiem mau 2026 tuanta.pdf', size: 338503 },
        absorbedHash,
        profileWithContribution,
      );

      expect(match).not.toBeNull();
      expect(match?.isExactContentMatch).toBe(true);
      expect(match?.existingSource.driveFileId).toBe('file_drive_1');
      expect(match?.matchedContribution?.fileName).toBe('Xet nghiem mau 2026 tuanta.pdf');
      expect(match?.linkedEvent?.id).toBe('ev_1');
    });

    it('resolves canonical source and linked event when a trashed duplicate source is re-uploaded', () => {
      const trashedHash = '8888888888888888888888888888888888888888888888888888888888888888';
      const profileWithTrashedDup: HealthProfile = {
        ...mockProfile,
        timeline: [
          {
            ...mockProfile.timeline[0],
            additionalSources: [
              { driveFileId: 'file_drive_1', fileName: 'tuanta-2025.pdf' },
              { driveFileId: 'file_drive_trashed', fileName: 'Xet nghiem mau 2025 tuanta.pdf' },
            ],
          },
        ],
        sources: [
          { ...mockProfile.sources[0], fileName: 'tuanta-2025.pdf' },
          {
            driveFileId: 'file_drive_trashed',
            fileName: 'Xet nghiem mau 2025 tuanta.pdf',
            fileSize: 726500,
            fileHash: trashedHash,
            mimeType: 'application/pdf',
            uploadedAt: '2026-11-16T00:46:22.000Z',
            status: 'processed',
            rawDeletedAt: '2026-11-16T00:46:39.000Z',
            mergedIntoFileId: 'file_drive_1',
            mergedIntoFileName: 'tuanta-2025.pdf',
            mergedDisposition: 'included',
          },
        ],
      };

      const match = detectDuplicateFile(
        { name: 'Xet nghiem mau 2025 tuanta.pdf', size: 726500 },
        trashedHash,
        profileWithTrashedDup,
      );

      expect(match).not.toBeNull();
      expect(match?.existingSource.driveFileId).toBe('file_drive_1');
      expect(match?.linkedEvent?.id).toBe('ev_1');
    });
  });

  describe('Event Duplicate Detection & Smart Merge', () => {
    const existingTimeline: HealthEvent[] = [
      {
        id: 'ev_main_1',
        sourceFileId: 'file_1',
        sourceFileName: 'kham-benh.pdf',
        type: 'medical_report',
        title: 'Khám tim mạch định kỳ',
        date: '2026-03-15',
        facility: 'Bệnh viện Bạch Mai',
        diagnoses: ['Tăng huyết áp'],
        medications: [{ name: 'Amlodipin', dosage: '5mg' }],
        metrics: [{ name: 'Huyết áp tâm thu', value: 130, unit: 'mmHg' }],
        recordedAt: '2026-03-15T09:00:00Z',
      },
    ];

    it('detects duplicate event on same date and same facility with overlapping diagnoses', () => {
      const incoming: Partial<HealthEvent> = {
        date: '2026-03-15',
        facility: 'Bệnh viện Bạch Mai',
        type: 'medical_report',
        diagnoses: ['Tăng huyết áp', 'Rối loạn lipid máu'],
      };

      const match = detectDuplicateEvent(existingTimeline, incoming);
      expect(match).not.toBeNull();
      expect(match?.confidence).toBe('high');
      expect(match?.matchedEvent.id).toBe('ev_main_1');
      expect(match?.reasons.some((r) => r.includes('Bạch Mai'))).toBe(true);
    });

    it('does not flag duplicate if dates are different', () => {
      const incoming: Partial<HealthEvent> = {
        date: '2026-04-20',
        facility: 'Bệnh viện Bạch Mai',
        diagnoses: ['Tăng huyết áp'],
      };

      const match = detectDuplicateEvent(existingTimeline, incoming);
      expect(match).toBeNull();
    });

    it('merges two health events without duplicating diagnoses or medications', () => {
      const incoming: HealthEvent = {
        id: 'ev_incoming_2',
        sourceFileId: 'file_2',
        sourceFileName: 'xet-nghiem-them.pdf',
        type: 'test_result',
        title: 'Bổ sung kết quả mỡ máu',
        date: '2026-03-15',
        facility: 'Bệnh viện Bạch Mai',
        diagnoses: ['Tăng huyết áp', 'Rối loạn lipid máu'],
        medications: [
          { name: 'Amlodipin', dosage: '5mg', frequency: '1 viên sáng' },
          { name: 'Atorvastatin', dosage: '20mg' },
        ],
        metrics: [{ name: 'Cholesterol toàn phần', value: 5.6, unit: 'mmol/L' }],
        advice: 'Tập thể dục đều đặn',
        recordedAt: '2026-03-15T11:00:00Z',
      };

      const merged = mergeHealthEvents(existingTimeline[0], incoming);
      expect(merged.diagnoses).toHaveLength(2);
      expect(merged.diagnoses).toContain('Tăng huyết áp');
      expect(merged.diagnoses).toContain('Rối loạn lipid máu');

      expect(merged.medications).toHaveLength(2);
      const amlodipin = merged.medications.find((m) => m.name.includes('Amlodipin'));
      expect(amlodipin?.frequency).toBe('1 viên sáng');

      expect(merged.metrics).toHaveLength(2);
      expect(merged.advice).toBe('Tập thể dục đều đặn');
    });

    it('identifies subset and equivalent structured clinical events on the same date', () => {
      const fullCheckup: Partial<HealthEvent> = {
        date: '2026-08-10',
        title: 'Khám sức khỏe định kỳ năm 2026',
        metrics: [
          { name: 'WBC', standardKey: 'WBC', value: 6.41, unit: 'G/L' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.1, unit: 'mmol/L' },
          { name: 'Creatinin', standardKey: 'CREATININ', value: 78, unit: 'µmol/L' },
        ],
        imagingResults: [{ modality: 'Siêu âm ổ bụng', findings: '', conclusion: 'Bình thường' }],
      };
      const labSubset: Partial<HealthEvent> = {
        date: '2026-08-10',
        title: 'Kết quả xét nghiệm',
        metrics: [
          { name: 'WBC', standardKey: 'WBC', value: 6.41, unit: 'G/L' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.1, unit: 'mmol/L' },
        ],
      };

      expect(compareStructuredEventContainment(labSubset, fullCheckup)).toBe('right_contains_left');
      expect(compareStructuredEventContainment(fullCheckup, labSubset)).toBe('left_contains_right');
      expect(compareStructuredEventContainment(labSubset, { ...labSubset })).toBe('equivalent');
      expect(compareStructuredEventContainment(labSubset, { ...fullCheckup, date: '2026-08-11' })).toBe('none');
    });

    it('requires matching title, event date, diagnoses, and metric results for safe containment', () => {
      const candidate: Partial<HealthEvent> = {
        type: 'test_result',
        title: 'Kết quả xét nghiệm máu',
        date: '2026-06-14',
        patientName: 'Nguyễn Văn An',
        patientBirthDate: '1980-01-01',
        diagnoses: ['Thiếu máu'],
        metrics: [{ name: 'Creatinin', standardKey: 'CREATININ', value: 78, unit: 'µmol/L' }],
        medications: [{ name: 'Vitamin D', dosage: '1000 IU', frequency: '1 lần mỗi ngày' }],
      };
      const container: Partial<HealthEvent> = {
        type: 'comprehensive_exam',
        title: 'Hồ sơ kết quả xét nghiệm máu tổng quát',
        date: '2026-06-14',
        patientName: 'Nguyễn Văn An',
        patientBirthDate: '1980-01-01',
        diagnoses: ['Thiếu máu', 'Rối loạn lipid máu'],
        metrics: [
          { name: 'Creatinin', standardKey: 'CREATININ', value: 78, unit: 'µmol/L' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' },
        ],
        medications: [{ name: 'Vitamin D', dosage: '1000 IU', frequency: '1 lần mỗi ngày', quantity: '30 viên' }],
      };

      expect(isStructuredEventSafelyContained(candidate, container)).toBe(true);
      expect(isStructuredEventSafelyContained(candidate, { ...container, date: '2026-06-15' })).toBe(false);
      expect(isStructuredEventSafelyContained(candidate, {
        ...container,
        metrics: [{ name: 'Creatinin', standardKey: 'CREATININ', value: 79, unit: 'µmol/L' }],
      })).toBe(false);
      expect(isStructuredEventSafelyContained(candidate, {
        ...container,
        diagnoses: ['Rối loạn lipid máu'],
      })).toBe(false);
      expect(isStructuredEventSafelyContained(candidate, {
        ...container,
        medications: [{ name: 'Vitamin D', dosage: '500 IU', frequency: '1 lần mỗi ngày' }],
      })).toBe(false);
      expect(isStructuredEventSafelyContained(candidate, {
        ...container,
        patientBirthDate: '1981-01-01',
      })).toBe(false);
      expect(isStructuredEventSafelyContained(candidate, {
        ...container,
        title: 'Hồ sơ tổng quát',
      })).toBe(false);
    });

    it('deduplicates canonical metric variants like urine PRO across different naming styles', () => {
      const cleaned = cleanAndDeduplicateEventData({
        metrics: [
          { name: 'Tổng phân tích nước tiểu – PRO', value: 0.15, unit: 'G/L', refRange: 'Negative' },
          { name: 'PRO (Nước tiểu)', value: 0.15, unit: 'G/L' },
        ],
      });
      expect(cleaned.metrics).toHaveLength(1);
      expect(cleaned.metrics![0].value).toBe(0.15);
    });

    it('matches and merges an earlier lab slip into a comprehensive checkup dossier within 14 days when metrics match', () => {
      const labSlip: HealthEvent = {
        id: 'ev_lab_0806',
        sourceFileId: 'file_lab',
        sourceFileName: 'xet-nghiem.pdf',
        type: 'test_result',
        title: 'Phiếu kết quả xét nghiệm tổng quát',
        date: '2026-06-08',
        facility: 'Bệnh Viện Đại Học Y Dược TP.HCM - Phòng Khám Bệnh Viện Đại Học Y Dược 1',
        diagnoses: ['Z00.0 - Khám sức khỏe tổng quát'],
        medications: [],
        metrics: [
          { name: 'HBsAb định lượng', value: 1000, unit: 'IU/L' },
          { name: 'Định lượng Acid Uric', value: 933.88, unit: 'µmol/L' },
          { name: 'Định lượng HDL-C', value: 0.99, unit: 'mmol/L' },
          { name: 'PRO (Nước tiểu)', value: 0.15, unit: 'G/L' },
        ],
        recordedAt: '2026-06-08T08:00:00Z',
      };

      const annualCheckup: HealthEvent = {
        id: 'ev_checkup_1106',
        sourceFileId: 'file_checkup',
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
          { name: 'Định lượng Glucose', value: 5.1, unit: 'mmol/L' },
        ],
        imagingResults: [{ modality: 'Siêu âm tuyến giáp', findings: 'Nang keo', conclusion: 'TIRADS 1' }],
        recordedAt: '2026-06-11T10:00:00Z',
      };

      expect(compareStructuredEventContainment(labSlip, annualCheckup)).toBe('right_contains_left');
      expect(compareStructuredEventContainment(annualCheckup, labSlip)).toBe('left_contains_right');

      const matchFromLabFirst = detectDuplicateEvent([labSlip], annualCheckup);
      expect(matchFromLabFirst).not.toBeNull();
      expect(matchFromLabFirst?.matchedEvent.id).toBe('ev_lab_0806');

      const mergedLabFirst = mergeHealthEvents(labSlip, annualCheckup);
      expect(mergedLabFirst.type).toBe('comprehensive_exam');
      expect(mergedLabFirst.title).toBe('Hồ sơ sức khỏe định kỳ năm 2026');
      expect(mergedLabFirst.date).toBe('2026-06-11');
      expect(mergedLabFirst.metrics).toHaveLength(5);

      const consolidated = consolidateTimelineEvents([labSlip, annualCheckup]);
      expect(consolidated.mergedCount).toBe(1);
      expect(consolidated.timeline).toHaveLength(1);
      expect(consolidated.timeline[0].type).toBe('comprehensive_exam');
      expect(consolidated.timeline[0].title).toBe('Hồ sơ sức khỏe định kỳ năm 2026');
      expect(consolidated.absorbedEventIds).toEqual(['ev_lab_0806']);
      expect(consolidated.mergedEventIdMap).toEqual({ ev_lab_0806: 'ev_checkup_1106' });
    });

    it('normalizes doctor titles cleanly and matches equivalent doctors across academic ranks', () => {
      expect(normalizeDoctorName('BS. Đặng Đồng Quốc Chí')).toBe('dang dong quoc chi');
      expect(normalizeDoctorName('BS. ThS.BS. Đặng Đồng Quốc Chí')).toBe('dang dong quoc chi');
      expect(areDoctorsCompatible('BS. Đặng Đồng Quốc Chí', 'BS. ThS.BS. Đặng Đồng Quốc Chí')).toBe(true);
      expect(areDoctorsCompatible('PGS.TS.BS Nguyễn Văn An', 'Bác sĩ Nguyễn Văn An')).toBe(true);
      expect(areDoctorsCompatible('BS. Đặng Đồng Quốc Chí', 'BS. Trần Thị Bình')).toBe(false);
    });

    it('merges same-day lab result and outpatient prescription with same doctor and clinic even when metrics/diagnoses are split cleanly', () => {
      const labOnlyEvent: HealthEvent = {
        id: 'ev_lab_0902',
        sourceFileId: 'file_lab_0902',
        sourceFileName: 'IMG_lab.jpg',
        type: 'test_result',
        title: 'Phiếu kết quả xét nghiệm',
        date: '2026-02-09',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        doctorName: 'BS. Đặng Đồng Quốc Chí',
        diagnoses: [],
        medications: [],
        metrics: [
          { name: 'Định lượng HbA1c', value: 6.1, unit: '%', refRange: '4.0 - 6.0' },
          { name: 'Định lượng Glucose', value: 6.33, unit: 'mmol/L', refRange: '3.9 - 6.4' },
        ],
        recordedAt: '2026-02-09T07:35:00Z',
      };

      const rxOnlyEvent: HealthEvent = {
        id: 'ev_rx_0902',
        sourceFileId: 'file_rx_0902',
        sourceFileName: 'IMG_rx.jpg',
        type: 'prescription',
        title: 'Đơn thuốc',
        date: '2026-02-09',
        facility: 'Bệnh viện Đại học Y Dược TP.HCM - Phòng khám Bệnh viện Đại học Y Dược 1',
        doctorName: 'BS. ThS.BS. Đặng Đồng Quốc Chí',
        diagnoses: [
          'I10 - Bệnh tăng huyết áp vô căn (nguyên phát)',
          'E11 - Bệnh đái tháo đường không phụ thuộc insulin',
          'E78.2 - Tăng lipid máu hỗn hợp',
        ],
        medications: [
          { name: 'Sitagliptin + Metformin (METFORMIN HCL 850/SITAGLIPTIN 50)', dosage: '50mg+850mg', frequency: '1 lần/ngày', duration: '90 ngày' },
          { name: 'Ezetimib + Simvastatin (VASITIMB 10/20MG)', dosage: '10mg+20mg', frequency: '1 lần/ngày', duration: '90 ngày' },
        ],
        metrics: [],
        advice: 'Hẹn tái khám sáng 09/05 tại phòng PK Nội 1',
        nextFollowUp: '2026-05-09',
        recordedAt: '2026-02-09T07:37:36Z',
      };

      const match = detectDuplicateEvent([labOnlyEvent], rxOnlyEvent);
      expect(match).not.toBeNull();
      expect(match?.confidence).toBe('high');
      expect(match?.matchedEvent.id).toBe('ev_lab_0902');

      const consolidated = consolidateTimelineEvents([labOnlyEvent, rxOnlyEvent]);
      expect(consolidated.mergedCount).toBe(1);
      expect(consolidated.timeline).toHaveLength(1);
      expect(consolidated.absorbedEventIds).toEqual(['ev_lab_0902']);
      expect(consolidated.mergedEventIdMap).toEqual({ ev_lab_0902: 'ev_rx_0902' });

      const merged = consolidated.timeline[0];
      expect(merged.type).toBe('prescription');
      expect(merged.facility).toBe('Bệnh viện Đại học Y Dược TP.HCM - Phòng khám Bệnh viện Đại học Y Dược 1');
      expect(merged.doctorName).toBe('BS. ThS.BS. Đặng Đồng Quốc Chí');
      expect(merged.diagnoses).toHaveLength(3);
      expect(merged.medications).toHaveLength(2);
      expect(merged.metrics).toHaveLength(2);
      expect(merged.nextFollowUp).toBe('2026-05-09');
      expect(merged.additionalSources?.map((s) => s.driveFileId)).toEqual(['file_lab_0902']);
    });

    it('merges same-day lab result and prescription with identical metrics and ICD-10 variant diagnoses', () => {
      const labEvent: HealthEvent = {
        id: 'ev_lab_1509',
        sourceFileId: 'file_lab_1509',
        sourceFileName: 'IMG_lab_1509.jpg',
        type: 'test_result',
        title: 'Phiếu kết quả xét nghiệm',
        date: '2026-09-15',
        facility: 'Bệnh viện Đại học Y Dược TP.HCM - Phòng khám Bệnh viện Đại học Y Dược 1',
        doctorName: 'BS. Đặng Đồng Quốc Chí',
        diagnoses: [
          'E11 - Đái tháo đường không phụ thuộc insulin',
          'E78.2 - Tăng lipid máu hỗn hợp',
          'I10 - Bệnh tăng huyết áp vô căn (nguyên phát)',
        ],
        medications: [],
        metrics: [
          { name: 'HbA1c', value: 6.2, unit: '%' },
          { name: 'Glucose', value: 6.5, unit: 'mmol/L' },
          { name: 'Triglycerid', value: 2.1, unit: 'mmol/L' },
          { name: 'Creatinin', value: 88, unit: 'µmol/L' },
        ],
        recordedAt: '2026-09-15T08:00:00Z',
      };

      const rxEvent: HealthEvent = {
        id: 'ev_rx_1509',
        sourceFileId: 'file_rx_1509',
        sourceFileName: 'IMG_rx_1509.jpg',
        type: 'prescription',
        title: 'Đơn thuốc ngoại trú',
        date: '2026-09-15',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        doctorName: 'BS. ThS.BS. Đặng Đồng Quốc Chí',
        diagnoses: [
          'I10 - Bệnh tăng huyết áp vô căn (nguyên phát)',
          'E11.9 - Bệnh đái tháo đường không phụ thuộc insulin',
          'E78.2 - Tăng lipid máu hỗn hợp',
          'R74.0 - Tăng transaminase',
        ],
        medications: [
          { name: 'STRADIRAS 50/850MG', dosage: '50mg+850mg', frequency: '1 lần/ngày' },
        ],
        metrics: [
          { name: 'HbA1c', value: 6.2, unit: '%' },
          { name: 'Glucose', value: 6.5, unit: 'mmol/L' },
          { name: 'Triglycerid', value: 2.1, unit: 'mmol/L' },
          { name: 'Creatinin', value: 88, unit: 'µmol/L' },
        ],
        advice: 'Uống thuốc đúng giờ',
        nextFollowUp: '2026-12-14',
        recordedAt: '2026-09-15T08:15:00Z',
      };

      expect(compareStructuredEventContainment(labEvent, rxEvent)).toBe('right_contains_left');
      const consolidated = consolidateTimelineEvents([labEvent, rxEvent]);
      expect(consolidated.timeline).toHaveLength(1);
      expect(consolidated.mergedCount).toBe(1);
      expect(consolidated.timeline[0].diagnoses).toHaveLength(4);
      expect(consolidated.timeline[0].metrics).toHaveLength(4);
      expect(consolidated.timeline[0].medications).toHaveLength(1);
    });

    it('merges same-day visits at the same hospital across different doctors into a comprehensive exam dossier', () => {
      const cardioRx: HealthEvent = {
        id: 'ev_cardio',
        sourceFileId: 'file_cardio',
        sourceFileName: 'cardio.jpg',
        type: 'prescription',
        title: 'Đơn thuốc Tim mạch',
        date: '2026-09-15',
        facility: 'Bệnh viện Đại học Y Dược TP.HCM',
        doctorName: 'BS. Nguyễn Văn An',
        diagnoses: ['I10 - Tăng huyết áp vô căn'],
        medications: [{ name: 'Amlodipin 5mg' }],
        metrics: [],
        recordedAt: '2026-09-15T08:00:00Z',
      };

      const dermRx: HealthEvent = {
        id: 'ev_derm',
        sourceFileId: 'file_derm',
        sourceFileName: 'derm.jpg',
        type: 'prescription',
        title: 'Đơn thuốc Da liễu',
        date: '2026-09-15',
        facility: 'Bệnh viện Đại học Y Dược TP.HCM',
        doctorName: 'BS. Trần Thị Bình',
        diagnoses: ['L20 - Viêm da cơ địa'],
        medications: [{ name: 'Desloratadin 5mg' }],
        metrics: [],
        recordedAt: '2026-09-15T09:30:00Z',
      };

      const match = detectDuplicateEvent([cardioRx], dermRx);
      expect(match).not.toBeNull();
      expect(match?.confidence).toBe('high');

      const consolidated = consolidateTimelineEvents([cardioRx, dermRx]);
      expect(consolidated.mergedCount).toBe(1);
      expect(consolidated.timeline).toHaveLength(1);

      const merged = consolidated.timeline[0];
      expect(merged.type).toBe('comprehensive_exam');
      expect(merged.title).toBe('Hồ sơ khám tổng quát');
      expect(merged.doctorName).toBe('BS. Nguyễn Văn An; BS. Trần Thị Bình');
      expect(merged.diagnoses).toHaveLength(2);
      expect(merged.medications).toHaveLength(2);
      expect(merged.additionalSources?.map((s) => s.driveFileId)).toEqual(['file_derm']);
    });

    it('merges same-day specialist prescription into comprehensive checkup at the same clinic while preserving both doctors', () => {
      const eyeRx: HealthEvent = {
        id: 'ev_eye_0806',
        sourceFileId: 'file_eye_0806',
        sourceFileName: 'don_thuoc_mat.jpg',
        type: 'prescription',
        title: 'Đơn thuốc ngoại trú',
        date: '2026-06-08',
        facility: 'Bệnh viện Đại Học Y Dược TP.HCM - Phòng khám Bệnh viện Đại Học Y Dược 1',
        doctorName: 'BS.CKI. Phạm Lê Hoàng Anh',
        diagnoses: ['Viêm kết mí mắt (H10.5)'],
        medications: [
          { name: 'Natri Hyaluronat (SANLEIN EYE DROP 0.1% 5ML)', dosage: '0.1% 5ML', duration: '14 ngày' },
          { name: 'Fluorometholon (FLUMETHOLON 0.1% 5ML)', dosage: '0.1% 5ML', duration: '14 ngày' },
        ],
        metrics: [],
        advice: 'Bệnh nhân không dùng lại đơn thuốc này.',
        notes: 'Đã giao thuốc.',
        recordedAt: '2026-06-08T09:00:00Z',
      };

      const checkup: HealthEvent = {
        id: 'ev_checkup_0806',
        sourceFileId: 'file_checkup_0806',
        sourceFileName: 'ho_so_dinh_ky.pdf',
        type: 'comprehensive_exam',
        title: 'Hồ sơ sức khỏe định kỳ',
        date: '2026-06-08',
        facility: 'Bệnh Viện Đại Học Y Dược TP.HCM - Phòng Khám Bệnh viện Đại Học Y Dược 1',
        doctorName: 'BSCKI Trần Hữu Lợi',
        diagnoses: [
          'Z00.0 - Khám sức khỏe tổng quát',
          'Bệnh tăng huyết áp vô căn (nguyên phát) (I10)',
          'Bệnh đái tháo đường không phụ thuộc insulin (E11)',
        ],
        medications: [
          { name: 'Sitagliptin + Metformin (METFORMIN HCL 850/SITAGLIPTIN 50)', dosage: '50MG+850MG', duration: '90 ngày' },
        ],
        metrics: [
          { name: 'Định lượng HbA1c', value: 6.1, unit: '%' },
        ],
        advice: 'Định kỳ kiểm tra: Nội tiết, Tiêu hóa gan mật.',
        notes: 'Đã giao thuốc.',
        nextFollowUp: '2026-09-07',
        recordedAt: '2026-06-08T10:30:00Z',
      };

      const consolidated = consolidateTimelineEvents([eyeRx, checkup]);
      expect(consolidated.mergedCount).toBe(1);
      expect(consolidated.timeline).toHaveLength(1);

      const merged = consolidated.timeline[0];
      expect(merged.type).toBe('comprehensive_exam');
      expect(merged.title).toBe('Hồ sơ sức khỏe định kỳ');
      expect(merged.doctorName).toBe('BSCKI Trần Hữu Lợi; BS.CKI. Phạm Lê Hoàng Anh');
      expect(merged.medications).toHaveLength(3);
      expect(merged.diagnoses.some((d) => d.includes('H10.5'))).toBe(true);
      expect(merged.additionalSources?.map((s) => s.driveFileId)).toEqual(['file_eye_0806']);
    });

    it('does not merge same-day visits at different hospitals with different doctors and diagnoses', () => {
      const hospitalARx: HealthEvent = {
        id: 'ev_hosp_a',
        sourceFileId: 'file_hosp_a',
        sourceFileName: 'hosp_a.jpg',
        type: 'prescription',
        title: 'Đơn thuốc Tim mạch',
        date: '2026-09-15',
        facility: 'Bệnh viện Đại học Y Dược TP.HCM',
        doctorName: 'BS. Nguyễn Văn An',
        diagnoses: ['I10 - Tăng huyết áp vô căn'],
        medications: [{ name: 'Amlodipin 5mg' }],
        metrics: [],
        recordedAt: '2026-09-15T08:00:00Z',
      };

      const hospitalBRx: HealthEvent = {
        id: 'ev_hosp_b',
        sourceFileId: 'file_hosp_b',
        sourceFileName: 'hosp_b.jpg',
        type: 'prescription',
        title: 'Đơn thuốc Da liễu',
        date: '2026-09-15',
        facility: 'Bệnh viện Chợ Rẫy',
        doctorName: 'BS. Trần Thị Bình',
        diagnoses: ['L20 - Viêm da cơ địa'],
        medications: [{ name: 'Desloratadin 5mg' }],
        metrics: [],
        recordedAt: '2026-09-15T14:30:00Z',
      };

      expect(detectDuplicateEvent([hospitalARx], hospitalBRx)).toBeNull();
      const consolidated = consolidateTimelineEvents([hospitalARx, hospitalBRx]);
      expect(consolidated.mergedCount).toBe(0);
      expect(consolidated.timeline).toHaveLength(2);
    });

    it('preserves separate dates within 14 days when overlapping lab metrics have different measured values', () => {
      const visit1: HealthEvent = {
        id: 'ev_visit_nov18',
        sourceFileId: 'file_nov18',
        sourceFileName: 'xn_1811.pdf',
        type: 'test_result',
        title: 'Xét nghiệm theo dõi gan mật',
        date: '2026-11-18',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        diagnoses: ['Theo dõi tăng bilirubin máu'],
        medications: [],
        metrics: [
          { name: 'AST', standardKey: 'AST', value: 25, unit: 'U/L' },
          { name: 'ALT', standardKey: 'ALT', value: 22, unit: 'U/L' },
          { name: 'Creatinin', standardKey: 'CREATININ', value: 80, unit: 'µmol/L' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.1, unit: 'mmol/L' },
          { name: 'Bilirubin Gián Tiếp', standardKey: 'BILIRUBIN_INDIRECT', value: 3.2, unit: 'µmol/L', refRange: '3.4 - 13.7' },
        ],
        recordedAt: '2026-11-18T09:00:00Z',
      };

      const visit2: HealthEvent = {
        id: 'ev_visit_nov29',
        sourceFileId: 'file_nov29',
        sourceFileName: 'xn_2911.pdf',
        type: 'comprehensive_exam',
        title: 'Tái khám kiểm tra men gan và sắc tố mật',
        date: '2026-11-29',
        facility: 'Phòng khám Bệnh viện Đại học Y Dược 1',
        diagnoses: ['Theo dõi tăng bilirubin máu'],
        medications: [],
        metrics: [
          { name: 'AST', standardKey: 'AST', value: 25, unit: 'U/L' },
          { name: 'ALT', standardKey: 'ALT', value: 22, unit: 'U/L' },
          { name: 'Creatinin', standardKey: 'CREATININ', value: 80, unit: 'µmol/L' },
          { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.1, unit: 'mmol/L' },
          { name: 'Bilirubin Gián Tiếp', standardKey: 'BILIRUBIN_INDIRECT', value: 6.0, unit: 'µmol/L', refRange: '3.4 - 13.7' },
        ],
        recordedAt: '2026-11-29T09:00:00Z',
      };

      expect(compareStructuredEventContainment(visit1, visit2)).toBe('none');
      expect(detectDuplicateEvent([visit1], visit2)).toBeNull();
      const consolidated = consolidateTimelineEvents([visit1, visit2]);
      expect(consolidated.mergedCount).toBe(0);
      expect(consolidated.timeline).toHaveLength(2);
      expect(consolidated.timeline.map((e) => e.date)).toEqual(['2026-11-18', '2026-11-29']);
    });

    it('preserves primary numeric metric values when enriching missing refRange from duplicate entries and AI refinement', () => {
      const cleaned = cleanAndDeduplicateEventData({
        metrics: [
          { name: 'Bilirubin Gián Tiếp', value: 6.0, unit: 'µmol/L' },
          { name: 'Bilirubin gián tiếp', value: 3.2, unit: 'µmol/L', refRange: '3.4 - 13.7' },
        ],
      });
      expect(cleaned.metrics).toHaveLength(1);
      expect(cleaned.metrics![0].value).toBe(6.0);
      expect(cleaned.metrics![0].refRange).toBe('3.4 - 13.7');

      const original: HealthEvent = {
        id: 'ev_orig',
        sourceFileId: 'file_orig',
        sourceFileName: 'lab.pdf',
        type: 'test_result',
        title: 'Xét nghiệm máu',
        date: '2026-11-18',
        diagnoses: ['Theo dõi bilirubin'],
        medications: [],
        metrics: [
          { name: 'Bilirubin gián tiếp', value: 3.2, unit: 'µmol/L', refRange: '3.4 - 13.7' },
          { name: 'Vitamin D', standardKey: 'VITAMIN_D', value: 24, unit: 'ng/mL' },
        ],
        physicalExam: { height_cm: 145, weight_kg: 38 },
        recordedAt: '2026-11-18T08:00:00Z',
      };
      const aiOrganized: HealthEvent = {
        ...original,
        title: 'Phiếu kết quả xét nghiệm máu',
        // Simulate AI dropping Vitamin D and changing date to empty
        date: '',
        physicalExam: undefined,
        metrics: [{ name: 'Bilirubin Gián Tiếp', standardKey: 'BILIRUBIN_INDIRECT', value: 99, unit: 'µmol/L' }],
      };

      const preserved = preserveOrganizedEventClinicalData(original, aiOrganized);
      expect(preserved.date).toBe('2026-11-18');
      expect(preserved.physicalExam).toEqual({ height_cm: 145, weight_kg: 38 });
      expect(preserved.metrics).toHaveLength(2);
      expect(preserved.metrics.find((m) => m.standardKey === 'BILIRUBIN_INDIRECT')?.value).toBe(3.2);
      expect(preserved.metrics.find((m) => m.standardKey === 'VITAMIN_D')?.value).toBe(24);
    });

    it('losslessly splits pre-merged PDW/PLT, HGB/MCH, NRBC, and eAG/fasting-glucose records and rejects incompatible secondary units', () => {
      const cleaned = cleanAndDeduplicateEventData({
        metrics: [
          {
            category: 'Huyết học',
            name: 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)',
            standardKey: 'PLT',
            value: 271,
            unit: '10³/µL',
            secondaryValue: 13.8,
            secondaryUnit: '10 GSD',
            refRange: '150 - 419',
          },
          {
            category: 'Huyết học',
            name: 'Huyết Sắc Tố (Hb)',
            standardKey: 'HGB',
            value: 14.3,
            unit: 'g/dL',
            secondaryValue: 28.8,
            secondaryUnit: 'pg',
            refRange: '13 - 17',
          },
          {
            category: 'Huyết học',
            name: 'Bạch Cầu (WBC)',
            standardKey: 'WBC',
            value: 4.7,
            unit: '10³/µL',
            secondaryValue: 51.9,
            secondaryUnit: '%',
            refRange: '4 - 10',
          },
          {
            category: 'Sinh hóa',
            name: 'Ước Lượng Glucose Máu Trung Bình (eAG)',
            standardKey: 'GLUCOSE',
            value: 4.86,
            unit: 'mmol/L',
            secondaryValue: 105,
            secondaryUnit: 'mg/dL',
            refRange: '3.9-5.5',
          },
          {
            category: 'Sinh hóa',
            name: 'Chỉ số đặc biệt',
            standardKey: 'CUSTOM_X',
            value: 12,
            unit: '%',
          },
          {
            category: 'Sinh hóa',
            name: 'Chỉ số đặc biệt',
            standardKey: 'CUSTOM_X',
            value: 4.5,
            unit: 'g/L',
          },
        ],
      });

      const byKey = new Map((cleaned.metrics || []).map((m) => [m.standardKey, m]));
      expect(byKey.get('PLT')?.value).toBe(271);
      expect(byKey.get('PLT')?.secondaryValue).toBeUndefined();
      expect(byKey.get('PDW')?.value).toBe(13.8);

      expect(byKey.get('HGB')?.value).toBe(14.3);
      expect(byKey.get('HGB')?.secondaryValue).toBeUndefined();
      expect(byKey.get('MCH')?.value).toBe(28.8);

      expect(byKey.get('WBC')?.value).toBe(4.7);
      expect(byKey.get('WBC')?.secondaryValue).toBeUndefined();

      expect(byKey.get('GLUCOSE')?.value).toBe(4.86);
      expect(byKey.get('GLUCOSE')?.secondaryValue).toBeUndefined();
      expect(byKey.get('EAG')?.value).toBe(105);

      // Incompatible units on unknown keys stay distinct instead of folding into secondaryValue
      expect(byKey.get('CUSTOM_X')?.value).toBe(12);
      expect(byKey.get('CUSTOM_X_G_L')?.value).toBe(4.5);
      expect(new Set((cleaned.metrics || []).map((m) => m.standardKey)).size).toBe(cleaned.metrics?.length);
      expect((cleaned.metrics || []).every((m) => /^[A-Z0-9_#]+$/.test(m.standardKey || ''))).toBe(true);
    });

    it('preserves both biopsy specimen extractedData blocks instead of overwriting when merging same-day pathology events', () => {
      const colonBiopsy: HealthEvent = {
        id: 'ev_biopsy_colon',
        sourceFileId: 'file_021226',
        sourceFileName: 'ket-qua-xet-nghiem-mo-benh-hoc-021226.pdf',
        type: 'test_result',
        title: 'Kết quả xét nghiệm mô bệnh học',
        date: '2026-11-27',
        facility: 'Phòng khám Đa Khoa Tâm Anh Quận 7',
        doctorName: 'BS.CKI Hồ Thanh Trúc',
        diagnoses: ['Polyp đại trực tràng'],
        medications: [],
        metrics: [],
        extractedData: {
          PathCode: 'G26-32483',
          'Vị trí sinh thiết': 'ĐẠI TRÀNG SIGMA, TRỰC TRÀNG',
          'Phương pháp nhuộm': 'HE',
          'Nhận xét đại thể': '- Lọ 1 (trực tràng): 01 polyp kích thước 15 x 7 x 5 mm.',
          'Nhận xét vi thể': 'Trên 02 tiêu bản: U tuyến ống nghịch sản độ thấp.',
          'Kết luận giải phẫu bệnh': 'Cả 2 lọ: U tuyến ống, nghịch sản độ thấp, diện cắt chân u không còn tổn thương.',
        },
        recordedAt: '2026-12-07T07:57:38.000Z',
      };

      const gastricBiopsy: HealthEvent = {
        id: 'ev_biopsy_gastric',
        sourceFileId: 'file_011226',
        sourceFileName: 'ket-qua-xet-nghiem-mo-benh-hoc-011226.pdf',
        type: 'test_result',
        title: 'Kết quả xét nghiệm mô bệnh học',
        date: '2026-11-27',
        facility: 'Phòng khám Đa Khoa Tâm Anh Quận 7',
        doctorName: 'BS.CKI Hồ Thanh Trúc',
        diagnoses: ['Viêm niêm mạc dạ dày mạn tính mức độ vừa, không hoạt động, teo tuyến mức độ nặng và chuyển sản ruột nặng'],
        medications: [],
        metrics: [],
        extractedData: {
          PathCode: 'G26-32482',
          'Chẩn đoán lâm sàng': 'T/D chuyển sản ruột ở hang vị',
          'Vị trí sinh thiết': 'Hang vị',
          'Phương pháp nhuộm': 'HE',
          'Nhận xét đại thể': '01 mảnh bệnh phẩm kích thước 2 x 1 x 1 mm, màu trắng xám.',
          'Nhận xét vi thể': 'Trên 01 tiêu bản: mảnh sinh thiết niêm mạc dạ dày teo tuyến nặng.',
          'Kết luận giải phẫu bệnh': 'Viêm niêm mạc dạ dày mạn tính mức độ vừa, teo tuyến mức độ nặng và chuyển sản ruột nặng.',
        },
        recordedAt: '2026-12-07T07:57:52.000Z',
      };

      const merged = mergeHealthEvents(colonBiopsy, gastricBiopsy);
      expect(String(merged.extractedData?.PathCode)).toContain('G26-32483');
      expect(String(merged.extractedData?.PathCode)).toContain('G26-32482');
      expect(String(merged.extractedData?.['Vị trí sinh thiết'])).toContain('ĐẠI TRÀNG SIGMA, TRỰC TRÀNG');
      expect(String(merged.extractedData?.['Vị trí sinh thiết'])).toContain('Hang vị');
      expect(String(merged.extractedData?.['Phương pháp nhuộm'])).toBe('HE');
      expect(String(merged.extractedData?.['Chẩn đoán lâm sàng'])).toContain('G26-32482');
      expect(String(merged.extractedData?.['Chẩn đoán lâm sàng'])).toContain('T/D chuyển sản ruột ở hang vị');
      expect(String(merged.extractedData?.['Nhận xét đại thể'])).toContain('01 polyp kích thước 15 x 7 x 5 mm');
      expect(String(merged.extractedData?.['Nhận xét đại thể'])).toContain('01 mảnh bệnh phẩm kích thước 2 x 1 x 1 mm');
      expect(String(merged.extractedData?.['Kết luận giải phẫu bệnh'])).toContain('U tuyến ống, nghịch sản độ thấp');
      expect(String(merged.extractedData?.['Kết luận giải phẫu bệnh'])).toContain('chuyển sản ruột nặng');

      // Merging the incoming biopsy again stays idempotent (no duplicate specimen blocks)
      const remerged = mergeHealthEvents(merged, gastricBiopsy);
      expect(String(remerged.extractedData?.['Kết luận giải phẫu bệnh']).match(/chuyển sản ruột nặng/g)).toHaveLength(1);
      expect(String(remerged.extractedData?.PathCode).match(/G26-32482/g)).toHaveLength(1);
    });

    it('combines distinct imaging conclusions of the same modality and keeps distinct ICD subcodes separate when merging', () => {
      const eventA: HealthEvent = {
        id: 'ev_a',
        sourceFileId: 'f_a',
        sourceFileName: 'a.pdf',
        type: 'comprehensive_exam',
        title: 'Khám tiêu hóa',
        date: '2026-11-27',
        diagnoses: ['Viêm teo niêm mạc dạ dày C2 theo dõi chuyển sản ruột (K29.4)'],
        medications: [],
        metrics: [],
        imagingResults: [
          {
            modality: 'Siêu âm ổ bụng',
            findings: 'Gan tăng âm nhẹ.',
            conclusion: 'Gan nhiễm mỡ độ 1',
          },
        ],
        recordedAt: '2026-11-27T08:00:00Z',
      };

      const eventB: HealthEvent = {
        id: 'ev_b',
        sourceFileId: 'f_b',
        sourceFileName: 'b.pdf',
        type: 'imaging',
        title: 'Siêu âm bổ sung',
        date: '2026-11-27',
        diagnoses: ['Viêm dạ dày tá tràng (K29.9)'],
        medications: [],
        metrics: [],
        imagingResults: [
          {
            modality: 'Siêu âm ổ bụng',
            findings: 'Thành túi mật có polyp d = 4mm.',
            conclusion: 'Polyp túi mật 4mm',
          },
        ],
        recordedAt: '2026-11-27T09:00:00Z',
      };

      const merged = mergeHealthEvents(eventA, eventB);
      expect(merged.diagnoses).toContain('Viêm teo niêm mạc dạ dày C2 theo dõi chuyển sản ruột (K29.4)');
      expect(merged.diagnoses).toContain('Viêm dạ dày tá tràng (K29.9)');
      expect(merged.imagingResults?.[0].conclusion).toContain('Gan nhiễm mỡ độ 1');
      expect(merged.imagingResults?.[0].conclusion).toContain('Polyp túi mật 4mm');
    });
  });
});
