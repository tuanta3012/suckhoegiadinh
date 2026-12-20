import type {
  HealthEvent,
  HealthMetric,
  ImagingResult,
  JsonValue,
  Medication,
} from '../types';
import {
  areDistinctClinicalTests,
  areDoctorsCompatible,
  cleanAndDeduplicateDiagnoses,
  cleanAndDeduplicateMedications,
  extractIcdCode,
  normalizeMedicalText,
  normalizeModalityKey,
  removeVietnameseAccents,
  standardizeMedicalSpelling,
} from './deduplicationService';
import { formatDateVN, formatTimeVN } from './formatters';
import {
  formatFallbackMetricDisplayName,
  getHealthMetricStandardKey,
} from './healthMetricService';
import {
  areCompatibleMetricUnits,
  isKnownCanonicalMetricKey,
  normalizeMetricUnitToken,
  sanitizeMetricCrossColumnLeak,
} from './healthRecordService';

export type DistilledImagingResult = ImagingResult;

export interface DistilledExtractedField {
  key: string;
  label?: string;
  value: JsonValue;
  isNarrative: boolean;
}

export interface DistilledMedication extends Medication {
  showInstructions: boolean;
}

export interface DistilledMetricEntry {
  metric: HealthMetric;
  displayName: string;
}

export interface DistilledTimelineEvent {
  facility?: string;
  doctorName?: string;
  samplingTime?: string;
  reportTime?: string;
  diagnoses: string[];
  medications: DistilledMedication[];
  metrics: HealthMetric[];
  metricDisplayNames: Map<HealthMetric, string>;
  imagingResults: DistilledImagingResult[];
  extractedFields: DistilledExtractedField[];
  extractedSectionTitle: string;
  advice?: string;
  recommendations: string[];
  notes?: string;
  followUpText?: string;
}

function normNoAccents(text: string): string {
  return removeVietnameseAccents(text.toLowerCase())
    .replace(/[–—]/g, '-')
    .replace(/\baccording to\b/g, 'theo')
    .replace(/\bti\s*-\s*rads|\bti\s+rads\b/g, 'tirads')
    .replace(/\bbi\s*-\s*rads|\bbi\s+rads\b/g, 'birads')
    .replace(/\s+/g, ' ')
    .trim();
}

function tokenizeMeaningful(text: string): string[] {
  const stopWords = new Set([
    'va', 'voi', 'cua', 'cho', 'cac', 'nhung', 'khi', 'neu', 'co',
    'can', 'nen', 'hay', 'hoac', 'de', 'duoc', 'la', 'trong', 'ngoai', 've', 'den',
    'tu', 'sau', 'truoc', 'moi', 'vao', 'lai', 'nguoi', 'benh', 'nhan', 'voi', 'doi',
  ]);
  return normNoAccents(text)
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !stopWords.has(t));
}

function hasConflictingSideOrNumericTokens(normA: string, normB: string): boolean {
  const hasLeftA = /\btrai\b/.test(normA) && !/\bphai\b/.test(normA);
  const hasRightA = /\bphai\b/.test(normA) && !/\btrai\b/.test(normA);
  const hasLeftB = /\btrai\b/.test(normB) && !/\bphai\b/.test(normB);
  const hasRightB = /\bphai\b/.test(normB) && !/\btrai\b/.test(normB);
  if ((hasLeftA && hasRightB) || (hasRightA && hasLeftB)) {
    return true;
  }

  if ((/\bhot\b/.test(normA) && /\bcold\b/.test(normB)) || (/\bcold\b/.test(normA) && /\bhot\b/.test(normB))) {
    return true;
  }

  if (
    (/\bduong tinh\b/.test(normA) && /\bam tinh\b/.test(normB)) ||
    (/\bam tinh\b/.test(normA) && /\bduong tinh\b/.test(normB))
  ) {
    return true;
  }

  const numsA = normA.match(/\b\d+(?:\.\d+)?\b/g) || [];
  const numsB = normB.match(/\b\d+(?:\.\d+)?\b/g) || [];
  if (numsA.length > 0 && numsB.length > 0 && numsA.join('|') !== numsB.join('|')) {
    return true;
  }

  return false;
}

function areClausesSemanticallyRedundant(a: string, b: string): boolean {
  const normA = normNoAccents(a).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normB = normNoAccents(b).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normA || !normB) return false;
  if (normA === normB) return true;
  if (hasConflictingSideOrNumericTokens(normA, normB)) return false;

  const minLen = Math.min(normA.length, normB.length);
  const maxLen = Math.max(normA.length, normB.length);
  if (minLen >= 12 && maxLen / minLen <= 2.2 && (normB.includes(normA) || normA.includes(normB))) {
    return true;
  }

  const tokensA = new Set(tokenizeMeaningful(a));
  const tokensB = new Set(tokenizeMeaningful(b));
  if (tokensA.size === 0 || tokensB.size === 0) return false;

  let shared = 0;
  for (const t of tokensA) {
    if (tokensB.has(t)) shared += 1;
  }
  const minSize = Math.min(tokensA.size, tokensB.size);
  const maxSize = Math.max(tokensA.size, tokensB.size);
  // Chỉ gộp khi 2 mệnh đề tương đồng về độ dài (tránh mệnh đề 5 từ xoá nhầm câu 10 từ mang thông tin bệnh lý thêm)
  if (shared >= 3 && maxSize / minSize <= 1.65 && shared / minSize >= 0.8) return true;
  if (shared / maxSize >= 0.72) return true;
  return false;
}

/**
 * Kiểm tra xem mệnh đề `candidate` có bị bao trùm gần như toàn bộ bởi `reference` hay không (chiều 1 chiều).
 */
function isClauseRedundantWithReference(candidate: string, reference: string): boolean {
  const normCand = normNoAccents(candidate).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const normRef = normNoAccents(reference).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normCand || !normRef) return false;
  if (normCand === normRef) return true;
  if (normCand.length >= 12 && normRef.includes(normCand)) return true;

  const candTokens = new Set(tokenizeMeaningful(candidate));
  const refTokens = new Set(tokenizeMeaningful(reference));
  if (candTokens.size === 0 || refTokens.size === 0) return false;

  let shared = 0;
  for (const t of candTokens) {
    if (refTokens.has(t)) shared += 1;
  }
  return shared >= 3 && shared / candTokens.size >= 0.85;
}

/**
 * Làm sạch tên cơ sở y tế (gộp xuống dòng thừa)
 */
export function cleanFacilityDisplay(facility?: string): string | undefined {
  if (!facility || typeof facility !== 'string') return undefined;
  const cleaned = facility.replace(/\s+/g, ' ').trim();
  return cleaned || undefined;
}

/**
 * Làm sạch danh sách bác sĩ:
 * - Loại bỏ tên phòng khám/bệnh viện bị dính vào chuỗi bác sĩ
 * - Khử chức danh lặp ("BS. ThS.BS Trần Hữu Lợi" -> "ThS.BS Trần Hữu Lợi")
 * - Khử trùng lặp tên bác sĩ tương đồng
 */
