import { describe, expect, it } from 'vitest';
import type { FamilyMember, HealthProfile } from '../types';
import { prepareDataForDeepDive, prepareNarrativeSummaryInput } from './deepDiveDataPrep';
import { buildMedicationKey } from './medicationReminderService';

const femaleMember: FamilyMember = {
  id: 'm-female',
  name: 'Chị Lan',
  role: 'mother',
  gender: 'female',
  birthDate: '1988-05-12',
  driveFolderId: 'folder-1',
  profileFileId: 'profile-1',
};

describe('prepareDataForDeepDive', () => {
  it('distills duplicates and reclassifies stale OCR flags while preserving full clinical detail and raw JSON untouched', () => {
    const longAdvice =
      'Theo dõi sát kết quả giải phẫu bệnh polyp đại tràng sau 7 ngày, tiếp tục dùng thuốc điều trị tiệt trừ HP đủ 14 ngày theo đúng giờ quy định và tái khám tiêu hóa kiểm tra hơi thở C13 sau khi ngưng kháng sinh ít nhất 4 tuần để đánh giá hiệu quả điều trị dứt điểm.';

    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'evt-old',
          sourceFileId: 's-old',
          sourceFileName: 'old.pdf',
          type: 'test_result',
          title: 'Khám sức khỏe 2021',
          date: '2021-04-10',
          diagnoses: [],
          medications: [],
          metrics: [
            // Stale OCR flag 'high' on normal ESR_2H (mm/2h < 25 mm) -> reclassified to normal and omitted pre-3Y (non-core)
            {
              name: 'Máu lắng 2h (VS 2h)',
              standardKey: 'TOC_DO_MAU_LANG_2H',
              value: 18,
              unit: 'mm/2h',
              refRange: '< 25 mm',
              status: 'high',
            },
            // Normal qualitative microscopy with stale OCR flag -> reclassified to normal and omitted pre-3Y
            {
              name: 'TẾ BÀO THƯỢNG BÌ',
              value: '+',
              unit: '',
              status: 'abnormal',
            },
            // Truly abnormal Vitamin D -> retained pre-3Y with standardized status
            {
              name: '25-OH Vitamin D',
              value: 21,
              unit: 'ng/mL',
              refRange: '30 - 100',
              status: 'normal',
            },
          ],
          recordedAt: '2021-04-10T08:00:00.000Z',
        },
        {
          id: 'evt-recent',
          sourceFileId: 's-new',
          sourceFileName: 'recent.pdf',
          type: 'comprehensive_exam',
          title: 'Khám tổng quát & Nội soi 2026',
          date: '2026-11-20',
          facility: 'BV Đại học Y Dược',
          diagnoses: [
            'Z00.0 - Khám sức khỏe tổng quát',
            'Polyp đại tràng sigma (D12.5)',
            'Polyp đại tràng sigma',
          ],
          medications: [
            {
              name: 'Esomeprazol (Nexium 40mg)',
              dosage: '40mg',
              frequency: '1 lần/ngày',
              duration: '14 ngày',
              instructions: 'Uống trước ăn sáng 30 phút',
            },
            {
              name: 'Esomeprazole 40mg',
              dosage: '40mg',
              frequency: '1 lần/ngày',
              instructions: 'Uống 1 viên/ngày',
            },
          ],
          metrics: [
            {
              name: 'KÝ SINH TRÙNG',
              value: 'Không thấy',
              unit: '',
              status: 'abnormal',
            },
            {
              name: 'Creatinin [Huyết Thanh]',
              value: 102,
              unit: 'µmol/L',
              status: 'normal',
            },
          ],
          imagingResults: [
            {
              modality: 'Siêu âm tuyến vú',
              findings: 'Vú phải vị trí 10h có nang đơn thuần kích thước 5x3 mm.',
              conclusion: 'Nang vú phải (BI-RADS 2).',
            },
            {
              modality: 'Siêu âm tuyến vú bệnh lý',
              findings: 'Nang đơn thuần vú phải 5x3 mm, chưa ghi nhận u đặc.',
              conclusion: 'Vú phải: BI-RADS 2.',
            },
          ],
          extractedData: {
            phongKham: 'Phòng khám Ngoại vú 501',
            maSoVien: 'KB820320/25',
            barcode: '987654321',
            pathologicalDiagnosis: 'Polyp ống tuyến đại tràng nghịch sản độ thấp',
            surgicalMargins: 'Diện cắt lành tính',
            bowelPreparationScore: '9/9',
          },
          advice: `${longAdvice} Kết quả xét nghiệm là công cụ để giúp chẩn đoán.`,
          recommendations: ['Nội soi kiểm tra lại sau 3 năm'],
          notes: 'Nang vú phải (BI-RADS 2).',
          nextFollowUp: '2026-12-20',
          expectedResultDate: '2026-12-04',
          expectedResultDescription: 'Kết quả giải phẫu bệnh',
          recordedAt: '2026-11-20T09:00:00.000Z',
        },
      ],
      sources: [],
      cycles: [
        {
          id: 'c1',
          startDate: '2026-11-08',
          endDate: '2026-11-12',
          flowLevel: 'medium',
          updatedAt: '2026-11-12T00:00:00.000Z',
        },
      ],
      summary: {
        latestDiagnoses: ['Polyp đại tràng sigma'],
        latestMetrics: {},
        narrative: 'Tóm tắt được tạo sau lần số hóa gần nhất.',
        narrativeUpdatedAt: '2026-11-20T10:00:00.000Z',
      },
      createdAt: '2021-04-10T00:00:00.000Z',
      updatedAt: '2026-11-20T09:00:00.000Z',
    };

    const rawSnapshot = JSON.stringify(profile);
    const prepared = prepareDataForDeepDive(femaleMember, profile);

    // 100% raw JSON remains completely untouched
    expect(JSON.stringify(profile)).toBe(rawSnapshot);
    expect(prepared.summary).toMatchObject({
      narrative: 'Tóm tắt được tạo sau lần số hóa gần nhất.',
      narrativeUpdatedAt: '2026-11-20T10:00:00.000Z',
    });
    expect(prepareNarrativeSummaryInput(femaleMember, profile).summary).not.toHaveProperty('narrative');
    expect(prepareNarrativeSummaryInput(femaleMember, profile).summary)
      .not.toHaveProperty('narrativeUpdatedAt');

    // Pre-3Y event keeps only truly abnormal Vitamin D (drops falsely flagged ESR_2H & Epithelial cells)
    expect(prepared.tm[0].inFocus3Y).toBe(false);
    expect(prepared.tm[0].metrics?.map((m) => ({ key: m.key, st: m.st }))).toEqual([
      { key: 'VITAMIN_D', st: 'warning_low' },
    ]);

    // Recent event distills duplicates, reclassifies metrics, strips admin extractedData, preserves full advice/pathology/imaging
    const recent = prepared.tm[1];
    expect(recent.inFocus3Y).toBe(true);
    expect(recent.resultExpected).toEqual({
      date: '2026-12-04',
      item: 'Kết quả giải phẫu bệnh',
    });
    expect(recent.diag).toEqual(['Polyp đại tràng sigma (D12.5)']);
    expect(recent.meds).toHaveLength(1);
    expect(recent.meds?.[0]).toMatchObject({
      n: 'Esomeprazol (Nexium 40mg)',
      dos: '40mg',
      inst: 'Uống trước ăn sáng 30 phút',
    });
    expect(recent.metrics?.find((m) => m.key === 'CREATININ')?.st).toBe('warning_high');
    expect(recent.metrics?.find((m) => m.name.includes('KÝ SINH TRÙNG'))?.st).toBe('normal');

    expect(recent.img).toHaveLength(1);
    expect(recent.img?.[0].finding).toContain('5x3 mm');
    expect(recent.img?.[0].conclusion).toContain('BI-RADS 2');

    expect(recent.ext).toEqual({
      pathologicalDiagnosis: 'Polyp ống tuyến đại tràng nghịch sản độ thấp',
      surgicalMargins: 'Diện cắt lành tính',
      bowelPreparationScore: '9/9',
    });
    expect(recent.adv).toBe(longAdvice);
    expect(recent.rec).toEqual(['Nội soi kiểm tra lại sau 3 năm.']);
    expect(recent.notes).toBeUndefined();
    expect(recent.followUp).toBe('20/12/2026');
    expect(prepared.cycles).toEqual([{ start: '2026-11-08', end: '2026-11-12', flow: 'medium' }]);
  });

  it('normalizes metrics to 1 canonical unit/ref, forwards needsReview & clinicalPendingItems, and keeps vaccine target/lot', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'evt-unified',
          sourceFileId: 's-1',
          sourceFileName: 'diag.pdf',
          type: 'comprehensive_exam',
          title: 'Khám tổng quát',
          date: '2026-02-07',
          needsReview: true,
          reviewNote: 'Cân nặng lệch bất thường so với chuỗi lịch sử.',
          diagnoses: ['Khám tổng quát'],
          medications: [],
          metrics: [
            {
              name: 'Creatinin',
              value: 0.56,
              unit: 'mg/dL',
              refRange: '50.4 - 70.7',
              needsReview: true,
              reviewNote: 'Cần đối chiếu.',
            },
            {
              name: 'Triglycerides',
              value: 105,
              unit: 'mg/dL',
              refRange: 'Optimal: < 1.00; Borderline high: 1.00 - 1.50; High: > 1.50',
            },
          ],
          vaccinations: [
            {
              vaccineName: 'Engerix B',
              targetDisease: 'Viêm gan B',
              doseNumber: 1,
              lotNumber: 'AHBVC123',
              administeredDate: '2026-02-07',
            },
          ],
          recordedAt: '2026-02-07T09:00:00.000Z',
        },
      ],
      sources: [],
      summary: {
        latestDiagnoses: ['Khám tổng quát'],
        latestMetrics: {},
        clinicalPendingItems: ['Chờ đối chiếu kết quả giải phẫu bệnh từ sự kiện 01/02/2026.'],
      },
      createdAt: '2026-02-07T00:00:00.000Z',
      updatedAt: '2026-02-07T09:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    const creatinin = prepared.tm[0].metrics?.find((m) => m.key === 'CREATININ');
    const trig = prepared.tm[0].metrics?.find((m) => m.key === 'TRIGLYCERID');

    expect(creatinin).toMatchObject({
      val: '49.5',
      unit: 'µmol/L',
      ref: '50.4 - 70.7',
      needsReview: true,
      reviewNote: 'Cần đối chiếu.',
    });
    expect(trig).toMatchObject({
      val: '1.19',
      unit: 'mmol/L',
      ref: '< 1.00',
    });
    expect(prepared.summary?.clinicalPendingItems).toEqual([
      'Chờ đối chiếu kết quả giải phẫu bệnh từ sự kiện 01/02/2026.',
    ]);
    expect(prepared.dataReviewAlerts).toEqual([
      '2026-02-07 (Khám tổng quát): Cân nặng lệch bất thường so với chuỗi lịch sử.',
    ]);
    expect(prepared.tm[0].vacc?.[0]).toMatchObject({
      n: 'Engerix B',
      target: 'Viêm gan B',
      lot: 'AHBVC123',
      dose: 1,
    });
  });

  it('uses the normalized summary for deep-dive instead of stale JSON diagnoses', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'latest',
          sourceFileId: 'source-latest',
          sourceFileName: 'ket-qua.pdf',
          type: 'test_result',
          title: 'Xét nghiệm men gan',
          date: '2026-03-10',
          diagnoses: ['Tăng AST (GOT) đơn độc nhẹ', 'Tăng hoạt độ AST (GOT)'],
          medications: [],
          metrics: [],
          recordedAt: '2026-03-10T09:00:00.000Z',
        },
      ],
      sources: [],
      summary: {
        latestDiagnoses: ['Chẩn đoán cũ không còn mới nhất'],
        latestMetrics: {},
      },
      createdAt: '2026-03-10T00:00:00.000Z',
      updatedAt: '2026-03-10T09:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    expect(prepared.summary?.latestDiagnoses).not.toContain('Chẩn đoán cũ không còn mới nhất');
    expect(prepared.summary?.latestDiagnoses).toHaveLength(1);
  });

  it('adds explicit personal-context gaps, tracked current medications, ages, and merges complementary same-day records', () => {
    const today = new Date().toISOString().slice(0, 10);
    const prescriptionId = 'rx-today';
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'lab-today',
          sourceFileId: 'lab-file',
          sourceFileName: 'lab.pdf',
          type: 'test_result',
          title: 'Xét nghiệm và theo dõi tại nhà',
          date: today,
          facility: 'Phòng khám Gia đình',
          doctorName: 'BS. Nguyễn Văn A',
          diagnoses: [],
          medications: [],
          metrics: [{ name: 'Huyết áp tự đo', value: '125/80', unit: 'mmHg' }],
          recordedAt: `${today}T08:00:00.000Z`,
        },
        {
          id: prescriptionId,
          sourceFileId: 'rx-file',
          sourceFileName: 'prescription.pdf',
          type: 'prescription',
          title: 'Đơn thuốc',
          date: today,
          facility: 'Phòng khám Gia đình',
          doctorName: 'BS. Nguyễn Văn A',
          diagnoses: ['Tình trạng cần theo dõi'],
          medications: [{
            name: 'Losartan 50mg',
            dosage: '50mg',
            frequency: '1 lần/ngày',
            timing: 'Buổi sáng',
            instructions: 'Uống sau ăn',
          }],
          metrics: [],
          extractedData: {
            allergies: 'Chưa rõ, cần xác nhận',
            familyHistory: 'Có ghi nhận trong hồ sơ',
            lifestyle: 'Đi bộ thường xuyên',
            currentSymptoms: 'Không ghi nhận triệu chứng hiện tại',
          },
          recordedAt: `${today}T08:10:00.000Z`,
        },
      ],
      sources: [],
      medicationOverrides: {
        [buildMedicationKey(prescriptionId, 'Losartan 50mg')]: {
          medicationKey: buildMedicationKey(prescriptionId, 'Losartan 50mg'),
          isMaintenance: true,
          startDate: today,
          updatedAt: `${today}T08:00:00.000Z`,
        },
      },
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: `${today}T00:00:00.000Z`,
      updatedAt: `${today}T08:10:00.000Z`,
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);

    expect(prepared.totalEvents).toBe(2);
    expect(prepared.preparedEvents).toBe(1);
    expect(prepared.episodeConsolidation?.mergedRecords).toBe(1);
    expect(prepared.tm).toHaveLength(1);
    expect(prepared.tm[0].diag).toContain('Tình trạng cần theo dõi');
    expect(prepared.tm[0].ageYearsAtEvent).toBeGreaterThan(0);
    expect(prepared.currentMedicationContext.activeAccordingToAppSchedule).toEqual([
      expect.objectContaining({
        name: 'Losartan 50mg',
        startDate: today,
        recordedIndication: ['Tình trạng cần theo dõi'],
        maintenance: true,
        actualUseConfirmedToday: false,
      }),
    ]);
    expect(prepared.personalContext.allergies).toMatchObject({
      status: 'recorded',
      entries: [expect.objectContaining({ value: 'Chưa rõ, cần xác nhận' })],
    });
    expect(prepared.personalContext.familyHistory.status).toBe('recorded');
    expect(prepared.personalContext.lifestyle.status).toBe('recorded');
    expect(prepared.personalContext.currentSymptoms.status).toBe('recorded');
    expect(prepared.personalContext.homeMonitoring.entries).toEqual([
      expect.objectContaining({ label: 'Huyết áp tự đo', date: today }),
    ]);
  });

  it('marks personal context as not recorded rather than interpreting missing data as negative', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);

    expect(prepared.personalContext.allergies).toEqual({ status: 'not_recorded', entries: [] });
    expect(prepared.currentMedicationContext.status).toBe('not_recorded');
    expect(prepared.currentMedicationContext.activeAccordingToAppSchedule).toEqual([]);
  });

  it('keeps repeated home measurements on separate dates and does not treat historical symptoms as current', () => {
    const makeEvent = (id: string, date: string) => ({
      id,
      sourceFileId: `${id}-file`,
      sourceFileName: `${id}.pdf`,
      type: 'other' as const,
      title: 'Theo dõi tại nhà',
      date,
      facility: '',
      diagnoses: [],
      medications: [],
      metrics: [],
      notes: 'Tự theo dõi tại nhà: Huyết áp 120/80 mmHg',
      extractedData: { symptoms: 'Đau đầu' },
      recordedAt: `${date}T08:00:00.000Z`,
    });
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        makeEvent('home-1', '2026-01-10'),
        makeEvent('home-2', '2026-01-12'),
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-12T08:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);

    expect(prepared.personalContext.homeMonitoring.entries.map((entry) => entry.date)).toEqual([
      '2026-01-10',
      '2026-01-12',
    ]);
    expect(prepared.personalContext.currentSymptoms.status).toBe('not_recorded');
  });

  it('retains pre-3Y oncology/infection markers, keeps unranged metrics as unknown, separates APTT_RATIO, and never suppresses pathology with diagnoses', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'ev-pre3y-markers',
          sourceFileId: 's-old',
          sourceFileName: 'old.pdf',
          type: 'test_result',
          title: 'Xét nghiệm tiền sử 2021',
          date: '2021-05-10',
          diagnoses: ['CARCINOMA ỐNG TUYẾN VÚ TẠI CHỖ'],
          medications: [],
          metrics: [
            { name: 'HBsAg', value: 'Âm tính', unit: '' },
            { name: 'CEA', value: 2.1, unit: 'ng/mL', refRange: '0 - 5' },
          ],
          extractedData: {
            'Kết quả sinh thiết vú': 'CARCINOMA ỐNG TUYẾN VÚ TẠI CHỖ, BIẾN ĐỔI NHÂN ĐỘ THẤP',
          },
          recordedAt: '2021-05-10T08:00:00.000Z',
        },
        {
          id: 'ev-recent-coag',
          sourceFileId: 's-new',
          sourceFileName: 'coag.pdf',
          type: 'test_result',
          title: 'Đông máu & Xét nghiệm 2026',
          date: '2026-11-20',
          diagnoses: [],
          medications: [],
          metrics: [
            { name: 'APTT', value: 28.1, unit: 'giây (s)', refRange: '26.0 - 36.0' },
            { name: 'Tỷ lệ APTT bệnh/ APTT chứng', standardKey: 'APTT_ALT_TY_LE', value: 0.95, unit: '', refRange: '0.8 - 1.2' },
            { name: 'Xét nghiệm lạ chưa có khoảng tham chiếu', value: 42, unit: 'U/L' },
          ],
          recordedAt: '2026-11-20T08:00:00.000Z',
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2021-05-10T00:00:00.000Z',
      updatedAt: '2026-11-20T08:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    expect(prepared.tm[0].metrics?.map((m) => m.key)).toEqual(['HBSAG', 'CEA']);
    expect(prepared.tm[0].ext).toEqual({
      'Kết quả sinh thiết vú': 'CARCINOMA ỐNG TUYẾN VÚ TẠI CHỖ, BIẾN ĐỔI NHÂN ĐỘ THẤP',
    });

    const coagMetrics = prepared.tm[1].metrics || [];
    expect(coagMetrics.map((m) => m.key)).toContain('APTT');
    expect(coagMetrics.map((m) => m.key)).toContain('APTT_RATIO');
    expect(coagMetrics.find((m) => m.name.includes('chưa có khoảng'))?.st).toBe('unknown');
  });

  it('includes currentHealthSnapshot, strips billing/consumable/ID noise, and deduplicates unchanging normal series while preserving >=15% fluctuations', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'visit-1',
          sourceFileId: 'drive-1',
          sourceFileName: 'kham1.pdf',
          type: 'test_result',
          title: 'Khám định kỳ 1',
          date: '2025-05-01',
          diagnoses: [],
          medications: [],
          metrics: [
            // Unchanging normal metric (100 -> 102, ~2% variation) -> kept only on latest visit
            { name: 'ALP', value: 100, unit: 'U/L', refRange: '35 - 104', status: 'normal' },
            // Normal metric with >= 15% fluctuation (50 -> 80, 60% change) -> kept on both visits
            { name: 'GGT', value: 50, unit: 'U/L', refRange: '0 - 100', status: 'normal' },
          ],
          notes: 'Bơm kim tiêm 5ml và găng tay y tế 150.000 d [123e4567-e89b-12d3-a456-426614174000]. Theo dõi men gan.',
          extractedData: {
            vatTuTieuHao: 'Bơm kim tiêm 5ml, găng tay',
            bangKeChiPhi: 'Tổng thanh toán 1.250.000 VND',
            fileId: 'drive_file_123456',
            pathologicalDiagnosis: 'Viêm dạ dày mạn nhẹ',
          },
          recordedAt: '2025-05-01T08:00:00.000Z',
        },
        {
          id: 'visit-2',
          sourceFileId: 'drive-2',
          sourceFileName: 'kham2.pdf',
          type: 'test_result',
          title: 'Khám định kỳ 2',
          date: '2026-06-01',
          diagnoses: [],
          medications: [],
          metrics: [
            { name: 'ALP', value: 102, unit: 'U/L', refRange: '35 - 104', status: 'normal' },
            { name: 'GGT', value: 80, unit: 'U/L', refRange: '0 - 100', status: 'normal' },
          ],
          advice: 'Tổng thanh toán 500.000 VND tại quầy thu ngân. Uống đủ nước và tái khám sau 3 tháng.',
          recordedAt: '2026-06-01T08:00:00.000Z',
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2025-05-01T00:00:00.000Z',
      updatedAt: '2026-06-01T08:00:00.000Z',
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    expect(prepared.currentHealthSnapshot).toBeDefined();
    expect(prepared.currentHealthSnapshot?.member.name).toBe('Chị Lan');

    // Noise removed, pathology kept
    expect(prepared.tm[0].ext).toEqual({ pathologicalDiagnosis: 'Viêm dạ dày mạn nhẹ' });
    expect(prepared.tm[0].notes).toBe('Theo dõi men gan.');
    expect(prepared.tm[1].adv).toBe('Uống đủ nước và tái khám sau 3 tháng.');

    // Unchanging normal ALP omitted from older visit-1, kept on latest visit-2; >=15% fluctuating GGT kept on both
    expect(prepared.tm[0].metrics?.map((m) => m.key)).toEqual(['GGT']);
    expect(prepared.tm[1].metrics?.map((m) => m.key)).toEqual(['ALP', 'GGT']);
  });

  it('caps in-focus event metrics at 30, ranks abnormal metrics first, and omits redundant ref on normal metrics', () => {
    const today = new Date().toISOString().slice(0, 10);
    const manyNormalMetrics = Array.from({ length: 40 }, (_, i) => ({
      name: `Chỉ số bình thường ${i + 1}`,
      value: 10 + i,
      unit: 'U/L',
      refRange: '0 - 100',
      status: 'normal' as const,
    }));

    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'many-metrics',
          sourceFileId: 's-many',
          sourceFileName: 'many.pdf',
          type: 'comprehensive_exam',
          title: 'Khám tổng quát nhiều chỉ số',
          date: today,
          diagnoses: [],
          medications: [],
          metrics: [
            ...manyNormalMetrics,
            {
              name: 'ALT (GPT)',
              value: 85,
              unit: 'U/L',
              refRange: '< 35',
              status: 'high',
            },
          ],
          recordedAt: `${today}T08:00:00.000Z`,
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: `${today}T00:00:00.000Z`,
      updatedAt: `${today}T08:00:00.000Z`,
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    const metrics = prepared.tm[0].metrics || [];
    expect(metrics).toHaveLength(30);
    expect(metrics[0].name).toBe('ALT (GPT)');
    expect(metrics[0].ref).toBe('< 35');
    expect(metrics[1].st).toBe('normal');
    expect(metrics[1].ref).toBeUndefined();
  });

  it('prunes normal low-yield echocardiogram geometry sub-metrics while keeping EF, PAPs, and abnormal cardiac metrics', () => {
    const today = new Date().toISOString().slice(0, 10);
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'echo-visit',
          sourceFileId: 's-echo',
          sourceFileName: 'echo.pdf',
          type: 'comprehensive_exam',
          title: 'Khám tổng quát kèm siêu âm tim',
          date: today,
          diagnoses: ['Khám sức khỏe tổng quát'],
          medications: [],
          imagingResults: [
            {
              modality: 'Siêu âm tim',
              findings: 'Buồng tim không giãn, chức năng tâm thu thất trái bảo tồn.',
              conclusion: 'Siêu âm tim trong giới hạn bình thường.',
            },
          ],
          metrics: [
            { name: 'AO', standardKey: 'AO', value: 28, unit: 'mm', status: 'normal' },
            { name: 'LAD', standardKey: 'LAD', value: 30, unit: 'mm', status: 'normal' },
            { name: 'IVSd', standardKey: 'IVSD', value: 8, unit: 'mm', status: 'normal' },
            { name: 'LVIDd', standardKey: 'LVIDD', value: 44, unit: 'mm', status: 'normal' },
            { name: 'LVPWd', standardKey: 'LVPWD', value: 8, unit: 'mm', status: 'normal' },
            { name: 'EF (Simpson)', standardKey: 'EF_SIMPSON', value: 62, unit: '%', status: 'normal' },
            { name: 'PAPs', standardKey: 'PAPS', value: 21, unit: 'mmHg', status: 'normal' },
            { name: 'TAPSE', standardKey: 'TAPSE', value: 14, unit: 'mm', refRange: '>= 17', status: 'low' },
          ],
          recordedAt: `${today}T08:00:00.000Z`,
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: `${today}T00:00:00.000Z`,
      updatedAt: `${today}T08:00:00.000Z`,
    };

    const prepared = prepareDataForDeepDive(femaleMember, profile);
    const keys = (prepared.tm[0].metrics || []).map((m) => m.key);
    expect(keys).not.toContain('AO');
    expect(keys).not.toContain('LAD');
    expect(keys).not.toContain('IVSD');
    expect(keys).not.toContain('LVIDD');
    expect(keys).not.toContain('LVPWD');
    expect(keys).toContain('EF_SIMPSON');
    expect(keys).toContain('PAPS');
    expect(keys).toContain('TAPSE');
  });

  it('builds a dedicated lightweight prepareNarrativeSummaryInput payload without heavy deep-dive snapshots', () => {
    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'old-check',
          sourceFileId: 's-old',
          sourceFileName: 'old.pdf',
          type: 'comprehensive_exam',
          title: 'Khám định kỳ cũ',
          date: '2025-01-10',
          diagnoses: ['Tăng men gan'],
          medications: [],
          metrics: [
            { name: 'GGT', value: 92, unit: 'U/L', refRange: '< 55', status: 'high' },
            { name: 'ALT', value: 24, unit: 'U/L', refRange: '< 35', status: 'normal' },
          ],
          imagingResults: [
            {
              modality: 'Siêu âm ổ bụng',
              findings: 'Gan nhu mô tăng âm lan tỏa mức độ vừa, đường mật không giãn, lách không to.',
              conclusion: 'Gan nhiễm mỡ độ II.',
            },
          ],
          advice: 'Ăn nhiều rau xanh và hạn chế đồ dầu mỡ.',
          recordedAt: '2025-01-10T08:00:00.000Z',
        },
        {
          id: 'new-check',
          sourceFileId: 's-new',
          sourceFileName: 'new.pdf',
          type: 'comprehensive_exam',
          title: 'Khám mới nhất',
          date: '2026-12-01',
          diagnoses: ['Polyp đại tràng'],
          medications: [{ name: 'Esomeprazol', dosage: '40mg', instructions: 'Uống sáng trước ăn 30 phút' }],
          metrics: [],
          extractedData: {
            'Vị trí sinh thiết': 'Đại tràng sigma',
            'Phương pháp nhuộm': 'HE',
            PathCode: 'G26-32483',
            'Kết luận giải phẫu bệnh': 'Polyp ống tuyến nghịch sản độ thấp',
            boPhan: 'Tiêu hóa',
          },
          recordedAt: '2026-12-01T08:00:00.000Z',
        },
      ],
      sources: [],
      summary: {
        latestDiagnoses: ['Polyp đại tràng'],
        latestMetrics: {},
        narrative: 'Tóm tắt cũ.',
        narrativeUpdatedAt: '2026-12-01T09:00:00.000Z',
      },
      createdAt: '2025-01-10T00:00:00.000Z',
      updatedAt: '2026-12-01T08:00:00.000Z',
    };

    const fullDeepDive = prepareDataForDeepDive(femaleMember, profile);
    const narrativeInput = prepareNarrativeSummaryInput(femaleMember, profile);

    expect((narrativeInput as Record<string, unknown>).currentHealthSnapshot).toBeUndefined();
    expect(narrativeInput.summary).toBeDefined();
    expect(narrativeInput.summary).not.toHaveProperty('narrative');
    expect(narrativeInput.summary).not.toHaveProperty('narrativeUpdatedAt');
    expect(narrativeInput.personalContext).toBeUndefined();
    expect(narrativeInput.tm[0].metrics?.map((m) => m.key)).toEqual(['GGT']);
    expect(narrativeInput.tm[0].img?.[0]).toEqual({
      mod: 'Siêu âm ổ bụng',
      conclusion: 'Gan nhiễm mỡ độ II.',
    });
    expect(narrativeInput.tm[1].ext).toMatchObject({
      'Kết luận giải phẫu bệnh': 'Polyp ống tuyến nghịch sản độ thấp',
      'Vị trí sinh thiết': 'Đại tràng sigma',
    });
    expect(narrativeInput.tm[1].ext).not.toHaveProperty('boPhan');
    expect(JSON.stringify(narrativeInput).length).toBeLessThan(JSON.stringify(fullDeepDive).length);
  });

  it('keeps headline metabolic, renal, liver, thyroid, and immunity markers ahead of redundant CBC sub-counts in capped latest panels', () => {
    const denseMetrics = [
      { name: 'WBC', standardKey: 'WBC', value: 4.7, unit: '10^3/µL', refRange: '4 - 10', status: 'normal' },
      { name: 'NEU #', standardKey: 'NEU_#', value: 2.44, unit: '10^3/µL', refRange: '2 - 7', status: 'normal' },
      { name: 'LYM #', standardKey: 'LYM_#', value: 1.58, unit: '10^3/µL', refRange: '1 - 4', status: 'normal' },
      { name: 'MONO #', standardKey: 'MONO_#', value: 0.49, unit: '10^3/µL', refRange: '0.2 - 1', status: 'normal' },
      { name: 'EOS #', standardKey: 'EOS_#', value: 0.17, unit: '10^3/µL', refRange: '0.02 - 0.5', status: 'normal' },
      { name: 'BASO #', standardKey: 'BASO_#', value: 0.03, unit: '10^3/µL', refRange: '0.02 - 0.1', status: 'normal' },
      { name: 'NRBC', standardKey: 'NRBC', value: 0, unit: '10^3/µL', refRange: '0' },
      { name: 'RDW-CV', standardKey: 'RDW_CV', value: 12.1, unit: '%', refRange: '11.5 - 14.5', status: 'normal' },
      { name: 'MPV', standardKey: 'MPV', value: 9.8, unit: 'fL', refRange: '7 - 12', status: 'normal' },
      { name: 'PDW', standardKey: 'PDW', value: 11.4, unit: 'fL', refRange: '9 - 17', status: 'normal' },
      { name: 'pH nước tiểu', standardKey: 'URINE_PH', value: 6, unit: '', refRange: '4.6 - 8', status: 'normal' },
      { name: 'Đường niệu', standardKey: 'URINE_GLU', value: 'Âm Tính', unit: '', refRange: 'Âm Tính', status: 'normal' },
      { name: 'AST', standardKey: 'AST', value: 55, unit: 'U/L', refRange: '< 37', status: 'warning_high' },
      { name: '25-OH Vitamin D', standardKey: 'VITAMIN_D', value: 10, unit: 'ng/mL', refRange: '30 - 100', status: 'warning_low' },
      { name: 'HbA1c', standardKey: 'HBA1C', value: 5.4, unit: '%', refRange: '< 5.7', status: 'normal' },
      { name: 'Glucose', standardKey: 'GLUCOSE', value: 4.5, unit: 'mmol/L', refRange: '3.9 - 5.5', status: 'normal' },
      { name: 'Creatinin', standardKey: 'CREATININ', value: 73.7, unit: 'µmol/L', refRange: '53 - 106', status: 'normal' },
      { name: 'eGFR', standardKey: 'EGFR', value: 120, unit: 'ml/ph/1.73m2', refRange: '>= 90', status: 'normal' },
      { name: 'Acid Uric', standardKey: 'ACID_URIC', value: 320, unit: 'µmol/L', refRange: '143 - 339', status: 'normal' },
      { name: 'Cholesterol', standardKey: 'CHOLESTEROL', value: 3.1, unit: 'mmol/L', refRange: '< 5.2', status: 'normal' },
      { name: 'LDL-C', standardKey: 'LDL_C', value: 1.8, unit: 'mmol/L', refRange: '< 3.3', status: 'normal' },
      { name: 'HDL-C', standardKey: 'HDL_C', value: 1.4, unit: 'mmol/L', refRange: '> 1.0', status: 'normal' },
      { name: 'Triglycerid', standardKey: 'TRIGLYCERID', value: 0.9, unit: 'mmol/L', refRange: '< 1.7', status: 'normal' },
      { name: 'HBsAb', standardKey: 'HBSAB', value: '> 1000', unit: 'mIU/mL', refRange: '>= 10: Bảo vệ', status: 'normal' },
      { name: 'HBsAg', standardKey: 'HBSAG', value: 0.2, unit: 'COI', refRange: '< 1', status: 'normal' },
      { name: 'TSH', standardKey: 'TSH', value: 1.8, unit: 'mIU/L', refRange: '0.35 - 4.94', status: 'normal' },
      { name: 'FT4', standardKey: 'FT4', value: 12.2, unit: 'pmol/L', refRange: '9 - 19', status: 'normal' },
      { name: 'ALT', standardKey: 'ALT', value: 36, unit: 'U/L', refRange: '< 41', status: 'normal' },
      { name: 'GGT', standardKey: 'GGT', value: 22, unit: 'U/L', refRange: '< 60', status: 'normal' },
      { name: 'Hemoglobin', standardKey: 'HGB', value: 140, unit: 'g/L', refRange: '120 - 160', status: 'normal' },
      { name: 'Tiểu cầu', standardKey: 'PLT', value: 250, unit: '10^3/µL', refRange: '150 - 450', status: 'normal' },
      { name: 'Đạm niệu', standardKey: 'URINE_PRO', value: 'Âm tính', unit: '', refRange: 'Âm tính', status: 'normal' },
    ];

    const profile: HealthProfile = {
      schemaVersion: 2,
      member: femaleMember,
      timeline: [
        {
          id: 'evt-dense',
          sourceFileId: 's-dense',
          sourceFileName: 'dense.pdf',
          type: 'comprehensive_exam',
          title: 'Khám tổng quát',
          date: '2026-11-29',
          diagnoses: [],
          medications: [],
          metrics: denseMetrics,
          recordedAt: '2026-11-29T08:00:00.000Z',
        },
      ],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2026-11-29T08:00:00.000Z',
      updatedAt: '2026-11-29T08:00:00.000Z',
    };

    const narrativeInput = prepareNarrativeSummaryInput(femaleMember, profile);
    const narKeys = narrativeInput.tm[0].metrics?.map((m) => m.key) || [];
    expect(narKeys.slice(0, 2)).toEqual(['AST', 'VITAMIN_D']);
    expect(narKeys).toEqual(
      expect.arrayContaining(['HBA1C', 'CREATININ', 'CHOLESTEROL', 'HBSAB', 'TSH', 'ALT', 'GGT']),
    );
    expect(narKeys).not.toContain('BASO_#');
    expect(narKeys).not.toContain('NRBC');
  });
});

