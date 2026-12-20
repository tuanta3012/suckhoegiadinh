import type { HealthEvent, HealthMetric } from '../types';
import {
  isAdviceLeakedBloodPressure,
  isAdviceOrGoalText,
  parseValidBloodPressureReading,
  sanitizeMetricCrossColumnLeak,
  standardizeMetricKey,
} from './healthRecordService';
import { DEFAULT_CYCLE_LENGTH, DEFAULT_PERIOD_LENGTH, addDaysToIso, diffDaysIso } from './menstrualCycleService';

export const VITAL_HEIGHT_KEY = 'VITAL_HEIGHT';
export const VITAL_WEIGHT_KEY = 'VITAL_WEIGHT';
export const VITAL_BP_KEY = 'VITAL_BP';
export const MENSTRUAL_DAYS_KEY = 'MENSTRUAL_DAYS';

export function isVitalOverviewMetricKey(standardKey: string): boolean {
  return (
    standardKey === VITAL_BP_KEY ||
    standardKey === VITAL_HEIGHT_KEY ||
    standardKey === VITAL_WEIGHT_KEY ||
    standardKey === MENSTRUAL_DAYS_KEY
  );
}

export interface HealthMetricChartPoint {
  date: string;
  value: number;
  secondaryValue?: number;
  unit: string;
  facility: string;
}

const METRIC_DISPLAY_NAMES: Record<string, string> = {
  CREATININ: 'Creatinin',
  ACID_URIC: 'Acid Uric',
  TSH: 'TSH',
  WBC: 'WBC',
  RBC: 'RBC',
  HGB: 'Hemoglobin',
  HCT: 'Hematocrit',
  PLT: 'Tiểu cầu',
  GLUCOSE: 'Glucose',
  HBA1C: 'HbA1c',
  UREA: 'Urea',
  EGFR: 'eGFR',
  CHOLESTEROL: 'Cholesterol',
  HDL_C: 'HDL-C',
  LDL_C: 'LDL-C',
  TRIGLYCERID: 'Triglycerid',
  AST: 'AST',
  ALT: 'ALT',
  GGT: 'GGT',
  FT4: 'FT4',
  FT3: 'FT3',
  CALCIUM: 'Canxi',
  CA_ION: 'Canxi ion',
  MPV: 'MPV',
  VITAMIN_D: 'Vitamin D',
  MCV: 'MCV',
  MCH: 'MCH',
  MCHC: 'MCHC',
  NEU_PCT: 'NEU%',
  LYM_PCT: 'LYM%',
  MONO_PCT: 'MONO%',
  EOS_PCT: 'EOS%',
  BASO_PCT: 'BASO%',
  RDW_CV: 'RDW-CV',
  PDW: 'PDW',
  ESR_1H: 'Máu lắng 1h',
  ESR_2H: 'Máu lắng 2h',
  NA: 'Natri (Na⁺)',
  K: 'Kali (K⁺)',
  CL: 'Clo (Cl⁻)',
  BLOOD_GROUP: 'Nhóm máu',
  RH_FACTOR: 'Yếu tố Rh',
  HBSAB: 'HBsAb',
  HBSAG: 'HBsAg',
  HCV_AB: 'Anti-HCV',
  PCT: 'PCT',
  BILIRUBIN_TOTAL: 'Bilirubin Toàn Phần',
  BILIRUBIN_DIRECT: 'Bilirubin Trực Tiếp',
  BILIRUBIN_INDIRECT: 'Bilirubin Gián Tiếp',
  ALBUMIN: 'Albumin',
  GLOBULIN: 'Globulin',
  A_G_RATIO: 'Tỷ lệ A/G',
  PROTEIN_TOTAL: 'Protein Toàn Phần',
  CRP: 'CRP',
  FERRITIN: 'Ferritin',
  IRON: 'Sắt huyết thanh',
  NON_HDL_C: 'Non-HDL-C',
  URINE_SG: 'Tỉ Trọng (SG)',
  URINE_PH: 'pH nước tiểu',
  URINE_PRO: 'Đạm nước tiểu',
  URINE_LEU: 'Bạch cầu niệu',
  URINE_GLU: 'Đường niệu',
  URINE_BLOOD: 'Hồng cầu niệu',
  URINE_RBC_SED: 'Hồng cầu lắng cặn',
  URINE_EPITHELIAL: 'Tế bào biểu mô niệu',
  URINE_CASTS: 'Trụ niệu',
  URINE_CASTS_HYALINE: 'Trụ Hyalin',
  URINE_CASTS_GRANULAR: 'Trụ hạt',
  URINE_BIL: 'Bilirubin niệu',
  URINE_UBG: 'Urobilinogen niệu',
  URINE_KET: 'Ketone niệu',
  URINE_NIT: 'Nitrit niệu',
  URINE_ASC: 'Ascorbic Acid niệu',
  NRBC: 'Hồng cầu nhân (NRBC)',
  NRBC_PCT: 'Hồng cầu nhân (NRBC %)',
  EAG: 'Glucose máu TB ước tính (eAG)',
  GLUCOSE_POSTPRANDIAL: 'Glucose sau ăn',
  CHOL_HDL_RATIO: 'Tỷ lệ Cholesterol/HDL',
  LDL_HDL_RATIO: 'Tỷ lệ LDL/HDL',
  ALP: 'ALP (Phosphatase kiềm)',
  PROCALCITONIN: 'Procalcitonin',
  RETIC: 'Hồng cầu lưới (Retic)',
  PT_COAG: 'PT (Đông máu)',
  APTT: 'APTT',
  APTT_RATIO: 'Tỷ lệ APTT (bệnh/chứng)',
  INR: 'INR',
  HIV_AG_AB: 'HIV Ag/Ab',
  AFP: 'AFP',
  CEA: 'CEA',
  CA_72_4: 'CA 72-4',
  CA_125: 'CA 125',
  CA_15_3: 'CA 15-3',
  CA_19_9: 'CA 19-9',
  CYFRA_21_1: 'CYFRA 21-1',
  IPTH: 'iPTH',
  P_LCR: 'P-LCR',
  RDW_SD: 'RDW-SD',
  IG_PCT: 'IG%',
  'IG_#': 'IG#',
  'NEU_#': 'NEU#',
  'LYM_#': 'LYM#',
  'MONO_#': 'MONO#',
  'EOS_#': 'EOS#',
  'BASO_#': 'BASO#',
  PSA_TOTAL: 'PSA toàn phần',
  PSA_FREE: 'PSA tự do',
  PSA_FREE_RATIO: 'Tỷ lệ Free/Total PSA',
  T4: 'T4 toàn phần',
  T3: 'T3 toàn phần',
  PT_PCT: 'Tỷ lệ Prothrombin (%)',
  TG_HDL_RATIO: 'Tỷ lệ Triglycerid/HDL',
  URINE_CREATININE: 'Creatinin niệu',
  URINE_URIC_ACID: 'Acid Uric niệu',
  CREATININE_CLEARANCE: 'Độ thanh thải Creatinin',
  [VITAL_HEIGHT_KEY]: 'Chiều cao',
  [VITAL_WEIGHT_KEY]: 'Cân nặng',
  [VITAL_BP_KEY]: 'Huyết áp',
  [MENSTRUAL_DAYS_KEY]: 'Số ngày chu kỳ',
};

export function getHealthMetricStandardKey(metric: HealthMetric): string {
  return standardizeMetricKey(
    metric.standardKey || metric.name,
    metric.unit,
    metric.name,
    metric.category || '',
  );
}

export function formatFallbackMetricDisplayName(rawName: string): string {
  const cleaned = rawName
    .replace(/[*#]/g, '')
    .replace(/^(?:(?:định\s+lượng|xét\s+nghiệm|chỉ\s+số)\s+)+/i, '')
    .replace(/\s*\[[^\]]+\]\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || rawName.trim();
}

export function getHealthMetricDisplayName(standardKey: string, fallbackName?: string): string {
  if (METRIC_DISPLAY_NAMES[standardKey]) {
    return METRIC_DISPLAY_NAMES[standardKey];
  }
  if (fallbackName && fallbackName.trim()) {
    return formatFallbackMetricDisplayName(fallbackName);
  }
  return standardKey.replace(/_/g, ' ');
}

function parseMetricValue(value: HealthMetric['value']): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  const str = typeof value === 'string' ? value : String(value);
  const normalized = str.trim().replace(/^[><]=?\s*/, '').replace(',', '.');
  if (!normalized) return undefined;
  const parsed = Number(normalized);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function normalizedUnit(unit: string): string {
  const superscriptMap: Record<string, string> = {
    '⁰': '0',
    '¹': '1',
    '²': '2',
    '³': '3',
    '⁴': '4',
    '⁵': '5',
    '⁶': '6',
    '⁷': '7',
    '⁸': '8',
    '⁹': '9',
  };
  return unit
    .trim()
    .replace(/10([⁰¹²³⁴⁵⁶⁷⁸⁹]+)/g, (_, exp: string) => `10^${exp.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => superscriptMap[c] || c)}`)
    .replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹]/g, (c) => superscriptMap[c] || c)
    .toLowerCase()
    .replace(/[μµ]/g, 'u')
    .replace(/\s+/g, '')
    .replace(/litre|liter/g, 'l');
}

function normalizeMetricForChart(
  standardKey: string,
  value: number,
  unit: string,
): { value: number; unit: string } {
  const normalized = normalizedUnit(unit);

  if (standardKey === 'ACID_URIC') {
    if (normalized === 'mmol/l') return { value: value * 1000, unit: 'µmol/L' };
    if (normalized === 'umol/l') return { value, unit: 'µmol/L' };
    if (normalized === 'mg/dl') return { value: value * 59.48, unit: 'µmol/L' };
  }

  if (standardKey === 'CREATININ') {
    if (normalized === 'mg/dl') return { value: value * 88.4, unit: 'µmol/L' };
    if (normalized === 'umol/l') return { value, unit: 'µmol/L' };
  }

  if (standardKey === 'GLUCOSE' || standardKey === 'EAG' || standardKey === 'GLUCOSE_POSTPRANDIAL') {
    if (normalized === 'mg/dl') return { value: Number((value * 0.0555).toFixed(2)), unit: 'mmol/L' };
    if (normalized === 'mmol/l') return { value, unit: 'mmol/L' };
  }

  if (
    standardKey === 'CHOLESTEROL' ||
    standardKey === 'HDL_C' ||
    standardKey === 'LDL_C' ||
    standardKey === 'NON_HDL_C'
  ) {
    if (normalized === 'mg/dl') return { value: value * 0.02586, unit: 'mmol/L' };
    if (normalized === 'mmol/l') return { value, unit: 'mmol/L' };
  }

  if (standardKey === 'TRIGLYCERID') {
    if (normalized === 'mg/dl') return { value: value * 0.01129, unit: 'mmol/L' };
    if (normalized === 'mmol/l') return { value, unit: 'mmol/L' };
  }

  if (standardKey === 'UREA') {
    if (normalized === 'mg/dl') return { value: Number((value * 0.1665).toFixed(2)), unit: 'mmol/L' };
    if (normalized === 'mmol/l') return { value, unit: 'mmol/L' };
  }

  if (standardKey === 'TSH' && (normalized === 'uiu/ml' || normalized === 'miu/l')) {
    return { value, unit: 'mIU/L' };
  }

  if (standardKey === 'FT4') {
    if (normalized === 'ng/dl') return { value: Number((value * 12.87).toFixed(2)), unit: 'pmol/L' };
    if (normalized === 'ng/l' || normalized === 'pg/ml') return { value: Number((value * 1.287).toFixed(2)), unit: 'pmol/L' };
    if (normalized === 'pmol/l') return { value, unit: 'pmol/L' };
  }

  if (standardKey === 'FT3') {
    if (normalized === 'pg/ml' || normalized === 'ng/l') return { value: Number((value * 1.536).toFixed(2)), unit: 'pmol/L' };
    if (normalized === 'pmol/l') return { value, unit: 'pmol/L' };
  }

  if (
    (standardKey === 'WBC' || standardKey === 'PLT' || standardKey === 'NRBC' || standardKey.endsWith('_#')) &&
    (normalized === '10^9/l' || normalized === '10^3/ul' || normalized === 'k/ul' || normalized === 'g/l')
  ) {
    return { value, unit: '10⁹/L' };
  }

  if (standardKey === 'HGB' || standardKey === 'ALBUMIN' || standardKey === 'MCHC' || standardKey === 'PROTEIN_TOTAL') {
    if (normalized === 'g/dl') return { value: Number((value * 10).toFixed(1)), unit: 'g/L' };
    if (normalized === 'g/l') return { value, unit: 'g/L' };
  }

  if (standardKey === 'CALCIUM') {
    if (normalized === 'mg/dl') return { value: Number((value * 0.2495).toFixed(2)), unit: 'mmol/L' };
    if (normalized === 'mmol/l') return { value, unit: 'mmol/L' };
  }

  if (standardKey === 'VITAMIN_D') {
    if (normalized === 'nmol/l') return { value: Number((value * 0.4006).toFixed(1)), unit: 'ng/mL' };
    if (normalized === 'ng/ml' || !normalized) return { value, unit: 'ng/mL' };
  }

  if (
    standardKey === 'BILIRUBIN_TOTAL' ||
    standardKey === 'BILIRUBIN_DIRECT' ||
    standardKey === 'BILIRUBIN_INDIRECT'
  ) {
    if (normalized === 'mg/dl') return { value: Number((value * 17.104).toFixed(2)), unit: 'µmol/L' };
    if (normalized === 'umol/l') return { value, unit: 'µmol/L' };
  }

  return { value, unit };
}

function parseBloodPressure(raw?: string): { systolic: number; diastolic: number } | undefined {
  const parsed = parseValidBloodPressureReading(raw);
  return parsed ? { systolic: parsed.systolic, diastolic: parsed.diastolic } : undefined;
}

function normalizeLabelForVitalMatch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .trim();
}

function extractVitalPointFromEvent(
  event: HealthEvent,
  standardKey: string,
): Omit<HealthMetricChartPoint, 'date' | 'facility'> | undefined {
  if (standardKey === VITAL_HEIGHT_KEY) {
    const height = event.physicalExam?.height_cm;
    if (typeof height === 'number' && Number.isFinite(height) && height > 0) {
      return { value: height, unit: 'cm' };
    }
    const metric = (event.metrics || []).find((m) => {
      const label = normalizeLabelForVitalMatch(`${m.standardKey || ''} ${m.name}`);
      return label.includes('chieu cao') || /\bheight\b/.test(label);
    });
    if (metric) {
      const parsed = parseMetricValue(metric.value);
      if (parsed !== undefined && parsed > 0) {
        const unitNorm = normalizedUnit(metric.unit || '');
        if (unitNorm === 'm' || (parsed < 3 && !unitNorm)) {
          return { value: Number((parsed * 100).toFixed(1)), unit: 'cm' };
        }
        return { value: parsed, unit: 'cm' };
      }
    }
    return undefined;
  }

  if (standardKey === VITAL_WEIGHT_KEY) {
    const weight = event.physicalExam?.weight_kg;
    if (typeof weight === 'number' && Number.isFinite(weight) && weight > 0) {
      return { value: weight, unit: 'kg' };
    }
    const metric = (event.metrics || []).find((m) => {
      const label = normalizeLabelForVitalMatch(`${m.standardKey || ''} ${m.name}`);
      return label.includes('can nang') || /\bweight\b/.test(label);
    });
    if (metric) {
      const parsed = parseMetricValue(metric.value);
      if (parsed !== undefined && parsed > 0) {
        return { value: parsed, unit: 'kg' };
      }
    }
    return undefined;
  }

  if (standardKey === VITAL_BP_KEY) {
    const hasOtherPhysicalExamVitals = Boolean(
      event.physicalExam?.height_cm !== undefined ||
        event.physicalExam?.weight_kg !== undefined ||
        event.physicalExam?.pulse_bpm !== undefined ||
        event.physicalExam?.bmi !== undefined ||
        event.physicalExam?.temperature_c !== undefined ||
        event.physicalExam?.spo2_percent !== undefined ||
        event.physicalExam?.respiratory_rate_per_min !== undefined ||
        event.vitals?.heightCm != null ||
        event.vitals?.weightKg != null ||
        event.vitals?.pulseBpm != null,
    );
    const bpCheckContext = {
      advice: event.advice,
      recommendations: event.recommendations,
      notes: event.notes,
      type: event.type,
      hasSourcePages: false,
      hasOtherPhysicalExamVitals,
      isReviewed: Boolean(event.reviewedAt?.trim()),
    };
    const rawExamBp = event.physicalExam?.bp_mmHg ?? event.vitals?.bloodPressure ?? undefined;
    if (rawExamBp && !isAdviceLeakedBloodPressure(rawExamBp, bpCheckContext)) {
      const fromExam = parseBloodPressure(rawExamBp);
      if (fromExam) {
        return {
          value: fromExam.systolic,
          secondaryValue: fromExam.diastolic,
          unit: 'mmHg',
        };
      }
    }
    const metric = (event.metrics || []).find((m) => {
      const label = normalizeLabelForVitalMatch(`${m.standardKey || ''} ${m.name}`);
      if (!(label.includes('huyet ap') || label.includes('blood pressure') || /\bbp\b/.test(label))) {
        return false;
      }
      if (isAdviceOrGoalText(m.name)) return false;
      return typeof m.value === 'string' && !isAdviceLeakedBloodPressure(m.value, bpCheckContext);
    });
    if (metric && typeof metric.value === 'string') {
      const fromMetric = parseBloodPressure(metric.value);
      if (fromMetric) {
        return {
          value: fromMetric.systolic,
          secondaryValue: fromMetric.diastolic,
          unit: 'mmHg',
        };
      }
    }
    return undefined;
  }

  if (standardKey === MENSTRUAL_DAYS_KEY) {
    return undefined;
  }

  return undefined;
}