export function cleanDoctorNameDisplay(doctorName?: string, facility?: string): string | undefined {
  if (!doctorName || typeof doctorName !== 'string') return undefined;
  const facilityNorm = facility ? normNoAccents(facility) : '';
  const rawParts = doctorName
    .split(/[;|\n]+/)
    .map((p) => p.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const cleanedParts: string[] = [];
  for (let part of rawParts) {
    const partNorm = normNoAccents(part);
    if (!partNorm) continue;
    // Loại bỏ chuỗi thực chất là tên cơ sở y tế/phòng khám
    if (
      /^(phong kham|benh vien|trung tam|khoa |p\.?\s*ksk)/i.test(partNorm) ||
      (facilityNorm && (facilityNorm.includes(partNorm) || partNorm.includes(facilityNorm)))
    ) {
      continue;
    }

    // Sửa tiền tố BS lặp: "BS. ThS.BS..." hoặc "BS. Th.S.BS.CKI..." -> "ThS.BS..."
    part = part
      .replace(/\bTh\.S\b\.?/gi, 'ThS.')
      .replace(/\.\./g, '.')
      .replace(/^(?:BS\.?\s+)(?=(?:ThS|TS|PGS|GS|BS|BSCK|Bác\s*sĩ)\b)/i, '')
      .replace(/^BS\.\s*BS\./i, 'BS.')
      .trim();

    if (!part) continue;
    const dupIdx = cleanedParts.findIndex((existing) => areDoctorsCompatible(existing, part));
    if (dupIdx === -1) {
      cleanedParts.push(part);
    } else if (part.length > cleanedParts[dupIdx].length) {
      cleanedParts[dupIdx] = part;
    }
  }

  if (cleanedParts.length === 0) return undefined;
  return cleanedParts
    .map((doc) => {
      if (/^(?:bs|ths|th\.s|ts|pgs|gs|bác\s*sĩ|ktv|cn|ds|đd)\b/i.test(doc)) {
        return doc;
      }
      return `BS. ${doc}`;
    })
    .join('; ');
}

function stripMatchingEventDatePrefix(timeText: string, eventDate?: string): string {
  let text = timeText.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  if (eventDate) {
    const vnDate = formatDateVN(eventDate);
    if (vnDate) {
      text = text
        .replace(new RegExp(`^${vnDate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:lúc\\s*)?`, 'i'), '')
        .replace(new RegExp(`^${eventDate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*(?:lúc\\s*)?`, 'i'), '')
        .trim();
    }
  }
  return text;
}

/**
 * Tách và làm sạch thời gian lấy mẫu / trả kết quả (chỉ hiển thị cho Xét nghiệm / CĐHA / Khám tổng quát)
 */
export function cleanLabTimestampsDisplay(event: HealthEvent): {
  samplingTime?: string;
  reportTime?: string;
} {
  if (event.type === 'prescription' || event.type === 'vaccination') {
    return {};
  }
  const rawSampling = event.labMetadata?.samplingTime?.trim() || '';
  let sampling = rawSampling;
  let report = event.labMetadata?.reportTime?.trim() || '';

  if (sampling) {
    const resultMatch = sampling.match(/c[oó]\s*k[eế]t\s*qu[aả]\s*:\s*(.+)$/i);
    if (resultMatch && !report) {
      report = resultMatch[1].trim();
    }
    sampling = sampling
      .replace(/\s*nh[aậ]n\s*m[aẫ]u\s*:.*$/i, '')
      .replace(/\s*c[oó]\s*k[eế]t\s*qu[aả]\s*:.*$/i, '')
      .trim();
  }

  const cleanSampling = sampling
    ? formatTimeVN(stripMatchingEventDatePrefix(sampling, event.date))
    : '';
  const cleanReport = report
    ? formatTimeVN(stripMatchingEventDatePrefix(report, event.date))
    : '';

  return {
    ...(cleanSampling ? { samplingTime: cleanSampling } : {}),
    ...(cleanReport && cleanReport !== cleanSampling ? { reportTime: cleanReport } : {}),
  };
}

/**
 * Kiểm tra chẩn đoán có phải là mô tả bình thường / hành chính / mảnh vụn không có giá trị bệnh lý
 */
function isNormalOrFragmentDiagnosis(diag: string): boolean {
  const norm = normNoAccents(diag);
  if (!norm) return true;

  // Các kết luận bình thường / âm tính bị đưa nhầm vào danh sách chẩn đoán
  if (
    /^(?:tim khong to|khong ton thuong trong bieu mo hay ung thu|negative for intraepithelial|binh thuong|ket qua binh thuong|chua phat hien bat thuong|chua ghi nhan bat thuong|khong co bat thuong|am tinh|dat yeu cau)\b/.test(
      norm,
    ) ||
    /^(?:chup\s+)?x\s*-?\s*quang\s*(?:nguc|tim\s*phoi|cot\s*song[^:]*)?\s*(?:trong\s*gioi\s*han\s*)?binh\s*thuong\b/.test(
      norm,
    ) ||
    /^(?:dien\s*tam\s*do|ecg)\s*(?:trong\s*gioi\s*han\s*)?binh\s*thuong\b/.test(norm) ||
    /^nhip\s*xoang(?:\s*deu)?(?:\s*,?\s*tan\s*so\s*\d+\s*l\/p(?:h)?)?$/.test(norm)
  ) {
    return true;
  }

  // Mảnh mô tả hình ảnh siêu âm bị cắt rời (chỉ loại mảnh cụt "Phải:/Trái: Đã phẫu thuật", giữ "Vú phải: Đã phẫu thuật")
  if (
    /^(?:phai|trai)\s*:\s*da phau thuat\b/.test(norm) ||
    /^(?:mo vu|u mo vu)\s*:\s*khong dong nhat/.test(norm)
  ) {
    return true;
  }

  return false;
}

function isAdministrativeCheckupDiagnosis(diag: string): boolean {
  const norm = normNoAccents(diag);
  return /^z00(?:\.\d+)?\b/.test(norm) || /^kham suc khoe (?:tong quat|dinh ky)\b/.test(norm);
}

function buildDiagnosisCanonicalTokens(diag: string): {
  icd: string | null;
  coreText: string;
  tokens: Set<string>;
} {
  const standardized = standardizeMedicalSpelling(diag);
  const icd = extractIcdCode(standardized);
  let core = normNoAccents(standardized)
    .replace(/\b[a-z]\d{2}(?:\.\d{1,2})?\b/g, ' ')
    .replace(/^(?:tien\s*can|tien\s*su)\s*:\s*/g, '')
    .replace(/\/ecg\b/g, ' ')
    .replace(/(?:\b|(?<=\d))l\/ph?\b|\blan\/phut\b/g, ' lp')
    .replace(/\b(benh|hoi chung|tinh trang|mac|bi|dang dieu tri|theo doi|vo can|nguyen phat|khong phu thuoc insulin|khong kem bien chung|hon hop|do hoat do|dinh luong)\b/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Quy đồng một số thuật ngữ đồng nghĩa phổ biến
  core = core
    .replace(/\b(?:buou giap keo|nang giap keo)\b/g, 'nang giap keo')
    .replace(/\btang nong do enzyme (?:tranzaminase|transaminase)[^\n]*/g, 'tang men gan');

  const tokens = new Set(core.split(' ').filter((t) => t.length >= 2));
  return { icd, coreText: core, tokens };
}

/**
 * Chắt lọc & khử trùng lặp danh sách Chẩn đoán để hiển thị cô đọng
 */
export function distillDiagnosesForDisplay(diagnoses: string[]): string[] {
  if (!Array.isArray(diagnoses) || diagnoses.length === 0) return [];
  const baseCleaned = cleanAndDeduplicateDiagnoses(diagnoses);
  if (baseCleaned.length === 0) return [];

  // Loại bỏ mô tả bình thường / mảnh vỡ siêu âm trước khi kiểm tra Z00.0
  const withoutNormalFragments = baseCleaned.filter((d) => !isNormalOrFragmentDiagnosis(d));
  const clinicalCount = withoutNormalFragments.filter((d) => !isAdministrativeCheckupDiagnosis(d)).length;

  const filtered = withoutNormalFragments.filter(
    (d) => !(clinicalCount > 0 && isAdministrativeCheckupDiagnosis(d)),
  );
  if (filtered.length === 0) return [];

  // Khử trùng lặp ngữ nghĩa (VD: "Tăng men gan" vs "R74.0", "TI-RADS" vs "TIRADS", "Đái tháo đường đang điều trị" vs "E11")
  const parsed = filtered.map((raw) => ({
    raw,
    ...buildDiagnosisCanonicalTokens(raw),
  }));

  const accepted: typeof parsed = [];

  for (const item of parsed) {
    // Kiểm tra xem item có bị bao trùm bởi item đã nhận không
    const existingMatchIdx = accepted.findIndex((acc) => {
      if (item.icd && acc.icd) {
        if (item.icd === acc.icd) return true;
        const isParentAndVariant =
          (!item.icd.includes('.') && acc.icd.startsWith(`${item.icd}.`)) ||
          (!acc.icd.includes('.') && item.icd.startsWith(`${acc.icd}.`));
        if (
          isParentAndVariant &&
          item.coreText &&
          acc.coreText &&
          (item.coreText === acc.coreText ||
            acc.coreText.includes(item.coreText) ||
            item.coreText.includes(acc.coreText))
        ) {
          return true;
        }
      }
      if (item.coreText && acc.coreText && item.coreText === acc.coreText) return true;
      if (
        item.coreText.length >= 6 &&
        acc.coreText.length >= 6 &&
        (acc.coreText.includes(item.coreText) || item.coreText.includes(acc.coreText))
      ) {
        return true;
      }
      if (item.tokens.size >= 2 && acc.tokens.size >= 2) {
        let shared = 0;
        for (const t of item.tokens) {
          if (acc.tokens.has(t)) shared += 1;
        }
        const minSize = Math.min(item.tokens.size, acc.tokens.size);
        const maxSize = Math.max(item.tokens.size, acc.tokens.size);
        if (shared / minSize >= 0.85 && shared / maxSize >= 0.7) {
          return true;
        }
      }
      return false;
    });

    if (existingMatchIdx !== -1) {
      const existing = accepted[existingMatchIdx];
      // Ưu tiên bản có mã ICD (nếu không quá dài dòng hơn vô lý) hoặc bản cụ thể hơn
      if (item.icd && !existing.icd) {
        accepted[existingMatchIdx] = item;
      } else if (
        Boolean(item.icd) === Boolean(existing.icd) &&
        item.raw.length < existing.raw.length &&
        item.tokens.size >= existing.tokens.size
      ) {
        accepted[existingMatchIdx] = item;
      }
      continue;
    }

    accepted.push(item);
  }

  // Loại bỏ chẩn đoán ghép kiểu "A - B" hoặc "A, B" khi cả A và B đều đã có mặt riêng lẻ trong accepted
  const finalResult = accepted.filter((candidate, idx) => {
    const parts = candidate.raw
      .split(/\s+-\s+|;\s*|,\s*(?=[A-ZĐÀ-Ỹ])/)
      .map((p) => p.trim())
      .filter((p) => p.length >= 4);
    if (parts.length < 2) return true;

    const others = accepted.filter((_, otherIdx) => otherIdx !== idx);
    const allPartsCovered = parts.every((part) => {
      const partSig = buildDiagnosisCanonicalTokens(part);
      return others.some((other) => {
        if (!partSig.coreText || !other.coreText) return false;
        if (other.coreText.includes(partSig.coreText) || partSig.coreText.includes(other.coreText)) {
          return true;
        }
        if (partSig.tokens.size === 0) return false;
        let shared = 0;
        for (const t of partSig.tokens) {
          if (other.tokens.has(t)) shared += 1;
        }
        return shared / partSig.tokens.size >= 0.8;
      });
    });
    return !allPartsCovered;
  });

  return finalResult.map((item) => item.raw);
}

/**
 * Kiểm tra hướng dẫn dùng thuốc (`instructions`) có lặp lại hoàn toàn `dosage + frequency + timing + duration` hay không
 */
function isMedicationInstructionsRedundant(med: Medication): boolean {
  if (!med.instructions || !med.instructions.trim()) return false;
  const structuredCombined = [med.dosage, med.frequency, med.timing, med.duration]
    .filter(Boolean)
    .join(' ');
  if (!structuredCombined.trim()) return false;

  const fillerWords = new Set([
    'uong', 'nho', 'mat', 'boi', 'xit', 'ngam', 'tiem', 'moi', 'ngay', 'lan',
    'trong', 'vao', 'buoi', 'vien', 'giot', 'ong', 'goi', 'duong', 'sau', 'truoc',
  ]);

  const extractCoreTokens = (text: string): Set<string> => {
    const tokens = normNoAccents(text)
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 1 && !fillerWords.has(t));
    return new Set(tokens);
  };

  const instNorm = normNoAccents(med.instructions).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  const structNorm = normNoAccents(structuredCombined).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

  if (!instNorm) return true;
  if (structNorm.includes(instNorm) || instNorm.includes(structNorm)) return true;

  const instTokens = extractCoreTokens(med.instructions);
  const structTokens = extractCoreTokens(structuredCombined);
  if (instTokens.size === 0) return true;

  let covered = 0;
  for (const t of instTokens) {
    if (structTokens.has(t)) covered += 1;
  }
  return covered / instTokens.size >= 0.85;
}

export function distillMedicationsForDisplay(medications: Medication[]): DistilledMedication[] {
  const deduped = cleanAndDeduplicateMedications(medications || []);
  return deduped.map((med) => ({
    ...med,
    showInstructions: Boolean(med.instructions && !isMedicationInstructionsRedundant(med)),
  }));
}

/**
 * Làm sạch tên chỉ số xét nghiệm hiển thị trên chip (giữ ngắn gọn, bỏ tiền tố "Định lượng", "Đo hoạt độ", "[Huyết Thanh]", "*")
 */
export function formatTimelineMetricDisplayName(metric: HealthMetric): string {
  const rawName = (metric.name || '').trim();
  if (!rawName) return '';
  let cleaned = formatFallbackMetricDisplayName(rawName)
    .replace(/^(?:đo\s+hoạt\s+độ|độ\s+lọc)\s+/i, '')
    .trim();
  // Bỏ phần giải thích hóa sinh quá dài trong ngoặc đơn (VD: "(Gama Glutamyl Transferase)"), giữ lại chú thích ngắn như (SG), (Ca), (GPT), (Nhuộm dịch huyết trắng)
  cleaned = cleaned.replace(/\s*\(([^)]{20,})\)/g, (full, inner: string) => {
    if (/nhu[oộ]m|d[iị]ch|n[uướ]c ti[eể]u|c[aặ]n/i.test(inner)) {
      return ` (${inner.trim()})`;
    }
    return '';
  });
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return cleaned || rawName;
}

