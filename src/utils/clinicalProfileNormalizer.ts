import type {
  HealthEvent,
  HealthMetric,
  HealthProfile,
  HealthSummary,
  ImagingResult,
} from '../types';
import {
  areDistinctClinicalTests,
  cleanAndDeduplicateDiagnoses,
  cleanAndDeduplicateMedications,
  deduplicateAdviceText,
  isSystemOrLabBoilerplateAdvice,
  normalizeModalityKey,
  removeVietnameseAccents,
} from './deduplicationService';
import {
  classifyHealthMetricForDisplay,
  getHealthMetricStandardKey,
} from './healthMetricService';
import {
  areCompatibleMetricUnits,
  isKnownCanonicalMetricKey,
  normalizeMetricUnitToken,
  sanitizeMetricCrossColumnLeak,
  standardizeMetricKey,
} from './healthRecordService';
import { distillDiagnosesForDisplay } from './timelineDisplayFilter';

export { isSystemOrLabBoilerplateAdvice };

/**
 * Danh sách ánh xạ các standardKey đồng nghĩa, phái sinh từ OCR hoặc gộp tên xét nghiệm
 * về một mã chuẩn duy nhất (Canonical Standard Key).
 */
const CANONICAL_SYNONYM_MAP: Record<string, string> = {
  // Lipid
  TRIGLYCERIDE: 'TRIGLYCERID',
  TRIGLYCERIDES: 'TRIGLYCERID',
  TG: 'TRIGLYCERID',
  CHOLESTEROL_TOTAL: 'CHOLESTEROL',
  CHOL: 'CHOLESTEROL',
  TOTAL_CHOLESTEROL: 'CHOLESTEROL',
  HDL: 'HDL_C',
  LDL: 'LDL_C',
  NON_HDL: 'NON_HDL_C',
  // Glucose & thận & gan
  GLU: 'GLUCOSE',
  CREATININE: 'CREATININ',
  EGFR_CKD_EPI: 'EGFR',
  URIC_ACID: 'ACID_URIC',
  URIC: 'ACID_URIC',
  ACID_URIC_SERUM: 'ACID_URIC',
  SGOT: 'AST',
  SGPT: 'ALT',
  // Máu lắng
  ESR: 'ESR_1H',
  VS_1H: 'ESR_1H',
  VS_2H: 'ESR_2H',
  // Nước tiểu - Tế bào & Trụ
  TE_BAO_BIEU_MO: 'URINE_EPITHELIAL',
  TE_BAO_BIEU_MO_VAY: 'URINE_SQUAMOUS',
  TE_BAO_BIEU_MO_KHONG_VAY: 'URINE_NON_SQUAMOUS',
  TE_BAO_BIEU_MO_CHUYEN_TIEP: 'URINE_TRANSITIONAL',
  TE_BAO_BIEU_MO_ONG_THAN: 'URINE_RENAL_TUBULAR',
  TE_BAO_THUONG_BI: 'URINE_EPITHELIAL',
  EPITHELIAL: 'URINE_EPITHELIAL',
  EPITHELIAL_CELLS: 'URINE_EPITHELIAL',
  URINE_EPITHELIAL_CELLS: 'URINE_EPITHELIAL',
  TRU_HAT: 'URINE_CASTS_GRANULAR',
  GRANULAR_CASTS: 'URINE_CASTS_GRANULAR',
  TRU_HYALIN: 'URINE_CASTS_HYALINE',
  TRU_TRONG: 'URINE_CASTS_HYALINE',
  HYALINE_CASTS: 'URINE_CASTS_HYALINE',
  TRU_NIEU: 'URINE_CASTS',
  TRU: 'URINE_CASTS',
  CASTS: 'URINE_CASTS',
  // Nước tiểu - Hồng cầu & Bạch cầu & Khác
  URINE_RBC: 'URINE_RBC_SED',
  HONG_CAU_LANG_CAN: 'URINE_RBC_SED',
  RBC_SED: 'URINE_RBC_SED',
  MAU_NUOC_TIEU: 'URINE_BLOOD',
  HONG_CAU_NIEU: 'URINE_BLOOD',
  BLOOD_URINE: 'URINE_BLOOD',
  BACH_CAU_NIEU: 'URINE_LEU',
  LEU_URINE: 'URINE_LEU',
  DAM_NUOC_TIEU: 'URINE_PRO',
  PROTEIN_URINE: 'URINE_PRO',
  DUONG_NUOC_TIEU: 'URINE_GLU',
  SAC_TO_MAT_NUOC_TIEU: 'URINE_BIL',
  XETON_NUOC_TIEU: 'URINE_KET',
  NITRIT_NUOC_TIEU: 'URINE_NIT',
};