function normalizeMetricLabelForOptionKey(label: string): string {
  return label
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function parseHealthEventChartDate(
  rawDate?: string,
  recordedAt?: string,
): { date: string; timestampMs: number } | null {
  const parseStringDate = (value?: string): { date: string; timestampMs: number } | null => {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (!trimmed) return null;

    const isoMatch = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:$|T|\s)/.exec(trimmed);
    if (isoMatch) {
      const year = Number(isoMatch[1]);
      const month = Number(isoMatch[2]);
      const day = Number(isoMatch[3]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const isoDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
        if (Number.isFinite(ms)) return { date: isoDate, timestampMs: ms };
      }
    }

    const vnMatch = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(trimmed);
    if (vnMatch) {
      const day = Number(vnMatch[1]);
      const month = Number(vnMatch[2]);
      const year = Number(vnMatch[3]);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const isoDate = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
        const ms = Date.parse(`${isoDate}T00:00:00.000Z`);
        if (Number.isFinite(ms)) return { date: isoDate, timestampMs: ms };
      }
    }

    const parsed = new Date(trimmed);
    if (Number.isFinite(parsed.getTime())) {
      return {
        date: parsed.toISOString().slice(0, 10),
        timestampMs: parsed.getTime(),
      };
    }
    return null;
  };

  return parseStringDate(rawDate) || parseStringDate(recordedAt);
}

function resolveTargetMetricNormalizedLabel(
  standardKey: string,
  timeline: HealthEvent[],
): string {
  if (METRIC_DISPLAY_NAMES[standardKey]) {
    return normalizeMetricLabelForOptionKey(METRIC_DISPLAY_NAMES[standardKey]);
  }
  for (const event of timeline) {
    for (const metric of event.metrics || []) {
      if (getHealthMetricStandardKey(metric) === standardKey) {
        return normalizeMetricLabelForOptionKey(getHealthMetricDisplayName(standardKey, metric.name));
      }
    }
  }
  return normalizeMetricLabelForOptionKey(getHealthMetricDisplayName(standardKey));
}

function doesMetricMatchTargetSeries(
  metric: HealthMetric,
  targetStandardKey: string,
  targetNormalizedLabel: string,
): boolean {
  const itemKey = getHealthMetricStandardKey(metric);
  if (itemKey === targetStandardKey) return true;
  if (!targetNormalizedLabel) return false;
  if (METRIC_DISPLAY_NAMES[itemKey] && METRIC_DISPLAY_NAMES[targetStandardKey]) {
    return false;
  }
  const itemLabelNorm = normalizeMetricLabelForOptionKey(
    getHealthMetricDisplayName(itemKey, metric.name),
  );
  return Boolean(itemLabelNorm && itemLabelNorm === targetNormalizedLabel);
}

export function buildHealthMetricChartData(
  timeline: HealthEvent[],
  standardKey: string,
): HealthMetricChartPoint[] {
  const pointsByDate = new Map<string, HealthMetricChartPoint>();
  const orderedEvents = [...timeline].sort((a, b) => {
    const parsedA = parseHealthEventChartDate(a.date, a.recordedAt);
    const parsedB = parseHealthEventChartDate(b.date, b.recordedAt);
    const dateA = parsedA?.timestampMs ?? 0;
    const dateB = parsedB?.timestampMs ?? 0;
    if (dateA !== dateB) return dateA - dateB;
    return new Date(a.recordedAt || 0).getTime() - new Date(b.recordedAt || 0).getTime();
  });

  const isVitalSeries =
    standardKey === VITAL_HEIGHT_KEY ||
    standardKey === VITAL_WEIGHT_KEY ||
    standardKey === VITAL_BP_KEY ||
    standardKey === MENSTRUAL_DAYS_KEY;
  const targetNormalizedLabel = isVitalSeries
    ? ''
    : resolveTargetMetricNormalizedLabel(standardKey, orderedEvents);

  for (const event of orderedEvents) {
    const parsedDate = parseHealthEventChartDate(event.date, event.recordedAt);
    if (!parsedDate) continue;
    const date = parsedDate.date;

    if (isVitalSeries) {
      if (standardKey === MENSTRUAL_DAYS_KEY) {
        // Handled below via custom cycle array passed or built from timeline/cycles
        continue;
      }
      const vitalPoint = extractVitalPointFromEvent(event, standardKey);
      if (!vitalPoint) continue;
      pointsByDate.set(date, {
        date,
        value: vitalPoint.value,
        ...(vitalPoint.secondaryValue !== undefined ? { secondaryValue: vitalPoint.secondaryValue } : {}),
        unit: vitalPoint.unit,
        facility: event.facility || '',
      });
      continue;
    }

    const matchingMetrics = (event.metrics || []).filter((item) =>
      doesMetricMatchTargetSeries(item, standardKey, targetNormalizedLabel),
    );
    const numericCandidates = matchingMetrics
      .map((item) => ({ item, rawValue: parseMetricValue(item.value) }))
      .filter(
        (entry): entry is { item: HealthMetric; rawValue: number } => entry.rawValue !== undefined,
      );
    if (numericCandidates.length === 0) continue;

    numericCandidates.sort((a, b) => {
      const aExact = getHealthMetricStandardKey(a.item) === standardKey ? 1 : 0;
      const bExact = getHealthMetricStandardKey(b.item) === standardKey ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      const aMeta = (a.item.unit ? 1 : 0) + (a.item.refRange ? 1 : 0);
      const bMeta = (b.item.unit ? 1 : 0) + (b.item.refRange ? 1 : 0);
      return bMeta - aMeta;
    });

    const { item: metric, rawValue } = numericCandidates[0];
    const effectiveKey = METRIC_DISPLAY_NAMES[standardKey]
      ? standardKey
      : getHealthMetricStandardKey(metric);
    const normalized = normalizeMetricForChart(effectiveKey, rawValue, metric.unit || '');
    pointsByDate.set(date, {
      date,
      value: normalized.value,
      unit: normalized.unit,
      facility: event.facility || '',
    });
  }

  return Array.from(pointsByDate.values()).sort((a, b) => a.date.localeCompare(b.date));
}

export function buildMenstrualDaysChartData(
  cycles: Array<{ startDate: string; endDate?: string }> = [],
  defaultCycleLength: number = DEFAULT_CYCLE_LENGTH,
): HealthMetricChartPoint[] {
  const sorted = [...cycles]
    .filter((c) => c && c.startDate)
    .sort((a, b) => a.startDate.localeCompare(b.startDate));

  if (sorted.length === 0) return [];

  const points: HealthMetricChartPoint[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const current = sorted[i];
    const next = sorted[i + 1];
    const cycleLength = diffDaysIso(next.startDate, current.startDate);
    if (cycleLength > 0) {
      points.push({
        date: current.startDate,
        value: cycleLength,
        unit: 'ngày',
        facility: 'Chu kỳ kinh nguyệt',
      });
    }
  }

  // If only 1 cycle entry has been recorded, show that single baseline cycle with default/configured cycle length
  if (points.length === 0 && sorted.length === 1) {
    points.push({
      date: sorted[0].startDate,
      value: defaultCycleLength,
      unit: 'ngày',
      facility: 'Chu kỳ kinh nguyệt',
    });
  }

  return points;
}

export interface HealthMetricInfo {
  name: string;
  description: string;
  normalRangeText: string;
  minNormal?: number;
  maxNormal?: number;
  unit: string;
}

export type HealthMetricRangeStatus =
  | 'normal'
  | 'warning_high'
  | 'warning_low'
  | 'critical_high'
  | 'critical_low'
  | 'unknown';

function normalizeClinicalMetricValue(
  standardKey: string,
  value: number,
  unit: string,
  targetUnit: string,
): number | undefined {
  const source = normalizedUnit(unit);
  const target = normalizedUnit(targetUnit);

  if (!target || source === target) return value;
  if (standardKey === 'ACID_URIC') {
    if (source === 'mmol/l' && target === 'umol/l') return value * 1000;
    if (source === 'mg/dl' && target === 'umol/l') return value * 59.48;
    if (source === 'umol/l' && target === 'mg/dl') return value / 59.48;
    if (source === 'umol/l' && target === 'mmol/l') return value / 1000;
  }
  if (standardKey === 'CREATININ') {
    if (source === 'mg/dl' && target === 'umol/l') return value * 88.4;
    if (source === 'umol/l' && target === 'mg/dl') return value / 88.4;
  }
  if (standardKey === 'GLUCOSE' || standardKey === 'EAG' || standardKey === 'GLUCOSE_POSTPRANDIAL') {
    if (source === 'mg/dl' && target === 'mmol/l') return value / 18.0182;
    if (source === 'mmol/l' && target === 'mg/dl') return value * 18.0182;
  }
  if (standardKey === 'UREA') {
    if (source === 'mg/dl' && target === 'mmol/l') return value * 0.1665;
    if (source === 'mmol/l' && target === 'mg/dl') return value / 0.1665;
  }
  if (
    standardKey === 'CHOLESTEROL' ||
    standardKey === 'HDL_C' ||
    standardKey === 'LDL_C' ||
    standardKey === 'NON_HDL_C'
  ) {
    if (source === 'mg/dl' && target === 'mmol/l') return value * 0.02586;
    if (source === 'mmol/l' && target === 'mg/dl') return value / 0.02586;
  }
  if (standardKey === 'TRIGLYCERID') {
    if (source === 'mg/dl' && target === 'mmol/l') return value * 0.01129;
    if (source === 'mmol/l' && target === 'mg/dl') return value / 0.01129;
  }
  if (
    standardKey === 'TSH' &&
    (source === 'uiu/ml' || source === 'miu/l' || source === 'mui/l' || source === 'uui/ml' || !source) &&
    (target === 'miu/l' || target === 'uiu/ml')
  ) {
    return value;
  }
  if (standardKey === 'FT4') {
    if (source === 'ng/dl' && target === 'pmol/l') return value * 12.87;
    if (source === 'pmol/l' && target === 'ng/dl') return value / 12.87;
    if ((source === 'ng/l' || source === 'pg/ml') && target === 'pmol/l') return value * 1.287;
    if (source === 'pmol/l' && (target === 'ng/l' || target === 'pg/ml')) return value / 1.287;
    if ((source === 'pg/ml' && target === 'ng/l') || (source === 'ng/l' && target === 'pg/ml')) return value;
  }
  if (standardKey === 'FT3') {
    if ((source === 'pg/ml' || source === 'ng/l') && target === 'pmol/l') return value * 1.536;
    if (source === 'pmol/l' && (target === 'pg/ml' || target === 'ng/l')) return value / 1.536;
    if ((source === 'pg/ml' && target === 'ng/l') || (source === 'ng/l' && target === 'pg/ml')) return value;
  }
  if (
    (standardKey === 'WBC' || standardKey === 'PLT' || standardKey === 'NRBC' || standardKey.endsWith('_#')) &&
    (source === '10^9/l' || source === '10^3/ul' || source === 'k/ul' || source === 'g/l') &&
    (target === '10^9/l' || target === '10^3/ul' || target === 'k/ul' || target === 'g/l')
  ) {
    return value;
  }
  if (
    standardKey === 'RBC' &&
    (source === 't/l' || source === '10^12/l' || source === '10^6/ul' || source === 'm/ul') &&
    (target === 't/l' || target === '10^12/l' || target === '10^6/ul' || target === 'm/ul')
  ) {
    return value;
  }
  if (standardKey === 'HGB' || standardKey === 'ALBUMIN' || standardKey === 'PROTEIN_TOTAL' || standardKey === 'MCHC') {
    if (source === 'g/dl' && target === 'g/l') return value * 10;
    if (source === 'g/l' && target === 'g/dl') return value / 10;
  }
  if (
    standardKey === 'BILIRUBIN_TOTAL' ||
    standardKey === 'BILIRUBIN_DIRECT' ||
    standardKey === 'BILIRUBIN_INDIRECT'
  ) {
    if (source === 'mg/dl' && target === 'umol/l') return value * 17.104;
    if (source === 'umol/l' && target === 'mg/dl') return value / 17.104;
  }
  if (standardKey === 'CALCIUM') {
    if (source === 'mg/dl' && target === 'mmol/l') return value * 0.2495;
    if (source === 'mmol/l' && target === 'mg/dl') return value / 0.2495;
  }
  if (standardKey === 'VITAMIN_D') {
    if (source === 'nmol/l' && target === 'ng/ml') return value * 0.4006;
    if (source === 'ng/ml' && target === 'nmol/l') return value / 0.4006;
    if (source === 'ug/l' && target === 'ng/ml') return value;
    if (source === 'ng/ml' && target === 'ug/l') return value;
    if (!source && target === 'ng/ml') return value;
  }
  if (
    (standardKey === 'ESR_1H' || standardKey === 'ESR_2H') &&
    (!source ||
      source === 'mm' ||
      source === 'mm/h' ||
      source === 'mm/1h' ||
      source === 'mm/2h' ||
      source === 'mm/gio' ||
      source === 'mm/1gio' ||
      source === 'mm/2gio') &&
    (target === 'mm' || target === 'mm/h' || target === 'mm/1h' || target === 'mm/2h')
  ) {
    return value;
  }
  if (
    (standardKey === 'NA' || standardKey === 'K' || standardKey === 'CL') &&
    (!source || source === 'mmol/l' || source === 'meq/l') &&
    (target === 'mmol/l' || target === 'meq/l')
  ) {
    return value;
  }
  if (
    !source &&
    (standardKey === 'AST' ||
      standardKey === 'ALT' ||
      standardKey === 'GGT' ||
      standardKey === 'MCV' ||
      standardKey === 'MCH' ||
      standardKey === 'MPV' ||
      standardKey === 'PCT' ||
      standardKey === 'EGFR' ||
      standardKey === 'URINE_SG' ||
      standardKey === 'URINE_PH')
  ) {
    return value;
  }
  if (
    (source === 'u/l' && (target === 'iu/l' || target === 'ui/l')) ||
    (source === 'iu/l' && (target === 'u/l' || target === 'ui/l')) ||
    (source === 'ui/l' && (target === 'u/l' || target === 'iu/l')) ||
    (source === 'miu/ml' && target === 'iu/l') ||
    (source === 'iu/l' && target === 'miu/ml') ||
    (source === 'ng/ml' && target === 'ug/l') ||
    (source === 'ug/l' && target === 'ng/ml') ||
    (source === 'pg/ml' && target === 'ng/l') ||
    (source === 'ng/l' && target === 'pg/ml')
  ) {
    return value;
  }
  return undefined;
}

export function getHealthMetricRangeStatus(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
): HealthMetricRangeStatus {
  const declaredStatus = metric.status?.toLowerCase();
  if (
    declaredStatus === 'critical_high' ||
    declaredStatus === 'critical_low' ||
    declaredStatus === 'warning_high' ||
    declaredStatus === 'warning_low'
  ) {
    return declaredStatus;
  }

  const standardKey = getHealthMetricStandardKey(metric);
  const info = HEALTH_METRIC_INFOS[standardKey];
  if (!info) return 'unknown';

  const rawValue = parseMetricValue(metric.value);
  if (rawValue === undefined) return 'unknown';
  const value = normalizeClinicalMetricValue(standardKey, rawValue, metric.unit, info.unit);
  if (value === undefined) return 'unknown';

  let minimum = info.minNormal ?? 0;
  let maximum = info.maxNormal ?? Number.POSITIVE_INFINITY;
  if (standardKey === 'CREATININ') {
    minimum = gender === 'female' ? 44 : gender === 'male' ? 53 : 44;
    maximum = gender === 'female' ? 97 : gender === 'male' ? 106 : 106;
  } else if (standardKey === 'ACID_URIC') {
    minimum = gender === 'female' ? 143 : gender === 'male' ? 202 : 143;
    maximum = gender === 'female' ? 339 : gender === 'male' ? 416 : 416;
  } else if (standardKey === 'HGB') {
    minimum = gender === 'female' ? 110 : gender === 'male' ? 120 : 110;
    maximum = gender === 'female' ? 145 : gender === 'male' ? 160 : 160;
  }

  const rangeText = info.normalRangeText.trim().toLowerCase();
  const hasLowerBound = !rangeText.startsWith('dưới') && !rangeText.startsWith('nhỏ hơn') && info.minNormal !== undefined;
  const hasUpperBound = !rangeText.startsWith('trên') && !rangeText.startsWith('lớn hơn') && info.maxNormal !== undefined;
  if (standardKey === 'EGFR') {
    minimum = 90;
    maximum = Number.POSITIVE_INFINITY;
  }

  const strictUpper = rangeText.startsWith('dưới') || rangeText.startsWith('nhỏ hơn');
  const strictLower = rangeText.startsWith('trên') || rangeText.startsWith('lớn hơn');
  if (hasLowerBound && (strictLower ? value <= minimum : value < minimum)) return 'warning_low';
  if (hasUpperBound && (strictUpper ? value >= maximum : value > maximum)) return 'warning_high';
  return 'normal';
}

