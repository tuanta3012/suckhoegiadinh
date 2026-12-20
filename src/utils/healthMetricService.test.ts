import { describe, expect, it } from 'vitest';
import type { HealthEvent, HealthMetric } from '../types';
import { parseRobustJson, sanitizeMetricCrossColumnLeak, standardizeMetricKey } from './healthRecordService';
import {
  buildHealthMetricChartData,
  buildMenstrualDaysChartData,
  extractAbnormalHealthMetricOptions,
  extractOverviewHealthMetricOptions,
  formatUnifiedMetricForDisplay,
  getHealthMetricBasicDescription,
  getHealthMetricInfo,
  getHealthMetricRangeStatus,
  getHealthMetricStandardKey,
  isVitalOverviewMetricKey,
  MENSTRUAL_DAYS_KEY,
  partitionHealthMetricsForDisplay,
  resolveHealthMetricDisplayInfo,
  VITAL_BP_KEY,
  VITAL_HEIGHT_KEY,
  VITAL_WEIGHT_KEY,
} from './healthMetricService';

function makeEvent(
  date: string,
  metrics: HealthMetric[],
  recordedAt = `${date}T12:00:00.000Z`,
): HealthEvent {
  return {
    id: `${date}-${metrics[0]?.name || 'event'}`,
    sourceFileId: 'source',
    sourceFileName: 'report.pdf',
    type: 'test_result',
    title: 'Test result',
    date,
    diagnoses: [],
    medications: [],
    metrics,
    recordedAt,
  };
}

describe('health metric standardization', () => {
  it.each([
    ['Creatinin', 'CREATININ'],
    ['Định lượng Creatinin', 'CREATININ'],
    ['Creatinin [Huyết Thanh]', 'CREATININ'],
    ['Uric Acid', 'ACID_URIC'],
    ['Thyroid Stimulating Hormone', 'TSH'],
    ['White Blood Cell Count', 'WBC'],
    ['Định lượng Canxi (Ca) [Huyết Thanh]', 'CALCIUM'],
    ['Canxi Ion Hóa (Ca2+)', 'CA_ION'],
    ['CA 72-4', 'CA_72_4'],
    ['Thể Tích Trung Bình Tiểu Cầu (MPV)', 'MPV'],
    ['25-OH Vitamin D', 'VITAMIN_D'],
    ['T4 Tự Do', 'FT4'],
  ])('maps %s to %s', (name, expectedKey) => {
    expect(standardizeMetricKey(name, '', name)).toBe(expectedKey);
  });

  it('keeps blood WBC distinct from urine-cell metrics when the unit is per microliter', () => {
    expect(standardizeMetricKey('WBC', '10^3/µL', 'WBC')).toBe('WBC');
    expect(standardizeMetricKey('WBC', '/HPF', 'WBC nước tiểu')).toBe('URINE_LEU');
  });

  it('uses the standardized key even when source names differ', () => {
    expect(
      getHealthMetricStandardKey({
        name: 'Creatinin [Huyết Thanh]',
        standardKey: 'CREATININ',
        value: 80,
        unit: 'µmol/L',
      }),
    ).toBe('CREATININ');
  });
});

describe('buildHealthMetricChartData', () => {
  it('converts uric acid units and sorts observations oldest to newest', () => {
    const timeline = [
      makeEvent('2024-01-01', [{ name: 'Uric Acid', value: 0.5, unit: 'mmol/L' }]),
      makeEvent('2022-01-01', [{ name: 'Acid Uric', value: 300, unit: 'µmol/L' }]),
      makeEvent('2023-01-01', [{ name: 'Uric Acid', value: 5, unit: 'mg/dL' }]),
    ];

    expect(buildHealthMetricChartData(timeline, 'ACID_URIC')).toEqual([
      { date: '2022-01-01', value: 300, unit: 'µmol/L', facility: '' },
      { date: '2023-01-01', value: 297.4, unit: 'µmol/L', facility: '' },
      { date: '2024-01-01', value: 500, unit: 'µmol/L', facility: '' },
    ]);
  });

  describe('getHealthMetricRangeStatus', () => {
    it('flags high and low values using the metric reference range', () => {
      expect(getHealthMetricRangeStatus({
        name: 'Glucose',
        value: 7.2,
        unit: 'mmol/L',
      })).toBe('warning_high');
      expect(getHealthMetricRangeStatus({
        name: 'TSH',
        value: 0.2,
        unit: 'mIU/L',
      })).toBe('warning_low');
    });

    it('normalizes supported equivalent units before comparing ranges', () => {
      expect(getHealthMetricRangeStatus({
        name: 'Glucose',
        value: 130,
        unit: 'mg/dL',
      })).toBe('warning_high');
      expect(getHealthMetricRangeStatus({
        name: 'Creatinin',
        value: 1.1,
        unit: 'mg/dL',
      }, 'male')).toBe('normal');
    });

    it('uses sex-specific ranges and keeps one-sided ranges one-sided', () => {
      expect(getHealthMetricRangeStatus({
        name: 'Creatinin',
        value: 100,
        unit: 'µmol/L',
      }, 'female')).toBe('warning_high');
      expect(getHealthMetricRangeStatus({
        name: 'Creatinin',
        value: 100,
        unit: 'µmol/L',
      }, 'male')).toBe('normal');
      expect(getHealthMetricRangeStatus({
        name: 'Cholesterol',
        value: 2,
        unit: 'mmol/L',
      })).toBe('normal');
    });

    it('prioritizes explicit warning and critical statuses and ignores unknown ranges', () => {
      expect(getHealthMetricRangeStatus({
        name: 'Glucose',
        value: 5,
        unit: 'mmol/L',
        status: 'critical_high',
      })).toBe('critical_high');
      expect(getHealthMetricRangeStatus({
        name: 'Unmapped metric',
        value: 500,
        unit: 'units',
      })).toBe('unknown');
    });
  });

  it('consolidates same-day aliases into one point and normalizes equivalent TSH units', () => {
    const timeline = [
      makeEvent('2023-04-10', [{ name: 'TSH', value: 2.1, unit: 'mIU/L' }]),
      makeEvent('2023-04-10', [{ name: 'Thyroid Stimulating Hormone', value: 2.3, unit: 'µIU/mL' }]),
      makeEvent('2024-04-10', [{ name: 'TSH', value: 1.8, unit: 'mIU/L' }]),
    ];

    expect(buildHealthMetricChartData(timeline, 'TSH')).toEqual([
      { date: '2023-04-10', value: 2.3, unit: 'mIU/L', facility: '' },
      { date: '2024-04-10', value: 1.8, unit: 'mIU/L', facility: '' },
    ]);
  });

  it.each([
    {
      standardKey: 'CREATININ',
      metricNames: ['Creatinin', 'Định lượng Creatinin'],
      units: ['mg/dL', 'µmol/L'],
      values: [0.9, 80],
    },
    {
      standardKey: 'WBC',
      metricNames: ['WBC', 'White Blood Cell Count'],
      units: ['10^9/L', '10^9/L'],
      values: [6.1, 7.2],
    },
  ])('builds a multi-date series for $standardKey aliases', ({ standardKey, metricNames, units, values }) => {
    const timeline = [
      makeEvent('2022-01-01', [{ name: metricNames[0], value: values[0], unit: units[0] }]),
      makeEvent('2024-01-01', [{ name: metricNames[1], value: values[1], unit: units[1] }]),
    ];

    expect(buildHealthMetricChartData(timeline, standardKey)).toHaveLength(2);
  });

  it('returns an empty set for invalid values and ignores unrelated metrics', () => {
    const timeline = [
      makeEvent('2023-01-01', [
        { name: 'Creatinin', value: 'not numeric', unit: 'µmol/L' },
        { name: 'TSH', value: 2, unit: 'mIU/L' },
      ]),
    ];

    expect(buildHealthMetricChartData(timeline, 'CREATININ')).toEqual([]);
  });
});