/**
 * Chuẩn hóa một standardKey:
 * - Gộp các key phái sinh do OCR ghép tên bảng: VD `URINE_BLOOD_ERY_UL_BLOOD_TONG_PHAN_TICH_NUO` -> `URINE_BLOOD`
 * - Ánh xạ các key đồng nghĩa về mã chuẩn lâm sàng duy nhất.
 */
export function normalizeClinicalStandardKey(
  rawKey: string,
  metricName?: string,
  unit?: string,
  category?: string,
): string {
  if (!rawKey) return '';
  const trimmed = rawKey.trim().toUpperCase().replace(/\s+/g, '_');

  // Xử lý các tiền tố nước tiểu phái sinh do OCR ghép đơn vị và tên bảng
  if (/^URINE_BLOOD_/.test(trimmed)) {
    return 'URINE_BLOOD';
  }
  if (/^URINE_LEU_/.test(trimmed)) {
    return 'URINE_LEU';
  }
  if (/^URINE_PRO_/.test(trimmed)) {
    return 'URINE_PRO';
  }
  if (/^URINE_GLU_/.test(trimmed)) {
    return 'URINE_GLU';
  }
  if (/^URINE_RBC_/.test(trimmed) && trimmed !== 'URINE_RBC_SED') {
    return 'URINE_RBC_SED';
  }
  if (/^URINE_SG_/.test(trimmed)) {
    return 'URINE_SG';
  }
  if (/^URINE_PH_/.test(trimmed)) {
    return 'URINE_PH';
  }

  const urineSpecificKeys = new Set([
    'URINE_BLOOD',
    'URINE_RBC_SED',
    'URINE_EPITHELIAL',
    'URINE_SQUAMOUS',
    'URINE_NON_SQUAMOUS',
    'URINE_TRANSITIONAL',
    'URINE_RENAL_TUBULAR',
    'URINE_CASTS',
    'URINE_CASTS_HYALINE',
    'URINE_CASTS_GRANULAR',
    'URINE_PATHOLOGICAL_CASTS',
    'URINE_CRYSTALS',
    'URINE_YEAST',
    'URINE_MUCUS',
  ]);
  if (urineSpecificKeys.has(trimmed)) return trimmed;

  // Tế bào biểu mô & Trụ niệu trong ngữ cảnh nước tiểu
  const nameNorm = removeVietnameseAccents(String(metricName || '').toLowerCase());
  const catNorm = removeVietnameseAccents(String(category || '').toLowerCase());
  const isUrine =
    catNorm.includes('nuoc tieu') ||
    catNorm.includes('urine') ||
    catNorm.includes('urinalysis') ||
    catNorm.includes('can lang') ||
    nameNorm.includes('nuoc tieu');

  if (isUrine) {
    if (nameNorm.includes('bieu mo vay') || nameNorm.includes('squamous epithelial')) {
      return 'URINE_SQUAMOUS';
    }
    if (nameNorm.includes('bieu mo khong vay') || nameNorm.includes('non squamous epithelial')) {
      return 'URINE_NON_SQUAMOUS';
    }
    if (nameNorm.includes('bieu mo chuyen tiep') || nameNorm.includes('transitional epithelial')) {
      return 'URINE_TRANSITIONAL';
    }
    if (nameNorm.includes('bieu mo ong than') || nameNorm.includes('renal tubular epithelial')) {
      return 'URINE_RENAL_TUBULAR';
    }
    if (nameNorm.includes('bieu mo') || nameNorm.includes('thuong bi') || nameNorm.includes('epithelial')) {
      return 'URINE_EPITHELIAL';
    }
    if (nameNorm.includes('tru hat') || nameNorm.includes('granular cast')) {
      return 'URINE_CASTS_GRANULAR';
    }
    if (nameNorm.includes('tru trong') || nameNorm.includes('tru hyalin') || nameNorm.includes('hyaline cast')) {
      return 'URINE_CASTS_HYALINE';
    }
    if (nameNorm.includes('tru') || nameNorm.includes('cast')) {
      return 'URINE_CASTS';
    }
    if (
      trimmed === 'URINE_RBC_SED' ||
      nameNorm.includes('hong cau lang can') ||
      nameNorm.includes('hong cau lang') ||
      nameNorm.includes('rbc sed') ||
      (nameNorm.trim() === 'hong cau' && /(?:\/|per)(?:u?l|hpf)/i.test(unit || ''))
    ) {
      return 'URINE_RBC_SED';
    }
    if (nameNorm === 'mau' || nameNorm.includes('hong cau') || nameNorm.includes('blood') || nameNorm.includes('ery')) {
      return 'URINE_BLOOD';
    }
  }

  // Tra bảng ánh xạ đồng nghĩa
  if (CANONICAL_SYNONYM_MAP[trimmed]) {
    return CANONICAL_SYNONYM_MAP[trimmed];
  }

  // Tra cứu chuẩn hóa chuẩn qua standardizeMetricKey
  const std = standardizeMetricKey(trimmed, unit || '', metricName || '', category || '');
  if (std && CANONICAL_SYNONYM_MAP[std]) {
    return CANONICAL_SYNONYM_MAP[std];
  }
  return std || trimmed;
}