export const HEALTH_METRIC_INFOS: Record<string, HealthMetricInfo> = {
  CREATININ: {
    name: 'Creatinin',
    description: 'Đánh giá chức năng lọc và hoạt động của thận.',
    normalRangeText: '53 - 106 µmol/L (Nam) · 44 - 97 µmol/L (Nữ)',
    minNormal: 53,
    maxNormal: 106,
    unit: 'µmol/L',
  },
  ACID_URIC: {
    name: 'Acid Uric',
    description: 'Sản phẩm phân hủy purin; liên quan đến nguy cơ gút.',
    normalRangeText: '202 - 416 µmol/L (Nam) · 143 - 339 µmol/L (Nữ)',
    minNormal: 202,
    maxNormal: 416,
    unit: 'µmol/L',
  },
  TSH: {
    name: 'TSH',
    description: 'Hóc môn tuyến yên điều hòa hoạt động tuyến giáp.',
    normalRangeText: '0.4 - 4.0 mIU/L',
    minNormal: 0.4,
    maxNormal: 4.0,
    unit: 'mIU/L',
  },
  WBC: {
    name: 'Bạch cầu (WBC)',
    description: 'Tế bào máu bảo vệ cơ thể chống lại tác nhân nhiễm trùng.',
    normalRangeText: '4.0 - 10.0 10⁹/L',
    minNormal: 4.0,
    maxNormal: 10.0,
    unit: '10⁹/L',
  },
  RBC: {
    name: 'Hồng cầu (RBC)',
    description: 'Vận chuyển oxy từ phổi đến các cơ quan trong cơ thể.',
    normalRangeText: '4.0 - 5.8 T/L',
    minNormal: 4.0,
    maxNormal: 5.8,
    unit: 'T/L',
  },
  HGB: {
    name: 'Hemoglobin (HGB)',
    description: 'Huyết sắc tố trong hồng cầu giúp chuyên chở oxy.',
    normalRangeText: '120 - 160 g/L (Nam) · 110 - 145 g/L (Nữ)',
    minNormal: 120,
    maxNormal: 160,
    unit: 'g/L',
  },
  HCT: {
    name: 'Hematocrit (HCT)',
    description: 'Tỷ lệ thể tích hồng cầu trên tổng thể tích máu.',
    normalRangeText: '37% - 52%',
    minNormal: 37,
    maxNormal: 52,
    unit: '%',
  },
  PLT: {
    name: 'Tiểu cầu (PLT)',
    description: 'Tế bào máu đóng vai trò thiết yếu trong quá trình đông máu.',
    normalRangeText: '150 - 400 10⁹/L',
    minNormal: 150,
    maxNormal: 400,
    unit: '10⁹/L',
  },
  GLUCOSE: {
    name: 'Đường huyết (Glucose)',
    description: 'Nồng độ đường đơn trong máu cung cấp năng lượng tế bào.',
    normalRangeText: '3.9 - 6.1 mmol/L',
    minNormal: 3.9,
    maxNormal: 6.1,
    unit: 'mmol/L',
  },
  HBA1C: {
    name: 'HbA1c',
    description: 'Đường huyết trung bình trong 3 tháng gần nhất.',
    normalRangeText: 'Dưới 5.7%',
    minNormal: 4.0,
    maxNormal: 5.7,
    unit: '%',
  },
  UREA: {
    name: 'Urea',
    description: 'Sản phẩm thoái hóa protein được lọc bỏ qua thận.',
    normalRangeText: '2.5 - 7.5 mmol/L',
    minNormal: 2.5,
    maxNormal: 7.5,
    unit: 'mmol/L',
  },
  EGFR: {
    name: 'Độ lọc cầu thận (eGFR)',
    description: 'Đánh giá khả năng lọc máu của thận.',
    normalRangeText: 'Trên 90 mL/min/1.73m²',
    minNormal: 60,
    maxNormal: 140,
    unit: 'mL/min',
  },
  CHOLESTEROL: {
    name: 'Cholesterol toàn phần',
    description: 'Lượng chất béo toàn phần lưu hành trong máu.',
    normalRangeText: 'Dưới 5.2 mmol/L',
    minNormal: 3.0,
    maxNormal: 5.2,
    unit: 'mmol/L',
  },
  HDL_C: {
    name: 'HDL-C (Cholesterol tốt)',
    description: 'Giúp dọn dẹp mỡ xấu khỏi mạch máu, bảo vệ tim.',
    normalRangeText: 'Trên 1.0 mmol/L',
    minNormal: 1.0,
    maxNormal: 2.5,
    unit: 'mmol/L',
  },
  LDL_C: {
    name: 'LDL-C (Cholesterol xấu)',
    description: 'Mỡ xấu dễ bám thành mạch, tăng nguy cơ xơ vữa.',
    normalRangeText: 'Dưới 3.4 mmol/L',
    minNormal: 0,
    maxNormal: 3.4,
    unit: 'mmol/L',
  },
  TRIGLYCERID: {
    name: 'Triglycerid',
    description: 'Chất béo trung tính chính trong máu, nguồn năng lượng dự trữ.',
    normalRangeText: 'Dưới 2.3 mmol/L',
    minNormal: 0.5,
    maxNormal: 2.3,
    unit: 'mmol/L',
  },
  AST: {
    name: 'Men gan AST (GOT)',
    description: 'Enzyme trong gan và cơ tim, phản ánh tổn thương tế bào gan.',
    normalRangeText: 'Dưới 37 U/L',
    minNormal: 10,
    maxNormal: 37,
    unit: 'U/L',
  },
  ALT: {
    name: 'Men gan ALT (GPT)',
    description: 'Enzyme gan nhạy bén đánh giá tình trạng viêm gan.',
    normalRangeText: 'Dưới 40 U/L',
    minNormal: 10,
    maxNormal: 40,
    unit: 'U/L',
  },
  GGT: {
    name: 'Men gan GGT',
    description: 'Enzyme nhạy cảm với tổn thương đường mật và rượu bia.',
    normalRangeText: '8 - 61 U/L',
    minNormal: 8,
    maxNormal: 61,
    unit: 'U/L',
  },
  FT4: {
    name: 'FT4 (Thyroxine tự do)',
    description: 'Hóc môn tuyến giáp tham gia chuyển hóa năng lượng.',
    normalRangeText: '9.01 - 19.05 pmol/L',
    minNormal: 9.01,
    maxNormal: 19.05,
    unit: 'pmol/L',
  },
  PCT: {
    name: 'Thể tích khối tiểu cầu (PCT)',
    description: 'Tỷ lệ thể tích tiểu cầu chiếm trong tổng thể tích máu.',
    normalRangeText: '0.15 - 0.50 %',
    minNormal: 0.15,
    maxNormal: 0.50,
    unit: '%',
  },
  FT3: {
    name: 'FT3 (Triiodothyronine tự do)',
    description: 'Hóc môn hoạt động sinh học mạnh của tuyến giáp.',
    normalRangeText: '3.1 - 6.8 pmol/L',
    minNormal: 3.1,
    maxNormal: 6.8,
    unit: 'pmol/L',
  },
  CALCIUM: {
    name: 'Canxi toàn phần (Ca)',
    description: 'Khoáng chất thiết yếu cho xương, dẫn truyền thần kinh và co cơ.',
    normalRangeText: '2.15 - 2.55 mmol/L',
    minNormal: 2.15,
    maxNormal: 2.55,
    unit: 'mmol/L',
  },
  CA_ION: {
    name: 'Canxi Ion hóa (Ca²⁺)',
    description: 'Dạng canxi tự do có hoạt tính sinh học trực tiếp trong máu.',
    normalRangeText: '1.12 - 1.32 mmol/L',
    minNormal: 1.12,
    maxNormal: 1.32,
    unit: 'mmol/L',
  },
  MPV: {
    name: 'MPV (Thể tích trung bình tiểu cầu)',
    description: 'Đánh giá kích thước trung bình của tiểu cầu, phản ánh hoạt động tủy xương.',
    normalRangeText: '7.5 - 11.5 fL',
    minNormal: 7.5,
    maxNormal: 11.5,
    unit: 'fL',
  },
  VITAMIN_D: {
    name: 'Vitamin D (25-OH)',
    description: 'Đánh giá dự trữ vitamin D giúp hấp thu canxi, chắc khỏe xương và miễn dịch.',
    normalRangeText: '30 - 100 ng/mL',
    minNormal: 30,
    maxNormal: 100,
    unit: 'ng/mL',
  },
  MCV: {
    name: 'MCV (Thể tích trung bình hồng cầu)',
    description: 'Phân loại kích thước hồng cầu, hỗ trợ tầm soát thiếu máu.',
    normalRangeText: '80 - 100 fL',
    minNormal: 80,
    maxNormal: 100,
    unit: 'fL',
  },
  MCH: {
    name: 'MCH (Lượng huyết sắc tố TB hồng cầu)',
    description: 'Lượng hemoglobin trung bình có trong mỗi tế bào hồng cầu.',
    normalRangeText: '27 - 32 pg',
    minNormal: 27,
    maxNormal: 32,
    unit: 'pg',
  },
  MCHC: {
    name: 'MCHC (Nồng độ huyết sắc tố TB hồng cầu)',
    description: 'Nồng độ hemoglobin trung bình trên một đơn vị thể tích hồng cầu.',
    normalRangeText: '320 - 360 g/L',
    minNormal: 320,
    maxNormal: 360,
    unit: 'g/L',
  },
  ESR_1H: {
    name: 'Tốc độ máu lắng 1h (ESR)',
    description: 'Chỉ số gián tiếp phản ánh tình trạng viêm trong cơ thể.',
    normalRangeText: 'Dưới 20 mm/h',
    minNormal: 0,
    maxNormal: 20,
    unit: 'mm/h',
  },
  ESR_2H: {
    name: 'Tốc độ máu lắng 2h (VS 2h)',
    description: 'Chỉ số đo tốc độ lắng hồng cầu sau 2 giờ, phản ánh tình trạng viêm hoặc nhiễm trùng.',
    normalRangeText: 'Dưới 25 mm',
    minNormal: 0,
    maxNormal: 25,
    unit: 'mm',
  },
  NA: {
    name: 'Natri (Na⁺)',
    description: 'Chất điện giải chính điều hòa cân bằng nước và áp lực thẩm thấu.',
    normalRangeText: '135 - 145 mmol/L',
    minNormal: 135,
    maxNormal: 145,
    unit: 'mmol/L',
  },
  K: {
    name: 'Kali (K⁺)',
    description: 'Chất điện giải thiết yếu cho nhịp tim và hoạt động thần kinh cơ.',
    normalRangeText: '3.5 - 5.0 mmol/L',
    minNormal: 3.5,
    maxNormal: 5.0,
    unit: 'mmol/L',
  },
  CL: {
    name: 'Clo (Cl⁻)',
    description: 'Chất điện giải giúp duy trì cân bằng kiềm toan và dịch cơ thể.',
    normalRangeText: '98 - 107 mmol/L',
    minNormal: 98,
    maxNormal: 107,
    unit: 'mmol/L',
  },
  BILIRUBIN_TOTAL: {
    name: 'Bilirubin toàn phần',
    description: 'Sắc tố mật phản ánh chức năng lọc bài tiết của gan và tình trạng tan máu.',
    normalRangeText: '5 - 21 µmol/L',
    minNormal: 5,
    maxNormal: 21,
    unit: 'µmol/L',
  },
  BILIRUBIN_DIRECT: {
    name: 'Bilirubin trực tiếp (Liên hợp)',
    description: 'Bilirubin đã liên hợp tại gan; tăng cao khi tắc mật hoặc ứ mật.',
    normalRangeText: 'Dưới 5 µmol/L',
    minNormal: 0,
    maxNormal: 5,
    unit: 'µmol/L',
  },
  BILIRUBIN_INDIRECT: {
    name: 'Bilirubin gián tiếp (Tự do)',
    description: 'Bilirubin chưa liên hợp; tăng khi tan máu hoặc hội chứng chuyển hóa.',
    normalRangeText: 'Dưới 16 µmol/L',
    minNormal: 0,
    maxNormal: 16,
    unit: 'µmol/L',
  },
  ALBUMIN: {
    name: 'Albumin huyết thanh',
    description: 'Protein chủ yếu do gan tổng hợp, duy trì áp lực keo và vận chuyển chất.',
    normalRangeText: '35 - 52 g/L',
    minNormal: 35,
    maxNormal: 52,
    unit: 'g/L',
  },
  PROTEIN_TOTAL: {
    name: 'Protein toàn phần',
    description: 'Tổng hàm lượng protein trong huyết tương, đánh giá tình trạng dinh dưỡng và gan thận.',
    normalRangeText: '60 - 80 g/L',
    minNormal: 60,
    maxNormal: 80,
    unit: 'g/L',
  },
  A_G_RATIO: {
    name: 'Tỷ lệ A/G (Albumin/Globulin)',
    description: 'Đánh giá cân bằng giữa phân đoạn albumin và globulin trong huyết thanh.',
    normalRangeText: '1.2 - 2.0',
    minNormal: 1.2,
    maxNormal: 2.0,
    unit: '',
  },
  CHOL_HDL_RATIO: {
    name: 'Tỷ lệ Cholesterol/HDL-C',
    description: 'Chỉ số phân tầng nguy cơ tim mạch và xơ vữa mạch máu.',
    normalRangeText: 'Dưới 4.5',
    minNormal: 0,
    maxNormal: 4.5,
    unit: '',
  },
  LDL_HDL_RATIO: {
    name: 'Tỷ lệ LDL-C/HDL-C',
    description: 'Tỷ lệ giữa mỡ xấu và mỡ bảo vệ tim mạch.',
    normalRangeText: 'Dưới 3.0',
    minNormal: 0,
    maxNormal: 3.0,
    unit: '',
  },
  PSA_TOTAL: {
    name: 'PSA toàn phần',
    description: 'Kháng nguyên đặc hiệu tuyến tiền liệt; chỉ điểm tầm soát ở nam giới.',
    normalRangeText: 'Dưới 4.0 ng/mL',
    minNormal: 0,
    maxNormal: 4.0,
    unit: 'ng/mL',
  },
  PSA_FREE_RATIO: {
    name: 'Tỷ lệ Free/Total PSA',
    description: 'Tỷ lệ PSA tự do hỗ trợ phân biệt phì đại lành tính và nguy cơ ác tính.',
    normalRangeText: 'Trên 20%',
    minNormal: 20,
    maxNormal: 100,
    unit: '%',
  },
};

export function getHealthMetricInfo(standardKey: string): HealthMetricInfo {
  return HEALTH_METRIC_INFOS[standardKey] || {
    name: getHealthMetricDisplayName(standardKey),
    description: 'Chỉ số xét nghiệm sinh hóa hoặc huyết học theo dõi sức khỏe.',
    normalRangeText: '',
    minNormal: undefined,
    maxNormal: undefined,
    unit: '',
  };
}

interface ParsedRefRange {
  min?: number;
  max?: number;
  text: string;
  unit: string;
}

const PROTECTIVE_RANGE_LABEL_RE =
  /^(?:dat(?:\s+nguong)?\s+bao\s+ve|du\s+khang\s+the|co\s+mien\s+dich|mien\s+dich|protective|immune|protected|co\s+bao\s+ve)[^:]*[:\-]\s*(.+)$/i;
const NORMAL_RANGE_LABEL_RE =
  /^(?:du|dat|binh thuong|toi uu|ly tuong|mong muon|am tinh|khong phan ung|normal|optimal|desirable|sufficient|negative|non[- ]?reactive)[^:]*[:\-]\s*(.+)$/i;
const ABNORMAL_RANGE_LABEL_RE =
  /^(?:thieu hut|thieu|khong du|chua du|bat thuong|cao|thap|ngo doc|nguy co|tien dai thao duong|dai thao duong|roi loan|tang|duong tinh|co phan ung|borderline|prediabetes|diabetes|deficient|insufficient|inadequate|excess|high|low|toxic|abnormal|positive|reactive)[^:]*[:\-]/i;