describe('partitionHealthMetricsForDisplay', () => {
  it('places out-of-range, critical, explicit abnormal, and refRange-violating metrics into abnormal and keeps normal metrics collapsible', () => {
    const { abnormal, normal } = partitionHealthMetricsForDisplay(
      [
        { name: 'Glucose', value: 7.4, unit: 'mmol/L' }, // warning_high
        { name: 'Creatinin', value: 84, unit: 'µmol/L' }, // normal for male
        { name: 'TSH', value: 1.9, unit: 'mIU/L' }, // normal
        { name: 'Vitamin D 25-OH', value: 18, unit: 'ng/mL', refRange: '30 - 100' }, // below refRange
        { name: 'AFP', value: 4.5, unit: 'ng/mL', refRange: '< 10' }, // within refRange -> normal
        { name: 'CRP hs', value: 12, unit: 'mg/L', status: 'Cao' }, // explicit abnormal status
      ],
      'male',
    );

    expect(abnormal.map((item) => item.metric.name)).toEqual([
      'Glucose',
      'Vitamin D 25-OH',
      'CRP hs',
    ]);
    expect(normal.map((item) => item.metric.name)).toEqual([
      'Creatinin',
      'TSH',
      'AFP',
    ]);
  });

  it('flags 25-OH Vitamin D = 26 as abnormal even with multi-tier Diag refRange and missing unit', () => {
    const diagVitaminD: HealthMetric = {
      name: 'Định lượng 25-OH Vitamin D [Huyết Thanh]',
      value: 26,
      unit: '',
      refRange: 'Thiếu hụt: < 20\nKhông đủ: 20 - 29\nĐủ: 30 - 100\nCao: 101 - 150\nNgộ Độc: > 150',
    };
    const urineProteinPositive: HealthMetric = {
      name: 'Đạm',
      standardKey: 'URINE_PRO',
      value: 'Có phát hiện / Dương Tính',
      unit: '',
      refRange: 'Âm Tính',
    };

    const { abnormal, normal } = partitionHealthMetricsForDisplay([diagVitaminD, urineProteinPositive], 'male');
    expect(abnormal.map((item) => item.metric.name)).toEqual([
      'Định lượng 25-OH Vitamin D [Huyết Thanh]',
      'Đạm',
    ]);
    expect(abnormal[0].rangeStatus).toBe('warning_low');
    expect(normal).toEqual([]);

    const timeline = [makeEvent('2026-01-06', [diagVitaminD])];
    expect(extractAbnormalHealthMetricOptions(timeline, 'male')).toEqual([
      { key: 'VITAMIN_D', label: 'Vitamin D' },
    ]);
    const info = resolveHealthMetricDisplayInfo('VITAMIN_D', timeline, 'male');
    expect(info.normalRangeText).toBe('30 - 100 ng/mL');
    expect(info.minNormal).toBe(30);
    expect(info.maxNormal).toBe(100);
    expect(buildHealthMetricChartData(timeline, 'VITAMIN_D')).toEqual([
      { date: '2026-01-06', value: 26, unit: 'ng/mL', facility: '' },
    ]);
  });

  it('converts nmol/L Vitamin D values to ng/mL for range checking and chart display', () => {
    expect(
      getHealthMetricRangeStatus({
        name: '25-OH Vitamin D',
        value: 50,
        unit: 'nmol/L',
      }),
    ).toBe('warning_low');
    expect(
      buildHealthMetricChartData(
        [makeEvent('2026-01-06', [{ name: '25-OH Vitamin D', value: 50, unit: 'nmol/L' }])],
        'VITAMIN_D',
      ),
    ).toEqual([{ date: '2026-01-06', value: 20, unit: 'ng/mL', facility: '' }]);
  });
});