/**
 * Đánh giá trực tiếp giá trị so với khoảng tham chiếu refRange.
 * Xử lý chính xác các trường hợp lệch cờ như Triglycerid > 1.88 nhưng ghi normal,
 * hoặc ESR_2H <= 25 nhưng bị gắn cờ cảnh báo.
 */
export function alignStatusAndAttentionWithRefRange(
  metric: HealthMetric,
  gender?: 'male' | 'female' | 'other',
): { status: HealthMetric['status']; needsAttention: boolean } {
  const { rangeStatus, isAbnormal } = classifyHealthMetricForDisplay(metric, gender);

  if (rangeStatus !== 'unknown') {
    return {
      status: rangeStatus,
      needsAttention: isAbnormal,
    };
  }

  // Nếu classifyHealthMetricForDisplay chưa xác định (unknown), kiểm tra số học thô với refRange
  const ref = metric.refRange?.trim();
  const val = typeof metric.value === 'number'
    ? metric.value
    : typeof metric.value === 'string'
      ? Number(metric.value.trim().replace(/^[><]=?\s*/, '').replace(',', '.'))
      : undefined;

  if (ref && val !== undefined && Number.isFinite(val)) {
    // Trường hợp khoảng: "min - max" hoặc "min – max"
    const rangeMatch = ref.match(/(-?\d+(?:\.\d+)?)\s*(?:-|–|~|to|đến)\s*(-?\d+(?:\.\d+)?)/i);
    if (rangeMatch) {
      const min = Number(rangeMatch[1]);
      const max = Number(rangeMatch[2]);
      if (Number.isFinite(min) && Number.isFinite(max)) {
        if (val > max) return { status: 'warning_high', needsAttention: true };
        if (val < min) return { status: 'warning_low', needsAttention: true };
        return { status: 'normal', needsAttention: false };
      }
    }

    // Trường hợp cận trên: "< max" hoặc "<= max"
    const upperMatch = ref.match(/^(?:<=|<|≤|dưới|nhỏ hơn)\s*(-?\d+(?:\.\d+)?)/i);
    if (upperMatch) {
      const max = Number(upperMatch[1]);
      if (Number.isFinite(max)) {
        if (val > max) return { status: 'warning_high', needsAttention: true };
        return { status: 'normal', needsAttention: false };
      }
    }

    // Trường hợp cận dưới: "> min" hoặc ">= min"
    const lowerMatch = ref.match(/^(?:>=|>|≥|trên|lớn hơn)\s*(-?\d+(?:\.\d+)?)/i);
    if (lowerMatch) {
      const min = Number(lowerMatch[1]);
      if (Number.isFinite(min)) {
        if (val < min) return { status: 'warning_low', needsAttention: true };
        return { status: 'normal', needsAttention: false };
      }
    }
  }

  return {
    status: metric.status || undefined,
    needsAttention: Boolean(metric.needsAttention),
  };
}