function normalizeRangeTextForLabelMatch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractPrimaryReferenceClause(
  refRange: string,
  gender?: 'male' | 'female' | 'other',
): string | undefined {
  const trimmed = refRange.trim();
  if (!trimmed) return undefined;

  // Split multi-band reference strings across newlines, semicolons, pipes, bullet/middots, or inline "Label:"
  const segments = trimmed
    .split(/[\r\n;|·]+/)
    .flatMap((line) => line.split(/(?<=[\d\]\)])\s+(?=[A-Za-zÀ-ỹĐđ][^:\n]{0,36}:)/))
    .map((segment) => segment.trim())
    .filter(Boolean);

  if (segments.length <= 1) {
    const singleNorm = normalizeRangeTextForLabelMatch(trimmed);
    const protectiveMatch = singleNorm.match(PROTECTIVE_RANGE_LABEL_RE);
    if (protectiveMatch) return protectiveMatch[1].trim();
    const normalMatch = singleNorm.match(NORMAL_RANGE_LABEL_RE);
    if (normalMatch) return normalMatch[1].trim();
    if (ABNORMAL_RANGE_LABEL_RE.test(singleNorm)) return undefined;
    // Handle parenthetical single-tier labels such as "Âm tính (< 1.0)"
    const parenNormMatch = singleNorm.match(/^(?:am tinh|khong phan ung|negative|non[- ]?reactive)\s*\(\s*([^)]+)\s*\)$/i);
    if (parenNormMatch) return parenNormMatch[1].trim();
    return trimmed;
  }

  // Prefer gender-specific clause when gender is known (e.g., "Nam: 53 - 106", "Nữ: 44 - 97")
  if (gender === 'male' || gender === 'female') {
    const genderRe = gender === 'male' ? /^(?:nam|male|m)\s*[:\-]\s*(.+)$/i : /^(?:nu|female|f)\s*[:\-]\s*(.+)$/i;
    for (const segment of segments) {
      const norm = normalizeRangeTextForLabelMatch(segment);
      const genderMatch = norm.match(genderRe);
      if (genderMatch) return genderMatch[1].trim();
    }
  }

  // Prefer protective immunity thresholds before general negative/normal lines (crucial for HBsAb >= 10)
  for (const segment of segments) {
    const norm = normalizeRangeTextForLabelMatch(segment);
    const protectiveMatch = norm.match(PROTECTIVE_RANGE_LABEL_RE);
    if (protectiveMatch) {
      return protectiveMatch[1].trim();
    }
  }

  for (const segment of segments) {
    const norm = normalizeRangeTextForLabelMatch(segment);
    const normalMatch = norm.match(NORMAL_RANGE_LABEL_RE);
    if (normalMatch) {
      return normalMatch[1].trim();
    }
  }

  const nonAbnormalSegments = segments.filter(
    (segment) => !ABNORMAL_RANGE_LABEL_RE.test(normalizeRangeTextForLabelMatch(segment)),
  );
  if (nonAbnormalSegments.length > 0) {
    return nonAbnormalSegments[0];
  }

  return undefined;
}

function stripOuterRefParentheses(clause: string): string {
  const trimmed = clause.trim();
  if (trimmed.startsWith('(') && trimmed.endsWith(')')) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function parseRefRangeForChart(
  standardKey: string,
  refRange?: string,
  unit: string = '',
): ParsedRefRange | undefined {
  if (!refRange || typeof refRange !== 'string') return undefined;
  const primaryClause = extractPrimaryReferenceClause(refRange);
  if (!primaryClause) return undefined;
  const trimmed = stripOuterRefParentheses(primaryClause);
  const normalized = trimmed.replace(/,/g, '.');
  const cleanUnit = unit.trim();

  const betweenMatch = normalized.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|~|to|đến)\s*(-?\d+(?:\.\d+)?)/i);
  if (betweenMatch) {
    const rawMin = Number(betweenMatch[1]);
    const rawMax = Number(betweenMatch[2]);
    if (Number.isFinite(rawMin) && Number.isFinite(rawMax) && rawMin <= rawMax) {
      const convMin = normalizeMetricForChart(standardKey, rawMin, cleanUnit);
      const convMax = normalizeMetricForChart(standardKey, rawMax, cleanUnit);
      const chartUnit = convMin.unit || cleanUnit;
      const sameRawUnit = normalizedUnit(chartUnit) === normalizedUnit(cleanUnit);
      const displayText = sameRawUnit
        ? `${betweenMatch[1]} - ${betweenMatch[2]}${chartUnit ? ` ${chartUnit}` : ''}`
        : `${Number(convMin.value.toFixed(2))} - ${Number(convMax.value.toFixed(2))}${chartUnit ? ` ${chartUnit}` : ''}`;
      return {
        min: convMin.value,
        max: convMax.value,
        text: displayText,
        unit: chartUnit,
      };
    }
  }

  const upperMatch = normalized.match(/^(<=|<|≤|dưới|nhỏ hơn)\s*(-?\d+(?:\.\d+)?)/i);
  if (upperMatch) {
    const rawMax = Number(upperMatch[2]);
    if (Number.isFinite(rawMax)) {
      const convMax = normalizeMetricForChart(standardKey, rawMax, cleanUnit);
      const chartUnit = convMax.unit || cleanUnit;
      return {
        min: undefined,
        max: convMax.value,
        text: `${trimmed}${chartUnit && !trimmed.toLowerCase().includes(chartUnit.toLowerCase()) ? ` ${chartUnit}` : ''}`,
        unit: chartUnit,
      };
    }
  }

  const lowerMatch = normalized.match(/^(>=|>|≥|trên|lớn hơn)\s*(-?\d+(?:\.\d+)?)/i);
  if (lowerMatch) {
    const rawMin = Number(lowerMatch[2]);
    if (Number.isFinite(rawMin)) {
      const convMin = normalizeMetricForChart(standardKey, rawMin, cleanUnit);
      const chartUnit = convMin.unit || cleanUnit;
      return {
        min: convMin.value,
        max: undefined,
        text: `${trimmed}${chartUnit && !trimmed.toLowerCase().includes(chartUnit.toLowerCase()) ? ` ${chartUnit}` : ''}`,
        unit: chartUnit,
      };
    }
  }

  return undefined;
}

export function resolveHealthMetricDisplayInfo(
  standardKey: string,
  timeline: HealthEvent[],
  gender?: 'male' | 'female' | 'other',
): HealthMetricInfo {
  if (standardKey === VITAL_HEIGHT_KEY) {
    return {
      name: 'Chiều cao (cm)',
      description: 'Theo dõi diễn biến chiều cao qua các lần khám sức khỏe.',
      normalRangeText: '',
      minNormal: undefined,
      maxNormal: undefined,
      unit: 'cm',
    };
  }
  if (standardKey === VITAL_WEIGHT_KEY) {
    return {
      name: 'Cân nặng (kg)',
      description: 'Theo dõi biến động cân nặng qua các lần khám định kỳ.',
      normalRangeText: '',
      minNormal: undefined,
      maxNormal: undefined,
      unit: 'kg',
    };
  }
  if (standardKey === VITAL_BP_KEY) {
    return {
      name: 'Huyết áp (mmHg)',
      description: 'Theo dõi chỉ số huyết áp tâm thu và tâm trương qua các lần khám.',
      normalRangeText: '90/60 - 120/80 mmHg',
      minNormal: 90,
      maxNormal: 120,
      unit: 'mmHg',
    };
  }
  if (standardKey === MENSTRUAL_DAYS_KEY) {
    return {
      name: 'Số ngày chu kỳ (ngày)',
      description: 'Theo dõi độ dài (số ngày) của từng chu kỳ kinh nguyệt qua các lần ghi nhận.',
      normalRangeText: '21 - 35 ngày',
      minNormal: 21,
      maxNormal: 35,
      unit: 'ngày',
    };
  }

  const orderedEvents = [...timeline].sort((a, b) => {
    const dateA = parseHealthEventChartDate(a.date, a.recordedAt)?.timestampMs ?? 0;
    const dateB = parseHealthEventChartDate(b.date, b.recordedAt)?.timestampMs ?? 0;
    return dateA - dateB;
  });

  const targetNormalizedLabel = resolveTargetMetricNormalizedLabel(standardKey, orderedEvents);
  const matchingMetrics: HealthMetric[] = [];
  for (const evt of orderedEvents) {
    for (const metric of evt.metrics || []) {
      if (doesMetricMatchTargetSeries(metric, standardKey, targetNormalizedLabel)) {
        matchingMetrics.push(metric);
      }
    }
  }

  const latestMetric = matchingMetrics[matchingMetrics.length - 1];
  const parsedLabRange = [...matchingMetrics]
    .reverse()
    .map((m) => parseRefRangeForChart(standardKey, m.refRange, m.unit || latestMetric?.unit || ''))
    .find((parsed): parsed is ParsedRefRange => parsed !== undefined);

  const catalog = HEALTH_METRIC_INFOS[standardKey];
  if (catalog) {
    // Always follow the lab reference range recorded in the Hồ sơ timeline when available
    const conciseCatalogDescription = clampWords(catalog.description, 20);
    if (parsedLabRange) {
      return {
        name: catalog.name,
        description: conciseCatalogDescription,
        normalRangeText: parsedLabRange.text,
        minNormal: parsedLabRange.min,
        maxNormal: parsedLabRange.max,
        unit: parsedLabRange.unit || catalog.unit,
      };
    }

    let minNormal = catalog.minNormal;
    let maxNormal = catalog.maxNormal;
    if (standardKey === 'CREATININ') {
      minNormal = gender === 'female' ? 44 : gender === 'male' ? 53 : 44;
      maxNormal = gender === 'female' ? 97 : gender === 'male' ? 106 : 106;
    } else if (standardKey === 'ACID_URIC') {
      minNormal = gender === 'female' ? 143 : gender === 'male' ? 202 : 143;
      maxNormal = gender === 'female' ? 339 : gender === 'male' ? 416 : 416;
    } else if (standardKey === 'HGB') {
      minNormal = gender === 'female' ? 110 : gender === 'male' ? 120 : 110;
      maxNormal = gender === 'female' ? 145 : gender === 'male' ? 160 : 160;
    }

    return {
      ...catalog,
      description: conciseCatalogDescription,
      minNormal,
      maxNormal,
    };
  }

  const displayName = getHealthMetricDisplayName(standardKey, latestMetric?.name);
  const resolvedDescription = getHealthMetricOverviewDescription(
    standardKey,
    latestMetric?.name || displayName,
  );

  return {
    name: displayName,
    description: resolvedDescription,
    normalRangeText: parsedLabRange?.text || '',
    minNormal: parsedLabRange?.min,
    maxNormal: parsedLabRange?.max,
    unit: parsedLabRange?.unit || latestMetric?.unit || '',
  };
}

export interface HealthMetricOption {
  key: string;
  label: string;
}

export const CONSECUTIVE_NORMAL_HIDE_THRESHOLD = 3;

function isExemptVitalMetricOption(standardKey: string, label: string): boolean {
  if (
    isVitalOverviewMetricKey(standardKey) ||
    standardKey === 'SYSTOLIC_BP' ||
    standardKey === 'DIASTOLIC_BP' ||
    standardKey === MENSTRUAL_DAYS_KEY
  ) {
    return true;
  }
  const normalized = normalizeLabelForVitalMatch(`${standardKey} ${label}`);
  return (
    normalized.includes('huyet ap') ||
    normalized.includes('blood pressure') ||
    normalized.includes('chieu cao') ||
    /\bheight\b/.test(normalized) ||
    normalized.includes('can nang') ||
    /\bweight\b/.test(normalized)
  );
}

function classifyMetricObservationForTrend(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
  fallbackRef?: { refRange: string; unit: string },
): { rangeStatus: HealthMetricRangeStatus; isAbnormal: boolean } {
  const direct = classifyHealthMetricForDisplay(metric, gender);
  if (
    direct.isAbnormal ||
    direct.rangeStatus === 'normal' ||
    metric.refRange ||
    !fallbackRef?.refRange
  ) {
    return direct;
  }
  return classifyHealthMetricForDisplay(
    {
      ...metric,
      refRange: fallbackRef.refRange,
      unit: metric.unit || fallbackRef.unit,
    },
    gender,
  );
}

export function extractAbnormalHealthMetricOptions(
  timeline: HealthEvent[],
  gender?: 'male' | 'female' | 'other',
): HealthMetricOption[] {
  const optionByGroupKey = new Map<string, HealthMetricOption>();
  for (const event of timeline) {
    for (const metric of event.metrics || []) {
      const key = getHealthMetricStandardKey(metric);
      if (!key) continue;
      const { isAbnormal } = classifyHealthMetricForDisplay(metric, gender);
      if (isAbnormal) {
        const label = getHealthMetricDisplayName(key, metric.name).normalize('NFC');
        const groupKey = normalizeMetricLabelForOptionKey(label) || key;
        const existing = optionByGroupKey.get(groupKey);
        if (!existing) {
          optionByGroupKey.set(groupKey, { key, label });
        } else if (!METRIC_DISPLAY_NAMES[existing.key] && METRIC_DISPLAY_NAMES[key]) {
          optionByGroupKey.set(groupKey, { key, label });
        }
      }
    }
  }

  const orderedEvents = [...timeline].sort((a, b) => {
    const parsedA = parseHealthEventChartDate(a.date, a.recordedAt);
    const parsedB = parseHealthEventChartDate(b.date, b.recordedAt);
    const dateA = parsedA?.timestampMs ?? 0;
    const dateB = parsedB?.timestampMs ?? 0;
    if (dateA !== dateB) return dateA - dateB;
    return new Date(a.recordedAt || 0).getTime() - new Date(b.recordedAt || 0).getTime();
  });

  const visibleOptions: HealthMetricOption[] = [];

  for (const [groupKey, option] of optionByGroupKey.entries()) {
    if (buildHealthMetricChartData(timeline, option.key).length === 0) {
      continue;
    }

    if (isExemptVitalMetricOption(option.key, option.label)) {
      visibleOptions.push(option);
      continue;
    }

    const metricByDate = new Map<string, HealthMetric>();
    let fallbackRef: { refRange: string; unit: string } | undefined;

    for (const event of orderedEvents) {
      const parsedDate = parseHealthEventChartDate(event.date, event.recordedAt);
      if (!parsedDate) continue;

      const matching = (event.metrics || []).filter((metric) => {
        const key = getHealthMetricStandardKey(metric);
        if (!key) return false;
        const label = getHealthMetricDisplayName(key, metric.name).normalize('NFC');
        const candidateGroupKey = normalizeMetricLabelForOptionKey(label) || key;
        return candidateGroupKey === groupKey;
      });
      if (matching.length === 0) continue;

      for (const item of matching) {
        if (item.refRange && item.refRange.trim()) {
          fallbackRef = { refRange: item.refRange.trim(), unit: item.unit || '' };
        }
      }

      const numericCandidates = matching.filter(
        (item) => parseMetricValue(item.value) !== undefined,
      );
      const pool = numericCandidates.length > 0 ? numericCandidates : matching;
      const bestMetric = [...pool].sort((a, b) => {
        const aExact = getHealthMetricStandardKey(a) === option.key ? 1 : 0;
        const bExact = getHealthMetricStandardKey(b) === option.key ? 1 : 0;
        if (aExact !== bExact) return bExact - aExact;
        const aMeta = (a.unit ? 1 : 0) + (a.refRange ? 1 : 0);
        const bMeta = (b.unit ? 1 : 0) + (b.refRange ? 1 : 0);
        return bMeta - aMeta;
      })[0];

      metricByDate.set(parsedDate.date, bestMetric);
    }

    const chronologicalObservations = Array.from(metricByDate.entries())
      .sort(([dateA], [dateB]) => dateA.localeCompare(dateB))
      .map(([, metric]) => metric);

    let hasEverAbnormal = false;
    let consecutiveNormalCount = 0;

    for (const metric of chronologicalObservations) {
      const { rangeStatus, isAbnormal } = classifyMetricObservationForTrend(
        metric,
        gender,
        fallbackRef,
      );
      if (isAbnormal) {
        hasEverAbnormal = true;
        consecutiveNormalCount = 0;
      } else if (rangeStatus === 'normal') {
        consecutiveNormalCount += 1;
      } else {
        consecutiveNormalCount = 0;
      }
    }

    if (hasEverAbnormal && consecutiveNormalCount < CONSECUTIVE_NORMAL_HIDE_THRESHOLD) {
      visibleOptions.push(option);
    }
  }

  return visibleOptions;
}

export function extractOverviewHealthMetricOptions(
  timeline: HealthEvent[],
  gender?: 'male' | 'female' | 'other',
  cycles?: Array<{ startDate: string; endDate?: string }> ,
): HealthMetricOption[] {
  const optionsByGroupKey = new Map<string, HealthMetricOption>();

  const addOption = (opt: HealthMetricOption) => {
    const label = opt.label.normalize('NFC');
    const groupKey = normalizeMetricLabelForOptionKey(label) || opt.key;
    if (!optionsByGroupKey.has(groupKey)) {
      optionsByGroupKey.set(groupKey, { key: opt.key, label });
    }
  };

  if (buildHealthMetricChartData(timeline, VITAL_BP_KEY).length > 0) {
    addOption({ key: VITAL_BP_KEY, label: 'Huyết áp' });
  }

  if (gender === 'female' && cycles && cycles.length > 0) {
    addOption({ key: MENSTRUAL_DAYS_KEY, label: 'Kỳ kinh nguyệt' });
  }

  for (const abnormalOption of extractAbnormalHealthMetricOptions(timeline, gender)) {
    addOption(abnormalOption);
  }

  const trailingVitals: Array<{ key: string; label: string }> = [
    { key: VITAL_HEIGHT_KEY, label: 'Chiều cao' },
    { key: VITAL_WEIGHT_KEY, label: 'Cân nặng' },
  ];

  for (const vital of trailingVitals) {
    if (buildHealthMetricChartData(timeline, vital.key).length > 0) {
      addOption(vital);
    }
  }

  return Array.from(optionsByGroupKey.values());
}