describe('extractAbnormalHealthMetricOptions & resolveHealthMetricDisplayInfo', () => {
  it('surfaces every metric flagged abnormal in Timeline (including Canxi, MPV, Vitamin D, and unmapped metrics)', () => {
    const timeline: HealthEvent[] = [
      makeEvent('2026-01-06', [
        {
          name: 'Định lượng Canxi (Ca) [Huyết Thanh]',
          value: 2.23,
          unit: 'mmol/L',
          refRange: '2.30 - 2.60',
        },
        {
          name: 'T4 Tự Do',
          value: 13.05,
          unit: 'pmol/L',
          refRange: '9.01-19.05',
        },
        {
          name: 'Creatinin',
          value: 84,
          unit: 'µmol/L',
        },
      ]),
      makeEvent('2025-01-07', [
        {
          name: 'Thể Tích Trung Bình Tiểu Cầu (MPV)',
          value: 9.32,
          unit: 'fL',
          refRange: '12.3-13.1',
        },
        {
          name: 'T4 Tự Do',
          value: 8.5,
          unit: 'pmol/L',
          refRange: '9.01-19.05',
        },
        {
          name: '25-OH Vitamin D',
          value: 22,
          unit: 'ng/mL',
          refRange: '30-100',
        },
        {
          name: 'Định lượng iPTH [Huyết Thanh]',
          value: 85,
          unit: 'pg/mL',
          refRange: '15 - 65',
        },
      ]),
    ];

    const options = extractAbnormalHealthMetricOptions(timeline, 'male');
    expect(options).toEqual([
      { key: 'CALCIUM', label: 'Canxi' },
      { key: 'MPV', label: 'MPV' },
      { key: 'FT4', label: 'FT4' },
      { key: 'VITAMIN_D', label: 'Vitamin D' },
      { key: 'IPTH', label: 'iPTH' },
    ]);

    const caInfo = resolveHealthMetricDisplayInfo('CALCIUM', timeline, 'male');
    expect(caInfo.normalRangeText).toBe('2.30 - 2.60 mmol/L');
    expect(caInfo.minNormal).toBe(2.3);
    expect(caInfo.maxNormal).toBe(2.6);

    const mpvInfo = resolveHealthMetricDisplayInfo('MPV', timeline, 'male');
    expect(mpvInfo.normalRangeText).toBe('12.3 - 13.1 fL');
    expect(mpvInfo.minNormal).toBe(12.3);
    expect(mpvInfo.maxNormal).toBe(13.1);

    const ft4Info = resolveHealthMetricDisplayInfo('FT4', timeline, 'male');
    expect(ft4Info.normalRangeText).toBe('9.01 - 19.05 pmol/L');
    expect(ft4Info.minNormal).toBe(9.01);
    expect(ft4Info.maxNormal).toBe(19.05);

    const ipthInfo = resolveHealthMetricDisplayInfo('IPTH', timeline, 'male');
    expect(ipthInfo.name).toBe('iPTH');
    expect(ipthInfo.normalRangeText).toBe('15 - 65 pg/mL');
    expect(ipthInfo.minNormal).toBe(15);
    expect(ipthInfo.maxNormal).toBe(65);
    expect(ipthInfo.description).not.toBe('Chỉ số xét nghiệm ghi nhận trong hồ sơ sức khỏe.');
    expect(ipthInfo.description.toLowerCase()).toContain('cận giáp');
    expect(ipthInfo.description.trim().split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(20);
    expect(ft4Info.description.trim().split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(20);
    expect(caInfo.description.trim().split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(20);
    expect(mpvInfo.description.trim().split(/\s+/).filter(Boolean).length).toBeLessThanOrEqual(20);

    const unknownWithoutRange = getHealthMetricInfo('UNMAPPED_TEST');
    expect(unknownWithoutRange.minNormal).toBeUndefined();
    expect(unknownWithoutRange.maxNormal).toBeUndefined();
  });
});

describe('getHealthMetricBasicDescription', () => {
  it('returns concise Vietnamese descriptions within 100 words for catalog, keyword, and custom abnormal metrics', () => {
    const samples: HealthMetric[] = [
      { name: 'Định lượng Canxi (Ca) [Huyết Thanh]', value: 2.23, unit: 'mmol/L', refRange: '2.30 - 2.60' },
      { name: 'Thể Tích Trung Bình Tiểu Cầu (MPV)', value: 9.32, unit: 'fL', refRange: '12.3-13.1' },
      { name: 'T4 Tự Do', value: 11.41, unit: 'pmol/L', refRange: '9.01-19.05' },
      { name: '25-OH Vitamin D', value: 22, unit: 'ng/mL', refRange: '30-100' },
      { name: 'CRP hs', value: 15, unit: 'mg/L', status: 'Cao' },
      { name: 'Định lượng iPTH [Huyết Thanh]', value: 85, unit: 'pg/mL', refRange: '15 - 65' },
    ];

    for (const metric of samples) {
      const description = getHealthMetricBasicDescription(metric);
      const wordCount = description.trim().split(/\s+/).filter(Boolean).length;
      expect(wordCount).toBeGreaterThan(10);
      expect(wordCount).toBeLessThanOrEqual(100);
    }

    expect(getHealthMetricBasicDescription(samples[0]).toLowerCase()).toContain('canxi');
    expect(getHealthMetricBasicDescription(samples[1]).toLowerCase()).toContain('mpv');
    expect(getHealthMetricBasicDescription(samples[2]).toLowerCase()).toContain('ft4');
    expect(getHealthMetricBasicDescription(samples[3]).toLowerCase()).toContain('vitamin d');
    expect(getHealthMetricBasicDescription(samples[5]).toLowerCase()).toContain('cận giáp');
    expect(
      getHealthMetricBasicDescription(
        { name: 'Chỉ số đặc hiệu XYZ', value: 120, unit: 'U/L', refRange: '10 - 50' },
        'warning_high',
      ),
    ).toContain('cao hơn');
  });
});

describe('Overview vital signs (height, weight, blood pressure)', () => {
  it('places Blood Pressure first, abnormal lab metrics next, then Height and Weight at the end, and builds dual-series BP data', () => {
    const timeline: HealthEvent[] = [
      {
        ...makeEvent('2024-05-10', [
          { name: '25-OH Vitamin D', value: 22, unit: 'ng/mL', refRange: '30-100' },
        ]),
        physicalExam: {
          height_cm: 168,
          weight_kg: 58.5,
          bp_mmHg: '115/75 mmHg',
        },
      },
      {
        ...makeEvent('2025-05-12', []),
        physicalExam: {
          height_cm: 171,
          weight_kg: 62,
          bp_mmHg: '125/82',
        },
      },
    ];

    expect(extractOverviewHealthMetricOptions(timeline, 'male')).toEqual([
      { key: VITAL_BP_KEY, label: 'Huyết áp' },
      { key: 'VITAMIN_D', label: 'Vitamin D' },
      { key: VITAL_HEIGHT_KEY, label: 'Chiều cao' },
      { key: VITAL_WEIGHT_KEY, label: 'Cân nặng' },
    ]);

    expect(isVitalOverviewMetricKey(VITAL_BP_KEY)).toBe(true);
    expect(isVitalOverviewMetricKey(VITAL_HEIGHT_KEY)).toBe(true);
    expect(isVitalOverviewMetricKey(VITAL_WEIGHT_KEY)).toBe(true);
    expect(isVitalOverviewMetricKey('VITAMIN_D')).toBe(false);

    expect(buildHealthMetricChartData(timeline, VITAL_HEIGHT_KEY)).toEqual([
      { date: '2024-05-10', value: 168, unit: 'cm', facility: '' },
      { date: '2025-05-12', value: 171, unit: 'cm', facility: '' },
    ]);

    expect(buildHealthMetricChartData(timeline, VITAL_WEIGHT_KEY)).toEqual([
      { date: '2024-05-10', value: 58.5, unit: 'kg', facility: '' },
      { date: '2025-05-12', value: 62, unit: 'kg', facility: '' },
    ]);

    expect(buildHealthMetricChartData(timeline, VITAL_BP_KEY)).toEqual([
      { date: '2024-05-10', value: 115, secondaryValue: 75, unit: 'mmHg', facility: '' },
      { date: '2025-05-12', value: 125, secondaryValue: 82, unit: 'mmHg', facility: '' },
    ]);

    expect(resolveHealthMetricDisplayInfo(VITAL_BP_KEY, timeline, 'male')).toMatchObject({
      name: 'Huyết áp (mmHg)',
      normalRangeText: '90/60 - 120/80 mmHg',
    });
  });

  it('omits height, weight, and blood pressure options when no measurements exist in the timeline', () => {
    const timeline = [
      makeEvent('2025-05-12', [
        { name: 'Creatinin', value: 84, unit: 'µmol/L' },
      ]),
    ];

    expect(extractOverviewHealthMetricOptions(timeline, 'male')).toEqual([]);
  });

  it('standardizes blood group and Rhesus factor and never marks Rh+ as abnormal', () => {
    expect(standardizeMetricKey('Nhóm máu', '', 'Nhóm máu ABO')).toBe('BLOOD_GROUP');
    expect(standardizeMetricKey('Rhesus Factor', '', 'Yếu tố Rh')).toBe('RH_FACTOR');

    const { abnormal, normal } = partitionHealthMetricsForDisplay(
      [
        { name: 'Nhóm máu', value: 'B', unit: '' },
        { name: 'Rhesus Factor', value: '+', unit: '' },
      ],
      'female',
    );

    expect(abnormal).toEqual([]);
    expect(normal).toHaveLength(2);
  });

  it('deduplicates Bilirubin Indirect and Urine SG variants into single pills while aggregating every timeline point', () => {
    expect(standardizeMetricKey('Xét nghiệm Bilirubin gián tiếp (Huyết thanh)', 'µmol/L', 'Xét nghiệm Bilirubin gián tiếp (Huyết thanh)')).toBe('BILIRUBIN_INDIRECT');
    expect(standardizeMetricKey('I-Bil', 'µmol/L', 'Bilirubin G.T')).toBe('BILIRUBIN_INDIRECT');
    expect(standardizeMetricKey('SG', '', 'Tỉ Trọng (SG)')).toBe('URINE_SG');

    const timeline: HealthEvent[] = [
      makeEvent('15/05/2025', [
        {
          name: 'Xét nghiệm Bilirubin gián tiếp (Huyết thanh)',
          standardKey: 'XET_NGHIEM_BILIRUBIN_GT',
          value: 3.1,
          unit: 'µmol/L',
          refRange: '3.4 - 13.7',
        },
        {
          name: 'Tỉ Trọng (SG)',
          standardKey: 'SG',
          value: 1.032,
          unit: '',
          refRange: '1.005 - 1.030',
        },
      ], '2026-11-29T10:00:00.000Z'),
      makeEvent('2026-11-29', [
        {
          // NFD accented variant that visually renders identically to NFC
          name: 'Bilirubin Gián Tiếp'.normalize('NFD'),
          standardKey: 'BILIRUBIN_INDIRECT',
          value: 6.0,
          unit: 'µmol/L',
          refRange: '3.4 - 13.7',
        },
        {
          name: 'Tỷ trọng nước tiểu (SG)',
          standardKey: 'URINE_SG',
          value: 1.02,
          unit: '',
          refRange: '1.005 - 1.030',
        },
      ], '2026-11-29T11:20:00.000Z'),
    ];

    const options = extractOverviewHealthMetricOptions(timeline, 'male');
    expect(options).toEqual([
      { key: 'BILIRUBIN_INDIRECT', label: 'Bilirubin Gián Tiếp' },
      { key: 'URINE_SG', label: 'Tỉ Trọng (SG)' },
    ]);

    expect(buildHealthMetricChartData(timeline, 'BILIRUBIN_INDIRECT')).toEqual([
      { date: '2025-05-15', value: 3.1, unit: 'µmol/L', facility: '' },
      { date: '2026-11-29', value: 6.0, unit: 'µmol/L', facility: '' },
    ]);
    expect(buildHealthMetricChartData(timeline, 'URINE_SG')).toEqual([
      { date: '2025-05-15', value: 1.032, unit: '', facility: '' },
      { date: '2026-11-29', value: 1.02, unit: '', facility: '' },
    ]);
  });

  it('aggregates all timeline dates for unmapped metrics whose keys differ but display labels match', () => {
    const timeline: HealthEvent[] = [
      makeEvent('2025-03-10', [
        {
          name: 'Chỉ số đặc hiệu ABC [Huyết Thanh]',
          standardKey: 'CHI_SO_DAC_HIEU_ABC_HUYET_THANH',
          value: 14,
          unit: 'U/L',
          refRange: '0 - 10',
        },
      ]),
      makeEvent('2026-03-10', [
        {
          name: 'Định lượng Chỉ số đặc hiệu ABC',
          standardKey: 'DINH_LUONG_CHI_SO_DAC_HIEU_ABC',
          value: 9,
          unit: 'U/L',
          refRange: '0 - 10',
        },
      ]),
    ];

    const options = extractAbnormalHealthMetricOptions(timeline, 'male');
    expect(options).toHaveLength(1);
    const chartPoints = buildHealthMetricChartData(timeline, options[0].key);
    expect(chartPoints).toEqual([
      { date: '2025-03-10', value: 14, unit: 'U/L', facility: '' },
      { date: '2026-03-10', value: 9, unit: 'U/L', facility: '' },
    ]);
    const info = resolveHealthMetricDisplayInfo(options[0].key, timeline, 'male');
    expect(info.normalRangeText).toBe('0 - 10 U/L');
  });

  it('classifies protective HBsAb > 1000 and in-range FT4 (with unit conversion) as normal while flagging AST = 55 (< 37)', () => {
    const hbsabProtective: HealthMetric = {
      name: 'HBsAb (Anti-HBs)',
      standardKey: 'HBSAB',
      value: '> 1000',
      unit: 'mIU/mL',
      refRange: '< 10: Âm tính; >= 10: Đạt ngưỡng bảo vệ',
      status: 'Dương tính',
    };
    const ft4Normal: HealthMetric = {
      name: 'FT4',
      standardKey: 'FT4',
      value: 13.05,
      unit: 'pmol/L',
      refRange: '9.01-19.05',
      status: 'high',
    };
    const ft4Converted: HealthMetric = {
      name: 'FT4',
      standardKey: 'FT4',
      value: 1.15,
      unit: 'ng/dL',
      refRange: '9.01-19.05 pmol/L',
    };
    const astElevated: HealthMetric = {
      name: 'AST (GOT)',
      standardKey: 'AST',
      value: 55,
      unit: 'U/L',
      refRange: '< 37',
    };

    const { abnormal, normal } = partitionHealthMetricsForDisplay(
      [hbsabProtective, ft4Normal, ft4Converted, astElevated],
      'male',
    );
    expect(abnormal.map((item) => item.metric.name)).toEqual(['AST (GOT)']);
    expect(normal.map((item) => item.metric.name)).toEqual([
      'HBsAb (Anti-HBs)',
      'FT4',
      'FT4',
    ]);
  });

  it('repairs truncated multi-page OCR JSON cleanly via parseRobustJson', () => {
    const truncatedJson =
      '{"title":"Phiếu xét nghiệm Diag","date":"2026-02-03","metrics":[{"name":"WBC","value":6.5,"unit":"10^9/L"},{"name":"RBC","value":4.8,"unit":"T/L"';
    const parsed = parseRobustJson(truncatedJson) as { title?: string; metrics?: Array<{ name: string }> };
    expect(parsed.title).toBe('Phiếu xét nghiệm Diag');
    expect(parsed.metrics?.map((m) => m.name)).toEqual(['WBC', 'RBC']);
  });

  it('excludes non-chartable qualitative metrics from overview options and avoids false abnormal flags on normal microscopy/ESR_2H', () => {
    const timeline: HealthEvent[] = [
      makeEvent('2025-10-12', [
        { name: 'KÝ SINH TRÙNG', value: 'Dương tính', unit: '', status: 'positive' },
        { name: 'TẾ BÀO THƯỢNG BÌ', value: '+', unit: '', status: 'abnormal' },
        { name: 'TẾ BÀO THƯỢNG BÌ (Nhuộm dịch huyết trắng)', value: '(+)', unit: '', refRange: '(+) - (++)', status: 'abnormal' },
        { name: 'KÝ SINH TRÙNG', value: 'Không thấy', unit: '', status: 'abnormal' },
        { name: 'Máu lắng 2h (VS 2h)', value: 18, unit: 'mm/2h', refRange: '< 25 mm', status: 'high' },
      ]),
    ];

    const { abnormal, normal } = partitionHealthMetricsForDisplay(timeline[0].metrics, 'female');
    expect(abnormal.map((item) => item.metric.name)).toEqual(['KÝ SINH TRÙNG']);
    expect(normal.map((item) => item.metric.name)).toEqual([
      'TẾ BÀO THƯỢNG BÌ',
      'TẾ BÀO THƯỢNG BÌ (Nhuộm dịch huyết trắng)',
      'KÝ SINH TRÙNG',
      'Máu lắng 2h (VS 2h)',
    ]);

    // Qualitative abnormal metrics have no numeric chart series, so overview trend options must not list empty chart tabs
    expect(extractAbnormalHealthMetricOptions(timeline, 'female')).toEqual([]);
    expect(extractOverviewHealthMetricOptions(timeline, 'female')).toEqual([]);
  });

  it('enforces strict < / > refRange bounds (HbA1c 5.7 vs < 5.7) and semi-quantitative dipstick positives', () => {
    const hba1cBorderline: HealthMetric = {
      name: 'HbA1c (NGSP)',
      value: 5.7,
      unit: '%',
      refRange: 'Bình thường: < 5.7; Tiền đái tháo đường: 5.7 - 6.4; Đái tháo đường: >= 6.5',
    };
    expect(getHealthMetricRangeStatus(hba1cBorderline, 'female')).toBe('warning_high');

    const { abnormal, normal } = partitionHealthMetricsForDisplay(
      [
        hba1cBorderline,
        { name: 'Máu', standardKey: 'URINE_BLOOD', value: '1+', unit: '', refRange: 'Âm Tính' },
        { name: 'Bạch Cầu', standardKey: 'URINE_LEU', value: '1+', unit: '', refRange: 'Âm Tính' },
        { name: 'Đạm', standardKey: 'URINE_PRO', value: 'Vết', unit: '', refRange: 'Âm Tính' },
        { name: 'TẾ BÀO THƯỢNG BÌ', value: '+', unit: '', status: 'abnormal' },
      ],
      'female',
    );
    expect(abnormal.map((item) => item.metric.name)).toEqual([
      'HbA1c (NGSP)',
      'Máu',
      'Bạch Cầu',
      'Đạm',
    ]);
    expect(normal.map((item) => item.metric.name)).toEqual(['TẾ BÀO THƯỢNG BÌ']);
  });

  it('disambiguates NRBC, EAG, PT_COAG, HIV_AG_AB, urine Đường, and Anti-HBs without conflation', () => {
    expect(standardizeMetricKey('NRBC', '%', 'Hồng Cầu Nhân (NRBC)')).toBe('NRBC');
    expect(standardizeMetricKey('EAG', 'mg/dL', 'eAG (Đường huyết trung bình)')).toBe('EAG');
    expect(standardizeMetricKey('PT', 's', 'PT (Thời gian Prothrombin)')).toBe('PT_COAG');
    expect(standardizeMetricKey('HIV', '', 'Kháng nguyên / Kháng thể HIV miễn dịch tự động')).toBe('HIV_AG_AB');
    expect(standardizeMetricKey('Đường', '', 'Đường')).toBe('URINE_GLU');
    expect(standardizeMetricKey('HBSAG', 'mIU/mL', 'Kháng thể miễn dịch tự động (Anti-HBs)')).toBe('HBSAB');
  });

  it('strips OCR cross-column secondary leaks and unifies abnormal chips to 1 canonical unit + 1 primary ref clause', () => {
    const pltLeak = sanitizeMetricCrossColumnLeak({
      name: 'Tiểu Cầu (PLT)',
      standardKey: 'PLT',
      value: 430,
      unit: '10^3/µL',
      secondaryValue: '12.1',
      secondaryUnit: '10 GSD',
      refRange: '150 - 419',
    });
    expect(pltLeak.secondaryValue).toBeUndefined();
    expect(pltLeak.secondaryUnit).toBeUndefined();

    const rbcLeak = sanitizeMetricCrossColumnLeak({
      name: 'Hồng Cầu (RBC)',
      standardKey: 'RBC',
      value: 4.82,
      unit: '10^6/µL',
      secondaryValue: 0,
      secondaryUnit: '%',
      refRange: '3.8 - 4.8',
    });
    expect(rbcLeak.secondaryValue).toBeUndefined();

    const gluLeak = sanitizeMetricCrossColumnLeak({
      name: 'Glucose',
      standardKey: 'GLUCOSE',
      value: 5.5,
      unit: 'mmol/L',
      secondaryValue: '115',
      secondaryUnit: 'eAG',
    });
    expect(gluLeak.secondaryValue).toBeUndefined();

    const unifiedCreatinin = formatUnifiedMetricForDisplay(
      {
        name: 'Creatinin',
        value: 0.56,
        unit: 'mg/dL',
        refRange: '50.4 - 70.7',
      },
      'female',
    );
    expect(unifiedCreatinin.valueText).toBe('49.5');
    expect(unifiedCreatinin.unitText).toBe('µmol/L');
    expect(unifiedCreatinin.primaryRefRangeText).toBe('50.4 - 70.7');
    expect(unifiedCreatinin.rawDetailText).toContain('0.56 mg/dL');

    const unifiedTrig = formatUnifiedMetricForDisplay(
      {
        name: 'Triglycerides',
        value: 105,
        unit: 'mg/dL',
        refRange: 'Optimal: < 1.00; Borderline high: 1.00 - 1.50; High: > 1.50',
      },
      'female',
    );
    expect(unifiedTrig.valueText).toBe('1.19');
    expect(unifiedTrig.unitText).toBe('mmol/L');
    expect(unifiedTrig.primaryRefRangeText).toBe('< 1.00');

    const unifiedHbsab = formatUnifiedMetricForDisplay({
      name: 'HBsAb định lượng',
      standardKey: 'HBSAB',
      value: 2.52,
      unit: 'mIU/mL',
      refRange: 'Không đủ kháng thể bảo vệ Viêm Gan B: < 10; Đủ kháng thể bảo vệ Viêm Gan B: >= 10',
    });
    expect(unifiedHbsab.primaryRefRangeText).toBe('>= 10');
  });

  it('prevents cross-metric collisions across eAG/GLUCOSE, WBC differentials, RBC/NRBC, PLT/PDW, HGB/MCH, PCT/Procalcitonin, and lipid ratios', () => {
    expect(
      standardizeMetricKey('GLUCOSE', 'mmol/L', 'Ước Lượng Glucose Máu Trung Bình (eAG)', 'Sinh hóa'),
    ).toBe('EAG');
    expect(
      standardizeMetricKey('GLUCOSE', 'mmol/L', 'Định lượng Glucose lúc đói [Huyết Tương]', 'Sinh hóa'),
    ).toBe('GLUCOSE');
    expect(
      standardizeMetricKey('GLUCOSE', 'mmol/L', 'Định lượng Glucose sau ăn 2 giờ', 'Sinh hóa'),
    ).toBe('GLUCOSE_POSTPRANDIAL');

    expect(
      standardizeMetricKey('PLT', '10³/µL', 'Độ Phân Bố Kích Thước Tiểu Cầu (PDW)', 'Huyết học'),
    ).toBe('PDW');
    expect(
      standardizeMetricKey('HGB', 'pg', 'Huyết sắc tố trung bình hồng cầu (MCH)', 'Huyết học'),
    ).toBe('MCH');
    expect(
      standardizeMetricKey('RBC', '10³/µL', 'Hồng Cầu Nhân (NRBC)', 'Huyết học'),
    ).toBe('NRBC');
    expect(
      standardizeMetricKey('NRBC%', '%', 'Tỷ lệ Hồng cầu nhân (NRBC %)', 'Huyết học'),
    ).toBe('NRBC_PCT');

    expect(
      standardizeMetricKey('WBC', '%', 'Bạch cầu đoạn trung tính (NEU %)', 'Huyết học'),
    ).toBe('NEU_PCT');
    expect(
      standardizeMetricKey('NEU', '10^3/µL', 'Bạch cầu đoạn trung tính (NEU)', 'Huyết học'),
    ).toBe('NEU_#');
    expect(
      standardizeMetricKey('URINE_LEU', '10^3/µL', 'Bạch Cầu Hạt Ưa Axit (EOS)', 'Nước tiểu'),
    ).toBe('EOS_#');
    expect(
      standardizeMetricKey('IG', '%', 'Bạch cầu hạt chưa trưởng thành (IG%)', 'Huyết học'),
    ).toBe('IG_PCT');
    expect(
      standardizeMetricKey('IG', '10^3/µL', 'Bạch cầu hạt chưa trưởng thành (IG#)', 'Huyết học'),
    ).toBe('IG_#');

    expect(standardizeMetricKey('PCT', 'ng/mL', 'Procalcitonin (PCT)')).toBe('PROCALCITONIN');
    expect(standardizeMetricKey('PCT', '%', 'Thể Tích Khối Tiểu Cầu (PCT)', 'Huyết học')).toBe('PCT');
    expect(standardizeMetricKey('CHOLESTEROL', '', 'Tỷ lệ Cholesterol/HDL', 'Sinh hóa')).toBe('CHOL_HDL_RATIO');

    // EAG must not synthesize fasting glucose abnormal bounds when lab omits refRange
    const eagMetric: HealthMetric = { name: 'eAG', standardKey: 'EAG', value: 108, unit: 'mg/dL' };
    const eagSeries = buildHealthMetricChartData(
      [makeEvent('2026-11-29', [eagMetric])],
      'EAG',
    );
    expect(eagSeries).toHaveLength(1);
    expect(eagSeries[0].value).toBeCloseTo(6.0, 1);
    expect(eagSeries[0].unit).toBe('mmol/L');
    expect(getHealthMetricRangeStatus(eagMetric, 'male')).toBe('unknown');
    expect(partitionHealthMetricsForDisplay([eagMetric], 'male').abnormal).toHaveLength(0);
  });
});

describe('consecutive normal hiding rule for overview health metrics', () => {
  it('keeps abnormal metrics visible after 1 or 2 normal readings, hides after 3 consecutive normal readings, and restores on recurrence', () => {
    const baseTimeline: HealthEvent[] = [
      // Unsorted order in array to verify chronological sorting
      makeEvent('2025-03-10', [
        { name: 'Glucose', value: 5.2, unit: 'mmol/L', refRange: '3.9 - 6.1' },
      ]),
      makeEvent('2025-01-10', [
        { name: 'Glucose', value: 7.4, unit: 'mmol/L', refRange: '3.9 - 6.1' },
      ]),
      makeEvent('2025-02-10', [
        { name: 'Glucose', value: 5.4, unit: 'mmol/L', refRange: '3.9 - 6.1' },
      ]),
    ];

    // 1 abnormal + 2 consecutive normal -> still visible
    expect(extractAbnormalHealthMetricOptions(baseTimeline, 'male')).toEqual([
      { key: 'GLUCOSE', label: 'Glucose' },
    ]);

    // Add 3rd consecutive normal reading (without repeating refRange for custom metric test too)
    const threeNormalTimeline: HealthEvent[] = [
      ...baseTimeline,
      makeEvent('2025-04-10', [
        { name: 'Glucose', value: 5.1, unit: 'mmol/L' },
      ]),
      makeEvent('2025-01-10', [
        { name: 'Chỉ số đặc hiệu XYZ', value: 18, unit: 'U/L', refRange: '0 - 10' },
      ]),
      makeEvent('2025-02-10', [
        { name: 'Chỉ số đặc hiệu XYZ', value: 7, unit: 'U/L' },
      ]),
      makeEvent('2025-03-10', [
        { name: 'Chỉ số đặc hiệu XYZ', value: 8, unit: 'U/L' },
      ]),
      makeEvent('2025-04-10', [
        { name: 'Chỉ số đặc hiệu XYZ', value: 6, unit: 'U/L' },
      ]),
    ];

    expect(extractAbnormalHealthMetricOptions(threeNormalTimeline, 'male')).toEqual([]);

    // New abnormal reading occurs later -> immediately reappears
    const recurredTimeline: HealthEvent[] = [
      ...threeNormalTimeline,
      makeEvent('2025-05-10', [
        { name: 'Glucose', value: 6.9, unit: 'mmol/L', refRange: '3.9 - 6.1' },
      ]),
    ];

    expect(extractAbnormalHealthMetricOptions(recurredTimeline, 'male')).toEqual([
      { key: 'GLUCOSE', label: 'Glucose' },
    ]);
  });

  it('never hides blood pressure, height, or weight even after 3+ consecutive normal measurements', () => {
    const timeline: HealthEvent[] = [
      {
        ...makeEvent('2025-01-10', [
          { name: 'Cholesterol', value: 6.0, unit: 'mmol/L', refRange: '< 5.2' },
        ]),
        physicalExam: { height_cm: 170, weight_kg: 64, bp_mmHg: '118/76' },
      },
      {
        ...makeEvent('2025-02-10', [
          { name: 'Cholesterol', value: 4.8, unit: 'mmol/L', refRange: '< 5.2' },
        ]),
        physicalExam: { height_cm: 170, weight_kg: 64.5, bp_mmHg: '116/74' },
      },
      {
        ...makeEvent('2025-03-10', [
          { name: 'Cholesterol', value: 4.6, unit: 'mmol/L', refRange: '< 5.2' },
        ]),
        physicalExam: { height_cm: 170, weight_kg: 65, bp_mmHg: '115/75' },
      },
      {
        ...makeEvent('2025-04-10', [
          { name: 'Cholesterol', value: 4.5, unit: 'mmol/L', refRange: '< 5.2' },
        ]),
        physicalExam: { height_cm: 170, weight_kg: 64.2, bp_mmHg: '118/78' },
      },
    ];

    expect(extractOverviewHealthMetricOptions(timeline, 'male')).toEqual([
      { key: VITAL_BP_KEY, label: 'Huyết áp' },
      { key: VITAL_HEIGHT_KEY, label: 'Chiều cao' },
      { key: VITAL_WEIGHT_KEY, label: 'Cân nặng' },
    ]);
  });

  describe('Menstrual cycle days trend chart', () => {
    it('computes cycle length in days between consecutive recorded periods', () => {
      const cycles = [
        { startDate: '2026-01-01', endDate: '2026-01-06' },
        { startDate: '2026-01-29', endDate: '2026-02-03' },
        { startDate: '2026-02-27', endDate: '2026-03-04' },
      ];

      const chartData = buildMenstrualDaysChartData(cycles);
      expect(chartData).toEqual([
        {
          date: '2026-01-01',
          value: 28, // diffDaysIso('2026-01-29', '2026-01-01')
          unit: 'ngày',
          facility: 'Chu kỳ kinh nguyệt',
        },
        {
          date: '2026-01-29',
          value: 29, // diffDaysIso('2026-02-27', '2026-01-29')
          unit: 'ngày',
          facility: 'Chu kỳ kinh nguyệt',
        },
      ]);
    });

    it('returns a baseline point for a single recorded cycle using default or configured cycle length', () => {
      const singleCycle = [{ startDate: '2026-03-01' }];
      expect(buildMenstrualDaysChartData(singleCycle, 30)).toEqual([
        {
          date: '2026-03-01',
          value: 30,
          unit: 'ngày',
          facility: 'Chu kỳ kinh nguyệt',
        },
      ]);
      expect(buildMenstrualDaysChartData([])).toEqual([]);
    });

    it('places Kỳ kinh nguyệt option immediately after Blood Pressure for female members', () => {
      const timeline = [
        {
          ...makeEvent('2025-05-10', []),
          physicalExam: { bp_mmHg: '115/75', height_cm: 160, weight_kg: 50 },
        },
      ];
      const cycles = [
        { startDate: '2026-01-01' },
        { startDate: '2026-01-29' },
      ];

      const femaleOptions = extractOverviewHealthMetricOptions(timeline, 'female', cycles);
      expect(femaleOptions[0]).toEqual({ key: VITAL_BP_KEY, label: 'Huyết áp' });
      expect(femaleOptions[1]).toEqual({ key: MENSTRUAL_DAYS_KEY, label: 'Kỳ kinh nguyệt' });

      const maleOptions = extractOverviewHealthMetricOptions(timeline, 'male', cycles);
      expect(maleOptions.some((o) => o.key === MENSTRUAL_DAYS_KEY)).toBe(false);
    });

    it('resolves proper display info and 21-35 days normal range for Số ngày chu kỳ', () => {
      const info = resolveHealthMetricDisplayInfo(MENSTRUAL_DAYS_KEY, [], 'female');
      expect(info).toMatchObject({
        name: 'Số ngày chu kỳ (ngày)',
        normalRangeText: '21 - 35 ngày',
        minNormal: 21,
        maxNormal: 35,
        unit: 'ngày',
      });
      expect(isVitalOverviewMetricKey(MENSTRUAL_DAYS_KEY)).toBe(true);
    });
  });

  it('excludes blood pressure target ranges and advice-leaked BP readings from blood pressure chart data', () => {
    const timeline: HealthEvent[] = [
      {
        ...makeEvent('2026-11-01', []),
        type: 'medical_report',
        physicalExam: { bp_mmHg: '125/80 mmHg', weight_kg: 62 },
        advice: 'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn.',
      },
      {
        ...makeEvent('2026-12-01', []),
        type: 'prescription',
        physicalExam: { bp_mmHg: '100/60–130/80mmHg' },
        advice: 'Duy trì huyết áp từ 100/60–130/80mmHg.',
      },
      {
        ...makeEvent('2026-12-15', []),
        type: 'prescription',
        physicalExam: { bp_mmHg: '100/60' },
        vitals: { bloodPressure: '100/60', heightCm: null, weightKg: null },
        recommendations: ['Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.'],
        advice: 'Duy trì huyết áp từ 100/60–130/80mmHg, giảm ăn mặn, giảm stress.',
      },
    ];

    const chartData = buildHealthMetricChartData(timeline, VITAL_BP_KEY);
    expect(chartData).toEqual([
      {
        date: '2026-11-01',
        value: 125,
        secondaryValue: 80,
        unit: 'mmHg',
        facility: '',
      },
    ]);
  });

  it('flags positive numeric dipstick protein against Negative refRange and keeps NRBC 0 against 0 as normal', () => {
    const { abnormal, normal } = partitionHealthMetricsForDisplay(
      [
        {
          name: '- PRO',
          standardKey: 'URINE_PRO',
          value: 0.15,
          unit: 'G/L',
          refRange: 'Negative',
          category: 'Nước tiểu',
        },
        {
          name: 'Hồng Cầu Nhân (NRBC)',
          standardKey: 'NRBC',
          value: 0,
          unit: '10^3/µL',
          refRange: '0',
          category: 'Huyết học',
        },
      ],
      'male',
    );

    expect(abnormal.map((item) => item.metric.standardKey)).toEqual(['URINE_PRO']);
    expect(abnormal[0].rangeStatus).toBe('warning_high');
    expect(normal.map((item) => item.metric.standardKey)).toEqual(['NRBC']);
    expect(normal[0].rangeStatus).toBe('normal');
  });
});