function buildDisplayMetricDedupKey(metric: HealthMetric): string {
  const stdKey = getHealthMetricStandardKey(metric).replace(/\s+/g, '_');
  const rawKeyNorm = normNoAccents(metric.name || '').replace(/\s+/g, '_');
  if (isKnownCanonicalMetricKey(stdKey)) {
    return `std:${stdKey}`;
  }
  // Loại bỏ ghi chú phương pháp/bệnh phẩm trong ngoặc đơn khi gộp trùng cùng giá trị (VD: TẾ BÀO THƯỢNG BÌ vs TẾ BÀO THƯỢNG BÌ (Nhuộm dịch huyết trắng))
  const stripped = normNoAccents(
    formatFallbackMetricDisplayName(metric.name || '').replace(/\([^)]*\)/g, ' '),
  )
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const valKey = normNoAccents(String(metric.value ?? ''));
  return stripped ? `raw:${stripped}__${valKey}` : `raw:${rawKeyNorm}__${valKey}`;
}

export function distillMetricsForDisplay(metrics: HealthMetric[]): {
  metrics: HealthMetric[];
  metricDisplayNames: Map<HealthMetric, string>;
} {
  if (!Array.isArray(metrics) || metrics.length === 0) {
    return { metrics: [], metricDisplayNames: new Map() };
  }

  const dedupMap = new Map<string, HealthMetric>();
  for (const rawMet of metrics) {
    if (!rawMet || !rawMet.name || !rawMet.name.trim()) continue;
    const met = sanitizeMetricCrossColumnLeak(rawMet);
    const stdKey = getHealthMetricStandardKey(met).replace(/\s+/g, '_');
    const baseKey = buildDisplayMetricDedupKey(met);
    let targetKey = baseKey;
    let existing = dedupMap.get(targetKey);

    if (existing) {
      const isDistinct = areDistinctClinicalTests(existing, met);
      const compatibleUnits = areCompatibleMetricUnits(stdKey, existing.unit || '', met.unit || '');
      if (isDistinct || !compatibleUnits) {
        const unitToken = (normalizeMetricUnitToken(met.unit || '') || 'ALT')
          .toUpperCase()
          .replace(/%/g, 'PCT')
          .replace(/[^A-Z0-9#]+/g, '_')
          .replace(/^_+|_+$/g, '');
        const safeSuffix = isDistinct
          ? normNoAccents(met.name)
              .toUpperCase()
              .replace(/[^A-Z0-9]+/g, '_')
              .replace(/^_+|_+$/g, '')
              .slice(0, 24)
          : '';
        targetKey = safeSuffix ? `${baseKey}__${unitToken || 'ALT'}__${safeSuffix}` : `${baseKey}__${unitToken || 'ALT'}`;
        existing = dedupMap.get(targetKey);
      }
    }

    if (!existing) {
      dedupMap.set(targetKey, met);
    } else {
      // Giữ bản có refRange hoặc tên rõ bối cảnh bệnh phẩm hơn
      const preferNew =
        (!existing.refRange && Boolean(met.refRange)) ||
        (existing.refRange === met.refRange &&
          formatTimelineMetricDisplayName(met).length > formatTimelineMetricDisplayName(existing).length);
      if (preferNew) {
        dedupMap.set(targetKey, {
          ...met,
          refRange: met.refRange || existing.refRange,
          ...(met.needsReview || existing.needsReview
            ? {
                needsReview: Boolean(met.needsReview || existing.needsReview),
                reviewNote: met.reviewNote || existing.reviewNote,
              }
            : {}),
        });
      } else if (!existing.refRange && met.refRange) {
        dedupMap.set(targetKey, { ...existing, refRange: met.refRange });
      }
    }
  }

  const resultMetrics = Array.from(dedupMap.values());
  const metricDisplayNames = new Map<HealthMetric, string>();
  for (const met of resultMetrics) {
    metricDisplayNames.set(met, formatTimelineMetricDisplayName(met));
  }
  return { metrics: resultMetrics, metricDisplayNames };
}

function stripImagingClassificationLegend(text: string): string {
  if (!text) return '';
  return text
    .replace(/\(?\s*Ghi\s*chú\s*:\s*(?:loại|phân\s*loại)\s*(?:TI-RADS|BI-RADS)\s*:[^)]*(?:\)|$)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasImagingMeasurementOrSubsiteDetail(sentence: string): boolean {
  const norm = normNoAccents(sentence);
  if (
    /\b\d+(?:[.,]\d+)?\s*(?:x\s*\d+(?:[.,]\d+)?\s*)?(?:mm|cm|ml|%|l\/p|lan\/phut|mmhg|diem)\b/i.test(norm) ||
    /\bd(?:max)?\s*#?\s*=?\s*\d/i.test(norm) ||
    /\b(?:ef|paps|ti-?rads|bi-?rads|figo|kyoto|boston|paris|jnet)\b/i.test(norm)
  ) {
    return true;
  }
  return /^(?:thuy phai|thuy trai|eo giap|vu phai|vu trai|gan|tui mat|tuy|lach|than phai|than trai|bang quang|tu cung|buong trung|thuc quan|tam vi|phinh vi|than vi|goc bo cong nho|hang vi|mon vi|hanh ta trang|hoi trang|manh trang|dai trang|truc trang|hau mon|hach thuong khu tru|hach co|mo mem)\s*:/i.test(
    norm,
  );
}

function isSentenceNearExactInList(sentence: string, referenceSentences: string[]): boolean {
  const normSeg = normNoAccents(sentence).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!normSeg) return false;
  const segTokens = new Set(tokenizeMeaningful(sentence));

  return referenceSentences.some((ref) => {
    const normRef = normNoAccents(ref).replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!normRef) return false;
    if (normSeg === normRef) return true;

    const maxLen = Math.max(normSeg.length, normRef.length);
    const minLen = Math.min(normSeg.length, normRef.length);
    if (minLen >= 12 && maxLen / minLen <= 1.35 && (normRef.includes(normSeg) || normSeg.includes(normRef))) {
      return true;
    }

    const refTokens = new Set(tokenizeMeaningful(ref));
    if (segTokens.size === 0 || refTokens.size === 0) return false;
    let shared = 0;
    for (const t of segTokens) {
      if (refTokens.has(t)) shared += 1;
    }
    const maxTokens = Math.max(segTokens.size, refTokens.size);
    return shared >= 4 && shared / maxTokens >= 0.85;
  });
}

function deduplicateImagingParagraphSentences(findings: string, conclusion: string): string {
  if (!findings) return '';
  const cleanedRaw = stripImagingClassificationLegend(findings);
  const sentences = cleanedRaw
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((s) => s.trim())
    .filter((s) => {
      if (s.length < 2) return false;
      const sNorm = normNoAccents(s).replace(/\.$/, '').trim();
      return !/^(?:sieu am tuyen giap|sieu am o bung|sieu am doppler tim|khao sat sat)$/.test(sNorm);
    });

  if (sentences.length === 0) return '';

  const conclusionSentences = conclusion
    ? conclusion
        .split(/\n+|(?<=[.!?;])\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    : [];

  const accepted: string[] = [];
  for (const seg of sentences) {
    if (conclusionSentences.length > 0) {
      if (isSentenceNearExactInList(seg, conclusionSentences)) {
        continue;
      }
      if (
        !hasImagingMeasurementOrSubsiteDetail(seg) &&
        conclusionSentences.some((cSeg) => areClausesSemanticallyRedundant(seg, cSeg))
      ) {
        continue;
      }
    }
    const isDup = accepted.some((prev) => {
      if (isSentenceNearExactInList(seg, [prev])) return true;
      if (!hasImagingMeasurementOrSubsiteDetail(seg) && areClausesSemanticallyRedundant(prev, seg)) {
        return true;
      }
      return false;
    });
    if (!isDup) {
      accepted.push(seg);
    }
  }

  if (accepted.length === 0) return '';
  return accepted.join(' ');
}

function getImagingModalityFamily(modality: string): string {
  const norm = normNoAccents(modality);
  if (/\b(ecg|dien tim|dien tam do)\b/.test(norm)) return 'ecg';
  if (/\b(dbt|nhu anh|mammograph|mammogram|x\s*-?\s*quang|xquang)\b/.test(norm)) return 'xray_mammo';
  if (/\b(sieu am|doppler)\b/.test(norm)) return 'ultrasound';
  if (/\b(noi soi)\b/.test(norm)) return 'endoscopy';
  if (/\b(ct|cat lop)\b/.test(norm)) return 'ct';
  if (/\b(mri|cong huong tu)\b/.test(norm)) return 'mri';
  return 'other';
}

function pickPreferredImagingModalityTitle(a: string, b: string, normalizedKey: string): string {
  if (normalizedKey === 'ecg') return 'Điện tâm đồ (ECG)';
  const scoreTitle = (title: string): number => {
    const norm = normNoAccents(title);
    let score = 0;
    if (/\btuyen giap\b/.test(norm)) score += 3;
    if (/\bu tuyen\b/.test(norm)) score -= 2;
    if (/\bbenh ly\b/.test(norm)) score -= 2;
    if (/\[\s*\d*\s*phim\s*\]/.test(norm)) score -= 2;
    if (/\b(1|mot|hai|2)\s*ben\b/.test(norm)) score -= 1;
    if (/^chup\s+/.test(norm)) score -= 0.5;
    if (title.includes('(')) score -= 0.2;
    return score;
  };
  const scoreA = scoreTitle(a);
  const scoreB = scoreTitle(b);
  if (scoreA !== scoreB) return scoreA > scoreB ? a : b;
  return a.length <= b.length ? a : b;
}

function mergeTwoImagingRecords(existing: ImagingResult, incoming: ImagingResult, normalizedKey: string): ImagingResult {
  let mergedFindings = existing.findings || '';
  const findings = incoming.findings || '';
  if (findings && findings !== mergedFindings) {
    if (!mergedFindings) mergedFindings = findings;
    else if (!areClausesSemanticallyRedundant(mergedFindings, findings)) {
      mergedFindings = `${mergedFindings} ${findings}`;
    } else if (findings.length > mergedFindings.length) {
      mergedFindings = findings;
    }
  }
  const conclusion = incoming.conclusion || '';
  const existingConclusion = existing.conclusion || '';
  let mergedConclusion = existingConclusion;
  if (conclusion && conclusion !== existingConclusion) {
    if (!existingConclusion) mergedConclusion = conclusion;
    else if (areClausesSemanticallyRedundant(existingConclusion, conclusion)) {
      mergedConclusion = conclusion.length > existingConclusion.length ? conclusion : existingConclusion;
    } else {
      mergedConclusion = `${existingConclusion}; ${conclusion}`;
    }
  }

  return {
    modality: pickPreferredImagingModalityTitle(existing.modality, incoming.modality, normalizedKey),
    findings: mergedFindings,
    conclusion: mergedConclusion,
  };
}

function isGenericNormalImagingConclusion(text: string): boolean {
  const genericWords = new Set([
    'binh', 'thuong', 'chua', 'ghi', 'nhan', 'phat', 'hien', 'bat',
    'khong', 'co', 'ket', 'qua', 'hinh', 'anh', 'tren', 'phim',
    'tim', 'phoi', 'dien', 'tam', 'do', 'ecg', 'x', 'quang', 'sieu', 'am',
  ]);
  const specificTokens = tokenizeMeaningful(text).filter((t) => !genericWords.has(t));
  return specificTokens.length < 3;
}

function extractImagingAnatomicalRegion(modality: string): string | null {
  const norm = normNoAccents(modality);
  if (/\b(vu|nhu anh|dbt|mammograph)\b/.test(norm)) return 'breast';
  if (/\b(bung|gan|mat|tuy|lach|than|bang quang)\b/.test(norm)) return 'abdomen';
  if (/\b(tuyen giap|giap|vung co|u tuyen)\b/.test(norm)) return 'thyroid_neck';
  if (/\b(nguc|phoi|tim phoi)\b/.test(norm)) return 'chest';
  if (/\b(cot song|that lung|co|khop|goi|vai|xuong)\b/.test(norm)) return 'spine_bone';
  if (/\b(phu khoa|tu cung|buong trung|am dao)\b/.test(norm)) return 'gynecology';
  if (/\b(nao|so|dau)\b/.test(norm)) return 'brain_head';
  if (/\b(da day|thuc quan|ta trang|dai trang|truc trang)\b/.test(norm)) return 'gi_tract';
  return null;
}

export function distillImagingResultsForDisplay(imagingResults?: ImagingResult[]): DistilledImagingResult[] {
  if (!Array.isArray(imagingResults) || imagingResults.length === 0) return [];

  const imgMap = new Map<string, ImagingResult>();
  for (const img of imagingResults) {
    const modality = (img.modality || '').trim();
    const findings = stripImagingClassificationLegend((img.findings || '').trim());
    const conclusion = stripImagingClassificationLegend((img.conclusion || '').trim());
    if (!modality && !findings && !conclusion) continue;

    const key = normalizeModalityKey(modality);
    const candidate: ImagingResult = {
      modality: modality || 'Chẩn đoán hình ảnh',
      findings,
      conclusion,
    };
    const existing = imgMap.get(key);
    if (!existing) {
      imgMap.set(key, candidate);
    } else {
      imgMap.set(key, mergeTwoImagingRecords(existing, candidate, key));
    }
  }

  // Pass 2: Gộp bổ sung các thẻ cùng nhóm kỹ thuật khi cùng vùng giải phẫu HOẶC cùng kết luận bệnh lý cụ thể (không gộp nhầm "Bình thường" giữa 2 vùng khác nhau như Ngực vs Cột sống)
  const semanticMerged: ImagingResult[] = [];
  for (const item of imgMap.values()) {
    const itemFamily = getImagingModalityFamily(item.modality);
    const itemRegion = extractImagingAnatomicalRegion(item.modality);
    const itemSigText = item.conclusion || item.findings || '';

    const matchIdx = semanticMerged.findIndex((acc) => {
      const accFamily = getImagingModalityFamily(acc.modality);
      const compatibleFamily =
        itemFamily === accFamily || itemFamily === 'other' || accFamily === 'other';
      if (!compatibleFamily) return false;

      const accRegion = extractImagingAnatomicalRegion(acc.modality);
      if (itemRegion && accRegion && itemRegion !== accRegion) {
        return false;
      }

      if (acc.conclusion && item.conclusion) {
        if (!areClausesSemanticallyRedundant(acc.conclusion, item.conclusion)) return false;
        const sameExplicitRegion = Boolean(itemRegion && accRegion && itemRegion === accRegion);
        if (sameExplicitRegion) return true;
        return !isGenericNormalImagingConclusion(acc.conclusion) && !isGenericNormalImagingConclusion(item.conclusion);
      }

      const accSigText = acc.conclusion || acc.findings || '';
      if (!itemSigText || !accSigText || !areClausesSemanticallyRedundant(accSigText, itemSigText)) {
        return false;
      }
      const sameExplicitRegion = Boolean(itemRegion && accRegion && itemRegion === accRegion);
      return sameExplicitRegion || (!isGenericNormalImagingConclusion(accSigText) && !isGenericNormalImagingConclusion(itemSigText));
    });

    if (matchIdx === -1) {
      semanticMerged.push(item);
    } else {
      const existing = semanticMerged[matchIdx];
      semanticMerged[matchIdx] = mergeTwoImagingRecords(
        existing,
        item,
        normalizeModalityKey(existing.modality),
      );
    }
  }

  let deduped = semanticMerged;

  // Nếu có card tổng quát kiểu "X-quang" mà đã có các card X-quang chi tiết bao phủ nội dung của nó -> ẩn card tổng quát
  const specificXrays = deduped.filter((item) => {
    const k = normalizeModalityKey(item.modality);
    return (k.startsWith('xquang') && k !== 'xquang') || k === 'nhuanh3d';
  });
  if (specificXrays.length > 0) {
    deduped = deduped.filter((item) => {
      if (normalizeModalityKey(item.modality) !== 'xquang') return true;
      const combinedOtherText = specificXrays
        .map((x) => `${x.modality} ${x.findings} ${x.conclusion}`)
        .join(' ');
      const itemTokens = tokenizeMeaningful(`${item.findings} ${item.conclusion}`);
      if (itemTokens.length === 0) return false;
      const otherNorm = normNoAccents(combinedOtherText);
      const covered = itemTokens.filter((t) => otherNorm.includes(t)).length;
      return covered / itemTokens.length < 0.7;
    });
  }

  const specificUltrasounds = deduped.filter((item) => {
    const k = normalizeModalityKey(item.modality);
    return k.startsWith('sieuam') && k !== 'sieuam' && k !== 'sieuamtongquat';
  });
  if (specificUltrasounds.length > 0) {
    deduped = deduped.filter((item) => {
      const k = normalizeModalityKey(item.modality);
      if (k !== 'sieuam' && k !== 'sieuamtongquat') return true;
      const combinedOtherText = specificUltrasounds
        .map((u) => `${u.modality} ${u.findings} ${u.conclusion}`)
        .join(' ');
      const itemTokens = tokenizeMeaningful(`${item.findings} ${item.conclusion}`);
      if (itemTokens.length === 0) return false;
      const otherNorm = normNoAccents(combinedOtherText);
      const covered = itemTokens.filter((t) => otherNorm.includes(t)).length;
      return covered / itemTokens.length < 0.65;
    });
  }

  return deduped.map((item) => {
    const rawConclusion = stripImagingClassificationLegend(item.conclusion || '');
    const cleanConclusion = deduplicateImagingParagraphSentences(rawConclusion, '');
    const cleanFindings = deduplicateImagingParagraphSentences(item.findings || '', cleanConclusion);
    return {
      modality: item.modality,
      findings: cleanFindings,
      conclusion: cleanConclusion,
    };
  });
}

const NON_MEDICAL_EXTRACTED_KEYS = new Set([
  'ma vach',
  'ma vach don thuoc',
  'barcode',
  'ma ho so',
  'ma hs',
  'ma benh nhan',
  'ma bn',
  'sid',
  'pid',
  'so ho so',
  'so thu tu',
  'stt',
  'so dien thoai',
  'sdt',
  'hotline',
  'website',
  'url',
  'qr code',
  'ma qr',
  'ngay in',
  'gio in',
  'nguoi lap',
  'thu ngan',
  'hoa don',
  'phi kham',
  'gia tien',
  'ghi chu',
  'note',
  'notes',
  'sampling date',
  'ngay lay mau',
  'receiving date',
  'ngay nhan mau',
  'report date',
  'ngay tra ket qua',
  'sampling time',
  'thoi gian lay mau',
  'report time',
  'thoi gian tra ket qua',
  'phong kham',
  'ma so vien',
  'ma lam',
  'ma phieu',
  'so phieu',
  'so benh an',
  'ma xet nghiem',
  'so bhyt',
  'ma bhyt',
  'so bao hiem y te',
  'ma bao hiem',
  'medicare number',
  'cpd accreditation no',
  'cpd accreditation number',
  'consumer medicines information leaflet provided',
  'doi tuong',
  'patient id',
  'patient name',
  'ho ten',
  'dia chi',
  'nhom mau',
  'rhesus factor',
  'phan loai the luc',
  'phan loai suc khoe',
  'phan loai suc khoe chung',
]);

const DEEPDIVE_EXTRA_ADMIN_KEYS = new Set([
  'bac si',
  'bac si kham',
  'bac si chi dinh',
  'bac si doc ket qua',
  'nguoi doc',
  'nguoi thuc hien',
  'nguoi lay mau',
  'doctor',
  'doctor name',
  'khoa',
  'khoa phong',
  'department',
]);

const BILLING_CONSUMABLE_OR_ID_KEY_PATTERN =
  /^(?:vat tu(?: tieu hao)?|tieu hao|dung cu(?: y te)?|bang ke(?: chi phi)?|chi phi|thanh toan|hoa don|bien lai|tam ung|dong chi tra|bhyt(?: chi tra)?|tien (?:kham|cong|thuoc|xet nghiem)|don gia|thanh tien|tong (?:tien|cong|thanh toan)|so luong|ghi chu hanh chinh|quay(?: thu ngan)?|billing|invoice|receipt|payment|consumables?|supplies|medical supplies|technical id|file id|drive file id|source file id|event id|member id|uuid)\b/i;

const CLINICAL_NON_NOISE_EXTRACTED_KEYS = new Set([
  'nhom mau',
  'rhesus factor',
  'phan loai the luc',
  'phan loai suc khoe',
  'phan loai suc khoe chung',
]);

export function isBillingOrTechnicalNoiseKey(rawKey: string): boolean {
  const normKey = normalizeExtractedFieldKey(rawKey);
  if (!normKey) return false;
  if (
    CLINICAL_NON_NOISE_EXTRACTED_KEYS.has(normKey) ||
    isPathologyExtractedKey(rawKey) ||
    isClinicalProcedureOrDiagnosisExtractedKey(rawKey)
  ) {
    return false;
  }
  return (
    NON_MEDICAL_EXTRACTED_KEYS.has(normKey) ||
    CLINICAL_DISPLAY_EXTRA_ADMIN_KEYS.has(normKey) ||
    BILLING_CONSUMABLE_OR_ID_KEY_PATTERN.test(normKey) ||
    /(?:chi phi|thanh toan|hoa don|bien lai|vat tu tieu hao|tieu hao|dong chi tra|file id|drive id|event id)/i.test(normKey)
  );
}

export function stripClinicalTextNoise(rawText?: string, maxLength?: number): string {
  if (!rawText || typeof rawText !== 'string') return '';
  const withoutIds = rawText
    .replace(/\[[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\]/gi, ' ')
    .replace(/\b(?:SID|PID|driveFileId|sourceFileId|localFileId|eventId|memberId|profileFileId)\s*[:=#-]\s*[A-Za-z0-9._-]{4,}/gi, ' ')
    .replace(/\b(?:event|evt|member|local|source|drive|profile)_[a-z0-9_-]{6,}\b/gi, ' ');

  const segments = withoutIds
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((segment) => segment.trim())
    .filter(Boolean)
    .filter((segment) => {
      const norm = normNoAccents(segment);
      if (!norm) return false;
      if (
        /(?:\bvat tu tieu hao\b|\bbom kim tiem\b|\bgang tay y te\b|\bbong con\b|\bday truyen\b|\bkim luon\b|\bong nghiem edta\b|\bbang ke chi phi\b|\btien cong kham\b|\btong thanh toan\b|\bbien lai thu phi\b|\bbien lai thanh toan\b|\bthanh toan tai quay\b|\bquay thu ngan\b|\bbhyt dong chi tra\b|\bdong chi tra\b|\bthanh tien\b|\bdon gia\b|\bmang theo bien lai\b|\bthe bhyt khi tai kham\b)/i.test(
          norm,
        )
      ) {
        return false;
      }
      if (
        /\b\d{1,3}(?:[.,]\d{3})+\s*(?:d|vnd)\b/i.test(norm) &&
        /(?:kham|phi|tien|thu|thanh toan|tong|x\s*\d+|ong|bom|gang|bong|day|kim)/i.test(norm)
      ) {
        return false;
      }
      return true;
    });

  const joined = segments.join(' ').replace(/\s+/g, ' ').trim();
  if (!maxLength || joined.length <= maxLength) return joined;
  const sliced = joined.slice(0, maxLength);
  const boundary = Math.max(sliced.lastIndexOf('. '), sliced.lastIndexOf('; '), sliced.lastIndexOf(', '));
  return (boundary > maxLength * 0.6 ? sliced.slice(0, boundary) : sliced).trim();
}

const CLINICAL_DISPLAY_EXTRA_ADMIN_KEYS = new Set([
  'para',
  'doi tuong group',
  'lis barcode',
  'ma bn id',
  'so nhap vien',
  'so luu tru',
]);

const PATHOLOGY_KEYS = new Set([
  'grossDescription',
  'microscopicDescription',
  'pathologicalDiagnosis',
  'immunohistochemistry',
  'surgicalMargins',
  'margins',
  'lymphNodes',
  'histologicalType',
  'histologicalGrade',
  'tumorSize',
  'invasionDepth',
  'stainingMethod',
  'siteOfBiopsy',
]);

const PATHOLOGY_NORMALIZED_BASE_KEYS = new Set([
  'gross description',
  'microscopic description',
  'pathological diagnosis',
  'pathological conclusion',
  'pathology conclusion',
  'pathology result',
  'immunohistochemistry',
  'surgical margins',
  'margins',
  'lymph nodes',
  'histological type',
  'histological grade',
  'tumor size',
  'invasion depth',
  'staining method',
  'site of biopsy',
  'biopsy site',
  'pathcode',
  'path code',
  'ma giai phau benh',
  'ma so lame',
  'ma lame',
  'vi tri sinh thiet',
  'vi tri lay mau',
  'vi tri lay mau sinh thiet',
  'benh pham duoc lay tu',
  'phuong phap nhuom',
  'nhan xet dai the',
  'mo ta dai the',
  'dai the',
  'nhan xet vi the',
  'mo ta vi the',
  'vi the',
  'ket luan giai phau benh',
  'ket qua giai phau benh',
  'chan doan giai phau benh',
  'ket luan mo benh hoc',
  'ket qua mo benh hoc',
  'chan doan mo benh hoc',
  'giai phau benh',
  'mo benh hoc',
  'hoa mo mien dich',
  'ihc',
  'dien cat',
  'tinh trang dien cat',
  'ria phau thuat',
  'hach bach huyet',
  'phan loai mo hoc',
  'do mo hoc',
  'kich thuoc u',
  'do xam lan',
]);

const PATHOLOGY_NARRATIVE_BASE_KEYS = new Set([
  'gross description',
  'microscopic description',
  'pathological diagnosis',
  'pathological conclusion',
  'pathology conclusion',
  'pathology result',
  'conclusion',
  'immunohistochemistry',
  'clinical history',
  'nhan xet dai the',
  'mo ta dai the',
  'nhan xet vi the',
  'mo ta vi the',
  'ket luan giai phau benh',
  'ket qua giai phau benh',
  'chan doan giai phau benh',
  'ket luan mo benh hoc',
  'ket qua mo benh hoc',
  'chan doan mo benh hoc',
  'hoa mo mien dich',
  'ket luan',
]);

function normalizeExtractedFieldKey(rawKey: string): string {
  return normNoAccents(rawKey.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripKeySpecimenAnnotation(normKey: string): string {
  return normKey
    .replace(/\s*(?:\([^)]*\)|\[[^\]]*\])\s*$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isPathologyExtractedKey(rawKey: string): boolean {
  if (PATHOLOGY_KEYS.has(rawKey)) return true;
  const normKey = normalizeExtractedFieldKey(rawKey);
  if (!normKey) return false;
  const baseKey = stripKeySpecimenAnnotation(normKey);
  if (PATHOLOGY_NORMALIZED_BASE_KEYS.has(normKey) || PATHOLOGY_NORMALIZED_BASE_KEYS.has(baseKey)) {
    return true;
  }
  return /\b(?:sinh thiet|giai phau benh|mo benh hoc|te bao hoc|choc hut te bao|fna|pap smear|biopsy|histopatholog|cytolog|pathcode|ma so lame)\b/i.test(
    baseKey,
  );
}

export function hasPathologyExtractedData(
  extractedData?: Record<string, JsonValue> | null,
): boolean {
  if (!extractedData || typeof extractedData !== 'object' || Array.isArray(extractedData)) {
    return false;
  }
  return Object.entries(extractedData).some(([rawKey, value]) => {
    if (value === null || value === undefined) return false;
    const strVal = typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
    if (!strVal) return false;
    const normKey = normalizeExtractedFieldKey(rawKey);
    if (NON_MEDICAL_EXTRACTED_KEYS.has(normKey)) return false;
    return isPathologyExtractedKey(rawKey);
  });
}

const EXTRACTED_FIELD_DISPLAY_OVERRIDES: Record<string, string> = {
  'bowel preparation score': 'Điểm làm sạch đại tràng (Boston)',
  bowelpreparationscore: 'Điểm làm sạch đại tràng (Boston)',
  'path code': 'Mã giải phẫu bệnh (PathCode)',
  pathcode: 'Mã giải phẫu bệnh (PathCode)',
};

function isClinicalProcedureOrDiagnosisExtractedKey(rawKey: string): boolean {
  const normKey = normalizeExtractedFieldKey(rawKey);
  if (!normKey) return false;
  const baseKey = stripKeySpecimenAnnotation(normKey);
  return (
    baseKey === 'phau thuat' ||
    baseKey === 'thu thuat' ||
    baseKey === 'surgery' ||
    baseKey === 'procedure' ||
    baseKey === 'chan doan lam sang' ||
    baseKey === 'clinical diagnosis' ||
    /\b(?:phau thuat|thu thuat|surgical|procedure|chan doan lam sang)\b/i.test(baseKey)
  );
}

function extractFilteredExtractedFields(
  event: HealthEvent,
  options?: { includeDeepDiveAdminDrops?: boolean; extraRedundancyCorpus?: string },
): { fields: DistilledExtractedField[]; hasPathology: boolean; hasClinicalProcedure: boolean } {
  if (!event.extractedData || typeof event.extractedData !== 'object') {
    return { fields: [], hasPathology: false, hasClinicalProcedure: false };
  }

  const imagingCombined = [
    ...(event.imagingResults || []).map((img) => `${img.findings || ''} ${img.conclusion || ''}`),
    options?.extraRedundancyCorpus || '',
  ]
    .filter(Boolean)
    .join(' ');
  const narrativeKeys = new Set([
    'grossDescription',
    'microscopicDescription',
    'pathologicalDiagnosis',
    'conclusion',
    'immunohistochemistry',
    'clinicalHistory',
  ]);

  let hasPathology = false;
  let hasClinicalProcedure = false;
  const fields: DistilledExtractedField[] = [];
  const seenKeyValPairs = new Set<string>();

  for (const [rawKey, value] of Object.entries(event.extractedData)) {
    if (value === null || value === undefined) continue;
    const strVal = typeof value === 'object' ? JSON.stringify(value) : String(value).trim();
    if (!strVal) continue;

    const normKey = normalizeExtractedFieldKey(rawKey);
    const baseKey = stripKeySpecimenAnnotation(normKey);

    if (
      NON_MEDICAL_EXTRACTED_KEYS.has(normKey) ||
      CLINICAL_DISPLAY_EXTRA_ADMIN_KEYS.has(normKey) ||
      /^doi tuong\b/.test(normKey) ||
      /^ma bn\b/.test(normKey)
    ) {
      continue;
    }
    if (options?.includeDeepDiveAdminDrops && (DEEPDIVE_EXTRA_ADMIN_KEYS.has(normKey) || isBillingOrTechnicalNoiseKey(rawKey))) {
      continue;
    }
    // Bỏ qua giá trị chỉ là URL / số điện thoại / mã vạch thuần số >= 6 chữ số
    if (/^https?:\/\//i.test(strVal) || /^\d{6,}$/.test(strVal)) continue;

    const canonicalFieldKey = normKey
      .replace(/\b(?:bi|mac|ve|co)\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const dedupSig = `${canonicalFieldKey}::${normNoAccents(strVal)}`;
    if (seenKeyValPairs.has(dedupSig)) {
      continue;
    }
    seenKeyValPairs.add(dedupSig);

    const isPathology = isPathologyExtractedKey(rawKey);
    const isClinicalProcedure = isClinicalProcedureOrDiagnosisExtractedKey(rawKey);

    // Không bao giờ ẩn trường giải phẫu bệnh, chỉ định sinh thiết hay phẫu thuật/thủ thuật do trùng từ với kết luận hình ảnh
    if (
      !isPathology &&
      !isClinicalProcedure &&
      imagingCombined &&
      strVal.length >= 12 &&
      isClauseRedundantWithReference(strVal, imagingCombined)
    ) {
      continue;
    }

    if (isPathology) {
      hasPathology = true;
    }
    if (isClinicalProcedure) {
      hasClinicalProcedure = true;
    }

    const compactKey = normKey.replace(/\s+/g, '');
    const overrideLabel =
      EXTRACTED_FIELD_DISPLAY_OVERRIDES[normKey] || EXTRACTED_FIELD_DISPLAY_OVERRIDES[compactKey];

    const isNarrativePathology =
      narrativeKeys.has(rawKey) ||
      PATHOLOGY_NARRATIVE_BASE_KEYS.has(normKey) ||
      PATHOLOGY_NARRATIVE_BASE_KEYS.has(baseKey) ||
      /\b(?:ket qua sinh thiet|ket qua choc hut|nhan xet dai the|nhan xet vi the|ket luan giai phau|ket luan mo benh)\b/.test(
        baseKey,
      );

    fields.push({
      key: rawKey,
      ...(overrideLabel ? { label: overrideLabel } : {}),
      value,
      isNarrative: isNarrativePathology || strVal.length > 70 || strVal.includes('\n'),
    });
  }

  return { fields, hasPathology, hasClinicalProcedure };
}

export function distillExtractedDataForDisplay(
  event: HealthEvent,
): { fields: DistilledExtractedField[]; sectionTitle: string } {
  const { fields, hasPathology, hasClinicalProcedure } = extractFilteredExtractedFields(event);

  if (fields.length === 0 || (!hasPathology && !hasClinicalProcedure)) {
    return {
      fields: [],
      sectionTitle: '',
    };
  }

  return {
    fields,
    sectionTitle: hasPathology ? 'Chi tiết giải phẫu bệnh:' : 'Thông tin thủ thuật & lâm sàng:',
  };
}

/**
 * Chắt lọc `extractedData` cho AI 4 lớp: loại bỏ trường hành chính/lặp nội dung nhưng giữ đầy đủ giải phẫu bệnh và chỉ số lâm sàng chuyên sâu.
 */
export function distillMedicalExtractedDataForDeepDive(
  event: HealthEvent,
  extraRedundancyCorpus = '',
): Record<string, JsonValue> | undefined {
  const { fields } = extractFilteredExtractedFields(event, {
    includeDeepDiveAdminDrops: true,
    extraRedundancyCorpus,
  });
  if (fields.length === 0) return undefined;
  const result: Record<string, JsonValue> = {};
  for (const field of fields) {
    result[field.key] = field.value;
  }
  return result;
}

/**
 * Các mẫu câu hành chính / tuyên bố miễn trừ trách nhiệm phòng xét nghiệm / chân trang đơn thuốc
 * không có giá trị tra cứu y khoa đối với bệnh nhân trên tab Hồ sơ.
 */
const BOILERPLATE_SENTENCE_PATTERNS: RegExp[] = [
  /ket qua (?:xet nghiem )?phu thuoc vao (?:mau|chat luong)/i,
  /(?:ket qua )?xet nghiem la cong cu (?:de )?(?:giup|ho tro)?\s*chan doan/i,
  /can than trong khi dien giai/i,
  /mau lap lai duoc chap nhan theo yeu cau/i,
  /thoi gian tra ket qua co the bi anh huong/i,
  /chung toi rat tiec ve su bat tien nay/i,
  /ket qua co the khac nhau giua cac phong xet nghiem/i,
  /ket qua chi co gia tri tren mau xet nghiem tuong ung/i,
  /mau benh pham (?:tuong ung )?duoc luu tru/i,
  /ket qua in dam nam ngoai nguong/i,
  /nam trong\/?ngoai nguong tham chieu/i,
  /yeu cau gap bac si chi dinh/i,
  /de nghi mang ket qua den gap bac si/i,
  /cac chi so huyet hoc va dong mau nam trong gioi han binh thuong/i,
  /ket qua xet nghiem tong phan tich te bao mau ngoai vi va dong mau nam trong gioi han binh thuong/i,
  /chung nhan iso\s*15189/i,
  /dat chuan iso\s*15189/i,
  /xet nghiem duoc thuc hien tai .+ ngay/i,
  /^ket qua xet nghiem (?:huyet hoc|sinh hoa|mien dich|nuoc tieu|va tong phan tich)/i,
  /tra cuu ho so suc khoe thong qua website/i,
  /https?:\/\/\S+/i,
  /quet\s*(?:ma\s*)?qr(?:\s*code)?/i,
  /dat lich hen qua tong dai/i,
  /dien thoai\s*[\d\s.]+\s*de dat lich/i,
  /khong tu y mua thuoc su dung them/i,
  /mang theo don thuoc nay/i,
  /khi tai kham nho mang theo/i,
  /mang theo ket qua nay cho lan kham sau/i,
  /mang theo cac ket qua de doi chieu/i,
  /(?:vui long )?mang theo (?:tat ca )?(?:phim chup cu|phim cu|ket qua nay)/i,
  /benh vien khong chiu trach nhiem/i,
  /quy khach(?: hang)? vui long dat hen/i,
  /bo phan cham soc khach hang/i,
  /^cap toa cho ve(?:\s*\+\s*tu van che do dinh duong)?\.?$/i,
  /^uong thuoc theo toa\.?$/i,
  /^kham va tu van ket qua\s*[-–]?\s*khong toa\.?$/i,
  /^kham suc khoe tong quat\.?$/i,
  /^(?:theo|according to)\s*(?:acr\s*)?(?:ti-?rads|bi-?rads)[^.]*\.?$/i,
  /^\((?:theo|according to)\s*(?:acr\s*)?(?:ti-?rads|bi-?rads)[^)]*\)\.?$/i,
  /ten bo hoac me cua tre/i,
  /doi voi tre duoi 72 thang tuoi/i,
  /don thuoc co gia tri mua trong vong/i,
  /benh nhan khong dung lai don thuoc nay/i,
  /^da giao thuoc\.?$/i,
  /^ket qua binh thuong\.?$/i,
  /^ma ho so\s*:/i,
  /^doc ket qua tu cac phieu kham/i,
  /^ho so kham suc khoe dinh ky/i,
  /^don thuoc dinh ky dieu tri\b/i,
  /the immunisation administration statement/i,
  /developed in electronic format by medadvisor/i,
  /medadvisor accepts no liability/i,
  /practice guidelines for the provision of immunisation services/i,
  /while reasonable care has been taken/i,
  /dinh kem phieu nay vao so tiem chung/i,
  /neu can ho tro.*vui long lien he/i,
  /hotropacs@/i,
  /hoac so hotline\s*\d+/i,
  /su can thiep cua haemoglobinopathies/i,
  /tren tosoh g11/i,
  /eag la uoc luong glucose mau trung binh/i,
  /egfr\s*\(?ty le loc cau than uoc tinh\)?\s*la mot phuong phap khong xam lan/i,
  /theo doi xu huong hba1c de kiem soat benh tieu duong tot hon/i,
];

function isMedicalBoilerplateSentence(sentence: string): boolean {
  const norm = normNoAccents(sentence);
  if (!norm || norm.length < 3) return true;
  if (/^[-–—.*•]+$/.test(norm)) return true;
  return BOILERPLATE_SENTENCE_PATTERNS.some((re) => re.test(norm));
}

function splitTextIntoClinicalSentences(text?: string): string[] {
  if (!text || typeof text !== 'string') return [];
  const ABBR_DOT = '\uE000';
  const ELLIPSIS_TOKEN = '\uE001';
  const preCleaned = text
    // Nối lại lỗi ngắt dòng sau chữ viết tắt "P.\nKSK" hoặc "BS.\n"
    .replace(/\b(P|PK|BS|ThS|TS|PGS|GS|BSCK|BSCKI|BSCKII|TP|BV)\.\s*\n+\s*/gi, '$1. ')
    // Bỏ phần placeholder trống như ", Thang điểm đau: --"
    .replace(/,?\s*Thang\s*điểm\s*đau\s*:\s*[-–—]+/gi, '')
    // Bảo vệ dấu ba chấm ("...", "…") khỏi bị tách thành mảnh câu cụt
    .replace(/\.{2,}|…/g, ELLIPSIS_TOKEN)
    // Bảo vệ dấu chấm sau chữ viết tắt khỏi bị tách nhầm thành hết câu
    .replace(/\b(P|PK|BS|ThS|TS|PGS|GS|BSCK|BSCKI|BSCKII|DS|ĐD|CN|KTV|TP|BV|Q)\.(?=\s)/gi, `$1${ABBR_DOT}`);
  return preCleaned
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((s) =>
      s
        .replace(new RegExp(ABBR_DOT, 'g'), '.')
        .replace(new RegExp(ELLIPSIS_TOKEN, 'g'), '...')
        .trim()
        .replace(/^[-*•+]\s*/, '')
        .replace(/^\(\d+\)\s*/, '')
        .replace(/^\d+[\.\/\)]\s*/, '')
        .trim(),
    )
    .filter((s) => s.length >= 3);
}

function isFollowUpAppointmentSentence(sentence: string): boolean {
  const norm = normNoAccents(sentence);
  // Các câu cảnh báo dấu hiệu nguy hiểm ("Tái khám ngay khi đau bụng, sốt, nôn ói...") KHÔNG phải lịch hẹn hành chính
  if (
    /\b(?:ngay khi|dau hieu bat thuong|trieu chung bat thuong|dau bung|non oi|sot|tieu chay|kho tho|chay mau)\b/.test(
      norm,
    )
  ) {
    return false;
  }
  return /^(?:hen )?tai kham\b/.test(norm) || /^kham (?:kiem tra )?lai\b/.test(norm);
}

function hasSpecificLocationOrDoctorInfo(sentence: string): boolean {
  const norm = normNoAccents(sentence);
  return /(?:phong|tang|khoa|pk|bs|bac si|chuyen khoa|sau \d+)/i.test(norm);
}

export function distillGuidanceForDisplay(
  event: HealthEvent,
  extractedFields: DistilledExtractedField[],
): {
  advice?: string;
  recommendations: string[];
  notes?: string;
  followUpText?: string;
} {
  const acceptedClauses: string[] = [];

  // Đưa các nội dung đã hiển thị ở extractedFields hoặc chẩn đoán hình ảnh vào danh sách tham chiếu để không lặp lại ở Ghi chú / Khuyến nghị
  const imagingConclusionCorpus = (event.imagingResults || [])
    .map((img) => img.conclusion || '')
    .filter(Boolean)
    .join(' ');
  const alreadyDisplayedCorpus = [
    ...(event.imagingResults || []).map((img) => `${img.findings || ''} ${img.conclusion || ''}`),
    ...extractedFields.map((f) => (typeof f.value === 'string' ? f.value : '')),
  ]
    .filter(Boolean)
    .join(' ');

  let followUpRoomDetail = '';

  const tryAcceptSentence = (rawSentence: string, allowFollowUpExtraction = true): string | null => {
    const clean = rawSentence.trim().replace(/[;,]$/, '').trim();
    if (!clean || isMedicalBoilerplateSentence(clean)) return null;

    // Nếu đã có event.nextFollowUp, gom thông tin phòng khám/giờ hẹn vào dòng Hẹn tái khám duy nhất thay vì lặp lại 3-4 nơi
    if (event.nextFollowUp && isFollowUpAppointmentSentence(clean)) {
      if (allowFollowUpExtraction && hasSpecificLocationOrDoctorInfo(clean)) {
        const detail = clean
          .replace(/^(?:hẹn\s*)?tái\s*khám\s*(?:định\s*kỳ\s*)?[:\-–]?\s*/i, '')
          .replace(/\.$/, '')
          .trim();
        if (detail && detail.length > followUpRoomDetail.length && !/^theo lịch hẹn$/i.test(detail)) {
          followUpRoomDetail = detail;
        }
      }
      const norm = normNoAccents(clean);
      // Nếu chỉ là câu chung chung ("Hẹn tái khám định kỳ sáng...", "Tái khám ngày 04/12/2026") không kèm xét nghiệm/thủ thuật -> bỏ khỏi Lời dặn/Ghi chú
      if (
        !/(?:xet nghiem|giai phau benh|lay ket qua|noi soi|sieu am|chuyen khoa|sau \d+ (?:tuan|thang))/i.test(
          norm,
        )
      ) {
        return null;
      }
    }

    const cleanNorm = normNoAccents(clean);
    if (
      /^(?:den kham lai|tai kham)(?: theo lich| ngay)? khi co (?:dau hieu|trieu chung) bat thuong\.?$/i.test(
        cleanNorm,
      ) &&
      acceptedClauses.some((prev) =>
        /\b(?:dau hieu bat thuong|trieu chung bat thuong|dau bung|non oi|sot|kho tho|chay mau)\b/.test(
          normNoAccents(prev),
        ),
      )
    ) {
      return null;
    }

    const cleanTokens = tokenizeMeaningful(clean).length;
    if (
      acceptedClauses.some((existing) => {
        if (isClauseRedundantWithReference(clean, existing)) return true;
        const existingTokens = tokenizeMeaningful(existing).length;
        return cleanTokens <= existingTokens * 1.25 && areClausesSemanticallyRedundant(existing, clean);
      })
    ) {
      return null;
    }

    if (acceptedClauses.length >= 2 && cleanTokens >= 4) {
      const combinedAccepted = acceptedClauses.join(' ');
      if (
        !hasConflictingSideOrNumericTokens(cleanNorm, normNoAccents(combinedAccepted)) &&
        isClauseRedundantWithReference(clean, combinedAccepted)
      ) {
        return null;
      }
    }

    acceptedClauses.push(clean);
    return /[.!?]$/.test(clean) ? clean : `${clean}.`;
  };

  // 1. Chắt lọc Lời dặn (advice)
  const adviceSentences = splitTextIntoClinicalSentences(event.advice);
  const keptAdvice: string[] = [];
  for (const s of adviceSentences) {
    const accepted = tryAcceptSentence(s);
    if (accepted) keptAdvice.push(accepted);
  }

  // 2. Chắt lọc Khuyến nghị & theo dõi (recommendations)
  const keptRecommendations: string[] = [];
  for (const rec of event.recommendations || []) {
    const subSentences = splitTextIntoClinicalSentences(rec);
    const keptParts: string[] = [];
    for (const sub of subSentences) {
      if (
        imagingConclusionCorpus &&
        sub.length >= 10 &&
        isClauseRedundantWithReference(sub, imagingConclusionCorpus)
      ) {
        continue;
      }
      const accepted = tryAcceptSentence(sub);
      if (accepted) keptParts.push(accepted);
    }
    if (keptParts.length > 0) {
      keptRecommendations.push(keptParts.join(' '));
    }
  }

  // 3. Chắt lọc Ghi chú (notes)
  const noteSentences = splitTextIntoClinicalSentences(event.notes);
  const keptNotes: string[] = [];
  for (const s of noteSentences) {
    if (
      alreadyDisplayedCorpus &&
      s.length >= 12 &&
      isClauseRedundantWithReference(s, alreadyDisplayedCorpus)
    ) {
      continue;
    }
    const accepted = tryAcceptSentence(s);
    if (accepted) keptNotes.push(accepted);
  }

  let followUpText: string | undefined;
  if (event.nextFollowUp) {
    const formattedDate = formatDateVN(event.nextFollowUp);
    if (followUpRoomDetail) {
      const cleanedDetail = followUpRoomDetail
        .replace(new RegExp(formattedDate.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '')
        .replace(/^\s*[-–:,]\s*/, '')
        .replace(/\s+/g, ' ')
        .trim();
      followUpText = cleanedDetail ? `${formattedDate} (${cleanedDetail})` : formattedDate;
    } else {
      followUpText = formattedDate;
    }
  }

  return {
    advice: keptAdvice.length > 0 ? keptAdvice.join('\n') : undefined,
    recommendations: keptRecommendations,
    notes: keptNotes.length > 0 ? keptNotes.join(' ') : undefined,
    followUpText,
  };
}

/**
 * Cơ chế chắt lọc toàn diện một sự kiện y tế để hiển thị lên tab Hồ sơ:
 * KHÔNG làm thay đổi dữ liệu gốc trong JSON thành viên, chỉ tạo bản hiển thị cô đọng, sạch trùng lặp và giàu giá trị y khoa.
 */
export function distillHealthEventForDisplay(event: HealthEvent): DistilledTimelineEvent {
  const facility = cleanFacilityDisplay(event.facility);
  const doctorName = cleanDoctorNameDisplay(event.doctorName, facility);
  const { samplingTime, reportTime } = cleanLabTimestampsDisplay(event);
  const diagnoses = distillDiagnosesForDisplay(event.diagnoses || []);
  const medications = distillMedicationsForDisplay(event.medications || []);
  const { metrics, metricDisplayNames } = distillMetricsForDisplay(event.metrics || []);
  const imagingResults = distillImagingResultsForDisplay(event.imagingResults);
  const { fields: extractedFields, sectionTitle: extractedSectionTitle } =
    distillExtractedDataForDisplay(event);
  const { advice, recommendations, notes, followUpText } = distillGuidanceForDisplay(
    event,
    extractedFields,
  );

  return {
    facility,
    doctorName,
    samplingTime,
    reportTime,
    diagnoses,
    medications,
    metrics,
    metricDisplayNames,
    imagingResults,
    extractedFields,
    extractedSectionTitle,
    advice,
    recommendations,
    notes,
    followUpText,
  };
}