export interface CategorizedHealthMetric {
  metric: HealthMetric;
  rangeStatus: HealthMetricRangeStatus;
  isAbnormal: boolean;
  index: number;
}

const EXPLICIT_ABNORMAL_STATUS_RE = /^(?:critical(?:_high|_low)?|warning(?:_high|_low)?|high|low|abnormal|elevated|borderline|out_of_range|positive|cao|thấp|thap|bất\s*thường|bat\s*thuong|vượt\s*ngưỡng|vuot\s*nguong|dương\s*tính|duong\s*tinh|h|l|\+)$/i;
const EXPLICIT_CRITICAL_STATUS_RE = /^(?:critical(?:_high|_low)?)$/i;
const EXPLICIT_NORMAL_STATUS_RE = /^(?:normal|ok|optimal|within_range|negative|neg|bình\s*thường|binh\s*thuong|âm\s*tính|am\s*tinh|ổn\s*định|on\s*dinh|đạt(?:\s+ngưỡng)?\s+bảo\s+vệ|dat(?:\s+nguong)?\s+bao\s+ve|n)$/i;

const QUALITATIVE_ABNORMAL_VALUE_RE = /(?:dương\s*tính|duong\s*tinh|có\s*phát\s*hiện|co\s*phat\s*hien|có\s*phản\s*ứng|co\s*phan\s*ung|tìm\s*thấy|tim\s*thay|\bpositive\b|\breactive\b|^\s*\(?\s*[1-4]\s*\+\s*\)?\s*$|^\s*\++\s*$|^(?:trace|v[eế]t)\b)/i;
const QUALITATIVE_NORMAL_VALUE_RE = /^(?:âm\s*tính(?:\s*\(\s*-\s*\))?|am\s*tinh(?:\s*\(\s*-\s*\))?|bình\s*thường|binh\s*thuong|không\s*phản\s*ứng|khong\s*phan\s*ung|không\s*phát\s*hiện|khong\s*phat\s*hien|không\s*thấy|khong\s*thay|không\s*tìm\s*thấy|khong\s*tim\s*thay|không\s*có|khong\s*co|ổn\s*định|on\s*dinh|đạt|dat|ít|it|vài|vai|hiếm|hiem|rải\s*rác|rai\s*rac|\(\s*-\s*\)|-|negative(?:\s*\(\s*-\s*\))?|non[- ]?reactive|normal|none|nil|absent|not\s*seen|not\s*detected|rare|few|occasional)$/i;
const PHYSIOLOGICAL_MICROSCOPY_NAME_RE = /(?:tế\s*bào\s*thượng\s*bì|te\s*bao\s*thuong\s*bi|epithelial|chất\s*nhầy|chat\s*nhay|mucus|lactobacillus|trực\s*khuẩn\s*gram\s*dương|truc\s*khuan\s*gram\s*duong)/i;
const SEMI_QUANT_PLUS_RE = /^\s*\(?\s*\++\s*\)?\s*$/;

