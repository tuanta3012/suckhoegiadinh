import { describe, expect, it } from 'vitest';
import type { HealthEvent, HealthProfile } from '../types';
import {
  alignStatusAndAttentionWithRefRange,
  cleanAdviceText,
  cleanAndNormalizeHealthEvent,
  cleanAndNormalizeHealthProfile,
  cleanEventMetrics,
  cleanRecommendationsList,
  isSystemOrLabBoilerplateAdvice,
  normalizeClinicalStandardKey,
  syncProfileSummary,
} from './clinicalProfileNormalizer';
import { prepareDataForDeepDive } from './deepDiveDataPrep';

describe('ClinicalProfileNormalizer', () => {
  describe('Rule 1: Deduplication of standardKey in metrics & latestMetrics', () => {
    it('normalizes derived and synonymous standardKeys to canonical form', () => {
      expect(
        normalizeClinicalStandardKey('URINE_BLOOD_ERY_UL_BLOOD_TONG_PHAN_TICH_NUO'),
      ).toBe('URINE_BLOOD');
      expect(normalizeClinicalStandardKey('TRIGLYCERIDE')).toBe('TRIGLYCERID');
      expect(normalizeClinicalStandardKey('CHOLESTEROL_TOTAL')).toBe('CHOLESTEROL');
      expect(normalizeClinicalStandardKey('GLU')).toBe('GLUCOSE');
      expect(normalizeClinicalStandardKey('CREATININE')).toBe('CREATININ');
      expect(normalizeClinicalStandardKey('ACID_URIC_SERUM')).toBe('ACID_URIC');
      expect(normalizeClinicalStandardKey('ESR')).toBe('ESR_1H');
      expect(
        normalizeClinicalStandardKey('TE_BAO_BIEU_MO', 'Tế bào biểu mô', '', 'Tổng phân tích nước tiểu'),
      ).toBe('URINE_EPITHELIAL');
      expect(
        normalizeClinicalStandardKey('TRU_HAT', 'Trụ hạt', '', 'Nước tiểu'),
      ).toBe('URINE_CASTS_GRANULAR');
    });

    it('ensures only 1 unique metric per standardKey exists within an event and keeps the best data', () => {
      const rawMetrics = [
        {
          name: 'Hồng cầu',
          standardKey: 'URINE_BLOOD',
          value: 'Âm tính',
          unit: '',
          refRange: 'Âm tính',
        },
        {
          name: 'Blood (Erythrocytes)',
          standardKey: 'URINE_BLOOD_ERY_UL_BLOOD_TONG_PHAN_TICH_NUO',
          value: 0,
          unit: 'Ery/uL',
          refRange: '0 - 10',
        },
        {
          name: 'Tế bào biểu mô',
          category: 'Tổng phân tích nước tiểu',
          value: 'Ít',
          unit: '',
        },
        {
          name: 'Epithelial cells',
          category: 'Tổng phân tích nước tiểu',
          standardKey: 'EPITHELIAL_CELLS',
          value: '1-2',
          unit: 'tế bào/HPF',
          refRange: '< 5',
        },
        {
          name: 'Hồng cầu cặn lắng',
          category: 'Tổng phân tích nước tiểu',
          standardKey: 'URINE_RBC_SED',
          value: 5.1,
          unit: '/µL',
          refRange: '0 - 10',
        },
      ];

      const cleaned = cleanEventMetrics(rawMetrics);
      const standardKeys = cleaned.map((m) => m.standardKey);

      expect(standardKeys.filter((k) => k === 'URINE_BLOOD')).toHaveLength(1);
      expect(standardKeys.filter((k) => k === 'URINE_EPITHELIAL')).toHaveLength(1);
      expect(standardKeys.filter((k) => k === 'URINE_RBC_SED')).toHaveLength(1);

      const urineBlood = cleaned.find((m) => m.standardKey === 'URINE_BLOOD');
      expect(urineBlood?.refRange).toBeDefined();

      const epithelial = cleaned.find((m) => m.standardKey === 'URINE_EPITHELIAL');
      expect(epithelial?.refRange).toBe('< 5');
    });

    it('keeps urine epithelial subtypes as distinct clinical measurements', () => {
      const cleaned = cleanEventMetrics([
        {
          name: 'Tế bào biểu mô vảy',
          category: 'Tổng phân tích nước tiểu',
          standardKey: 'URINE_SQUAMOUS',
          value: '2-3',
          unit: 'tế bào/HPF',
        },
        {
          name: 'Tế bào biểu mô chuyển tiếp',
          category: 'Tổng phân tích nước tiểu',
          standardKey: 'URINE_TRANSITIONAL',
          value: '0-1',
          unit: 'tế bào/HPF',
        },
        {
          name: 'Tế bào biểu mô ống thận',
          category: 'Tổng phân tích nước tiểu',
          standardKey: 'URINE_RENAL_TUBULAR',
          value: '0',
          unit: 'tế bào/HPF',
        },
      ]);

      expect(cleaned.map((metric) => metric.standardKey)).toEqual([
        'URINE_SQUAMOUS',
        'URINE_TRANSITIONAL',
        'URINE_RENAL_TUBULAR',
      ]);
    });

    it('records each standardKey once in summary.latestMetrics with its specific latest measurement date', () => {
      const timeline: HealthEvent[] = [
        {
          id: 'evt-1',
          sourceFileId: 'f1',
          sourceFileName: 'xet_nghiem_2024.pdf',
          type: 'test_result',
          title: 'Xét nghiệm máu 2024',
          date: '2024-05-10',
          diagnoses: ['Rối loạn lipid máu'],
          medications: [],
          recordedAt: '2024-05-10T08:00:00Z',
          metrics: [
            { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.1, unit: 'mmol/L', refRange: '3.9 - 6.4' },
            { name: 'Triglycerid', standardKey: 'TRIGLYCERID', value: 2.4, unit: 'mmol/L', refRange: '0.46 - 1.88' },
          ],
        },
        {
          id: 'evt-2',
          sourceFileId: 'f2',
          sourceFileName: 'xet_nghiem_2025.pdf',
          type: 'test_result',
          title: 'Xét nghiệm máu 2025',
          date: '2025-11-20',
          diagnoses: [],
          medications: [],
          recordedAt: '2025-11-20T08:00:00Z',
          metrics: [
            // Chỉ kiểm tra lại Glucose vào năm 2025
            { name: 'Glucose', standardKey: 'GLUCOSE', value: 5.3, unit: 'mmol/L', refRange: '3.9 - 6.4' },
          ],
        },
      ];

      const summary = syncProfileSummary(timeline);
      expect(summary.latestMetrics.GLUCOSE.date).toBe('2025-11-20');
      expect(summary.latestMetrics.GLUCOSE.value).toBe(5.3);

      // Triglycerid chỉ được đo ở năm 2024 nên phải giữ đúng date của 2024
      expect(summary.latestMetrics.TRIGLYCERID.date).toBe('2024-05-10');
      expect(summary.latestMetrics.TRIGLYCERID.value).toBe(2.4);
    });
  });

  describe('Rule 2: Status & needsAttention synchronized with refRange', () => {
    it('marks TRIGLYCERID warning_high when value exceeds reference range', () => {
      const metric = {
        name: 'Triglycerid',
        standardKey: 'TRIGLYCERID',
        value: 2.2,
        unit: 'mmol/L',
        refRange: '0.46 - 1.88',
        status: 'normal' as const, // Bị lệch cờ từ trước
        needsAttention: false,
      };

      const aligned = alignStatusAndAttentionWithRefRange(metric);
      expect(aligned.status).toBe('warning_high');
      expect(aligned.needsAttention).toBe(true);
    });

    it('marks ESR_2H normal when value is within upper limit reference range', () => {
      const metric = {
        name: 'Máu lắng 2h',
        standardKey: 'ESR_2H',
        value: 14,
        unit: 'mm',
        refRange: '< 25',
        status: 'warning_high' as const, // Bị gán nhầm cảnh báo
        needsAttention: true,
      };

      const aligned = alignStatusAndAttentionWithRefRange(metric);
      expect(aligned.status).toBe('normal');
      expect(aligned.needsAttention).toBe(false);
    });

    it('correctly flags low values as warning_low with needsAttention true', () => {
      const metric = {
        name: 'Hemoglobin',
        standardKey: 'HGB',
        value: 105,
        unit: 'g/L',
        refRange: '120 - 160',
      };

      const aligned = alignStatusAndAttentionWithRefRange(metric, 'female');
      expect(aligned.status).toBe('warning_low');
      expect(aligned.needsAttention).toBe(true);
    });
  });

  describe('Rule 3: Clean diagnoses, remove lab boilerplate, preserve imaging measurements & sync summary', () => {
    it('detects and removes hospital and lab system boilerplate from advice and recommendations', () => {
      expect(isSystemOrLabBoilerplateAdvice('Vui lòng đổi mật khẩu khi đăng nhập vào hệ thống.')).toBe(true);
      expect(isSystemOrLabBoilerplateAdvice('Kết quả phụ thuộc vào mẫu xét nghiệm tại thời điểm lấy.')).toBe(true);
      expect(isSystemOrLabBoilerplateAdvice('Tra cứu kết quả xét nghiệm trực tuyến tại website www.lab.vn.')).toBe(true);
      expect(isSystemOrLabBoilerplateAdvice('Bệnh nhân uống nhiều nước, tập thể dục 30 phút mỗi ngày.')).toBe(false);

      const mixedAdvice = `
        Bệnh nhân cần ăn nhạt, hạn chế muối và mỡ động vật.
        Vui lòng đổi mật khẩu khi đăng nhập website của chúng tôi.
        Tái khám sau 3 tháng kèm xét nghiệm lipid máu.
        Kết quả chỉ có giá trị tại thời điểm xét nghiệm.
      `;

      const cleaned = cleanAdviceText(mixedAdvice);
      expect(cleaned).toContain('Bệnh nhân cần ăn nhạt');
      expect(cleaned).toContain('Tái khám sau 3 tháng');
      expect(cleaned).not.toContain('đổi mật khẩu');
      expect(cleaned).not.toContain('chỉ có giá trị tại thời điểm');

      const recs = cleanRecommendationsList([
        'Kiểm tra huyết áp mỗi sáng.',
        'Quý khách vui lòng kiểm tra lại thông tin trên phiếu.',
        'Kiểm tra huyết áp mỗi sáng.', // Trùng lặp
      ]);
      expect(recs).toEqual(['Kiểm tra huyết áp mỗi sáng.']);
    });

    it('preserves lesion measurements and dimensions in imaging results', () => {
      const event: HealthEvent = {
        id: 'evt-img',
        sourceFileId: 'src-1',
        sourceFileName: 'sieu_am_giap.pdf',
        type: 'imaging',
        title: 'Siêu âm tuyến giáp',
        date: '2026-01-15',
        recordedAt: '2026-01-15T09:00:00Z',
        diagnoses: [],
        medications: [],
        metrics: [],
        imagingResults: [
          {
            modality: 'Siêu âm tuyến giáp',
            findings: 'Thùy phải có nhân giảm âm dmax = 7.5 x 4.2 mm, bờ đều, không vi vôi hóa. TI-RADS 3.',
            conclusion: 'Nhân thùy phải tuyến giáp TI-RADS 3 (kích thước 7.5mm).',
          },
        ],
      };

      const normalized = cleanAndNormalizeHealthEvent(event);
      expect(normalized.imagingResults).toHaveLength(1);
      expect(normalized.imagingResults?.[0].findings).toContain('7.5 x 4.2 mm');
      expect(normalized.imagingResults?.[0].findings).toContain('TI-RADS 3');
      expect(normalized.imagingResults?.[0].conclusion).toContain('7.5mm');
    });

    it('ensures summary.latestDiagnoses is populated from most recent clinical visit if latest event is diagnosis-free', () => {
      const timeline: HealthEvent[] = [
        {
          id: 'evt-exam',
          sourceFileId: 'f1',
          sourceFileName: 'kham_tong_quat.pdf',
          type: 'comprehensive_exam',
          title: 'Khám sức khỏe tổng quát',
          date: '2025-06-10',
          recordedAt: '2025-06-10T08:00:00Z',
          diagnoses: ['Tăng huyết áp độ 1', 'Gan nhiễm mỡ độ 1'],
          medications: [],
          metrics: [],
        },
        {
          id: 'evt-later-lab',
          sourceFileId: 'f2',
          sourceFileName: 'xet_nghiem_mau.pdf',
          type: 'test_result',
          title: 'Xét nghiệm máu định kỳ',
          date: '2026-02-01',
          recordedAt: '2026-02-01T08:00:00Z',
          diagnoses: [], // Không có chẩn đoán ở phiếu xét nghiệm đơn thuần
          medications: [],
          metrics: [{ name: 'Glucose', standardKey: 'GLUCOSE', value: 5.2, unit: 'mmol/L' }],
        },
      ];

      const summary = syncProfileSummary(timeline);
      expect(summary.latestEventDate).toBe('2026-02-01');
      // Không để rỗng latestDiagnoses mà lấy từ lần khám gần nhất có chẩn đoán
      expect(summary.latestDiagnoses).toContain('Tăng huyết áp độ 1');
      expect(summary.latestDiagnoses).toContain('Gan nhiễm mỡ độ 1');
    });
  });

  describe('Rule 4: Full profile normalization and deep dive preparation integration', () => {
    it('normalizes an entire health profile and verifies prepareDataForDeepDive runs with clean concise payload', () => {
      const rawProfile: HealthProfile = {
        schemaVersion: 2,
        member: {
          id: 'mem-1',
          name: 'Nguyễn Văn A',
          gender: 'male',
          birthDate: '1980-05-15',
          driveFolderId: 'fld-1',
          profileFileId: 'prof-1',
        },
        timeline: [
          {
            id: 'e1',
            sourceFileId: 's1',
            sourceFileName: 'ksk.pdf',
            type: 'comprehensive_exam',
            title: 'Khám sức khỏe tổng quát',
            date: '2025-10-10',
            recordedAt: '2025-10-10T08:00:00Z',
            diagnoses: ['Rối loạn chuyển hóa lipid'],
            medications: [],
            metrics: [
              { name: 'Triglycerid', standardKey: 'TRIGLYCERIDE', value: 2.6, unit: 'mmol/L', refRange: '< 1.88', status: 'normal' },
              { name: 'Máu lắng 2h', standardKey: 'ESR_2H', value: 12, unit: 'mm', refRange: '< 25', status: 'warning_high', needsAttention: true },
              { name: 'Urine Blood', standardKey: 'URINE_BLOOD_ERY_UL_BLOOD_TONG_PHAN_TICH_NUO', value: 'Âm tính', unit: '' },
              { name: 'Hồng cầu niệu', standardKey: 'URINE_BLOOD', value: 'Âm tính', unit: '' },
            ],
            advice: 'Uống đủ 2 lít nước mỗi ngày. Vui lòng đổi mật khẩu khi truy cập hệ thống.',
            imagingResults: [
              {
                modality: 'Siêu âm ổ bụng',
                findings: 'Gan nhiễm mỡ nhẹ. Thận phải có sỏi d = 3.5mm không ứ nước.',
                conclusion: 'Sỏi thận phải 3.5mm, gan nhiễm mỡ độ 1.',
              },
            ],
          },
        ],
        sources: [],
        summary: {
          latestDiagnoses: [],
          latestMetrics: {},
        },
        createdAt: '2025-10-10T08:00:00Z',
        updatedAt: '2025-10-10T08:00:00Z',
      };

      const cleanedProfile = cleanAndNormalizeHealthProfile(rawProfile);

      // Rule 1: URINE_BLOOD deduplicated
      const e1Metrics = cleanedProfile.timeline[0].metrics;
      expect(e1Metrics.filter((m) => m.standardKey === 'URINE_BLOOD')).toHaveLength(1);
      expect(e1Metrics.filter((m) => m.standardKey === 'TRIGLYCERID')).toHaveLength(1);

      // Rule 2: Status aligned with refRange
      const trig = e1Metrics.find((m) => m.standardKey === 'TRIGLYCERID');
      expect(trig?.status).toBe('warning_high');
      expect(trig?.needsAttention).toBe(true);

      const esr = e1Metrics.find((m) => m.standardKey === 'ESR_2H');
      expect(esr?.status).toBe('normal');
      expect(esr?.needsAttention).toBe(false);

      // Rule 3: Advice cleaned of boilerplate
      expect(cleanedProfile.timeline[0].advice).toBe('Uống đủ 2 lít nước mỗi ngày.');
      expect(cleanedProfile.summary.latestDiagnoses).toEqual(['Rối loạn chuyển hóa lipid']);

      // Rule 4: prepareDataForDeepDive runs seamlessly
      const deepDiveData = prepareDataForDeepDive(cleanedProfile.member, cleanedProfile);
      expect(deepDiveData.p.n).toBe('Nguyễn Văn A');
      expect(deepDiveData.tm).toHaveLength(1);
      expect(deepDiveData.tm[0].img?.[0].finding).toContain('3.5mm');
      expect(deepDiveData.tm[0].metrics?.some((m) => m.key === 'TRIGLYCERID' && m.st === 'warning_high')).toBe(true);
    });

    it('preserves distinct clinical tests and incompatible units instead of overwriting onto the same metric slot', () => {
      const cleaned = cleanEventMetrics([
        {
          name: 'Thời gian thromboplastin từng phần hoạt hóa APTT',
          standardKey: 'APTT',
          value: 28.1,
          unit: 'giây (s)',
          refRange: '26.0 - 36.0',
        },
        {
          name: 'Tỷ lệ APTT bệnh/ APTT chứng',
          standardKey: 'APTT_ALT_TY_LE_APTT_BENH_APTT_CHU',
          value: 0.95,
          unit: '',
          refRange: '0.8 - 1.2',
        },
        {
          name: 'Glucose lúc đói',
          standardKey: 'GLUCOSE',
          value: 5.2,
          unit: 'mmol/L',
        },
        {
          name: 'Glucose niệu / Serum test khác biệt',
          standardKey: 'GLUCOSE',
          value: 9.8,
          unit: '%',
        },
      ]);

      expect(cleaned.some((m) => m.standardKey === 'APTT' && m.value === 28.1)).toBe(true);
      expect(cleaned.some((m) => m.standardKey === 'APTT_RATIO' && m.value === 0.95)).toBe(true);
      expect(cleaned.filter((m) => m.name.toLowerCase().includes('glucose'))).toHaveLength(2);
    });
  });
});