/**
 * Khử trùng lặp và chuẩn hóa mảng metrics trong một sự kiện:
 * - Trong từng sự kiện, mỗi standardKey chỉ được tồn tại DUY NHẤT 1 bản ghi.
 * - Gộp các key phái sinh hoặc đồng nghĩa về 1 key chuẩn duy nhất.
 * - Đồng bộ status và needsAttention theo refRange.
 */
export function cleanEventMetrics(
  metrics?: HealthMetric[],
  gender?: 'male' | 'female' | 'other',
): HealthMetric[] {
  if (!Array.isArray(metrics) || metrics.length === 0) return [];

  const metricMap = new Map<string, HealthMetric>();

  for (const raw of metrics) {
    if (!raw || !raw.name) continue;
    const sanitized = sanitizeMetricCrossColumnLeak(raw);
    const rawKey = sanitized.standardKey || sanitized.name;
    const stdKey = normalizeClinicalStandardKey(rawKey, sanitized.name, sanitized.unit, sanitized.category);
    if (!stdKey) continue;

    const { status, needsAttention } = alignStatusAndAttentionWithRefRange(
      { ...sanitized, standardKey: stdKey },
      gender,
    );

    const normalizedItem: HealthMetric = {
      ...sanitized,
      standardKey: stdKey,
      ...(status ? { status } : {}),
      needsAttention,
    };

    let targetKey = stdKey;
    let existing = metricMap.get(targetKey);
    if (existing) {
      const isDistinct = areDistinctClinicalTests(existing, normalizedItem);
      const unitsCompatible = areCompatibleMetricUnits(
        stdKey,
        existing.unit || '',
        normalizedItem.unit || '',
      );
      if (isDistinct || !unitsCompatible) {
        const unitToken = (normalizeMetricUnitToken(normalizedItem.unit || '') || 'ALT')
          .toUpperCase()
          .replace(/%/g, 'PCT')
          .replace(/[^A-Z0-9#]+/g, '_')
          .replace(/^_+|_+$/g, '');
        const safeSuffix = isDistinct
          ? removeVietnameseAccents(normalizedItem.name)
              .toUpperCase()
              .replace(/[^A-Z0-9]+/g, '_')
              .replace(/^_+|_+$/g, '')
              .slice(0, 24)
          : '';
        targetKey = safeSuffix ? `${stdKey}_${unitToken || 'ALT'}_${safeSuffix}` : `${stdKey}_${unitToken || 'ALT'}`;
        existing = metricMap.get(targetKey);
      }
    }

    if (!existing) {
      metricMap.set(targetKey, {
        ...normalizedItem,
        ...(targetKey !== stdKey ? { standardKey: targetKey } : {}),
      });
    } else {
      // Ưu tiên bản có refRange, giá trị rõ ràng hơn hoặc tên cụ thể hơn
      const hasBetterRef = !existing.refRange && Boolean(normalizedItem.refRange);
      const isBetterValue =
        typeof normalizedItem.value === 'number' && typeof existing.value !== 'number';
      const preferIncoming = hasBetterRef || isBetterValue;

      const base = preferIncoming ? normalizedItem : existing;
      const other = preferIncoming ? existing : normalizedItem;

      metricMap.set(targetKey, {
        ...base,
        standardKey: existing.standardKey || base.standardKey,
        refRange: base.refRange || other.refRange,
        needsReview: Boolean(base.needsReview || other.needsReview),
        ...(base.reviewNote || other.reviewNote
          ? { reviewNote: base.reviewNote || other.reviewNote }
          : {}),
      });
    }
  }

  return Array.from(metricMap.values());
}

/**
 * Làm sạch lời dặn (advice) & khuyến nghị (recommendations):
 * - Loại bỏ các dòng rác hệ thống / khuyến cáo chung của phòng xét nghiệm.
 * - Khử trùng lặp câu chữ.
 */
export function cleanAdviceText(text?: string): string | undefined {
  if (!text || typeof text !== 'string') return undefined;
  const baseCleaned = deduplicateAdviceText(text);
  if (!baseCleaned) return undefined;

  const sentences = baseCleaned
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 3 && !isSystemOrLabBoilerplateAdvice(s));

  if (sentences.length === 0) return undefined;

  return sentences
    .map((s) => (/[.!?]$/.test(s) ? s : `${s}.`))
    .join(' ');
}

export function cleanRecommendationsList(recommendations?: string[]): string[] | undefined {
  if (!Array.isArray(recommendations) || recommendations.length === 0) return undefined;
  const filtered = recommendations
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter((item) => item.length >= 3 && !isSystemOrLabBoilerplateAdvice(item));

  if (filtered.length === 0) return undefined;

  // Khử trùng lặp ngữ nghĩa
  const unique: string[] = [];
  const normalizedSeen = new Set<string>();
  for (const item of filtered) {
    const norm = removeVietnameseAccents(item.toLowerCase()).replace(/[^a-z0-9]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!norm || normalizedSeen.has(norm)) continue;
    normalizedSeen.add(norm);
    unique.push(item);
  }

  return unique.length > 0 ? unique : undefined;
}

/**
 * Khử trùng lặp chẩn đoán hình ảnh:
 * - Giữ nguyên toàn bộ số đo kích thước tổn thương (dmax, kích thước polyp/sỏi/nang, TI-RADS, EF, PAPs).
 * - Gộp các bản ghi cùng Modality.
 */
export function cleanEventImagingResults(imagingResults?: ImagingResult[]): ImagingResult[] | undefined {
  if (!Array.isArray(imagingResults) || imagingResults.length === 0) return undefined;

  const imgMap = new Map<string, ImagingResult>();

  for (const img of imagingResults) {
    if (!img) continue;
    const modality = img.modality?.trim() || 'Chẩn đoán hình ảnh';
    const findings = (img.findings || '').trim();
    const conclusion = (img.conclusion || '').trim();
    if (!findings && !conclusion) continue;

    const key = normalizeModalityKey(modality);
    const existing = imgMap.get(key);
    if (!existing) {
      imgMap.set(key, {
        modality,
        findings,
        conclusion,
      });
    } else {
      let mergedFindings = existing.findings;
      if (findings && findings !== mergedFindings) {
        if (!mergedFindings) mergedFindings = findings;
        else if (!mergedFindings.includes(findings) && !findings.includes(mergedFindings)) {
          mergedFindings = `${mergedFindings}; ${findings}`;
        } else if (findings.length > mergedFindings.length) {
          mergedFindings = findings;
        }
      }
      let mergedConclusion = existing.conclusion;
      if (conclusion && conclusion !== mergedConclusion) {
        if (!mergedConclusion) mergedConclusion = conclusion;
        else if (!mergedConclusion.includes(conclusion) && !conclusion.includes(mergedConclusion)) {
          mergedConclusion = `${mergedConclusion}; ${conclusion}`;
        } else if (conclusion.length > mergedConclusion.length) {
          mergedConclusion = conclusion;
        }
      }
      imgMap.set(key, {
        modality: existing.modality || modality,
        findings: mergedFindings,
        conclusion: mergedConclusion,
      });
    }
  }

  const results = Array.from(imgMap.values());
  return results.length > 0 ? results : undefined;
}

/**
 * Làm sạch và chuẩn hóa toàn diện 1 sự kiện y tế:
 */
export function cleanAndNormalizeHealthEvent(
  event: HealthEvent,
  gender?: 'male' | 'female' | 'other',
): HealthEvent {
  const cleanedDiagnoses = Array.isArray(event.diagnoses)
    ? distillDiagnosesForDisplay(cleanAndDeduplicateDiagnoses(event.diagnoses))
    : [];

  const cleanedMedications = Array.isArray(event.medications)
    ? cleanAndDeduplicateMedications(event.medications)
    : [];

  const cleanedMetrics = cleanEventMetrics(event.metrics, gender);
  const cleanedImagingResults = cleanEventImagingResults(event.imagingResults);
  const cleanedAdvice = cleanAdviceText(event.advice);
  const cleanedRecommendations = cleanRecommendationsList(event.recommendations);

  return {
    ...event,
    diagnoses: cleanedDiagnoses,
    medications: cleanedMedications,
    metrics: cleanedMetrics,
    ...(cleanedImagingResults ? { imagingResults: cleanedImagingResults } : {}),
    ...(cleanedAdvice !== undefined ? { advice: cleanedAdvice } : {}),
    ...(cleanedRecommendations ? { recommendations: cleanedRecommendations } : {}),
  };
}

/**
 * Đồng bộ khối summary (latestMetrics, latestDiagnoses, latestEventDate):
 * - summary.latestMetrics: mỗi standardKey xuất hiện DUY NHẤT 1 lần với date của lần đo mới nhất.
 * - summary.latestDiagnoses: lấy từ sự kiện mới nhất có chẩn đoán; không để rỗng nếu có dữ liệu khám gần đây.
 * - summary.latestEventDate: khớp với sự kiện mới nhất trong timeline.
 */
export function syncProfileSummary(
  timeline: HealthEvent[],
  existingSummary?: Partial<HealthSummary>,
  gender?: 'male' | 'female' | 'other',
): HealthSummary {
  const sorted = [...timeline].sort((a, b) =>
    (a.date || a.recordedAt || '').localeCompare(b.date || b.recordedAt || ''),
  );

  const latestEvent = sorted.length > 0 ? sorted[sorted.length - 1] : undefined;
  const latestEventDate = latestEvent?.date || latestEvent?.recordedAt || existingSummary?.latestEventDate;

  // Tìm lần khám gần nhất có chẩn đoán (để không để rỗng latestDiagnoses)
  let latestDiagnoses: string[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const diag = sorted[i].diagnoses;
    if (Array.isArray(diag) && diag.length > 0) {
      latestDiagnoses = distillDiagnosesForDisplay(diag);
      break;
    }
  }
  if (latestDiagnoses.length === 0 && Array.isArray(existingSummary?.latestDiagnoses)) {
    latestDiagnoses = distillDiagnosesForDisplay(existingSummary.latestDiagnoses);
  }

  // Tổng hợp latestMetrics: duyệt theo thứ tự thời gian từ cũ đến mới, ghi đè để chỉ số mới nhất giữ ngày của nó
  const latestMetrics: Record<string, HealthMetric & { date: string }> = {};

  for (const event of sorted) {
    const eventDate = event.date || event.recordedAt || '';
    if (!Array.isArray(event.metrics)) continue;

    for (const m of event.metrics) {
      if (!m || !m.name) continue;
      const stdKey = normalizeClinicalStandardKey(m.standardKey || m.name, m.name, m.unit, m.category);
      if (!stdKey) continue;

      const { status, needsAttention } = alignStatusAndAttentionWithRefRange(
        { ...m, standardKey: stdKey },
        gender,
      );

      latestMetrics[stdKey] = {
        ...m,
        standardKey: stdKey,
        status,
        needsAttention,
        date: eventDate,
      };
    }
  }

  return {
    latestDiagnoses,
    latestMetrics,
    latestEventDate,
    bloodType: existingSummary?.bloodType,
    nextFollowUp: existingSummary?.nextFollowUp,
    clinicalPendingItems: existingSummary?.clinicalPendingItems,
    narrative: existingSummary?.narrative,
    narrativeUpdatedAt: existingSummary?.narrativeUpdatedAt,
    menstrualCycleSummary: existingSummary?.menstrualCycleSummary,
    ...(existingSummary?.latestExtractedData ? { latestExtractedData: existingSummary.latestExtractedData } : {}),
  };
}

/**
 * Bộ chuẩn hóa hồ sơ lâm sàng toàn diện (Clinical JSON Normalizer):
 * Áp dụng 4 nhóm quy tắc chuẩn hóa bắt buộc:
 * 1. Khử trùng lặp metrics trong từng sự kiện và trong summary.latestMetrics.
 * 2. Đồng bộ status và needsAttention theo refRange.
 * 3. Làm sạch diagnoses, advice (loại bỏ rác hệ thống), bảo toàn kích thước tổn thương trong imaging.
 * 4. Đồng bộ summary (latestEventDate, latestDiagnoses) và tinh gọn dữ liệu cho AI 4 lớp.
 */
export function cleanAndNormalizeHealthProfile(profile: HealthProfile): HealthProfile {
  if (!profile || typeof profile !== 'object') return profile;

  const gender = profile.member?.gender;
  const rawTimeline = Array.isArray(profile.timeline) ? profile.timeline : [];

  const normalizedTimeline = rawTimeline.map((evt) =>
    cleanAndNormalizeHealthEvent(evt, gender),
  );

  const normalizedSummary = syncProfileSummary(normalizedTimeline, profile.summary, gender);

  return {
    ...profile,
    timeline: normalizedTimeline,
    summary: normalizedSummary,
    updatedAt: new Date().toISOString(),
  };
}