export function parseMetricNumericWithOperator(
  rawValue: HealthMetric['value'],
): { num: number; op?: '<' | '<=' | '>' | '>=' } | undefined {
  if (typeof rawValue === 'number') {
    return Number.isFinite(rawValue) ? { num: rawValue } : undefined;
  }
  if (typeof rawValue !== 'string') return undefined;
  const trimmed = rawValue.trim();
  if (!trimmed) return undefined;
  // Semi-quantitative dipstick strings like "1+", "2+", "(1+)", "+" are qualitative, NOT numeric 1..4
  if (/^\(?\s*[1-4]?\s*\+\s*\)?$/.test(trimmed) || /^(?:trace|v[eế]t)$/i.test(trimmed)) {
    return undefined;
  }
  const match = trimmed.match(/^(<=|>=|<|>|≤|≥)?\s*(-?\d+(?:[.,]\d+)?)(?:\s+([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?))?$/);
  if (!match) return undefined;
  const num = Number(match[2].replace(',', '.'));
  if (!Number.isFinite(num)) return undefined;
  let op: '<' | '<=' | '>' | '>=' | undefined;
  if (match[1] === '<') op = '<';
  else if (match[1] === '<=' || match[1] === '≤') op = '<=';
  else if (match[1] === '>') op = '>';
  else if (match[1] === '>=' || match[1] === '≥') op = '>=';
  return { num, op };
}

function extractUnitFromClauseTail(tail: string): string {
  const withoutParens = tail.replace(/\([^)]*\)/g, ' ').trim();
  const unitMatch = withoutParens.match(/^([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?)/);
  if (!unitMatch) return '';
  const candidate = unitMatch[1].trim();
  if (/^(?:nam|nu|nữ|male|female|to|den|đến|va|và|or)$/i.test(candidate)) return '';
  return candidate;
}

function inferUnitlessRefRangeUnit(
  stdKey: string,
  sampleNums: number[],
  metric: HealthMetric,
  fallbackTargetUnit: string,
  gender?: 'male' | 'female' | 'other',
): string {
  const measuredUnit = (metric.unit || '').trim();
  const targetUnit = (fallbackTargetUnit || measuredUnit).trim();
  if (!measuredUnit || !targetUnit || normalizedUnit(measuredUnit) === normalizedUnit(targetUnit)) {
    return targetUnit || measuredUnit;
  }

  const validNums = sampleNums.filter((n) => Number.isFinite(n) && n > 0);
  if (validNums.length === 0) return targetUnit;
  const representative = validNums[validNums.length - 1];

  const catalogInfo = getHealthMetricInfo(stdKey);
  const catalogMax = catalogInfo.maxNormal ?? (catalogInfo.minNormal ? catalogInfo.minNormal * 2 : undefined);
  if (
    catalogInfo.unit &&
    normalizedUnit(catalogInfo.unit) === normalizedUnit(targetUnit) &&
    catalogMax !== undefined &&
    catalogMax > 0
  ) {
    const converted = normalizeClinicalMetricValue(stdKey, representative, measuredUnit, targetUnit);
    if (converted !== undefined && converted > 0) {
      const catalogMid =
        catalogInfo.minNormal !== undefined && catalogInfo.maxNormal !== undefined
          ? (catalogInfo.minNormal + catalogInfo.maxNormal) / 2
          : catalogMax;
      const rawDist = Math.abs(Math.log10(representative / Math.max(catalogMid, 0.01)));
      const convDist = Math.abs(Math.log10(converted / Math.max(catalogMid, 0.01)));
      if (convDist + 0.35 < rawDist) {
        return measuredUnit;
      }
      return targetUnit;
    }
  }

  if (
    metric.secondaryValue !== undefined &&
    metric.secondaryUnit &&
    normalizedUnit(metric.secondaryUnit) === normalizedUnit(targetUnit)
  ) {
    const secParsed = parseMetricNumericWithOperator(metric.secondaryValue);
    const priParsed = parseMetricNumericWithOperator(metric.value);
    if (secParsed && priParsed && secParsed.num > 0 && priParsed.num > 0) {
      const rawToSec = Math.abs(Math.log10(representative / secParsed.num));
      const rawToPri = Math.abs(Math.log10(representative / priParsed.num));
      if (rawToSec < rawToPri) {
        return targetUnit;
      }
    }
  }

  return measuredUnit;
}

function evaluateRefRangeStatus(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
): HealthMetricRangeStatus | undefined {
  const refRange = metric.refRange;
  if (!refRange || typeof refRange !== 'string') return undefined;
  const primaryClause = extractPrimaryReferenceClause(refRange, gender);
  if (!primaryClause) return undefined;
  const normalized = stripOuterRefParentheses(primaryClause).replace(/,/g, '.');
  if (!normalized) return undefined;

  const parsedPrimary = parseMetricNumericWithOperator(metric.value);
  if (!parsedPrimary) return undefined;

  if (
    /^(?:âm\s*tính(?:\s*\(\s*-\s*\))?|am\s*tinh(?:\s*\(\s*-\s*\))?|negative(?:\s*\(\s*-\s*\))?|non[- ]?reactive|none|nil|absent|not\s*detected|not\s*seen|không\s*(?:phát\s*hiện|thấy|phản\s*ứng|có)?|khong\s*(?:phat\s*hien|thay|phan\s*ung|co)?|\(\s*-\s*\)|-)$/i.test(
      normalized,
    )
  ) {
    if (parsedPrimary.op === '<' || parsedPrimary.op === '<=') {
      return 'normal';
    }
    if (parsedPrimary.op === '>' || parsedPrimary.op === '>=') {
      return 'warning_high';
    }
    return parsedPrimary.num > 0 ? 'warning_high' : 'normal';
  }

  const exactZeroMatch = normalized.match(/^0(?:\s+([a-zA-Zµμ/%^0-9\/]+))?$/);
  if (exactZeroMatch) {
    if (parsedPrimary.op === '<' || parsedPrimary.op === '<=') {
      return parsedPrimary.num <= 0 ? 'normal' : undefined;
    }
    if (parsedPrimary.op === '>' || parsedPrimary.op === '>=') {
      return 'warning_high';
    }
    return parsedPrimary.num > 0 ? 'warning_high' : 'normal';
  }

  const stdKey = getHealthMetricStandardKey(metric);
  const canonicalTargetUnit = CANONICAL_DISPLAY_UNIT_BY_KEY[stdKey] || metric.secondaryUnit || '';

  const resolveComparableValue = (
    targetUnit: string,
  ): { num: number; op?: '<' | '<=' | '>' | '>=' } | undefined => {
    const cleanTargetUnit = normalizedUnit(targetUnit);
    const cleanPrimaryUnit = normalizedUnit(metric.unit || '');

    // If reference clause includes a unit and secondaryValue uses that exact unit, prefer secondaryValue directly
    if (cleanTargetUnit && metric.secondaryValue !== undefined && metric.secondaryUnit) {
      const cleanSecUnit = normalizedUnit(metric.secondaryUnit);
      if (cleanSecUnit === cleanTargetUnit) {
        const parsedSec = parseMetricNumericWithOperator(metric.secondaryValue);
        if (parsedSec) return parsedSec;
      }
    }

    if (!cleanTargetUnit || !cleanPrimaryUnit || cleanTargetUnit === cleanPrimaryUnit) {
      return parsedPrimary;
    }

    const converted = normalizeClinicalMetricValue(
      stdKey,
      parsedPrimary.num,
      metric.unit || '',
      targetUnit,
    );
    if (converted !== undefined) {
      return { num: converted, op: parsedPrimary.op };
    }
    return undefined;
  };

  const betweenMatch = normalized.match(
    /(-?\d+(?:\.\d+)?)\s*(?:-|–|~|to|đến)\s*(-?\d+(?:\.\d+)?)(.*)$/i,
  );
  if (betweenMatch) {
    const min = Number(betweenMatch[1]);
    const max = Number(betweenMatch[2]);
    if (Number.isFinite(min) && Number.isFinite(max) && min <= max) {
      const clauseUnit =
        extractUnitFromClauseTail(betweenMatch[3] || '') ||
        inferUnitlessRefRangeUnit(stdKey, [min, max], metric, canonicalTargetUnit, gender);
      const comparable = resolveComparableValue(clauseUnit);
      if (!comparable) return undefined;
      if (comparable.op === '<' || comparable.op === '<=') {
        if (comparable.num <= min) return 'warning_low';
        if (min === 0 && comparable.num <= max) return 'normal';
        return undefined;
      }
      if (comparable.op === '>' || comparable.op === '>=') {
        if (comparable.num >= max) return 'warning_high';
        return undefined;
      }
      if (comparable.num < min) return 'warning_low';
      if (comparable.num > max) return 'warning_high';
      return 'normal';
    }
  }

  const upperMatch = normalized.match(/^(<=|<|≤|dưới|nhỏ hơn)\s*(-?\d+(?:\.\d+)?)(.*)$/i);
  if (upperMatch) {
    const max = Number(upperMatch[2]);
    if (Number.isFinite(max)) {
      const clauseUnit =
        extractUnitFromClauseTail(upperMatch[3] || '') ||
        inferUnitlessRefRangeUnit(stdKey, [max], metric, canonicalTargetUnit, gender);
      const comparable = resolveComparableValue(clauseUnit);
      if (!comparable) return undefined;
      const isStrictUpper = upperMatch[1].toLowerCase() === '<' || /^(?:dưới|nhỏ hơn)$/i.test(upperMatch[1]);
      if (comparable.op === '<') {
        return comparable.num <= max ? 'normal' : undefined;
      }
      if (comparable.op === '<=') {
        return (isStrictUpper ? comparable.num < max : comparable.num <= max) ? 'normal' : undefined;
      }
      if (comparable.op === '>' || comparable.op === '>=') {
        return comparable.num >= max ? 'warning_high' : undefined;
      }
      return (isStrictUpper ? comparable.num >= max : comparable.num > max) ? 'warning_high' : 'normal';
    }
  }

  const lowerMatch = normalized.match(/^(>=|>|≥|trên|lớn hơn)\s*(-?\d+(?:\.\d+)?)(.*)$/i);
  if (lowerMatch) {
    const min = Number(lowerMatch[2]);
    if (Number.isFinite(min)) {
      const clauseUnit =
        extractUnitFromClauseTail(lowerMatch[3] || '') ||
        inferUnitlessRefRangeUnit(stdKey, [min], metric, canonicalTargetUnit, gender);
      const comparable = resolveComparableValue(clauseUnit);
      if (!comparable) return undefined;
      const isStrictLower = lowerMatch[1].toLowerCase() === '>' || /^(?:trên|lớn hơn)$/i.test(lowerMatch[1]);
      if (comparable.op === '>') {
        return comparable.num >= min ? 'normal' : undefined;
      }
      if (comparable.op === '>=') {
        return (isStrictLower ? comparable.num > min : comparable.num >= min) ? 'normal' : undefined;
      }
      if (comparable.op === '<' || comparable.op === '<=') {
        return comparable.num <= min ? 'warning_low' : undefined;
      }
      return (isStrictLower ? comparable.num <= min : comparable.num < min) ? 'warning_low' : 'normal';
    }
  }

  return undefined;
}

export function classifyHealthMetricForDisplay(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
): { rangeStatus: HealthMetricRangeStatus; isAbnormal: boolean } {
  const stdKey = getHealthMetricStandardKey(metric);
  if (stdKey === 'BLOOD_GROUP' || stdKey === 'RH_FACTOR') {
    return { rangeStatus: 'normal', isAbnormal: false };
  }
  if (stdKey === 'HBSAB') {
    const parsed = parseMetricNumericWithOperator(metric.value);
    if (parsed && parsed.num >= 10 && parsed.op !== '<' && parsed.op !== '<=') {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
    const textVal = normalizeRangeTextForLabelMatch(String(metric.value)).toLowerCase();
    if (
      textVal.includes('bao ve') ||
      textVal.includes('mien dich') ||
      textVal.includes('duong tinh') ||
      textVal.includes('positive') ||
      textVal.includes('reactive')
    ) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
  }
  if (stdKey === 'HBSAG' || stdKey === 'HCV_AB') {
    const textVal = normalizeRangeTextForLabelMatch(String(metric.value)).toLowerCase();
    if (textVal.includes('khong') || textVal.includes('am') || textVal.includes('non') || textVal.includes('neg')) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
  }
  if (stdKey === 'PCT') {
    const val = parseMetricValue(metric.value);
    if (val !== undefined && val >= 0.1 && val <= 0.6) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
  }

  const rawStatus = metric.status?.trim();
  if (rawStatus && EXPLICIT_CRITICAL_STATUS_RE.test(rawStatus)) {
    return {
      rangeStatus: /low/i.test(rawStatus) ? 'critical_low' : 'critical_high',
      isAbnormal: true,
    };
  }

  // Step 2: Evaluate explicit lab reference range (unit-aware and gender-aware) BEFORE guessing from text flags
  const refStatus = evaluateRefRangeStatus(metric, gender);
  if (refStatus === 'warning_low' || refStatus === 'warning_high') {
    return { rangeStatus: refStatus, isAbnormal: true };
  }
  if (refStatus === 'normal') {
    return { rangeStatus: 'normal', isAbnormal: false };
  }

  // Step 3: Check explicit catalog range using normalized units when lab refRange wasn't present/conclusive
  const parsedNumeric = parseMetricNumericWithOperator(metric.value);
  const baseStatus = getHealthMetricRangeStatus(
    metric.refRange ? { ...metric, status: undefined } : metric,
    gender,
  );
  if (
    baseStatus === 'critical_high' ||
    baseStatus === 'critical_low' ||
    baseStatus === 'warning_high' ||
    baseStatus === 'warning_low'
  ) {
    return { rangeStatus: baseStatus, isAbnormal: true };
  }

  // Step 4: Qualitative text measurement (e.g. "Dương tính" vs "Âm tính", "Không thấy", physiological microscopy "+")
  if (!parsedNumeric && typeof metric.value === 'string') {
    const rawTextValue = metric.value.trim();
    if (QUALITATIVE_NORMAL_VALUE_RE.test(rawTextValue)) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
    const refTextNorm = normalizeRangeTextForLabelMatch(metric.refRange || '').toLowerCase();
    const valTextNorm = normalizeRangeTextForLabelMatch(rawTextValue).toLowerCase();
    if (
      refTextNorm &&
      valTextNorm &&
      (refTextNorm === valTextNorm ||
        (SEMI_QUANT_PLUS_RE.test(rawTextValue) && refTextNorm.includes('+')))
    ) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
    if (
      PHYSIOLOGICAL_MICROSCOPY_NAME_RE.test(metric.name || '') &&
      SEMI_QUANT_PLUS_RE.test(rawTextValue) &&
      !/âm\s*tính|am\s*tinh|negative|0/i.test(metric.refRange || '')
    ) {
      return { rangeStatus: 'normal', isAbnormal: false };
    }
    if (QUALITATIVE_ABNORMAL_VALUE_RE.test(rawTextValue)) {
      return { rangeStatus: 'warning_high', isAbnormal: true };
    }
  }

  if (baseStatus === 'normal') {
    return { rangeStatus: 'normal', isAbnormal: false };
  }

  if (rawStatus && EXPLICIT_NORMAL_STATUS_RE.test(rawStatus)) {
    return { rangeStatus: 'normal', isAbnormal: false };
  }

  // Step 5: Fallback to explicit abnormal text flag only when neither lab refRange nor catalog proved normal
  if (rawStatus && EXPLICIT_ABNORMAL_STATUS_RE.test(rawStatus)) {
    const inferred: HealthMetricRangeStatus = /low|thấp|thap|^l$/i.test(rawStatus)
      ? 'warning_low'
      : 'warning_high';
    return { rangeStatus: inferred, isAbnormal: true };
  }

  return { rangeStatus: baseStatus, isAbnormal: false };
}

export function partitionHealthMetricsForDisplay(
  metrics: HealthMetric[],
  gender?: 'male' | 'female' | 'other',
): {
  abnormal: CategorizedHealthMetric[];
  normal: CategorizedHealthMetric[];
} {
  const abnormal: CategorizedHealthMetric[] = [];
  const normal: CategorizedHealthMetric[] = [];

  metrics.forEach((metric, index) => {
    const { rangeStatus, isAbnormal } = classifyHealthMetricForDisplay(metric, gender);
    const entry: CategorizedHealthMetric = { metric, rangeStatus, isAbnormal, index };
    if (isAbnormal) {
      abnormal.push(entry);
    } else {
      normal.push(entry);
    }
  });

  return { abnormal, normal };
}

const METRIC_BASIC_DESCRIPTIONS: Record<string, string> = {
  CREATININ:
    'Creatinin là chất thải từ hoạt động cơ bắp được thận lọc bỏ qua nước tiểu. Chỉ số này phản ánh trực tiếp khả năng lọc của thận. Creatinin tăng có thể gặp khi chức năng thận suy giảm, mất nước hoặc vận động mạnh; mức thấp hơn thường gặp ở người ít khối lượng cơ.',
  ACID_URIC:
    'Acid Uric là sản phẩm chuyển hóa tự nhiên của chất purin trong cơ thể và thức ăn. Nồng độ tăng cao kéo dài dễ lắng đọng tinh thể muối urat tại khớp gây bệnh gút hoặc tạo sỏi thận; chế độ ăn nhiều đạm, hải sản và rượu bia thường làm chỉ số này tăng.',
  TSH:
    'TSH là hóc môn tuyến yên giữ vai trò điều phối hoạt động của tuyến giáp. TSH tăng cao thường gợi ý tuyến giáp hoạt động kém (suy giáp), còn TSH giảm thấp thường gợi ý tuyến giáp hoạt động quá mức (cường giáp). Bác sĩ thường xem kết hợp với FT4 và FT3.',
  FT4:
    'FT4 (Thyroxine tự do) là hóc môn chính do tuyến giáp tiết ra ở dạng hoạt động, giúp điều hòa chuyển hóa năng lượng, nhịp tim và thân nhiệt. FT4 tăng gợi ý cường giáp; FT4 giảm gợi ý suy giáp và thường được bác sĩ đánh giá cùng chỉ số TSH.',
  FT3:
    'FT3 (Triiodothyronine tự do) là dạng hóc môn tuyến giáp có hoạt tính sinh học mạnh, tham gia trực tiếp vào tốc độ trao đổi chất của tế bào. FT3 thay đổi bất thường giúp bác sĩ phát hiện sớm cường giáp hoặc đánh giá rối loạn chức năng tuyến giáp cùng TSH và FT4.',
  CALCIUM:
    'Canxi toàn phần là khoáng chất thiết yếu giúp xương răng chắc khỏe, hỗ trợ co cơ, dẫn truyền thần kinh và đông máu. Canxi thấp có thể liên quan đến thiếu vitamin D, kém hấp thu hoặc tuyến cận giáp; canxi cao thường cần kiểm tra thêm chuyển hóa xương hoặc tuyến cận giáp.',
  CA_ION:
    'Canxi Ion hóa (Ca²⁺) là phần canxi tự do thực sự có hoạt tính sinh học trong máu, không bị ảnh hưởng bởi nồng độ đạm Albumin. Chỉ số này phản ánh chính xác hơn tình trạng thiếu hoặc thừa canxi của cơ thể để bác sĩ đánh giá chức năng thần kinh cơ và cận giáp.',
  VITAMIN_D:
    '25-OH Vitamin D phản ánh lượng vitamin D dự trữ trong cơ thể, đóng vai trò then chốt giúp hấp thu canxi, phát triển xương và tăng cường miễn dịch. Chỉ số thấp thường do ít tiếp xúc ánh nắng hoặc thiếu từ chế độ ăn, dễ ảnh hưởng đến canxi máu và mật độ xương.',
  MPV:
    'MPV (Thể tích trung bình tiểu cầu) đo kích thước trung bình của tiểu cầu — tế bào máu giúp cầm máu và làm lành vết thương. Chỉ số này phản ánh mức độ tạo tiểu cầu của tủy xương; MPV lệch nhẹ đơn độc thường ít đáng ngại nếu số lượng tiểu cầu (PLT) vẫn bình thường.',
  PLT:
    'Tiểu cầu (PLT) là tế bào máu giúp tạo cục máu đông và ngăn chảy máu khi cơ thể bị thương. Số lượng tiểu cầu giảm làm tăng nguy cơ bầm tím hoặc chảy máu kéo dài; tiểu cầu tăng cao có thể liên quan phản ứng viêm hoặc rối loạn tăng sinh tủy.',
  WBC:
    'Bạch cầu (WBC) là tế bào miễn dịch giúp cơ thể chống lại vi khuẩn, vi rút và tác nhân gây bệnh. Bạch cầu tăng thường gặp khi đang nhiễm trùng hoặc viêm cấp; bạch cầu giảm có thể do nhiễm siêu vi, tác dụng phụ của thuốc hoặc suy giảm miễn dịch.',
  RBC:
    'Hồng cầu (RBC) đảm nhận nhiệm vụ vận chuyển oxy từ phổi đến các mô và cơ quan trong cơ thể. Giảm hồng cầu thường gợi ý tình trạng thiếu máu hoặc mất máu; tăng hồng cầu có thể gặp khi cô đặc máu do thiếu nước hoặc sống ở vùng cao.',
  HGB:
    'Hemoglobin (HGB) là huyết sắc tố nằm trong hồng cầu giúp gắn kết và mang oxy đi nuôi cơ thể. HGB giảm là dấu hiệu trực tiếp của thiếu máu (thường gặp do thiếu sắt, thiếu dinh dưỡng hoặc mất máu); HGB tăng có thể liên quan cô đặc máu.',
  HCT:
    'Hematocrit (HCT) biểu thị tỷ lệ phần trăm thể tích hồng cầu chiếm trong tổng thể tích máu. HCT giảm thường đi kèm thiếu máu hoặc thừa dịch; HCT tăng cao có thể do mất nước, cô đặc máu hoặc tăng sinh hồng cầu.',
  MCV:
    'MCV là thể tích trung bình của một tế bào hồng cầu, giúp bác sĩ phân loại nguyên nhân thiếu máu. MCV nhỏ thường liên quan thiếu sắt hoặc mang gen Thalassemia; MCV lớn có thể gặp khi thiếu vitamin B12, thiếu axit folic hoặc ảnh hưởng rượu bia.',
  MCH:
    'MCH đo lượng huyết sắc tố trung bình có trong mỗi tế bào hồng cầu. Chỉ số MCH giảm thường gặp trong thiếu máu thiếu sắt (hồng cầu nhược sắc); MCH tăng có thể đi kèm hồng cầu to do thiếu vitamin B12 hoặc axit folic.',
  MCHC:
    'MCHC phản ánh nồng độ huyết sắc tố trung bình bên trong hồng cầu. MCHC giảm cho thấy hồng cầu chứa ít huyết sắc tố hơn bình thường (nhược sắc), hay gặp ở người thiếu sắt kéo dài.',
  GLUCOSE:
    'Glucose (đường huyết) là nguồn năng lượng chính cho não và tế bào cơ thể. Đường huyết lúc đói tăng cao cảnh báo nguy cơ tiền đái tháo đường hoặc đái tháo đường; đường huyết quá thấp có thể gây hoa mắt, run tay chân và vã mồ hôi.',
  HBA1C:
    'HbA1c phản ánh mức đường huyết trung bình trong khoảng 2 đến 3 tháng gần nhất, không bị ảnh hưởng nhiều bởi bữa ăn ngay trước lúc lấy máu. Đây là chỉ số quan trọng để tầm soát đái tháo đường và đánh giá hiệu quả kiểm soát đường huyết.',
  UREA:
    'Urea là sản phẩm thoái hóa của chất đạm được gan tạo ra và đào thải qua thận. Urea tăng có thể do chức năng thận suy giảm, thiếu nước hoặc ăn quá nhiều đạm; thường được bác sĩ đánh giá cùng chỉ số Creatinin.',
  EGFR:
    'eGFR là độ lọc cầu thận ước tính — thước đo quan trọng đánh giá mức độ làm việc hiệu quả của hai quả thận. Chỉ số eGFR càng thấp cho thấy khả năng lọc máu của thận càng suy giảm, cần được theo dõi định kỳ cùng Creatinin.',
  CHOLESTEROL:
    'Cholesterol toàn phần đo tổng lượng mỡ cholesterol lưu hành trong máu. Mức quá cao làm tăng nguy cơ hình thành mảng xơ vữa thành mạch máu, dẫn đến bệnh tim mạch và đột quỵ; nên đánh giá cùng LDL-C, HDL-C và Triglycerid.',
  LDL_C:
    'LDL-C thường được gọi là "cholesterol xấu" vì dễ bám vào thành động mạch tạo mảng xơ vữa, gây hẹp lòng mạch và tăng nguy cơ nhồi máu cơ tim hoặc đột quỵ. Kiểm soát tốt chế độ ăn ít chất béo bão hòa giúp hạ LDL-C.',
  HDL_C:
    'HDL-C thường được gọi là "cholesterol tốt" vì giúp thu gom mỡ thừa từ thành mạch đưa về gan xử lý. Mức HDL-C thấp làm giảm khả năng bảo vệ mạch máu, tăng nguy cơ tim mạch; vận động đều đặn giúp cải thiện chỉ số này.',
  TRIGLYCERID:
    'Triglycerid là dạng chất béo dự trữ năng lượng chủ yếu trong máu, chịu ảnh hưởng mạnh từ tinh bột, đường ngọt, đồ chiên rán và rượu bia. Triglycerid quá cao làm tăng nguy cơ xơ vữa mạch máu, gan nhiễm mỡ và viêm tụy cấp.',
  AST:
    'AST (GOT) là men có nhiều trong tế bào gan, tim và cơ bắp. Khi tế bào gan hoặc cơ bị tổn thương, AST giải phóng vào máu làm chỉ số tăng lên; cần xem kết hợp cùng men gan ALT để xác định nguyên nhân tại gan.',
  ALT:
    'ALT (GPT) là men gan đặc hiệu phản ánh tình trạng viêm hoặc tổn thương tế bào gan. ALT tăng cao thường gặp trong viêm gan do vi rút, gan nhiễm mỡ, tác dụng phụ của thuốc hoặc lạm dụng rượu bia.',
  GGT:
    'GGT là enzyme nhạy cảm với tình trạng ứ mật và tổn thương gan do rượu bia hoặc thuốc. GGT tăng đơn độc hoặc tăng kèm AST, ALT giúp bác sĩ đánh giá sức khỏe gan mật và lối sống sinh hoạt.',
  ESR_1H:
    'Tốc độ máu lắng (ESR) đo tốc độ lắng của hồng cầu trong ống nghiệm sau 1 giờ. Chỉ số này tăng lên khi trong cơ thể đang có phản ứng viêm, nhiễm trùng, bệnh tự miễn hoặc thiếu máu, giúp bác sĩ theo dõi diễn biến viêm.',
  ESR_2H:
    'Tốc độ máu lắng 2 giờ (VS 2h / ESR 2h) theo dõi mức độ lắng hồng cầu sau 2 giờ, thường được xem cùng VS 1h để đánh giá phản ứng viêm hoặc nhiễm trùng trong cơ thể.',
  NA:
    'Natri (Na⁺) là chất điện giải quan trọng giúp cân bằng lượng nước trong cơ thể, duy trì huyết áp và dẫn truyền thần kinh. Natri tăng hoặc giảm bất thường dễ gây mệt mỏi, chóng mặt hoặc rối loạn điện giải cần bù dịch hợp lý.',
  K:
    'Kali (K⁺) là chất điện giải thiết yếu giúp điều hòa nhịp tim và sự co bóp của cơ bắp. Kali máu quá cao hoặc quá thấp đều có thể ảnh hưởng đến nhịp tim và gây yếu cơ, thường liên quan chức năng thận, thuốc hoặc tiêu hóa.',
  CL:
    'Clo (Cl⁻) là chất điện giải phối hợp cùng Natri và Kali để duy trì cân bằng dịch và độ pH (kiềm - toan) trong máu. Mức Clo thay đổi thường đi kèm tình trạng mất nước, nôn ói, rối loạn điện giải hoặc bệnh lý thận.',
  CEA:
    'CEA là chất chỉ điểm khối u thường dùng để theo dõi điều trị hoặc tầm soát hỗ trợ một số bệnh lý đường tiêu hóa và phổi. CEA tăng nhẹ cũng có thể gặp ở người hút thuốc lá hoặc đang có tình trạng viêm lành tính, nên cần bác sĩ đánh giá kèm thăm khám khác.',
  AFP:
    'AFP là protein huyết tương thường dùng trong tầm soát và theo dõi các bệnh lý gan mật, đặc biệt ở người viêm gan mạn tính hoặc xơ gan. Chỉ số tăng cần được bác sĩ kiểm tra kết hợp với siêu âm và các xét nghiệm chức năng gan.',
  CYFRA_21_1:
    'CYFRA 21-1 là chất chỉ điểm hỗ trợ theo dõi tổn thương biểu mô đường hô hấp, thường dùng kèm chẩn đoán hình ảnh phổi. Mức tăng nhẹ đôi khi xuất hiện trong các bệnh viêm phổi hoặc phế quản lành tính nên cần bác sĩ đối chiếu lâm sàng.',
  CA_72_4:
    'CA 72-4 là chất chỉ điểm hỗ trợ theo dõi các bệnh lý đường tiêu hóa như dạ dày. Chỉ số này có thể tăng tạm thời khi viêm dạ dày lành tính hoặc dùng một số thuốc, nên cần bác sĩ xem cùng nội soi và triệu chứng thực tế.',
  CA_125:
    'CA 125 là chỉ số hỗ trợ theo dõi các vấn đề vùng chậu và buồng trứng ở nữ giới. CA 125 có thể tăng trong nhiều tình trạng lành tính như lạc nội mạc tử cung, u xơ tử cung, chu kỳ kinh nguyệt hoặc viêm vùng chậu.',
  CA_19_9:
    'CA 19-9 là chỉ số hỗ trợ theo dõi bệnh lý đường mật và tuyến tụy. Nồng độ tăng cũng có thể gặp khi tắc mật lành tính hoặc viêm tụy, cần bác sĩ kết hợp với siêu âm và chụp chiếu.',
  HBSAG:
    'HBsAg là kháng nguyên bề mặt của vi rút viêm gan B, dùng để xác định cơ thể có đang nhiễm vi rút viêm gan B hay không. Kết quả dương tính cần làm thêm xét nghiệm men gan và tải lượng vi rút để theo dõi.',
  HBSAB:
    'HBsAb (Anti-HBs) là kháng thể bảo vệ cơ thể chống lại vi rút viêm gan B, hình thành sau khi tiêm vắc xin hoặc đã khỏi bệnh tự nhiên. Nồng độ càng cao cho thấy khả năng miễn dịch bảo vệ càng tốt.',
  HCV_AB:
    'Anti-HCV là kháng thể tầm soát phơi nhiễm với vi rút viêm gan C. Nếu kết quả dương tính, bác sĩ sẽ chỉ định xét nghiệm tìm ARN vi rút (HCV RNA) để xác định tình trạng nhiễm hiện tại.',
  URINE_PRO:
    'Protein niệu (đạm nước tiểu) kiểm tra xem thận có đang để lọt chất đạm ra nước tiểu hay không. Đạm niệu dương tính kéo dài cần kiểm tra chức năng thận, huyết áp hoặc đường huyết; đôi khi xuất hiện thoáng qua sau sốt hoặc vận động nặng.',
  URINE_LEU:
    'Bạch cầu niệu (LEU) phát hiện sự hiện diện của tế bào bạch cầu trong nước tiểu, thường gợi ý tình trạng viêm hoặc nhiễm trùng đường tiết niệu (viêm bàng quang, viêm thận).',
  URINE_GLU:
    'Đường niệu (GLU) kiểm tra lượng đường glucose thoát ra nước tiểu. Bình thường nước tiểu không có đường; đường niệu dương tính thường gặp khi đường huyết trong máu tăng cao vượt ngưỡng lọc của thận.',
  URINE_BLOOD:
    'Hồng cầu niệu (máu trong nước tiểu) phản ánh có hồng cầu rò rỉ vào đường tiết niệu, có thể gặp trong sỏi thận, nhiễm trùng đường tiểu, viêm cầu thận hoặc hành kinh ở nữ.',
  URINE_RBC_SED:
    'Hồng cầu lắng cặn nước tiểu đếm lượng hồng cầu dưới kính hiển vi, giúp phát hiện chảy máu vi thể đường tiết niệu do sỏi, viêm nhiễm hoặc bệnh lý cầu thận.',
  URINE_SG:
    'Tỷ trọng nước tiểu (SG) phản ánh khả năng cô đặc nước tiểu của thận và tình trạng đủ nước của cơ thể. Tỷ trọng tăng cao thường do uống ít nước; tỷ trọng thấp kéo dài có thể liên quan uống nhiều nước hoặc chức năng cô đặc thận.',
  URINE_PH:
    'Độ pH nước tiểu đo tính axit hay kiềm của nước tiểu. pH thay đổi theo chế độ ăn, tình trạng nhiễm trùng đường tiểu hoặc xu hướng hình thành một số loại sỏi thận.',
  NRBC:
    'Hồng cầu nhân (NRBC) là hồng cầu non thường chỉ xuất hiện ở tủy xương. Ở người trưởng thành bình thường gần như bằng 0; tăng lên gợi ý tủy xương đang tăng tạo máu bù trừ hoặc cần bác sĩ huyết học đối chiếu thêm với tổng phân tích tế bào máu.',
};

const CANONICAL_DISPLAY_UNIT_BY_KEY: Record<string, string> = {
  GLUCOSE: 'mmol/L',
  EAG: 'mmol/L',
  GLUCOSE_POSTPRANDIAL: 'mmol/L',
  CHOLESTEROL: 'mmol/L',
  HDL_C: 'mmol/L',
  LDL_C: 'mmol/L',
  NON_HDL_C: 'mmol/L',
  TRIGLYCERID: 'mmol/L',
  UREA: 'mmol/L',
  CALCIUM: 'mmol/L',
  CA_ION: 'mmol/L',
  NA: 'mmol/L',
  K: 'mmol/L',
  CL: 'mmol/L',
  CREATININ: 'µmol/L',
  ACID_URIC: 'µmol/L',
  BILIRUBIN_TOTAL: 'µmol/L',
  BILIRUBIN_DIRECT: 'µmol/L',
  BILIRUBIN_INDIRECT: 'µmol/L',
  HGB: 'g/L',
  ALBUMIN: 'g/L',
  PROTEIN_TOTAL: 'g/L',
  MCHC: 'g/L',
  MCH: 'pg',
  MCV: 'fL',
  MPV: 'fL',
  FT4: 'pmol/L',
  FT3: 'pmol/L',
  TSH: 'mIU/L',
  HBSAB: 'mIU/mL',
  VITAMIN_D: 'ng/mL',
  WBC: '10⁹/L',
  PLT: '10⁹/L',
  NRBC: '10⁹/L',
  'NEU_#': '10⁹/L',
  'LYM_#': '10⁹/L',
  'MONO_#': '10⁹/L',
  'EOS_#': '10⁹/L',
  'BASO_#': '10⁹/L',
  'IG_#': '10⁹/L',
  RBC: '10¹²/L',
  HBA1C: '%',
  HCT: '%',
  PCT: '%',
  RDW_CV: '%',
  NRBC_PCT: '%',
  NEU_PCT: '%',
  LYM_PCT: '%',
  MONO_PCT: '%',
  EOS_PCT: '%',
  BASO_PCT: '%',
  IG_PCT: '%',
};

function formatNumericWithPrecision(value: number, standardKey: string, unit: string): string {
  const lowerUnit = normalizedUnit(unit);
  if (lowerUnit === 'umol/l' && (standardKey === 'CREATININ' || standardKey === 'ACID_URIC')) {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
  }
  if (lowerUnit === 'g/l') {
    return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(1)));
  }
  if (lowerUnit === 'mmol/l' || lowerUnit === 'pmol/l' || lowerUnit === 'ng/ml') {
    return String(Number(value.toFixed(2)));
  }
  return String(Number(value.toFixed(2)));
}

function prettifySingleDisplayUnit(rawUnit: string, stdKey: string): string {
  const target = CANONICAL_DISPLAY_UNIT_BY_KEY[stdKey];
  const cleanRaw = rawUnit.trim();
  if (!cleanRaw) return target || '';
  const norm = normalizedUnit(cleanRaw);
  if (target) {
    const targetNorm = normalizedUnit(target);
    if (norm === targetNorm) return target;
    if (
      (stdKey === 'WBC' || stdKey === 'PLT' || stdKey === 'NRBC' || stdKey.endsWith('_#')) &&
      (norm === '10^9/l' || norm === '10^3/ul' || norm === 'k/ul' || norm === 'g/l')
    ) {
      return '10⁹/L';
    }
    if (stdKey === 'RBC' && (norm === 't/l' || norm === '10^12/l' || norm === '10^6/ul' || norm === 'm/ul')) {
      return '10¹²/L';
    }
    if (stdKey === 'TSH' && (norm === 'uiu/ml' || norm === 'miu/l' || norm === 'mui/l' || norm === 'uui/ml')) {
      return 'mIU/L';
    }
    if (stdKey === 'HBSAB' && (norm === 'iu/l' || norm === 'miu/ml')) {
      return 'mIU/mL';
    }
    if ((stdKey === 'NA' || stdKey === 'K' || stdKey === 'CL') && (norm === 'meq/l' || norm === 'mmol/l')) {
      return 'mmol/L';
    }
  }
  return cleanRaw
    .replace(/10\^9\/[lL]/g, '10⁹/L')
    .replace(/10\^12\/[lL]/g, '10¹²/L')
    .replace(/10\^3\/[uµ]L/gi, '10⁹/L')
    .replace(/10\^6\/[uµ]L/gi, '10¹²/L');
}

export interface UnifiedMetricDisplay {
  valueText: string;
  unitText: string;
  primaryRefRangeText?: string;
  rawDetailText?: string;
}

/**
 * Chuẩn hóa hiển thị 1 đơn vị đo chính + 1 khoảng tham chiếu bình thường chính cho giao diện và AI.
 * Luôn giữ nguyên dữ liệu gốc trong JSON nguồn và tóm tắt phần gốc ở `rawDetailText` khi cần đối chiếu.
 */
export function formatUnifiedMetricForDisplay(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
): UnifiedMetricDisplay {
  const sanitized = sanitizeMetricCrossColumnLeak(metric);
  const stdKey = getHealthMetricStandardKey(sanitized);
  const canonicalUnit = CANONICAL_DISPLAY_UNIT_BY_KEY[stdKey];

  let valueText = String(sanitized.value ?? '').trim();
  let unitText = prettifySingleDisplayUnit(sanitized.unit || '', stdKey);
  const parsedPrimary = parseMetricNumericWithOperator(sanitized.value);

  if (parsedPrimary && canonicalUnit && sanitized.unit) {
    const sourceNorm = normalizedUnit(sanitized.unit);
    const targetNorm = normalizedUnit(canonicalUnit);
    if (sourceNorm !== targetNorm) {
      const converted = normalizeClinicalMetricValue(stdKey, parsedPrimary.num, sanitized.unit, canonicalUnit);
      if (converted !== undefined) {
        const prefix = parsedPrimary.op ? `${parsedPrimary.op} ` : '';
        valueText = `${prefix}${formatNumericWithPrecision(converted, stdKey, canonicalUnit)}`;
        unitText = canonicalUnit;
      }
    }
  } else if (!unitText && canonicalUnit && parsedPrimary) {
    unitText = canonicalUnit;
  }

  let primaryRefRangeText: string | undefined;
  if (sanitized.refRange && typeof sanitized.refRange === 'string') {
    const primaryClause = extractPrimaryReferenceClause(sanitized.refRange, gender);
    if (primaryClause) {
      const stripped = stripOuterRefParentheses(primaryClause).replace(/\s+/g, ' ').trim();
      const normalizedNumbers = stripped.replace(/,/g, '.');
      const betweenMatch = normalizedNumbers.match(/^(-?\d+(?:\.\d+)?)\s*(?:-|–|~|to|đến)\s*(-?\d+(?:\.\d+)?)(.*)$/i);
      const upperMatch = normalizedNumbers.match(/^(<=|<|≤|dưới|nhỏ hơn)\s*(-?\d+(?:\.\d+)?)(.*)$/i);
      const lowerMatch = normalizedNumbers.match(/^(>=|>|≥|trên|lớn hơn)\s*(-?\d+(?:\.\d+)?)(.*)$/i);

      const convertRefNumber = (
        rawNumStr: string,
        clauseTail: string,
        groupNums: number[],
      ): string => {
        const clauseUnit = extractUnitFromClauseTail(clauseTail);
        const targetUnit = unitText || canonicalUnit || '';
        const sourceUnit =
          clauseUnit ||
          inferUnitlessRefRangeUnit(stdKey, groupNums, sanitized, targetUnit, gender);
        if (sourceUnit && targetUnit && normalizedUnit(sourceUnit) !== normalizedUnit(targetUnit)) {
          const conv = normalizeClinicalMetricValue(stdKey, Number(rawNumStr), sourceUnit, targetUnit);
          if (conv !== undefined) {
            return formatNumericWithPrecision(conv, stdKey, targetUnit);
          }
        }
        return rawNumStr;
      };

      if (betweenMatch) {
        const groupNums = [Number(betweenMatch[1]), Number(betweenMatch[2])];
        const minStr = convertRefNumber(betweenMatch[1], betweenMatch[3] || '', groupNums);
        const maxStr = convertRefNumber(betweenMatch[2], betweenMatch[3] || '', groupNums);
        primaryRefRangeText = `${minStr} - ${maxStr}`;
      } else if (upperMatch) {
        const op = /^dưới|nhỏ hơn$/i.test(upperMatch[1]) ? '<' : upperMatch[1].replace('≤', '<=');
        const maxStr = convertRefNumber(upperMatch[2], upperMatch[3] || '', [Number(upperMatch[2])]);
        primaryRefRangeText = `${op} ${maxStr}`;
      } else if (lowerMatch) {
        const op = /^trên|lớn hơn$/i.test(lowerMatch[1]) ? '>' : lowerMatch[1].replace('≥', '>=');
        const minStr = convertRefNumber(lowerMatch[2], lowerMatch[3] || '', [Number(lowerMatch[2])]);
        primaryRefRangeText = `${op} ${minStr}`;
      } else {
        // Qualitative primary reference e.g. "Âm tính", "Không phản ứng", "1.005 - 1.030"
        primaryRefRangeText = stripped
          .replace(/\s*\([^)]*(?:nam|nữ|male|female)[^)]*\)\s*/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim();
      }
    }
  }

  const rawParts: string[] = [];
  const origPrimary = `${sanitized.value}${sanitized.unit ? ` ${sanitized.unit}` : ''}`.trim();
  const displayPrimary = `${valueText}${unitText ? ` ${unitText}` : ''}`.trim();
  if (origPrimary && origPrimary !== displayPrimary) {
    rawParts.push(`Gốc: ${origPrimary}`);
  }
  if (sanitized.secondaryValue !== undefined && sanitized.secondaryValue !== '') {
    rawParts.push(`Quy đổi trên phiếu: ${sanitized.secondaryValue}${sanitized.secondaryUnit ? ` ${sanitized.secondaryUnit}` : ''}`);
  }
  if (sanitized.refRange && sanitized.refRange.trim() !== (primaryRefRangeText || '')) {
    rawParts.push(`Tham chiếu phiếu: ${sanitized.refRange.trim()}`);
  }

  return {
    valueText,
    unitText,
    ...(primaryRefRangeText ? { primaryRefRangeText } : {}),
    ...(rawParts.length > 0 ? { rawDetailText: rawParts.join(' · ') } : {}),
  };
}

function clampWords(text: string, maxWords: number = 100): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return text.trim();
  return `${words.slice(0, maxWords - 1).join(' ').replace(/[,;:\-]+$/, '')}.`;
}

const METRIC_OVERVIEW_DESCRIPTIONS: Record<string, string> = {
  NEU_PCT: 'Tỷ lệ bạch cầu trung tính hỗ trợ bảo vệ chống nhiễm khuẩn.',
  LYM_PCT: 'Tỷ lệ bạch cầu lympho chống vi rút và tạo miễn dịch.',
  MONO_PCT: 'Tỷ lệ bạch cầu đơn nhân tham gia dọn dẹp tác nhân viêm.',
  CEA: 'Chất chỉ điểm hỗ trợ theo dõi bệnh lý tiêu hóa và phổi.',
  AFP: 'Chỉ dấu huyết thanh tầm soát và theo dõi bệnh lý gan mật.',
  CYFRA_21_1: 'Chất chỉ điểm hỗ trợ theo dõi tổn thương biểu mô hô hấp.',
  CA_72_4: 'Chất chỉ điểm hỗ trợ theo dõi bệnh lý dạ dày, tiêu hóa.',
  CA_125: 'Chất chỉ điểm hỗ trợ theo dõi vùng chậu và buồng trứng.',
  CA_19_9: 'Chất chỉ điểm hỗ trợ theo dõi bệnh lý đường mật và tụy.',
  HBSAG: 'Kháng nguyên bề mặt xác định tình trạng nhiễm vi rút viêm gan B.',
  HBSAB: 'Kháng thể đánh giá miễn dịch bảo vệ trước vi rút viêm gan B.',
  HCV_AB: 'Kháng thể tầm soát phơi nhiễm với vi rút viêm gan C.',
  URINE_PRO: 'Kiểm tra đạm thoát ra nước tiểu, đánh giá khả năng lọc thận.',
  URINE_LEU: 'Phát hiện bạch cầu niệu, gợi ý viêm nhiễm đường tiết niệu.',
  URINE_GLU: 'Kiểm tra đường xuất hiện trong nước tiểu khi đường huyết cao.',
  URINE_BLOOD: 'Phát hiện máu vi thể giúp theo dõi bất thường tiết niệu.',
  URINE_RBC_SED: 'Đếm hồng cầu lắng cặn phát hiện chảy máu đường tiết niệu.',
  URINE_SG: 'Đánh giá khả năng cô đặc nước tiểu và mức độ đủ nước.',
  URINE_PH: 'Đo độ axit kiềm nước tiểu, hỗ trợ theo dõi sỏi thận.',
  EAG: 'Glucose máu trung bình 2–3 tháng ước lượng quy đổi từ HbA1c.',
  NRBC_PCT: 'Tỷ lệ hồng cầu nhân (NRBC) trên tổng tế bào có nhân ngoại vi.',
  IG_PCT: 'Tỷ lệ bạch cầu hạt chưa trưởng thành, gợi ý đáp ứng tủy xương.',
  'IG_#': 'Số lượng tuyệt đối bạch cầu hạt chưa trưởng thành trong máu.',
  CHOL_HDL_RATIO: 'Tỷ lệ Cholesterol toàn phần/HDL giúp đánh giá nguy cơ tim mạch.',
  PROCALCITONIN: 'Chỉ dấu nhạy bén giúp đánh giá tình trạng nhiễm khuẩn nặng.',
};

export function getHealthMetricOverviewDescription(
  standardKey: string,
  rawName: string = '',
): string {
  const catalog = HEALTH_METRIC_INFOS[standardKey];
  if (catalog) {
    return clampWords(catalog.description, 20);
  }
  if (METRIC_OVERVIEW_DESCRIPTIONS[standardKey]) {
    return clampWords(METRIC_OVERVIEW_DESCRIPTIONS[standardKey], 20);
  }

  const normalizedName = `${standardKey} ${rawName}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();

  if (normalizedName.includes('pth') || normalizedName.includes('parathyroid')) {
    return clampWords('Hóc môn tuyến cận giáp điều hòa nồng độ canxi và phốt pho máu.', 20);
  }
  if (normalizedName.includes('ferritin')) {
    return clampWords('Protein phản ánh lượng sắt dự trữ chính của cơ thể.', 20);
  }
  if (normalizedName.includes('sat ') || normalizedName.includes('iron') || /\bfe\b/.test(normalizedName)) {
    return clampWords('Lượng sắt lưu hành trong máu cần thiết để tạo hồng cầu.', 20);
  }
  if (normalizedName.includes('crp')) {
    return clampWords('Chỉ dấu nhạy bén phản ánh tình trạng viêm hoặc nhiễm trùng cấp.', 20);
  }
  if (normalizedName.includes('bilirubin')) {
    return clampWords('Sắc tố mật phản ánh chức năng gan, đường mật và tan máu.', 20);
  }
  if (normalizedName.includes('albumin')) {
    return clampWords('Đạm quan trọng do gan tạo ra, duy trì dinh dưỡng và áp lực.', 20);
  }
  if (normalizedName.includes('protein') || normalizedName.includes('dam toan phan')) {
    return clampWords('Tổng lượng đạm máu, phản ánh dinh dưỡng, chức năng gan và thận.', 20);
  }
  if (normalizedName.includes('neu') || normalizedName.includes('trung tinh')) {
    return clampWords('Bạch cầu tuyến đầu bảo vệ cơ thể trước nhiễm khuẩn cấp.', 20);
  }
  if (normalizedName.includes('lym')) {
    return clampWords('Tế bào miễn dịch chủ lực chống vi rút và tạo kháng thể.', 20);
  }
  if (
    normalizedName.includes('mono') ||
    normalizedName.includes('eos') ||
    normalizedName.includes('baso') ||
    normalizedName.includes('ai toan') ||
    normalizedName.includes('ai kiem')
  ) {
    return clampWords('Thành phần bạch cầu liên quan dị ứng, ký sinh trùng hoặc viêm.', 20);
  }
  if (normalizedName.includes('rdw')) {
    return clampWords('Đánh giá độ đồng đều kích thước hồng cầu, tầm soát thiếu máu.', 20);
  }
  if (normalizedName.includes('pdw') || normalizedName.includes('pct') || normalizedName.includes('p lcr')) {
    return clampWords('Chỉ số kích thước và thể tích tiểu cầu hỗ trợ đánh giá đông máu.', 20);
  }
  if (normalizedName.includes('vitamin b12') || normalizedName.includes('b12')) {
    return clampWords('Vi chất thiết yếu cho quá trình tạo máu và hệ thần kinh.', 20);
  }
  if (normalizedName.includes('folate') || normalizedName.includes('folic')) {
    return clampWords('Vitamin B9 cần cho tổng hợp tế bào và tạo hồng cầu.', 20);
  }
  if (normalizedName.includes('magie') || normalizedName.includes('magnesium') || /\bmg\b/.test(normalizedName)) {
    return clampWords('Khoáng chất điều hòa cơ bắp, nhịp tim, thần kinh và canxi.', 20);
  }
  if (normalizedName.includes('phospho') || normalizedName.includes('phot pho')) {
    return clampWords('Khoáng chất phối hợp canxi cấu tạo xương răng và chuyển hóa.', 20);
  }
  if (normalizedName.includes('psa')) {
    return clampWords('Kháng nguyên đặc hiệu hỗ trợ tầm soát bệnh lý tuyến tiền liệt.', 20);
  }
  if (normalizedName.includes('amylase') || normalizedName.includes('lipase')) {
    return clampWords('Enzyme tiêu hóa phản ánh chức năng tụy và đường mật.', 20);
  }
  if (normalizedName.includes('alp') || normalizedName.includes('phosphatase kiem')) {
    return clampWords('Enzyme phản ánh tình trạng đường mật, gan và chuyển hóa xương.', 20);
  }
  if (normalizedName.includes('ldh')) {
    return clampWords('Enzyme giải phóng khi có tổn thương mô hoặc tế bào cơ thể.', 20);
  }
  if (normalizedName.includes('troponin') || normalizedName.includes('ck mb') || normalizedName.includes('bnp')) {
    return clampWords('Chỉ dấu sinh hóa chuyên biệt đánh giá tổn thương và chức năng tim.', 20);
  }
  if (
    normalizedName.includes('d dimer') ||
    normalizedName.includes('inr') ||
    normalizedName.includes('aptt') ||
    normalizedName.includes('fibrinogen') ||
    normalizedName.includes('prothrombin')
  ) {
    return clampWords('Chỉ số đánh giá chức năng đông máu và nguy cơ huyết khối.', 20);
  }
  if (normalizedName.includes('anti tpo') || normalizedName.includes('thyroglobulin')) {
    return clampWords('Chỉ dấu miễn dịch chuyên sâu đánh giá bệnh lý tuyến giáp.', 20);
  }
  if (normalizedName.includes('insulin')) {
    return clampWords('Hóc môn điều hòa đường huyết, đánh giá tình trạng kháng insulin.', 20);
  }
  if (normalizedName.includes('ige')) {
    return clampWords('Kháng thể miễn dịch liên quan cơ địa dị ứng hoặc ký sinh trùng.', 20);
  }

  return clampWords('Chỉ số xét nghiệm theo dõi sinh hóa, nội tiết hoặc chức năng cơ quan.', 20);
}

export function getHealthMetricBasicDescription(
  metric: HealthMetric,
  rangeStatus?: HealthMetricRangeStatus,
): string {
  const standardKey = getHealthMetricStandardKey(metric);
  if (METRIC_BASIC_DESCRIPTIONS[standardKey]) {
    return clampWords(METRIC_BASIC_DESCRIPTIONS[standardKey], 100);
  }

  const normalizedName = `${standardKey} ${metric.name}`
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();

  if (normalizedName.includes('pth') || normalizedName.includes('parathyroid')) {
    return clampWords(
      'PTH (Parathyroid Hormone) là hóc môn tuyến cận giáp giữ vai trò điều hòa nồng độ canxi và phốt pho trong máu. PTH tăng hoặc giảm bất thường giúp bác sĩ tìm nguyên nhân gây thiếu/thừa canxi máu hoặc thiếu vitamin D.',
      100,
    );
  }
  if (normalizedName.includes('ferritin')) {
    return clampWords(
      'Ferritin là protein dự trữ sắt chính của cơ thể. Ferritin giảm là dấu hiệu sớm của thiếu sắt; Ferritin tăng cao có thể gặp khi thừa sắt, gan nhiễm mỡ hoặc cơ thể đang có phản ứng viêm.',
      100,
    );
  }
  if (normalizedName.includes('sat ') || normalizedName.includes('iron') || /\bfe\b/.test(normalizedName)) {
    return clampWords(
      'Sắt huyết thanh (Fe) đo lượng sắt lưu hành trong máu cần thiết cho quá trình tạo hồng cầu và vận chuyển oxy. Sắt giảm thường gặp khi thiếu máu thiếu sắt; sắt tăng có thể gặp khi thừa sắt hoặc đang bổ sung sắt.',
      100,
    );
  }
  if (normalizedName.includes('crp')) {
    return clampWords(
      'CRP (Protein phản ứng C) là chỉ dấu nhạy bén phản ánh tình trạng viêm hoặc nhiễm trùng cấp tính trong cơ thể. CRP tăng cao gợi ý đang có ổ viêm nhiễm hoặc tổn thương mô cần được bác sĩ đánh giá nguyên nhân.',
      100,
    );
  }
  if (normalizedName.includes('bilirubin')) {
    return clampWords(
      'Bilirubin là sắc tố mật hình thành khi hồng cầu già bị phân hủy và được gan xử lý đào thải qua mật. Bilirubin tăng cao có thể gây vàng da, thường liên quan bệnh lý gan, tắc mật hoặc tan máu.',
      100,
    );
  }
  if (normalizedName.includes('albumin')) {
    return clampWords(
      'Albumin là loại đạm quan trọng nhất do gan sản xuất, giúp giữ nước trong lòng mạch và vận chuyển nhiều chất dinh dưỡng, thuốc. Albumin giảm có thể phản ánh suy dinh dưỡng, giảm chức năng gan hoặc mất đạm qua thận.',
      100,
    );
  }
  if (normalizedName.includes('protein') || normalizedName.includes('dam toan phan')) {
    return clampWords(
      'Protein toàn phần đo tổng lượng đạm Albumin và Globulin trong máu, phản ánh tình trạng dinh dưỡng, chức năng tổng hợp của gan và khả năng giữ đạm của thận.',
      100,
    );
  }
  if (normalizedName.includes('neu') || normalizedName.includes('trung tinh')) {
    return clampWords(
      'Bạch cầu trung tính (NEU) là nhóm bạch cầu chiếm tỷ lệ cao nhất, giữ vai trò tuyến đầu tiêu diệt vi khuẩn. Chỉ số này tăng thường gặp khi nhiễm khuẩn cấp; giảm có thể do nhiễm vi rút hoặc ảnh hưởng tủy xương.',
      100,
    );
  }
  if (normalizedName.includes('lym')) {
    return clampWords(
      'Bạch cầu lympho (LYM) là tế bào miễn dịch chủ lực chống lại vi rút và tạo kháng thể bảo vệ cơ thể. Tỷ lệ hoặc số lượng LYM thay đổi thường liên quan đến tình trạng nhiễm siêu vi hoặc phản ứng miễn dịch.',
      100,
    );
  }
  if (normalizedName.includes('mono') || normalizedName.includes('eos') || normalizedName.includes('baso') || normalizedName.includes('ai toan') || normalizedName.includes('ai kiem')) {
    return clampWords(
      'Đây là một thành phần của dòng bạch cầu giúp cơ thể phản ứng với dị ứng, ký sinh trùng hoặc tình trạng viêm mạn tính. Sự thay đổi nhẹ thường được bác sĩ đối chiếu cùng tổng số lượng bạch cầu (WBC) và triệu chứng lâm sàng.',
      100,
    );
  }
  if (normalizedName.includes('rdw')) {
    return clampWords(
      'RDW đo độ chênh lệch kích thước giữa các tế bào hồng cầu. RDW tăng cho thấy kích thước hồng cầu không đồng đều, thường hỗ trợ phát hiện sớm thiếu máu do thiếu sắt, thiếu vitamin B12 hoặc axit folic.',
      100,
    );
  }
  if (normalizedName.includes('pdw') || normalizedName.includes('pct') || normalizedName.includes('p lcr')) {
    return clampWords(
      'Đây là chỉ số phụ đánh giá kích thước, thể tích và mức độ đồng đều của tiểu cầu trong máu — giúp bác sĩ xem kết hợp với số lượng tiểu cầu (PLT) và MPV để đánh giá quá trình đông cầm máu.',
      100,
    );
  }
  if (normalizedName.includes('vitamin b12') || normalizedName.includes('b12')) {
    return clampWords(
      'Vitamin B12 là vi chất thiết yếu cho quá trình tạo hồng cầu và hoạt động của hệ thần kinh. Thiếu B12 dễ gây thiếu máu hồng cầu to, mệt mỏi và tê bì tay chân.',
      100,
    );
  }
  if (normalizedName.includes('folate') || normalizedName.includes('folic')) {
    return clampWords(
      'Folate (Axit folic / Vitamin B9) đóng vai trò quan trọng trong tổng hợp ADN và tạo hồng cầu. Thiếu hụt thường gây thiếu máu hồng cầu to và mệt mỏi.',
      100,
    );
  }
  if (normalizedName.includes('magie') || normalizedName.includes('magnesium') || /\bmg\b/.test(normalizedName)) {
    return clampWords(
      'Magie (Mg) là khoáng chất cần thiết cho hoạt động cơ bắp, dẫn truyền thần kinh, nhịp tim và chuyển hóa canxi. Thiếu magie có thể gây chuột rút, mệt mỏi hoặc rối loạn điện giải.',
      100,
    );
  }
  if (normalizedName.includes('phospho') || normalizedName.includes('phot pho')) {
    return clampWords(
      'Phốt pho là khoáng chất phối hợp cùng canxi và vitamin D để cấu tạo xương răng và chuyển hóa năng lượng tế bào. Nồng độ phốt pho thay đổi thường liên quan chức năng thận, cận giáp hoặc vitamin D.',
      100,
    );
  }
  if (normalizedName.includes('psa')) {
    return clampWords(
      'PSA là kháng nguyên đặc hiệu tuyến tiền liệt ở nam giới. PSA tăng có thể gặp trong phì đại lành tính tuyến tiền liệt, viêm tuyến tiền liệt hoặc cần tầm soát chuyên khoa tiết niệu.',
      100,
    );
  }
  if (normalizedName.includes('amylase') || normalizedName.includes('lipase')) {
    return clampWords(
      'Amylase / Lipase là men tiêu hóa do tuyến tụy sản xuất giúp tiêu hóa tinh bột và chất béo. Chỉ số tăng cao rõ rệt thường cần kiểm tra tình trạng viêm tụy hoặc bệnh lý đường mật.',
      100,
    );
  }
  if (normalizedName.includes('alp') || normalizedName.includes('phosphatase kiem')) {
    return clampWords(
      'ALP (Phosphatase kiềm) là enzyme có nhiều ở gan, đường mật và xương. ALP tăng có thể liên quan ứ mật, bệnh lý gan mật hoặc quá trình chuyển hóa, phát triển xương.',
      100,
    );
  }
  if (normalizedName.includes('ldh')) {
    return clampWords(
      'LDH là enzyme có mặt trong hầu hết các mô như tim, gan, cơ, hồng cầu. LDH tăng phản ánh tình trạng tổn thương tế bào hoặc mô trong cơ thể, cần đánh giá cùng các xét nghiệm đặc hiệu khác.',
      100,
    );
  }
  if (normalizedName.includes('troponin') || normalizedName.includes('ck mb') || normalizedName.includes('bnp')) {
    return clampWords(
      'Đây là chỉ dấu sinh hóa tim mạch giúp bác sĩ đánh giá tổn thương cơ tim hoặc áp lực gánh nặng lên tim, cần được theo dõi và tư vấn trực tiếp bởi bác sĩ chuyên khoa.',
      100,
    );
  }
  if (normalizedName.includes('d dimer') || normalizedName.includes('inr') || normalizedName.includes('aptt') || normalizedName.includes('fibrinogen') || normalizedName.includes('prothrombin')) {
    return clampWords(
      'Đây là chỉ số đánh giá chức năng đông máu và hình thành/tiêu hủy cục máu đông trong cơ thể, giúp bác sĩ kiểm tra nguy cơ chảy máu hoặc huyết khối và theo dõi thuốc chống đông.',
      100,
    );
  }
  if (normalizedName.includes('anti tpo') || normalizedName.includes('thyroglobulin')) {
    return clampWords(
      'Đây là chỉ số kháng thể hoặc protein đặc hiệu của tuyến giáp, giúp bác sĩ phát hiện bệnh lý tuyến giáp tự miễn (như viêm giáp Hashimoto) hoặc theo dõi tuyến giáp chuyên sâu.',
      100,
    );
  }
  if (normalizedName.includes('insulin')) {
    return clampWords(
      'Insulin là hóc môn do tuyến tụy tiết ra giúp đưa đường glucose từ máu vào tế bào tạo năng lượng. Chỉ số này hỗ trợ bác sĩ đánh giá tình trạng kháng insulin và nguy cơ rối loạn chuyển hóa đường.',
      100,
    );
  }
  if (normalizedName.includes('ige')) {
    return clampWords(
      'IgE là kháng thể miễn dịch thường tăng cao khi cơ thể có cơ địa dị ứng (viêm mũi dị ứng, hen, mề đay) hoặc nhiễm ký sinh trùng.',
      100,
    );
  }

  const displayName = getHealthMetricDisplayName(standardKey, metric.name);
  const resolvedStatus = rangeStatus || classifyHealthMetricForDisplay(metric).rangeStatus;
  if (resolvedStatus === 'warning_high' || resolvedStatus === 'critical_high') {
    return clampWords(
      `${displayName} là chỉ số xét nghiệm chuyên biệt dùng để đánh giá tình trạng chuyển hóa hoặc chức năng cơ quan tương ứng. Giá trị đo lần này cao hơn ngưỡng tham chiếu của phòng xét nghiệm, có thể chịu ảnh hưởng bởi sức khỏe hiện tại, chế độ sinh hoạt hoặc thuốc đang dùng.`,
      100,
    );
  }
  if (resolvedStatus === 'warning_low' || resolvedStatus === 'critical_low') {
    return clampWords(
      `${displayName} là chỉ số xét nghiệm chuyên biệt dùng để đánh giá tình trạng sinh hóa, nội tiết hoặc chức năng cơ quan tương ứng. Giá trị đo lần này thấp hơn ngưỡng tham chiếu của phòng xét nghiệm, có thể liên quan đến dinh dưỡng, hấp thu hoặc tình trạng sức khỏe nền.`,
      100,
    );
  }

  return clampWords(
    `${displayName} là chỉ số xét nghiệm chuyên biệt phản ánh trạng thái sinh hóa, huyết học hoặc chức năng cơ quan tương ứng. Khi vượt ngoài khoảng tham chiếu trên phiếu xét nghiệm, bạn nên đối chiếu cùng triệu chứng lâm sàng và trao đổi với bác sĩ.`,
    100,
  );
}
