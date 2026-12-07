import type {
  FamilyMember,
  HealthEvent,
  HealthMetric,
  HealthProfile,
  HealthSource,
  ImagingResult,
  JsonValue,
  LabMetadata,
  Medication,
  PatientMetadata,
  VaccinationRecord,
  VitalsSnapshot,
} from '../types';
import { cleanHospitalizationRecord } from './healthEventType';
import {
  areCompatibleMetricUnits,
  extractSplitRecoveredMetrics,
  isAllowedSecondaryMetricUnit,
  normalizeMetricUnitToken,
  sanitizeMetricCrossColumnLeak,
  standardizeMetricKey,
} from './healthRecordService';
import { sanitizeOcrPatientName } from './ocrSubjectRouting';

/**
 * Tính mã băm SHA-256 của tệp để định danh nội dung chính xác
 */
export async function computeFileFingerprint(file: Blob | File): Promise<{ hash: string; size: number }> {
  const size = file.size;
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buffer = await file.arrayBuffer();
      const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
      const hashArray = Array.from(new Uint8Array(hashBuffer));
      const hash = hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
      return { hash, size };
    }
  } catch (err) {
    console.warn('[Deduplication] Không thể tính SHA-256 bằng crypto.subtle:', err);
  }

  // Fallback: Tạo fingerprint kết hợp kích thước và tên tệp
  const name = 'name' in file ? (file as File).name : 'blob';
  return { hash: `fallback_${name}_${size}`, size };
}


/**
 * Bỏ dấu tiếng Việt để so sánh chuỗi regex mạnh mẽ hơn
 */
export function removeVietnameseAccents(str: string): string {
  if (!str) return '';
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D');
}

/**
 * Chuẩn hóa chuỗi văn bản y tế tiếng Việt để so sánh chính xác
 */
export function normalizeMedicalText(text: string): string {
  if (!text) return '';
  return text
    .trim()
    .toLowerCase()
    .normalize('NFC')
    .replace(/[.,:;!?"'()[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Chuẩn hóa tên thuốc (loại bỏ liều lượng nếu gắn liền, chuẩn hóa viết thường)
 */
export function normalizeMedicationName(name: string): string {
  if (!name) return '';
  let normalized = normalizeMedicalText(name);
  // Loại bỏ các tiền tố số thứ tự: 1., 1/, Thuốc 1:, Thuốc: (không bỏ chữ Thuốc đứng độc lập như Thuốc A)
  normalized = normalized.replace(/^\s*(?:(?:\d+|[ivx]+)[\.\/\)\-:]|\bthuốc\s*\d+[:\.\-]?|\bthuốc\s*[:\-])\s*/i, '');
  // Loại bỏ liều lượng kết hợp (VD: 50mg + 1000mg, 50/1000, 10mg + 20mg, 50/850mg)
  normalized = normalized.replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)?\s*[\/+\-x]\s*\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)?\b/gi, ' ');
  normalized = normalized.replace(/\b\d+\s*\/\s*\d+\b/g, ' ');
  // Loại bỏ các hậu tố liều thông dụng như 5mg, 500mg, 10ml, 1g, 0.1%...
  normalized = normalized.replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)\b/gi, ' ');
  // Loại bỏ các ký tự dấu toán học hoặc nối còn sót lại ở cuối chuỗi (+, /, -)
  normalized = normalized.replace(/[\/+\-·,.;]+(?:\s+|$)/g, ' ');
  return normalized.replace(/\s+/g, ' ').trim();
}

/**
 * Trích xuất các token định danh cốt lõi của thuốc (hoạt chất và biệt dược)
 * Loại bỏ tiền tố số thứ tự, hậu tố liều lượng phức hợp, đơn vị, dung tích, phần trăm
 * Sắp xếp các token hoạt chất để "A + B" trùng "B + A"
 */
function extractMedicationSignature(name: string): {
  activeTokens: string[];
  brandTokens: string[];
  activeKey: string;
  brandKey: string;
} {
  if (!name || typeof name !== 'string') {
    return { activeTokens: [], brandTokens: [], activeKey: '', brandKey: '' };
  }

  // 1. Loại bỏ số thứ tự đầu dòng: "1. ", "1/ ", "1) ", "Thuốc 1: ", v.v.
  const cleaned = name.replace(
    /^\s*(?:(?:\d+|[ivx]+)[\.\/\)\-:]|\bthuốc\s*\d+[:\.\-]?|\bthuốc\s*[:\-])\s*/i,
    '',
  );

  // 2. Tách phần trong ngoặc (biệt dược thường nằm trong ngoặc như "(VASITIMB 10/20MG)")
  const brandMatches = cleaned.match(/\(([^)]+)\)/g) || [];
  const brandTexts = brandMatches.map((m) => m.replace(/[()]/g, ' '));
  let mainText = cleaned.replace(/\(([^)]+)\)/g, ' ');

  // 3. Loại bỏ liều lượng và con số/đơn vị
  const stripDosagePatterns = (text: string): string => {
    return text
      .replace(
        /\b\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)?\s*[\/+\-x]\s*\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)?\b/gi,
        ' ',
      )
      .replace(/\b\d+\s*\/\s*\d+(?:mg|g)?\b/gi, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai|lo|hop)\b/gi, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*%/g, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\s*(?:ml|l)\b/gi, ' ')
      .replace(/\b\d+(?:[.,]\d+)?\b/g, ' ');
  };

  mainText = stripDosagePatterns(mainText);
  const brandCombined = stripDosagePatterns(brandTexts.join(' '));

  // 4. Chuẩn hóa token dược học
  const stopWords = new Set([
    'thuoc', 'vien', 'ong', 'goi', 'chai', 'lo', 'hop', 'dung', 'dich',
    'eye', 'drop', 'drops', 'sl', 'mg', 'ml', 'uong', 'ngay', 'lan',
    'hcl', 'salt', 'sodium', 'potassium', 'bd',
  ]);

  const normalizeTokens = (text: string): string[] => {
    const unaccented = removeVietnameseAccents(text.toLowerCase());
    return unaccented
      .replace(/[^a-z0-9]/g, ' ')
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((token) => token.length >= 2 && !stopWords.has(token))
      .map((token) => {
        if (token.length >= 6 && token.endsWith('e')) return token.slice(0, -1);
        return token;
      });
  };

  const activeTokens = Array.from(new Set(normalizeTokens(mainText))).sort();
  const activeSet = new Set(activeTokens);
  // Chỉ giữ brand tokens thực sự khác biệt với tên hoạt chất (tránh coi "(METFORMIN HCL 850/SITAGLIPTIN 50)" là biệt dược riêng)
  const brandTokens = Array.from(
    new Set(normalizeTokens(brandCombined).filter((t) => !activeSet.has(t))),
  ).sort();

  return {
    activeTokens,
    brandTokens,
    activeKey: activeTokens.join('_'),
    brandKey: brandTokens.join('_'),
  };
}

export function canonicalizeMedicationKey(name: string): string {
  if (!name || typeof name !== 'string') return '';
  const { activeKey, brandKey } = extractMedicationSignature(name);
  if (activeKey) return activeKey;
  if (brandKey) return `brand_${brandKey}`;
  return normalizeMedicationName(name) || normalizeMedicalText(name);
}

/**
 * Làm sạch tên thuốc hiển thị:
 * Cắt bỏ phần liều lượng thừa lặp lại sau ngoặc tên biệt dược (VD: "(SITA-MET 50/1000) 50mg + 1000mg" -> "(SITA-MET 50/1000)")
 * Chuẩn hóa viết hoa chữ cái đầu cho tên hoạt chất
 */
export function cleanMedicationDisplayName(name: string): string {
  if (!name || typeof name !== 'string') return '';
  let cleaned = name
    .trim()
    .replace(
      /^\s*(?:(?:\d+|[ivx]+)[\.\/\)\-:]|\bthuốc\s*\d+\s*[:\.\-\/]|\bthuốc\s*[:\-])\s*(?=\S)/i,
      '',
    );

  const lastCloseParenIndex = cleaned.lastIndexOf(')');
  if (lastCloseParenIndex !== -1 && lastCloseParenIndex < cleaned.length - 1) {
    const tail = cleaned.slice(lastCloseParenIndex + 1).trim();
    // Nếu phần tail là liều lượng hoặc số lượng lặp lại
    if (/^(\d+(?:[.,]\d+)?\s*(?:mg|g|mcg|µg|ml|l|iu|ui|%|viên|v|ống|gói|chai)?\s*[\/+\-x]?\s*)+$/i.test(tail)) {
      cleaned = cleaned.slice(0, lastCloseParenIndex + 1).trim();
    }
  }

  // Viết hoa chữ cái đầu của các hoạt chất chính
  cleaned = cleaned.replace(/(?:^|\+\s*)([a-zà-ỹ])/g, (match) => match.toUpperCase());
  return cleaned.trim();
}

function pickBestMedicationDisplayName(a: string, b: string): string {
  const aClean = cleanMedicationDisplayName(a);
  const bClean = cleanMedicationDisplayName(b);
  const aHasParen = /\([^)]+\)/.test(aClean);
  const bHasParen = /\([^)]+\)/.test(bClean);
  if (aHasParen && !bHasParen) return aClean;
  if (bHasParen && !aHasParen) return bClean;
  return aClean.length >= bClean.length ? aClean : bClean;
}

function pickBetterClinicalValue(a?: string, b?: string): string | undefined {
  if (!a) return b ? b.trim() : undefined;
  if (!b) return a.trim();
  const aTrim = a.trim();
  const bTrim = b.trim();
  if (aTrim === bTrim) return aTrim;
  if (aTrim.toLowerCase().includes(bTrim.toLowerCase())) return aTrim;
  if (bTrim.toLowerCase().includes(aTrim.toLowerCase())) return bTrim;
  if (/ngày|lần|viên|uống|sau/i.test(aTrim) && !/ngày|lần|viên|uống|sau/i.test(bTrim)) return aTrim;
  if (/ngày|lần|viên|uống|sau/i.test(bTrim) && !/ngày|lần|viên|uống|sau/i.test(aTrim)) return bTrim;
  return aTrim.length >= bTrim.length ? aTrim : bTrim;
}

function pickBetterDuration(a?: string, b?: string): string | undefined {
  if (!a) return b ? b.trim() : undefined;
  if (!b) return a.trim();
  const aTrim = a.trim();
  const bTrim = b.trim();
  if (aTrim === bTrim) return aTrim;
  if (aTrim.includes('ngày') && bTrim.toLowerCase().includes('days')) return aTrim;
  if (bTrim.includes('ngày') && aTrim.toLowerCase().includes('days')) return bTrim;
  return aTrim.length >= bTrim.length ? aTrim : bTrim;
}

/**
 * Hợp nhất thông minh một cặp thuốc trùng lặp (giữ tên chuẩn, ghép liều, tần suất, thời gian, số lượng)
 */
export function mergeMedicationPair(existing: Medication, incoming: Medication): Medication {
  const merged: Medication = {
    name: pickBestMedicationDisplayName(existing.name, incoming.name),
    dosage: pickBetterClinicalValue(existing.dosage, incoming.dosage),
    frequency: pickBetterClinicalValue(existing.frequency, incoming.frequency),
    duration: pickBetterDuration(existing.duration, incoming.duration),
  };
  const quantity = pickBetterClinicalValue(existing.quantity, incoming.quantity);
  if (quantity) merged.quantity = quantity;
  const timing = pickBetterClinicalValue(existing.timing, incoming.timing);
  if (timing) merged.timing = timing;
  const instructions = pickBetterClinicalValue(existing.instructions, incoming.instructions);
  if (instructions) merged.instructions = instructions;

  return merged;
}

/**
 * Khử trùng lặp danh sách thuốc: gom các biến thể có cùng hoạt chất/biệt dược thành 1 bản ghi tối ưu nhất
 */
export function cleanAndDeduplicateMedications(medications: Medication[]): Medication[] {
  if (!Array.isArray(medications) || medications.length === 0) return [];

  interface MedBucketEntry {
    med: Medication;
    activeTokens: string[];
    brandTokens: string[];
    activeKey: string;
    brandKey: string;
    fallbackKey: string;
  }

  const buckets: MedBucketEntry[] = [];

  for (const rawMed of medications) {
    if (!rawMed || typeof rawMed.name !== 'string' || !rawMed.name.trim()) continue;
    const cleanedName = cleanMedicationDisplayName(rawMed.name);
    const sig = extractMedicationSignature(cleanedName);
    const fallbackKey = normalizeMedicationName(cleanedName) || normalizeMedicalText(cleanedName);
    if (!sig.activeKey && !sig.brandKey && !fallbackKey) continue;

    const med: Medication = {
      name: cleanedName,
      dosage: rawMed.dosage ? rawMed.dosage.trim() : undefined,
      frequency: rawMed.frequency ? rawMed.frequency.trim() : undefined,
      duration: rawMed.duration ? rawMed.duration.trim() : undefined,
    };
    if (rawMed.quantity && rawMed.quantity.trim()) med.quantity = rawMed.quantity.trim();
    if (rawMed.timing && rawMed.timing.trim()) med.timing = rawMed.timing.trim();
    if (rawMed.instructions && rawMed.instructions.trim()) med.instructions = rawMed.instructions.trim();

    const matchIdx = buckets.findIndex((entry) => {
      // Cùng hoạt chất chính (VD: "Dapagliflozin (DAPAPRIM 5MG)" và "Dapagliflozin")
      if (sig.activeKey && entry.activeKey && sig.activeKey === entry.activeKey) {
        if (entry.brandTokens.length === 0 || sig.brandTokens.length === 0) {
          return true;
        }
        const entryBrands = new Set(entry.brandTokens);
        return sig.brandTokens.some((b) => entryBrands.has(b));
      }
      // Một bên chỉ ghi biệt dược (VD: "STRADIRAS 50/850MG") khớp với brandTokens của bên kia
      if (sig.activeTokens.length === 1 && entry.brandTokens.includes(sig.activeTokens[0])) {
        return true;
      }
      if (entry.activeTokens.length === 1 && sig.brandTokens.includes(entry.activeTokens[0])) {
        return true;
      }
      if (!sig.activeKey && !entry.activeKey && sig.brandKey && sig.brandKey === entry.brandKey) {
        return true;
      }
      if (!sig.activeKey && !sig.brandKey && !entry.brandKey && fallbackKey && fallbackKey === entry.fallbackKey) {
        return true;
      }
      return false;
    });

    if (matchIdx === -1) {
      buckets.push({
        med,
        activeTokens: sig.activeTokens,
        brandTokens: sig.brandTokens,
        activeKey: sig.activeKey || fallbackKey,
        brandKey: sig.brandKey,
        fallbackKey,
      });
    } else {
      const target = buckets[matchIdx];
      const mergedMed = mergeMedicationPair(target.med, med);
      const mergedSig = extractMedicationSignature(mergedMed.name);
      target.med = mergedMed;
      target.activeTokens = Array.from(new Set([...target.activeTokens, ...mergedSig.activeTokens])).sort();
      target.brandTokens = Array.from(new Set([...target.brandTokens, ...mergedSig.brandTokens])).sort();
      target.activeKey = target.activeTokens.join('_') || target.activeKey;
      target.brandKey = target.brandTokens.join('_');
    }
  }

  return buckets.map((b) => b.med);
}

/**
 * Chuẩn hóa các thuật ngữ / lỗi chính tả y tế thông dụng
 */
export function standardizeMedicalSpelling(text: string): string {
  if (!text) return '';
  return text
    .replace(/\binsuline\b/gi, 'insulin')
    .replace(/\b(glucozo|glucoza)\b/gi, 'glucose')
    .replace(/\bcholesteron\b/gi, 'cholesterol')
    .replace(/\btriglyceride\b/gi, 'triglycerid')
    .replace(/\bacid uric\b/gi, 'axit uric')
    .replace(/\bhb\s*a1c\b/gi, 'HbA1c')
    .replace(/\bcreatinine\b/gi, 'creatinin')
    .replace(/\bproteine\b/gi, 'protein')
    .replace(/\bđái tháo đường típ\b/gi, 'đái tháo đường typ')
    .replace(/\bđái tháo đường type\b/gi, 'đái tháo đường typ');
}

/**
 * Trích xuất mã ICD-10 từ chuỗi chẩn đoán nếu có (VD: "(E11)", "(I10)", "(E78.2)", "H10.5")
 */
export function extractIcdCode(text: string): string | null {
  if (!text) return null;
  const match = text.match(/\b\(([A-Z]\d{2}(?:\.\d{1,2})?)\)/i) || text.match(/\b([A-Z]\d{2}(?:\.\d{1,2})?)\b/);
  return match ? match[1].toUpperCase() : null;
}

/**
 * Khử trùng lặp chẩn đoán y khoa thông minh:
 * 1. Gom nhóm theo mã ICD-10 (như E11, I10, E78.2...)
 * 2. Chuẩn hóa chính tả y tế (insuline -> insulin...)
 * 3. Loại bỏ chẩn đoán chung chung khi đã có chẩn đoán chi tiết bao trùm
 */
export function cleanAndDeduplicateDiagnoses(diagnoses: string[]): string[] {
  if (!Array.isArray(diagnoses) || diagnoses.length === 0) return [];

  interface DiagItem {
    raw: string;
    cleaned: string;
    icd: string | null;
    canonicalText: string;
  }

  const items: DiagItem[] = [];

  for (const d of diagnoses) {
    if (typeof d !== 'string') continue;
    let trimmed = d.trim()
      .replace(/^[-*•+]\s*/, '')
      .replace(/^\d+[\.\/\)]\s*/, '')
      .replace(/[.,;]$/, '')
      .trim();
    if (!trimmed) continue;

    trimmed = standardizeMedicalSpelling(trimmed);
    const icd = extractIcdCode(trimmed);
    const canonicalText = removeVietnameseAccents(normalizeMedicalText(trimmed))
      .replace(/\b(benh|hoi chung|tinh trang|mac|bi)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    items.push({
      raw: d,
      cleaned: trimmed,
      icd,
      canonicalText,
    });
  }

  const icdMap = new Map<string, DiagItem>();
  const nonIcdItems: DiagItem[] = [];

  for (const item of items) {
    if (item.icd) {
      const existing = icdMap.get(item.icd);
      if (!existing) {
        icdMap.set(item.icd, item);
      } else {
        if (item.cleaned.length > existing.cleaned.length) {
          icdMap.set(item.icd, item);
        }
      }
    } else {
      nonIcdItems.push(item);
    }
  }

  const rawIcdItems = Array.from(icdMap.values());
  const semanticDiagnosisKey = (text: string): string | undefined => {
    const normalized = removeVietnameseAccents(normalizeMedicalText(text));
    if (
      /\b(ast|got|aspartate aminotransferase|aspartate transaminase)\b/.test(normalized) &&
      /\b(tang|cao|elevat|increased)\b/.test(normalized)
    ) {
      return 'AST_ELEVATION';
    }
    return undefined;
  };
  const stripIcdTokens = (text: string, icdCode: string | null) => {
    let clean = text;
    if (icdCode) {
      const escaped = icdCode.toLowerCase().replace('.', ' ').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      clean = clean.replace(new RegExp(`\\b${escaped}\\b`, 'g'), ' ');
    }
    return clean.replace(/\b[a-z]\d{2}(?:\s+\d{1,2})?\b/g, ' ').replace(/\s+/g, ' ').trim();
  };

  const resultItems: DiagItem[] = rawIcdItems.filter((item) => {
    if (!item.icd || item.icd.includes('.')) return true;
    const itemBody = stripIcdTokens(item.canonicalText, item.icd);
    const hasSpecificVariant = rawIcdItems.some((other) => {
      if (!other.icd || other.icd === item.icd || !other.icd.startsWith(`${item.icd}.`)) return false;
      const otherBody = stripIcdTokens(other.canonicalText, other.icd);
      return Boolean(
        itemBody &&
        otherBody &&
        (itemBody === otherBody || otherBody.includes(itemBody) || itemBody.includes(otherBody)),
      );
    });
    return !hasSpecificVariant;
  });

  for (const nonIcd of nonIcdItems) {
    const isSubsumed = resultItems.some((accepted) => {
      const diagnosisKey = semanticDiagnosisKey(nonIcd.cleaned);
      if (diagnosisKey && diagnosisKey === semanticDiagnosisKey(accepted.cleaned)) {
        if (nonIcd.cleaned.length > accepted.cleaned.length) {
          resultItems[resultItems.indexOf(accepted)] = nonIcd;
        }
        return true;
      }
      if (accepted.canonicalText === nonIcd.canonicalText) return true;
      if (
        nonIcd.canonicalText.length >= 4 &&
        accepted.canonicalText.includes(nonIcd.canonicalText)
      ) {
        return true;
      }
      return false;
    });

    if (!isSubsumed) {
      const alreadyInResult = resultItems.some(
        (r) => r.canonicalText === nonIcd.canonicalText
      );
      if (!alreadyInResult) {
        resultItems.push(nonIcd);
      }
    }
  }

  return resultItems.map((item) => item.cleaned);
}
/**
 * Các mẫu câu khuyến cáo chung hoặc rác hệ thống của phòng xét nghiệm / bệnh viện
 */
export const SYSTEM_LAB_BOILERPLATE_REGEXES: RegExp[] = [
  /(?:vui\s*l[oò]ng|qu[yý]\s*kh[aá]ch)\s*(?:đ[oổ]i|thay\s*đ[oổ]i)\s*m[aậ]t\s*kh[aẩ]u/i,
  /k[eế]t\s*qu[aả]\s*(?:ch[iỉ]\s*c[oó]\s*gi[aá]\s*tr[iị]|ph[uụ]\s*thu[oộ]c\s*v[aà]o\s*m[aẫ]u|n[aà]y\s*ch[iỉ]\s*c[oó]\s*gi[aá]\s*tr[iị]\s*(?:t[aạ]i\s*th[oờ]i\s*đi[eể]m|ph[aá]p\s*l[yý]))/i,
  /tra\s*c[uứ]u\s*k[eế]t\s*qu[aả].*(?:website|web|tr[uự]c\s*tuy[eế]n|c[oổng]\s*th[oô]ng\s*tin|app|qr)/i,
  /m[oọ]i\s*th[aắ]c\s*m[aắ]c.*(?:t[oổ]ng\s*đ[aà]i|li[eê]n\s*h[eệ]|hotline|ch[aăm]\s*s[oó]c\s*kh[aá]ch\s*h[aà]ng)/i,
  /k[eế]t\s*qu[aả]\s*x[eé]t\s*nghi[eệ]m\s*c[aầ]n\s*(?:k[eế]t\s*h[oợ]p|đ[oố]i\s*chi[eế]u)\s*v[oớ]i\s*l[aâ]m\s*s[aà]ng/i,
  /phi[eế]u\s*k[eế]t\s*qu[aả]\s*(?:n[aà]y\s*)?(?:ch[iỉ]\s*c[oó]\s*gi[aá]\s*tr[iị]|kh[oô]ng\s*c[oó]\s*gi[aá]\s*tr[iị]\s*ph[aá]p\s*l[yý])/i,
  /b[aá]c\s*s[iĩ]\s*ch[iỉ]\s*đ[iị]nh\s*ch[iị]u\s*tr[aá]ch\s*nhi[eệ]m/i,
  /m[aẫ]u\s*b[eệ]nh\s*ph[aẩ]m\s*(?:đ[aã]|s[eẽ])\s*(?:h[uủ]y|l[uư]u)/i,
  /qu[yý]\s*kh[aá]ch\s*(?:vui\s*l[oò]ng\s*)?ki[eể]m\s*tra\s*(?:l[aạ]i\s*)?th[oô]ng\s*tin/i,
  /khi\s*c[aầ]n\s*h[oỗ]\s*tr[oợ],?\s*xin\s*vui\s*l[oò]ng/i,
  /h[aạ]n\s*l[uư]u\s*m[aẫ]u\s*b[eệ]nh\s*ph[aẩ]m/i,
];

export function isSystemOrLabBoilerplateAdvice(sentence: string): boolean {
  if (!sentence || typeof sentence !== 'string') return false;
  const trimmed = sentence.trim();
  if (trimmed.length < 5) return true;
  return SYSTEM_LAB_BOILERPLATE_REGEXES.some((re) => re.test(trimmed));
}

/**
 * Khử trùng lặp nội dung Lời dặn / Ghi chú của bác sĩ ở cấp độ câu và mệnh đề
 * Đồng thời loại bỏ các khuyến cáo chung / rác hệ thống của phòng xét nghiệm/bệnh viện.
 */
export function deduplicateAdviceText(text?: string): string | undefined {
  if (!text || typeof text !== 'string') return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;

  // Tách văn bản thành các câu hoặc mục lời dặn
  const rawSegments = trimmed
    .split(/\n+|(?<=[.!?;])\s+/)
    .map((s) => s.trim().replace(/^[-*•+]\s*/, '').replace(/^\d+[\.\/\)]\s*/, ''))
    .filter((s) => s.length > 0 && !isSystemOrLabBoilerplateAdvice(s));

  if (rawSegments.length <= 1) {
    if (rawSegments.length === 0) return undefined;
    const single = rawSegments[0];
    if (isSystemOrLabBoilerplateAdvice(single)) return undefined;
    return single;
  }

  const acceptedSegments: string[] = [];
  const acceptedNormalized: string[] = [];

  for (const seg of rawSegments) {
    const cleanSeg = seg.trim().replace(/[.,;]$/, '');
    if (cleanSeg.length < 3 || isSystemOrLabBoilerplateAdvice(cleanSeg)) continue;

    const norm = removeVietnameseAccents(cleanSeg.toLowerCase())
      .replace(/[^a-z0-9]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!norm) continue;

    if (acceptedNormalized.includes(norm)) {
      continue;
    }

    let isSubsumed = false;
    for (let i = 0; i < acceptedNormalized.length; i++) {
      const existing = acceptedNormalized[i];
      if (existing.includes(norm)) {
        isSubsumed = true;
        break;
      }
      if (norm.includes(existing) && norm.length > existing.length * 1.2) {
        acceptedSegments[i] = cleanSeg;
        acceptedNormalized[i] = norm;
        isSubsumed = true;
        break;
      }

      const normTokens = new Set(norm.split(' ').filter(t => t.length >= 2));
      const existingTokens = new Set(existing.split(' ').filter(t => t.length >= 2));
      let shared = 0;
      for (const t of normTokens) {
        if (existingTokens.has(t)) shared++;
      }
      const similarity = shared / Math.max(normTokens.size, existingTokens.size);
      if (similarity >= 0.85) {
        isSubsumed = true;
        if (cleanSeg.length > acceptedSegments[i].length) {
          acceptedSegments[i] = cleanSeg;
          acceptedNormalized[i] = norm;
        }
        break;
      }
    }

    if (!isSubsumed) {
      acceptedSegments.push(cleanSeg);
      acceptedNormalized.push(norm);
    }
  }

  if (acceptedSegments.length === 0) return undefined;

  const hasNewlines = trimmed.includes('\n');
  return acceptedSegments
    .map((s) => {
      const capitalized = s.charAt(0).toUpperCase() + s.slice(1);
      return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
    })
    .join(hasNewlines ? '\n' : ' ');
}

/**
 * Chuẩn hóa tên chỉ số đo (VD: "huyết áp tâm thu", "HA tâm thu" -> thống nhất)
 */
export function normalizeMetricName(name: string): string {
  if (!name) return '';
  const text = normalizeMedicalText(name);
  const unaccented = removeVietnameseAccents(text);
  if (/^(ha|huyet ap)\s*(tam thu|tt|max)/.test(unaccented)) return 'huyết áp tâm thu';
  if (/^(ha|huyet ap)\s*(tam truong|ttr|min)/.test(unaccented)) return 'huyết áp tâm trương';
  if (/^(duong huyet|glucose|glucoza)/.test(unaccented)) return 'đường huyết';
  if (/^(nhip tim|mach|pulse)/.test(unaccented)) return 'nhịp tim';
  if (/^(spo2|oxy mau|do bao hoa oxy)/.test(unaccented)) return 'spo2';
  if (/^(nhiet do|than nhiet|temp)/.test(unaccented)) return 'thân nhiệt';
  if (/^(can nang|trong luong|weight)/.test(unaccented)) return 'cân nặng';
  if (/^(chieu cao|height)/.test(unaccented)) return 'chiều cao';
  return text;
}

/**
 * Chuẩn hóa modality key cho chẩn đoán hình ảnh (VD: "Siêu âm tuyến giáp" -> "sieuamtuyengiap")
 */
export function normalizeModalityKey(modality: string): string {
  if (!modality) return 'chandan_hinhanh';
  let text = removeVietnameseAccents(modality.trim().toLowerCase())
    .replace(/\[\s*\d*\s*phim\s*\]/g, ' ')
    .replace(/[-–—/]+/g, ' ')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!text) return 'chandan_hinhanh';

  // Chuẩn hóa nhóm Điện tâm đồ / ECG
  if (/\b(ecg|dien\s*tim|dien\s*tam\s*do)\b/.test(text)) {
    return 'ecg';
  }

  // Chuẩn hóa nhóm Nhũ ảnh 3D / DBT
  if (/\b(dbt|nhu\s*anh|mammograph|mammogram)\b/.test(text)) {
    return 'nhuanh3d';
  }

  // Chuẩn hóa Siêu âm ổ bụng (bỏ liệt kê cơ quan: gan mật, tụy, lách, thận, bàng quang...)
  if (
    /^sieu\s*am\s*(?:o\s*)?bung\b/.test(text) &&
    !/\b(doppler|mach\s*mau|thai|san|tim)\b/.test(text)
  ) {
    return 'sieuamobung';
  }

  // Chuẩn hóa Siêu âm tuyến giáp / vùng cổ
  if (
    /\bsieu\s*am\b/.test(text) &&
    (/\btuyen\s*giap\b/.test(text) || (/\bu\s*tuyen\b/.test(text) && /\bhach\s*vung\s*co\b/.test(text)))
  ) {
    return 'sieuamtuyengiap';
  }

  // Loại bỏ động từ/tiền tố chỉ định thừa ở đầu và hậu tố không phân biệt bản chất kỹ thuật
  text = text
    .replace(/^(chup|ket\s*qua|phieu|do)\s+/g, '')
    .replace(/\bx\s*quang\b/g, 'xquang')
    .replace(/\b(1|mot|hai|2)\s+ben\b/g, '')
    .replace(/\bbenh\s+ly\b/g, '')
    .replace(/\b(thang\s*(?:va\s*)?nghieng|t\s*n)\b/g, 'thangnghieng')
    .replace(/\s+/g, '');

  return text || 'chandan_hinhanh';
}

function resolveCanonicalMetricKey(metric: Partial<HealthMetric>): string {
  const name = metric.name?.trim() || '';
  const unit = metric.unit?.trim() || '';
  const category = metric.category?.trim() || '';
  const normalizedName = normalizeMetricName(name);
  if (metric.standardKey && metric.standardKey.trim()) {
    return standardizeMetricKey(metric.standardKey.trim(), unit, name, category).replace(/\s+/g, '_');
  }
  const stdFromName = standardizeMetricKey(normalizedName || name, unit, name, category).replace(/\s+/g, '_');
  return stdFromName || normalizedName;
}

function parseScalarAndUnitForDedup(
  rawValInput: unknown,
  rawUnitInput: unknown,
): { value: number | string; unit: string } | undefined {
  let unit = typeof rawUnitInput === 'string' ? rawUnitInput.trim() : '';
  if (typeof rawValInput === 'number' && Number.isFinite(rawValInput)) {
    return { value: rawValInput, unit };
  }
  if (typeof rawValInput !== 'string') return undefined;
  const rawVal = rawValInput.trim();
  if (!rawVal) return undefined;

  const comparatorMatch = rawVal.match(
    /^([><]=?)\s*(-?\d+(?:[.,]\d+)?)(?:\s+([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?))?$/,
  );
  if (comparatorMatch) {
    if (!unit && comparatorMatch[3] && !/^[HLhl*]+$/.test(comparatorMatch[3])) {
      unit = comparatorMatch[3].trim();
    }
    return { value: `${comparatorMatch[1]} ${comparatorMatch[2].replace(',', '.')}`, unit };
  }

  const numericMatch = rawVal.match(/^(-?\d+(?:[.,]\d+)?)\s*([a-zA-Zµμ/%^0-9]+(?:\/[a-zA-Zµμ0-9^]+)?)?$/);
  if (numericMatch) {
    const parsed = Number(numericMatch[1].replace(',', '.'));
    if (Number.isFinite(parsed)) {
      if (!unit && numericMatch[2] && !/^[HLhl*]+$/.test(numericMatch[2])) {
        unit = numericMatch[2].trim();
      }
      return { value: parsed, unit };
    }
  }
  return { value: rawVal, unit };
}

function isExplicitFastingGlucose(metric: Partial<HealthMetric>): boolean {
  const normalized = removeVietnameseAccents(normalizeMedicalText(metric.name || ''));
  return (
    /\b(glucose|duong)\b/.test(normalized) &&
    /\b(luc doi|fasting|0h)\b/.test(normalized)
  );
}

function mergeMetricRecord(existing: HealthMetric, incoming: HealthMetric): HealthMetric {
  const resolvedKey = resolveCanonicalMetricKey(existing);
  const existingIsFasting = resolvedKey === 'GLUCOSE' && isExplicitFastingGlucose(existing);
  const incomingIsFasting = resolvedKey === 'GLUCOSE' && isExplicitFastingGlucose(incoming);
  const preferIncomingFasting = incomingIsFasting && !existingIsFasting;
  const preferred = preferIncomingFasting ? incoming : existing;
  const other = preferIncomingFasting ? existing : incoming;
  const conflictingGlucoseRows =
    resolvedKey === 'GLUCOSE' &&
    (existing.value !== incoming.value || existing.unit !== incoming.unit) &&
    (existingIsFasting || incomingIsFasting);
  const keepExistingNumeric =
    typeof existing.value === 'number' && Number.isFinite(existing.value);
  const preferIncomingNumeric =
    !keepExistingNumeric && typeof incoming.value === 'number' && Number.isFinite(incoming.value);

  const existingUnitLower = normalizeMetricUnitToken(existing.unit || '');
  const incomingUnitLower = normalizeMetricUnitToken(incoming.unit || '');
  const preferredSecondary = preferIncomingFasting ? incoming : existing;
  const primaryValue = preferIncomingFasting
    ? incoming.value
    : preferIncomingNumeric
      ? incoming.value
      : existing.value;
  const primaryUnit = preferIncomingFasting
    ? incoming.unit
    : existing.unit || incoming.unit || '';

  let secondaryValue =
    preferredSecondary.secondaryValue !== undefined &&
    isAllowedSecondaryMetricUnit(
      resolvedKey,
      primaryUnit,
      preferredSecondary.secondaryUnit || '',
      primaryValue,
      preferredSecondary.secondaryValue,
    )
      ? preferredSecondary.secondaryValue
      : undefined;
  let secondaryUnit = secondaryValue !== undefined ? preferredSecondary.secondaryUnit : undefined;

  if (
    secondaryValue === undefined &&
    incoming.secondaryValue !== undefined &&
    isAllowedSecondaryMetricUnit(
      resolvedKey,
      primaryUnit,
      incoming.secondaryUnit || '',
      primaryValue,
      incoming.secondaryValue,
    )
  ) {
    secondaryValue = incoming.secondaryValue;
    secondaryUnit = incoming.secondaryUnit;
  }

  if (
    secondaryValue === undefined &&
    existingUnitLower &&
    incomingUnitLower &&
    existingUnitLower !== incomingUnitLower &&
    isAllowedSecondaryMetricUnit(
      resolvedKey,
      existing.unit || '',
      incoming.unit || '',
      existing.value,
      incoming.value,
    )
  ) {
    secondaryValue = incoming.value;
    secondaryUnit = incoming.unit;
  }

  return sanitizeMetricCrossColumnLeak({
    ...other,
    ...preferred,
    name: preferred.name.length >= other.name.length ? preferred.name : other.name,
    category: preferred.category || other.category,
    value: primaryValue,
    unit: primaryUnit,
    ...(secondaryValue !== undefined ? { secondaryValue } : { secondaryValue: undefined }),
    ...(secondaryUnit ? { secondaryUnit } : { secondaryUnit: undefined }),
    standardKey: existing.standardKey || incoming.standardKey,
    refRange: existing.refRange || incoming.refRange,
    status: preferred.status || other.status,
    interpretationNote: preferred.interpretationNote || other.interpretationNote,
    needsAttention:
      preferred.needsAttention !== undefined ? preferred.needsAttention : other.needsAttention,
    ...(conflictingGlucoseRows
      ? {
          needsReview: true,
          reviewNote: `Có nhiều giá trị GLUCOSE trong cùng sự kiện; ưu tiên dòng Glucose lúc đói (${primaryValue} ${primaryUnit}), giá trị còn lại (${other.value} ${other.unit}) cần đối chiếu phiếu gốc để loại trừ nhầm eAG/OCR.`,
        }
      : existing.needsReview || incoming.needsReview
      ? {
          needsReview: Boolean(existing.needsReview || incoming.needsReview),
          reviewNote: existing.reviewNote || incoming.reviewNote,
        }
      : {}),
  });
}

/**
 * Kiểm tra xem 2 bản ghi chỉ số xét nghiệm có phải là 2 xét nghiệm lâm sàng hoàn toàn KHÁC NHAU hay không
 * (VD: Đường đói vs Đường sau ăn, Canxi toàn phần vs Canxi ion, Bilirubin toàn phần vs Trực tiếp, Tỷ lệ vs Định lượng).
 * Tuyệt đối ngăn chặn việc ghi đè hoặc xoá nhầm kết quả xét nghiệm khác trong cùng 1 sự kiện.
 */
export function areDistinctClinicalTests(
  existing: Partial<HealthMetric>,
  incoming: Partial<HealthMetric>,
): boolean {
  const normNameA = normalizeMedicalText(removeVietnameseAccents(existing.name || ''));
  const normNameB = normalizeMedicalText(removeVietnameseAccents(incoming.name || ''));
  if (!normNameA || !normNameB) return false;
  if (normNameA === normNameB) return false;

  const normCategoryA = normalizeMedicalText(removeVietnameseAccents(existing.category || ''));
  const normCategoryB = normalizeMedicalText(removeVietnameseAccents(incoming.category || ''));
  const isUrineA =
    /\b(nuoc\s*tieu|urine|nieu|urinalysis)\b/i.test(normCategoryA) ||
    /\b(nuoc\s*tieu|urine|nieu)\b/i.test(normNameA) ||
    String(existing.standardKey || '').startsWith('URINE_');
  const isUrineB =
    /\b(nuoc\s*tieu|urine|nieu|urinalysis)\b/i.test(normCategoryB) ||
    /\b(nuoc\s*tieu|urine|nieu)\b/i.test(normNameB) ||
    String(incoming.standardKey || '').startsWith('URINE_');
  const bothInUrine = isUrineA && isUrineB;

  const distinctiveTokens = [
    { a: /\b(luc\s*doi|fasting|0h)\b/, b: /\b(sau\s*an|postprandial|2h|1h)\b/ },
    { a: /\b(toan\s*phan|total|tp)\b/, b: /\b(truc\s*tiep|direct|tt|gian\s*tiep|indirect|gt)\b/ },
    { a: /\b(toan\s*phan|total)\b/, b: /\b(ion|ca2|ca\+\+|canxi\+\+|tu\s*do|free)\b/ },
    ...(!bothInUrine ? [{ a: /\b(nuoc\s*tieu|urine|nieu)\b/, b: /\b(mau|blood|serum|huyet\s*thanh|huyet\s*tuong)\b/ }] : []),
    { a: /\b(ty\s*le|ti\s*le|ratio)\b/, b: /^(?!.*(ty\s*le|ti\s*le|ratio)).*$/ },
    { a: /\b(eag|glucose\s*trung\s*binh)\b/, b: /\b(glucose\s*luc\s*doi|duong\s*doi|dinh\s*luong\s*glucose)\b/ },
    { a: /\b(tu\s*do|free)\b/, b: /\b(toan\s*phan|total)\b/ },
  ];

  for (const pair of distinctiveTokens) {
    if (
      (pair.a.test(normNameA) && pair.b.test(normNameB)) ||
      (pair.a.test(normNameB) && pair.b.test(normNameA))
    ) {
      return true;
    }
  }

  // Nếu cả 2 đều có giá trị số hợp lệ nhưng lệch nhau > 8% trong cùng đơn vị đo và tên khác nhau
  const parseVal = (val: unknown) => {
    if (typeof val === 'number') return Number.isFinite(val) ? val : undefined;
    if (typeof val === 'string') {
      const parsed = Number(val.trim().replace(/^[><]=?\s*/, '').replace(',', '.'));
      return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
  };
  const valA = parseVal(existing.value);
  const valB = parseVal(incoming.value);
  if (valA !== undefined && valB !== undefined && valA > 0 && valB > 0) {
    const unitA = normalizeMetricUnitToken(existing.unit || '');
    const unitB = normalizeMetricUnitToken(incoming.unit || '');
    if (unitA === unitB && unitA !== '') {
      const diff = Math.abs(valA - valB) / Math.max(valA, valB);
      if (diff > 0.08) {
        return true;
      }
    }
  }

  return false;
}

function insertMetricIntoDedupMap(metricMap: Map<string, HealthMetric>, metric: HealthMetric): void {
  const expanded = extractSplitRecoveredMetrics(metric);
  for (const item of expanded) {
    const baseKey = resolveCanonicalMetricKey(item);
    const current = metricMap.get(baseKey);
    if (!current) {
      metricMap.set(baseKey, item);
      continue;
    }
    const fastingGlucoseCollision =
      baseKey === 'GLUCOSE' &&
      (isExplicitFastingGlucose(current) || isExplicitFastingGlucose(item));
    if (areDistinctClinicalTests(current, item) && !fastingGlucoseCollision) {
      const itemKey = resolveCanonicalMetricKey(item);
      const currentKey = resolveCanonicalMetricKey(current);
      if (itemKey !== currentKey && !metricMap.has(itemKey)) {
        metricMap.set(itemKey, item);
        continue;
      }
      const subToken = normalizeMetricUnitToken(item.unit || '') || 'alt';
      const safeSuffix = removeVietnameseAccents(item.name)
        .toUpperCase()
        .replace(/[^A-Z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 24);
      const safeUnit = subToken
        .toUpperCase()
        .replace(/%/g, 'PCT')
        .replace(/[^A-Z0-9#]+/g, '_')
        .replace(/^_+|_+$/g, '');
      const distinctKey = `${baseKey}_${safeUnit}_${safeSuffix || 'SUB'}`;
      const existingSub = metricMap.get(distinctKey);
      metricMap.set(
        distinctKey,
        existingSub
          ? mergeMetricRecord(existingSub, item)
          : { ...item, standardKey: distinctKey },
      );
      continue;
    }
    if (areCompatibleMetricUnits(baseKey, current.unit || '', item.unit || '')) {
      metricMap.set(baseKey, mergeMetricRecord(current, item));
      continue;
    }
    const unitToken = normalizeMetricUnitToken(item.unit || '') || 'alt';
    const safeUnit = unitToken
      .toUpperCase()
      .replace(/%/g, 'PCT')
      .replace(/[^A-Z0-9#]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const altKey = `${baseKey}_${safeUnit || 'ALT'}`;
    const altCurrent = metricMap.get(altKey);
    metricMap.set(
      altKey,
      altCurrent
        ? mergeMetricRecord(altCurrent, item)
        : { ...item, standardKey: altKey },
    );
  }
}

function mergePatientInfoPair(primary?: PatientMetadata, secondary?: PatientMetadata): PatientMetadata | undefined {
  if (!primary && !secondary) return undefined;
  const merged: PatientMetadata = {
    ...(primary?.name || secondary?.name ? { name: primary?.name || secondary?.name } : {}),
    ...(primary?.birthDate || secondary?.birthDate ? { birthDate: primary?.birthDate || secondary?.birthDate } : {}),
    ...(primary?.gender || secondary?.gender ? { gender: primary?.gender || secondary?.gender } : {}),
    ...(primary?.fileId || secondary?.fileId ? { fileId: primary?.fileId || secondary?.fileId } : {}),
    ...(primary?.idNumber || secondary?.idNumber ? { idNumber: primary?.idNumber || secondary?.idNumber } : {}),
    ...(primary?.address || secondary?.address ? { address: primary?.address || secondary?.address } : {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeLabMetadataPair(primary?: LabMetadata, secondary?: LabMetadata): LabMetadata | undefined {
  if (!primary && !secondary) return undefined;
  const devices = Array.from(
    new Set([...(primary?.analyzerDevices || []), ...(secondary?.analyzerDevices || [])].filter(Boolean)),
  );
  const merged: LabMetadata = {
    ...(primary?.facility || secondary?.facility ? { facility: primary?.facility || secondary?.facility } : {}),
    ...(primary?.doctorName || secondary?.doctorName ? { doctorName: primary?.doctorName || secondary?.doctorName } : {}),
    ...(primary?.registrationTime || secondary?.registrationTime ? { registrationTime: primary?.registrationTime || secondary?.registrationTime } : {}),
    ...(primary?.samplingTime || secondary?.samplingTime ? { samplingTime: primary?.samplingTime || secondary?.samplingTime } : {}),
    ...(primary?.receiptTime || secondary?.receiptTime ? { receiptTime: primary?.receiptTime || secondary?.receiptTime } : {}),
    ...(primary?.reportTime || secondary?.reportTime ? { reportTime: primary?.reportTime || secondary?.reportTime } : {}),
    ...(devices.length > 0 ? { analyzerDevices: devices } : {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeVitalsPair(primary?: VitalsSnapshot, secondary?: VitalsSnapshot): VitalsSnapshot | undefined {
  if (!primary && !secondary) return undefined;
  return {
    bloodPressure: primary?.bloodPressure ?? secondary?.bloodPressure ?? null,
    heightCm: primary?.heightCm ?? secondary?.heightCm ?? null,
    weightKg: primary?.weightKg ?? secondary?.weightKg ?? null,
    ...(primary?.pulseBpm != null || secondary?.pulseBpm != null
      ? { pulseBpm: primary?.pulseBpm ?? secondary?.pulseBpm }
      : {}),
    ...(primary?.bmi != null || secondary?.bmi != null
      ? { bmi: primary?.bmi ?? secondary?.bmi }
      : {}),
    ...(primary?.temperatureC != null || secondary?.temperatureC != null
      ? { temperatureC: primary?.temperatureC ?? secondary?.temperatureC }
      : {}),
    ...(primary?.spo2Percent != null || secondary?.spo2Percent != null
      ? { spo2Percent: primary?.spo2Percent ?? secondary?.spo2Percent }
      : {}),
    ...(primary?.respiratoryRatePerMin != null || secondary?.respiratoryRatePerMin != null
      ? { respiratoryRatePerMin: primary?.respiratoryRatePerMin ?? secondary?.respiratoryRatePerMin }
      : {}),
  };
}

function deduplicateRecommendationsList(recommendations?: string[]): string[] | undefined {
  if (!Array.isArray(recommendations) || recommendations.length === 0) return undefined;
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const item of recommendations) {
    if (typeof item !== 'string') continue;
    const text = item.trim().replace(/^[-*•+]\s*/, '').trim();
    if (!text) continue;
    const norm = removeVietnameseAccents(normalizeMedicalText(text));
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    cleaned.push(text);
  }
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeVaccineDedupKey(
  vaccineName: string,
  doseNumber?: string | number,
  administeredDate?: string,
  lotNumber?: string,
): string {
  const cleaned = removeVietnameseAccents(vaccineName || '')
    .toLowerCase()
    .replace(/\b\d+(\.\d+)?\s*(mcg|mg|ml|µg|ug|iu|UI)(\/\d+\s*(ml|mg))?\b/g, '')
    .replace(/\b(viem gan b|hep b|hpv|vac xin|vaccine)\b/g, '')
    .replace(/[^a-z0-9]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let core = cleaned;
  if (/engerix/i.test(cleaned)) core = 'engerix-b';
  else if (/hbvax|gene|bivax/i.test(cleaned)) core = 'gene-hbvax';
  else if (/pentaxim/i.test(cleaned)) core = 'pentaxim';
  else if (/hexaxim/i.test(cleaned)) core = 'hexaxim';
  else if (/gardasil/i.test(cleaned)) core = 'gardasil';
  else if (/verorab|rabipur/i.test(cleaned)) core = 'verorab';

  const dose = doseNumber !== undefined && doseNumber !== null ? String(doseNumber).replace(/[^0-9]/g, '') : '';
  return `${core}_dose${dose}`;
}

/**
 * Khử trùng lặp nội dung BÊN TRONG của một sự kiện y tế (diagnoses, medications, metrics, imaging, advice, notes)
 */
export function cleanAndDeduplicateEventData<T extends Partial<HealthEvent>>(event: T): T {
  // 1. Khử trùng lặp Chẩn đoán (Diagnoses)
  let cleanedDiagnoses: string[] | undefined = undefined;
  if (Array.isArray(event.diagnoses)) {
    cleanedDiagnoses = cleanAndDeduplicateDiagnoses(event.diagnoses);
  }

  // 2. Khử trùng lặp Đơn thuốc (Medications)
  let cleanedMedications: Medication[] | undefined = undefined;
  if (Array.isArray(event.medications)) {
    cleanedMedications = cleanAndDeduplicateMedications(event.medications);
  }

  // 3. Khử trùng lặp Chỉ số đo (Metrics)
  let cleanedMetrics: HealthMetric[] | undefined = undefined;
  if (Array.isArray(event.metrics)) {
    const metricMap = new Map<string, HealthMetric>();
    for (const m of event.metrics) {
      const name = m.name?.trim() || '';
      if (!name) continue;
      const parsedPrimary = parseScalarAndUnitForDedup(m.value, m.unit);
      if (!parsedPrimary) continue;
      const parsedSecondary =
        m.secondaryValue !== undefined
          ? parseScalarAndUnitForDedup(m.secondaryValue, m.secondaryUnit)
          : undefined;
      const category = typeof m.category === 'string' && m.category.trim() ? m.category.trim() : undefined;

      let stdKey = m.standardKey ? m.standardKey.trim().toUpperCase() : undefined;
      if (stdKey) {
        stdKey = standardizeMetricKey(stdKey, parsedPrimary.unit, name, category || '');
      }

      const resolvedStdKey = stdKey || m.standardKey;
      const normalizedMetric: HealthMetric = {
        ...m,
        ...(category ? { category } : {}),
        name,
        value: parsedPrimary.value,
        unit: parsedPrimary.unit,
        ...(parsedSecondary ? { secondaryValue: parsedSecondary.value } : {}),
        ...(parsedSecondary?.unit ? { secondaryUnit: parsedSecondary.unit } : {}),
        ...(resolvedStdKey ? { standardKey: resolvedStdKey } : {}),
        ...(m.refRange !== undefined ? { refRange: m.refRange } : {}),
      };

      insertMetricIntoDedupMap(metricMap, normalizedMetric);
    }
    cleanedMetrics = Array.from(metricMap.values());
  }

  // 4. Khử trùng lặp Chẩn đoán hình ảnh (Imaging Results) - Đảm bảo DUY NHẤT 1 card mỗi Modality
  let cleanedImagingResults: ImagingResult[] | undefined = undefined;
  if (Array.isArray(event.imagingResults)) {
    const imgMap = new Map<string, ImagingResult>();
    for (const img of event.imagingResults) {
      const modality = img.modality?.trim() || '';
      const findings = img.findings?.trim() || '';
      const conclusion = img.conclusion?.trim() || '';
      if (!modality && !findings && !conclusion) continue;

      const key = normalizeModalityKey(modality);
      const existing = imgMap.get(key);
      if (!existing) {
        imgMap.set(key, {
          modality: modality || 'Chẩn đoán hình ảnh',
          findings: deduplicateAdviceText(findings) || findings,
          conclusion: deduplicateAdviceText(conclusion) || conclusion,
        });
      } else {
        let mergedFindings = existing.findings || '';
        if (findings && findings !== mergedFindings) {
          if (!mergedFindings) mergedFindings = findings;
          else if (!mergedFindings.includes(findings) && !findings.includes(mergedFindings)) {
            mergedFindings = `${mergedFindings}; ${findings}`;
          } else if (findings.length > mergedFindings.length) {
            mergedFindings = findings;
          }
        }
        const prevConclusion = existing.conclusion || '';
        let mergedConclusion = prevConclusion;
        if (conclusion && conclusion !== prevConclusion) {
          if (!prevConclusion) mergedConclusion = conclusion;
          else if (!prevConclusion.includes(conclusion) && !conclusion.includes(prevConclusion)) {
            mergedConclusion = `${prevConclusion}; ${conclusion}`;
          } else {
            mergedConclusion = conclusion.length > prevConclusion.length ? conclusion : prevConclusion;
          }
        }
        imgMap.set(key, {
          modality: existing.modality || modality,
          findings: deduplicateAdviceText(mergedFindings) || mergedFindings,
          conclusion: deduplicateAdviceText(mergedConclusion) || mergedConclusion,
        });
      }
    }
    cleanedImagingResults = Array.from(imgMap.values());
  }

  // 4b. Khử trùng lặp Tiêm chủng (Vaccinations)
  let cleanedVaccinations: VaccinationRecord[] | undefined = undefined;
  if (Array.isArray(event.vaccinations)) {
    const vaxMap = new Map<string, VaccinationRecord>();
    for (const vax of event.vaccinations) {
      if (!vax || typeof vax.vaccineName !== 'string' || !vax.vaccineName.trim()) continue;
      const vaxKey = normalizeVaccineDedupKey(
        vax.vaccineName,
        vax.doseNumber,
        vax.administeredDate,
        vax.lotNumber,
      );
      const existing = vaxMap.get(vaxKey);
      if (!existing) {
        vaxMap.set(vaxKey, { ...vax, vaccineName: vax.vaccineName.trim() });
      } else {
        vaxMap.set(vaxKey, {
          ...existing,
          vaccineName: existing.vaccineName.length >= vax.vaccineName.length ? existing.vaccineName : vax.vaccineName.trim(),
          targetDisease: existing.targetDisease || vax.targetDisease,
          doseNumber: existing.doseNumber ?? vax.doseNumber,
          lotNumber: existing.lotNumber || vax.lotNumber,
          manufacturer: existing.manufacturer || vax.manufacturer,
          injectionSite: existing.injectionSite || vax.injectionSite,
          nextDoseDate: existing.nextDoseDate || vax.nextDoseDate,
          reactionNotes: existing.reactionNotes || vax.reactionNotes,
        });
      }
    }
    cleanedVaccinations = Array.from(vaxMap.values());
  }

  // 5. Khử trùng lặp Lời dặn & Ghi chú (Advice & Notes) & Khuyến nghị
  const cleanedAdvice = typeof event.advice === 'string' ? deduplicateAdviceText(event.advice) : event.advice;
  const cleanedNotes = typeof event.notes === 'string' ? deduplicateAdviceText(event.notes) : event.notes;
  const cleanedRecommendations = deduplicateRecommendationsList(event.recommendations);
  const cleanedPatientName = typeof event.patientName === 'string'
    ? (sanitizeOcrPatientName(event.patientName) || event.patientName.trim())
    : event.patientName;
  const cleanedPatientInfo = event.patientInfo
    ? {
        ...event.patientInfo,
        ...(event.patientInfo.name
          ? { name: sanitizeOcrPatientName(event.patientInfo.name) || event.patientInfo.name.trim() }
          : {}),
      }
    : event.patientInfo;
  const cleanedAdditionalSources = Array.isArray(event.additionalSources)
    ? Array.from(
        new Map(
          event.additionalSources
            .filter(
              (source) =>
                source &&
                typeof source.driveFileId === 'string' &&
                source.driveFileId.trim() &&
                source.driveFileId !== event.sourceFileId,
            )
            .map((source) => [
              source.driveFileId,
              { driveFileId: source.driveFileId, fileName: source.fileName?.trim() || 'Tài liệu y tế' },
            ]),
        ).values(),
      )
    : undefined;

  return {
    ...event,
    ...(cleanedPatientName !== undefined ? { patientName: cleanedPatientName } : {}),
    ...(cleanedPatientInfo !== undefined ? { patientInfo: cleanedPatientInfo } : {}),
    ...(cleanedAdditionalSources?.length ? { additionalSources: cleanedAdditionalSources } : { additionalSources: undefined }),
    diagnoses: cleanedDiagnoses ?? event.diagnoses,
    medications: cleanedMedications ?? event.medications,
    metrics: cleanedMetrics ?? event.metrics,
    imagingResults: cleanedImagingResults ?? event.imagingResults,
    vaccinations: cleanedVaccinations ?? event.vaccinations,
    ...(cleanedRecommendations ? { recommendations: cleanedRecommendations } : { recommendations: undefined }),
    advice: cleanedAdvice,
    notes: cleanedNotes,
  };
}

/**
 * Kiểm tra xem tệp tin vừa tải lên đã từng được tải lên hoặc số hóa chưa
 */
export interface FileDuplicateMatch {
  existingSource: HealthSource;
  linkedEvent?: HealthEvent;
  isExactContentMatch: boolean;
  matchedContribution?: NonNullable<HealthSource['sourceContributions']>[number];
  memberId?: string;
  memberName?: string;
}

export function detectDuplicateFile(
  file: { name: string; size: number },
  fileHash: string,
  profile: HealthProfile,
  member?: FamilyMember,
  originalFileHash?: string,
): FileDuplicateMatch | null {
  if (!profile.sources || profile.sources.length === 0) return null;

  const hashes = new Set(
    [fileHash, originalFileHash]
      .filter((hash): hash is string => Boolean(hash && /^[a-f0-9]{64}$/i.test(hash)))
      .map((hash) => hash.toLowerCase()),
  );
  if (hashes.size === 0) return null;

  const findLinkedEvent = (source: HealthSource): HealthEvent | undefined => {
    const targetIds = new Set<string>([source.driveFileId]);
    if (source.mergedIntoFileId) targetIds.add(source.mergedIntoFileId);
    return profile.timeline.find(
      (ev) =>
        targetIds.has(ev.sourceFileId) ||
        Boolean(ev.additionalSources?.some((item) => targetIds.has(item.driveFileId))),
    );
  };

  const sourceScore = (source: HealthSource): number =>
    (findLinkedEvent(source) ? 1_000_000_000 : 0) +
    (!source.rawDeletedAt ? 100_000_000 : 0) +
    (source.status === 'processed' ? 10_000_000 : 0) +
    (source.digitizedAt ? 1_000_000 : 0) +
    (source.contentIndexComplete ? 100_000 : 0) +
    (source.contentIndexPages?.length || 0) * 1_000 +
    (source.processedPages || 0);
  const sourceOrder = (left: HealthSource, right: HealthSource): number =>
    sourceScore(right) - sourceScore(left) ||
    left.uploadedAt.localeCompare(right.uploadedAt) ||
    left.driveFileId.localeCompare(right.driveFileId);

  const directMatches = profile.sources
    .filter((source) =>
      !source.relocatedToMemberId &&
      [source.fileHash, source.originalFileHash]
        .some((hash) => Boolean(hash && hashes.has(hash.toLowerCase()))),
    )
    .sort(sourceOrder);
  const directMatch = directMatches[0];
  if (directMatch) {
    const canonicalTarget = directMatch.mergedIntoFileId
      ? profile.sources.find((candidate) =>
          candidate.driveFileId === directMatch.mergedIntoFileId && !candidate.rawDeletedAt,
        ) || directMatch
      : directMatch;
    return {
      existingSource: canonicalTarget,
      linkedEvent: findLinkedEvent(directMatch),
      isExactContentMatch: true,
      memberId: member?.id || profile.member.id,
      memberName: member?.name || profile.member.name,
    };
  }

  const contributionMatches = profile.sources
    .filter((source) => !source.relocatedToMemberId)
    .flatMap((source) =>
      (source.sourceContributions || [])
        .filter((contribution) =>
          contribution.hashAlgorithm === 'sha256' &&
          [contribution.fileHash, contribution.originalFileHash]
            .some((hash) => Boolean(hash && /^[a-f0-9]{64}$/i.test(hash) && hashes.has(hash.toLowerCase()))),
        )
        .map((contribution) => ({ source, contribution })),
    )
    .sort((left, right) => sourceOrder(left.source, right.source));
  const contributionMatch = contributionMatches[0];
  if (contributionMatch) {
    const linkedEvent =
      (contributionMatch.contribution.mergedIntoEventId
        ? profile.timeline.find((ev) => ev.id === contributionMatch.contribution.mergedIntoEventId)
        : undefined) || findLinkedEvent(contributionMatch.source);
    return {
      existingSource: contributionMatch.source,
      linkedEvent,
      isExactContentMatch: true,
      matchedContribution: contributionMatch.contribution,
      memberId: member?.id || profile.member.id,
      memberName: member?.name || profile.member.name,
    };
  }

  return null;
}

/**
 * Kiểm tra xem tệp tin có bị tải nhầm vào hồ sơ thành viên khác trong gia đình không
 */
export function detectCrossMemberDuplicateFile(
  file: { name: string; size: number },
  fileHash: string,
  profiles: Record<string, HealthProfile>,
  currentMemberId: string,
  originalFileHash?: string,
): FileDuplicateMatch | null {
  for (const [memberId, profile] of Object.entries(profiles)) {
    if (memberId === currentMemberId) continue;
    const match = detectDuplicateFile(file, fileHash, profile, undefined, originalFileHash);
    if (match && match.isExactContentMatch) {
      return {
        ...match,
        memberId,
        memberName: profile.member.name,
      };
    }
  }
  return null;
}

/**
 * Kết quả phân tích trùng lặp sự kiện trong Timeline
 */
export interface EventDuplicateMatch {
  matchedEvent: HealthEvent;
  score: number;
  confidence: 'high' | 'medium';
  reasons: string[];
}

const CLINICAL_EPISODE_WINDOW_DAYS = 14;

function parseIsoDateMs(dateStr?: string): number | null {
  if (typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const utc = Date.UTC(year, month, day);
  return Number.isFinite(utc) ? utc : null;
}

function getIsoDateDayDiff(leftDate?: string, rightDate?: string): number | null {
  const leftMs = parseIsoDateMs(leftDate);
  const rightMs = parseIsoDateMs(rightDate);
  if (leftMs === null || rightMs === null) return null;
  return Math.round(Math.abs(leftMs - rightMs) / 86_400_000);
}

export function normalizeDoctorName(name?: string): string {
  if (!name || typeof name !== 'string') return '';
  let text = removeVietnameseAccents(name.toLowerCase())
    .replace(/[.,:;!?/\\()[\]{}"'-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return '';

  // Loại bỏ các cụm học hàm, học vị, chức danh chuyên môn phổ biến (VD: BS, ThS.BS, TS.BS, PGS, GS, BSCKI, BSCKII, KTV, Bác sĩ)
  text = text
    .replace(/\b(bac\s+si|duoc\s+si|dieu\s+duong|ky\s+thuat\s+vien)\b/g, ' ')
    .replace(/\b(pgs|gs|ts|ths|bs|dr|md|phd|msc|prof|assoc|ck|cki|ckii|ck1|ck2|ttnd|ttut|bscki|bsckii|bsck1|bsck2|thsbs|tsbs|pgsts|ktv|dd)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function splitDoctorNames(name?: string): string[] {
  if (!name || typeof name !== 'string') return [];
  return name
    .split(/[;|\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

function areSingleDoctorsCompatible(leftDoctor?: string, rightDoctor?: string): boolean {
  const left = normalizeDoctorName(leftDoctor);
  const right = normalizeDoctorName(rightDoctor);
  if (!left || !right) return false;
  if (left === right) return true;

  const leftTokens = left.split(' ').filter((t) => t.length >= 2);
  const rightTokens = right.split(' ').filter((t) => t.length >= 2);
  if (leftTokens.length < 2 || rightTokens.length < 2) return false;

  if (left.includes(right) || right.includes(left)) return true;

  const [shorter, longer] = leftTokens.length <= rightTokens.length
    ? [leftTokens, rightTokens]
    : [rightTokens, leftTokens];
  const longerSet = new Set(longer);
  const shared = shorter.filter((t) => longerSet.has(t)).length;
  return (
    shared === shorter.length &&
    shorter[0] === longer[0] &&
    shorter[shorter.length - 1] === longer[longer.length - 1]
  );
}

export function areDoctorsCompatible(leftDoctor?: string, rightDoctor?: string): boolean {
  const leftDoctors = splitDoctorNames(leftDoctor);
  const rightDoctors = splitDoctorNames(rightDoctor);
  if (leftDoctors.length === 0 || rightDoctors.length === 0) return false;
  return leftDoctors.some((left) =>
    rightDoctors.some((right) => areSingleDoctorsCompatible(left, right)),
  );
}

export function areDoctorsExplicitlyDifferent(leftDoctor?: string, rightDoctor?: string): boolean {
  const leftDoctors = splitDoctorNames(leftDoctor).filter((doc) => normalizeDoctorName(doc).length >= 4);
  const rightDoctors = splitDoctorNames(rightDoctor).filter((doc) => normalizeDoctorName(doc).length >= 4);
  if (leftDoctors.length === 0 || rightDoctors.length === 0) return false;
  return !areDoctorsCompatible(leftDoctors.join('; '), rightDoctors.join('; '));
}

interface DiagnosisSignature {
  raw: string;
  norm: string;
  canonical: string;
  icd: string | null;
  icdRoot: string | null;
}

function buildDiagnosisSignature(diagnosis: string): DiagnosisSignature {
  const standardized = standardizeMedicalSpelling(diagnosis || '');
  const norm = normalizeMedicalText(standardized);
  const icd = extractIcdCode(standardized);
  const icdRoot = icd ? icd.split('.')[0] : null;
  let canonical = removeVietnameseAccents(norm);
  if (icd) {
    const icdLower = icd.toLowerCase().replace('.', ' ');
    canonical = canonical.replace(new RegExp(`\\b${icdLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g'), ' ');
  }
  canonical = canonical
    .replace(/\b[a-z]\d{2}(?:\s+\d{1,2})?\b/g, ' ')
    .replace(/\b(benh|hoi chung|tinh trang|mac|bi|nguyen phat|vo can|khong phu thuoc|khong xac dinh|hon hop)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { raw: diagnosis, norm, canonical, icd, icdRoot };
}

function areDiagnosisSignaturesCompatible(left: DiagnosisSignature, right: DiagnosisSignature): boolean {
  if (!left.norm && !right.norm) return false;
  if (left.norm && left.norm === right.norm) return true;
  if (left.icd && right.icd) {
    if (left.icd === right.icd) return true;
    const isParentAndVariant =
      (!left.icd.includes('.') && right.icd.startsWith(`${left.icd}.`)) ||
      (!right.icd.includes('.') && left.icd.startsWith(`${right.icd}.`));
    if (
      isParentAndVariant &&
      left.canonical &&
      right.canonical &&
      (left.canonical === right.canonical ||
        left.canonical.includes(right.canonical) ||
        right.canonical.includes(left.canonical))
    ) {
      return true;
    }
  }
  if (left.canonical && right.canonical) {
    if (left.canonical === right.canonical) return true;
    const minLen = Math.min(left.canonical.length, right.canonical.length);
    if (minLen >= 6 && (left.canonical.includes(right.canonical) || right.canonical.includes(left.canonical))) {
      return true;
    }
  }
  return false;
}

function countOverlappingDiagnoses(leftDiags?: string[], rightDiags?: string[]): number {
  if (!leftDiags?.length || !rightDiags?.length) return 0;
  const leftSigs = leftDiags.map(buildDiagnosisSignature).filter((s) => s.norm || s.icd);
  const rightSigs = rightDiags.map(buildDiagnosisSignature).filter((s) => s.norm || s.icd);
  const usedRight = new Set<number>();
  let overlap = 0;
  for (const leftSig of leftSigs) {
    const matchIdx = rightSigs.findIndex(
      (rightSig, idx) => !usedRight.has(idx) && areDiagnosisSignaturesCompatible(leftSig, rightSig),
    );
    if (matchIdx !== -1) {
      usedRight.add(matchIdx);
      overlap += 1;
    }
  }
  return overlap;
}

export function areFacilitiesCompatible(leftFacility?: string, rightFacility?: string): boolean {
  const left = removeVietnameseAccents(normalizeMedicalText(leftFacility || ''));
  const right = removeVietnameseAccents(normalizeMedicalText(rightFacility || ''));
  if (!left || !right) return false;
  if (left === right || left.includes(right) || right.includes(left)) return true;

  const stopWords = new Set(['benh', 'vien', 'phong', 'kham', 'trung', 'tam', 'y', 'te', 'co', 'so', 'tnhh', 'tp', 'hcm', 'ha', 'noi', 'viet', 'nam']);
  const leftTokens = left.split(' ').filter((token) => token.length >= 2 && !stopWords.has(token));
  const rightTokens = new Set(right.split(' ').filter((token) => token.length >= 2 && !stopWords.has(token)));
  if (leftTokens.length === 0 || rightTokens.size === 0) return false;

  const sharedTokens = leftTokens.filter((token) => rightTokens.has(token));
  const minTokenCount = Math.min(leftTokens.length, rightTokens.size);
  return sharedTokens.length >= 2 && sharedTokens.length / minTokenCount >= 0.6;
}

function getEventTypeMergePriority(type?: HealthEvent['type']): number {
  switch (type) {
    case 'comprehensive_exam':
      return 5;
    case 'discharge':
      return 4;
    case 'medical_report':
      return 3;
    case 'prescription':
    case 'vaccination':
      return 2;
    case 'test_result':
    case 'imaging':
      return 1;
    default:
      return 0;
  }
}

function isMasterClinicalEventType(type?: HealthEvent['type']): boolean {
  return type === 'comprehensive_exam' || type === 'discharge' || type === 'medical_report';
}

function isConsultationDossierEventType(type?: HealthEvent['type']): boolean {
  return isMasterClinicalEventType(type) || type === 'prescription';
}

function isSubReportEventType(type?: HealthEvent['type']): boolean {
  return type === 'test_result' || type === 'imaging';
}

function isComplementaryEpisodePair(leftType?: HealthEvent['type'], rightType?: HealthEvent['type']): boolean {
  return Boolean(
    (isConsultationDossierEventType(leftType) && isSubReportEventType(rightType)) ||
    (isConsultationDossierEventType(rightType) && isSubReportEventType(leftType)) ||
    (isMasterClinicalEventType(leftType) && rightType === 'prescription') ||
    (isMasterClinicalEventType(rightType) && leftType === 'prescription'),
  );
}

function parseNumericMetricForComparison(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string') {
    const cleaned = value.trim().replace(/^[><]=?\s*/, '').replace(',', '.');
    if (!cleaned || !/^-?\d+(?:\.\d+)?$/.test(cleaned)) return null;
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function collectMetricSignatureSet(event: Partial<HealthEvent>): Set<string> {
  const metricSet = new Set<string>();
  for (const metric of event.metrics || []) {
    if (!metric) continue;
    const numericValue = parseNumericMetricForComparison(metric.value);
    if (numericValue === null) continue;
    const key = resolveCanonicalMetricKey(metric);
    if (!key) continue;
    metricSet.add(`metric:${key}:${numericValue.toFixed(2)}`);
  }
  return metricSet;
}

function countConflictingCanonicalMetrics(
  leftEvent: Partial<HealthEvent>,
  rightEvent: Partial<HealthEvent>,
): number {
  const collectByCanonicalKey = (event: Partial<HealthEvent>): Map<string, number> => {
    const map = new Map<string, number>();
    for (const metric of event.metrics || []) {
      if (!metric) continue;
      const numericValue = parseNumericMetricForComparison(metric.value);
      if (numericValue === null) continue;
      const key = resolveCanonicalMetricKey(metric);
      if (!key || map.has(key)) continue;
      map.set(key, numericValue);
    }
    return map;
  };

  const leftMap = collectByCanonicalKey(leftEvent);
  const rightMap = collectByCanonicalKey(rightEvent);
  let conflicts = 0;
  for (const [key, leftVal] of leftMap.entries()) {
    const rightVal = rightMap.get(key);
    if (rightVal === undefined) continue;
    const tolerance = Math.max(0.05, 0.02 * Math.max(Math.abs(leftVal), Math.abs(rightVal)));
    if (Math.abs(leftVal - rightVal) > tolerance) {
      conflicts += 1;
    }
  }
  return conflicts;
}

/**
 * Phát hiện sự kiện y tế trùng lặp trong dòng thời gian
 */
export function detectDuplicateEvent(
  timeline: HealthEvent[],
  incoming: Partial<HealthEvent>,
  ignoreEventId?: string
): EventDuplicateMatch | null {
  if (!timeline || timeline.length === 0) return null;

  const incomingDate = typeof incoming.date === 'string' ? incoming.date.trim() : '';
  if (!incomingDate && !incoming.sourceFileId) return null;

  const incomingTitle = normalizeMedicalText(incoming.title || '');
  const incomingMedications = (incoming.medications || []).map((m) =>
    normalizeMedicationName(m.name)
  );
  const incomingMetrics = collectMetricSignatureSet(incoming);

  let bestMatch: EventDuplicateMatch | null = null;

  for (const event of timeline) {
    if (ignoreEventId && event.id === ignoreEventId) continue;

    let score = 0;
    const reasons: string[] = [];

    // 1. Kiểm tra cùng tệp nguồn (Source File Match) - luôn nhận diện dù ngày có khác nhau
    const sameSourceFile = Boolean(
      incoming.sourceFileId && event.sourceFileId && incoming.sourceFileId === event.sourceFileId
    );
    if (sameSourceFile) {
      score += 65;
      reasons.push('Trùng khớp tệp tài liệu gốc trên Google Drive');
    }

    const dayDiff = incomingDate ? getIsoDateDayDiff(event.date, incomingDate) : null;
    const sameDate = Boolean(incomingDate && event.date === incomingDate);
    const withinEpisodeWindow =
      !sameDate &&
      dayDiff !== null &&
      dayDiff > 0 &&
      dayDiff <= CLINICAL_EPISODE_WINDOW_DAYS;

    if (!sameDate && !withinEpisodeWindow && !sameSourceFile) {
      continue;
    }

    const facilityMatch = areFacilitiesCompatible(event.facility, incoming.facility);
    const doctorMatch = areDoctorsCompatible(event.doctorName, incoming.doctorName);
    const doctorsDiffer = areDoctorsExplicitlyDifferent(event.doctorName, incoming.doctorName);
    const containment = compareStructuredEventContainment(event, incoming);

    const eventMetrics = collectMetricSignatureSet(event);
    let sharedMetricCount = 0;
    for (const item of incomingMetrics) {
      if (eventMetrics.has(item)) sharedMetricCount += 1;
    }
    const overlappingDiagCount = countOverlappingDiagnoses(event.diagnoses, incoming.diagnoses);

    if (sameDate) {
      score += 40;
      reasons.push(`Cùng ngày khám (${incomingDate})`);
    } else if (withinEpisodeWindow) {
      const conflictingMetricCount = countConflictingCanonicalMetrics(event, incoming);
      if (conflictingMetricCount > 0 && !sameSourceFile) {
        continue;
      }
      const hasStrongEpisodeLink =
        containment !== 'none' ||
        (sharedMetricCount >= 4 && (facilityMatch || isComplementaryEpisodePair(event.type, incoming.type)));
      if (!hasStrongEpisodeLink && !sameSourceFile) {
        continue;
      }
      score += 30;
      reasons.push(`Cùng đợt khám trong ${dayDiff} ngày (${event.date} & ${incomingDate})`);
    }

    if (facilityMatch) {
      score += 25;
      reasons.push(`Cùng cơ sở y tế: "${event.facility}"`);
    }

    if (sameDate && facilityMatch) {
      score += 15;
      reasons.push('Cùng ngày và cùng cơ sở y tế nên gộp chung hồ sơ khám');
    }

    if (doctorMatch) {
      score += 25;
      reasons.push(`Cùng bác sĩ điều trị: "${incoming.doctorName || event.doctorName}"`);
    }

    if (incoming.type && event.type) {
      const hasExplicitDoctorConflictWithoutClinicalOverlap =
        !facilityMatch &&
        doctorsDiffer &&
        sharedMetricCount < 2 &&
        overlappingDiagCount === 0 &&
        containment === 'none';
      if (hasExplicitDoctorConflictWithoutClinicalOverlap) {
        score -= 35;
      } else if (incoming.type === event.type) {
        score += 15;
        reasons.push(`Cùng loại tài liệu (${event.type})`);
      } else if (isComplementaryEpisodePair(event.type, incoming.type)) {
        score += 20;
        reasons.push(`Tài liệu cùng lần khám bổ trợ nhau (${incoming.type} & ${event.type})`);
      }
    }

    if (sharedMetricCount >= 4) {
      score += 35;
      reasons.push(`Trùng ${sharedMetricCount} chỉ số xét nghiệm giống hệt giá trị`);
    } else if (sharedMetricCount >= 2) {
      score += 20;
      reasons.push(`Trùng ${sharedMetricCount} chỉ số xét nghiệm`);
    }

    // 5. Kiểm tra chẩn đoán trùng lặp (Diagnosis Overlap - chuẩn hóa ICD-10 và dấu tiếng Việt)
    if (overlappingDiagCount > 0) {
      score += Math.min(30, overlappingDiagCount * 15);
      reasons.push(`Trùng ${overlappingDiagCount} chẩn đoán`);
    }

    // 6. Kiểm tra đơn thuốc trùng lặp (Medication Overlap)
    if (incomingMedications.length > 0 && event.medications && event.medications.length > 0) {
      const existingMedSet = new Set(event.medications.map((m) => normalizeMedicationName(m.name)));
      const overlappingMeds = incomingMedications.filter((m) => existingMedSet.has(m));
      if (overlappingMeds.length > 0) {
        score += Math.min(30, overlappingMeds.length * 10);
        reasons.push(`Trùng ${overlappingMeds.length} loại thuốc`);
      }
    }

    // 7. Tiêu đề tương tự (Title Similarity)
    if (incomingTitle && event.title) {
      const existingTitle = normalizeMedicalText(event.title);
      if (existingTitle === incomingTitle) {
        score += 20;
        reasons.push('Tiêu đề hồ sơ trùng khớp hoàn toàn');
      }
    }

    if (containment !== 'none' && score < 75) {
      score = 75;
      reasons.push('Nội dung y khoa được bao trùm hoặc tương đương');
    }

    // Đánh giá ngưỡng trùng lặp
    const isDifferentSourceFile = Boolean(
      incoming.sourceFileId &&
      event.sourceFileId &&
      incoming.sourceFileId !== event.sourceFileId
    );
    const requiredScore = isDifferentSourceFile ? 75 : 60;

    if (score >= requiredScore) {
      const confidence: 'high' | 'medium' = score >= 75 ? 'high' : 'medium';
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = {
          matchedEvent: event,
          score,
          confidence,
          reasons,
        };
      }
    }
  }

  return bestMatch;
}

const SPECIMEN_CODE_KEYS = new Set([
  'pathcode',
  'path code',
  'ma giai phau benh',
  'ma so lame',
  'ma lame',
]);

const SPECIMEN_SITE_KEYS = new Set([
  'vi tri sinh thiet',
  'vi tri lay mau',
  'vi tri lay mau sinh thiet',
  'site of biopsy',
  'biopsy site',
  'benh pham duoc lay tu',
  'specimen',
]);

const ADMIN_SINGLE_VALUE_EXTRACTED_KEYS = new Set([
  'ma vach',
  'ma vach don thuoc',
  'barcode',
  'lis barcode',
  'ma ho so',
  'ma hs',
  'ma benh nhan',
  'ma bn',
  'ma bn id',
  'sid',
  'pid',
  'so ho so',
  'ma so vien',
  'phong kham',
  'ghi chu',
  'note',
  'notes',
  'para',
  'doi tuong',
  'doi tuong group',
]);

function normalizeExtractedKeyForMerge(rawKey: string): string {
  return removeVietnameseAccents(
    rawKey.replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase(),
  )
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPathologyExtractedFieldKey(normKey: string): boolean {
  if (!normKey) return false;
  if (SPECIMEN_CODE_KEYS.has(normKey) || SPECIMEN_SITE_KEYS.has(normKey)) return true;
  return /\b(?:sinh thiet|giai phau benh|mo benh hoc|te bao hoc|choc hut te bao|dai the|vi the|phuong phap nhuom|hoa mo mien dich|dien cat|hach bach huyet|gross description|microscopic description|pathological diagnosis|pathological conclusion|immunohistochemistry|surgical margins|staining method|histological|tumor size|invasion depth|biopsy|cytolog)\b/.test(
    normKey,
  );
}

function formatExtractedValueAsString(val: JsonValue | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  try {
    return JSON.stringify(val);
  } catch {
    return String(val);
  }
}

function normalizeComparableExtractedText(text: string): string {
  return removeVietnameseAccents(text.toLowerCase())
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripSpecimenBadgePrefix(block: string): string {
  return block.replace(/^\[[^\]]+\]\s*/g, '').trim();
}

function isExtractedValueAlreadyContained(existingText: string, candidateText: string): boolean {
  const existingNorm = normalizeComparableExtractedText(existingText);
  const candidateNorm = normalizeComparableExtractedText(candidateText);
  if (!candidateNorm) return true;
  if (!existingNorm) return false;
  if (existingNorm === candidateNorm) return true;

  const candidateStripNorm = normalizeComparableExtractedText(stripSpecimenBadgePrefix(candidateText));
  const existingSegments = existingText
    .split(/\n+/)
    .map((seg) => normalizeComparableExtractedText(stripSpecimenBadgePrefix(seg)))
    .filter(Boolean);
  if (
    candidateStripNorm &&
    existingSegments.some(
      (seg) =>
        seg === candidateStripNorm ||
        (candidateStripNorm.length >= 5 &&
          (seg.startsWith(`${candidateStripNorm} `) || seg.endsWith(` ${candidateStripNorm}`))),
    )
  ) {
    return true;
  }

  return candidateStripNorm.length >= 12 && existingNorm.includes(candidateStripNorm);
}

interface ExtractedSpecimenMeta {
  code?: string;
  site?: string;
  badge?: string;
  isMultiSpecimen: boolean;
  hasPathology: boolean;
}

function extractSpecimenMeta(record?: Record<string, JsonValue>): ExtractedSpecimenMeta {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    return { isMultiSpecimen: false, hasPathology: false };
  }
  let code: string | undefined;
  let site: string | undefined;
  let hasPathology = false;

  for (const [key, rawVal] of Object.entries(record)) {
    const valStr = formatExtractedValueAsString(rawVal);
    if (!valStr) continue;
    const normKey = normalizeExtractedKeyForMerge(key);
    if (isPathologyExtractedFieldKey(normKey)) {
      hasPathology = true;
    }
    if (!code && SPECIMEN_CODE_KEYS.has(normKey)) {
      code = valStr;
    }
    if (!site && SPECIMEN_SITE_KEYS.has(normKey)) {
      site = valStr;
    }
  }

  const isMultiSpecimen = Boolean(
    (code && (code.includes('\n') || /^\[/.test(code))) ||
      (site && (site.includes('\n') || /^\[/.test(site))),
  );
  if (isMultiSpecimen) {
    return { isMultiSpecimen: true, hasPathology };
  }

  const badge = code && site ? `${code} · ${site}` : code || site;
  return { code, site, badge, isMultiSpecimen: false, hasPathology };
}

function formatSpecimenTaggedValue(
  value: string,
  normKey: string,
  meta: ExtractedSpecimenMeta,
): string {
  if (meta.isMultiSpecimen || !meta.badge || /^\[[^\]]+\]/.test(value)) {
    return value;
  }
  if (SPECIMEN_CODE_KEYS.has(normKey)) {
    return meta.site ? `${value} (${meta.site})` : value;
  }
  if (SPECIMEN_SITE_KEYS.has(normKey)) {
    return meta.code ? `[${meta.code}] ${value}` : value;
  }
  if (value.length > 70 || value.includes('\n')) {
    return `[${meta.badge}]\n${value}`;
  }
  return `[${meta.badge}] ${value}`;
}

export function mergeExtractedDataRecords(
  primaryData?: Record<string, JsonValue> | null,
  secondaryData?: Record<string, JsonValue> | null,
): Record<string, JsonValue> | undefined {
  const hasPrimary = Boolean(primaryData && Object.keys(primaryData).length > 0);
  const hasSecondary = Boolean(secondaryData && Object.keys(secondaryData).length > 0);
  if (!hasPrimary && !hasSecondary) return undefined;
  if (!hasPrimary && secondaryData) return { ...secondaryData };
  if (!hasSecondary && primaryData) return { ...primaryData };

  const primary = primaryData!;
  const secondary = secondaryData!;
  const pMeta = extractSpecimenMeta(primary);
  const sMeta = extractSpecimenMeta(secondary);

  const codesDiffer = Boolean(
    pMeta.code &&
      sMeta.code &&
      normalizeComparableExtractedText(pMeta.code) !== normalizeComparableExtractedText(sMeta.code),
  );
  const sitesDiffer = Boolean(
    pMeta.site &&
      sMeta.site &&
      normalizeComparableExtractedText(pMeta.site) !== normalizeComparableExtractedText(sMeta.site) &&
      !normalizeComparableExtractedText(pMeta.site).includes(normalizeComparableExtractedText(sMeta.site)) &&
      !normalizeComparableExtractedText(sMeta.site).includes(normalizeComparableExtractedText(pMeta.site)),
  );
  const distinctSpecimens = Boolean(
    pMeta.hasPathology &&
      sMeta.hasPathology &&
      (codesDiffer || sitesDiffer || (pMeta.isMultiSpecimen && Boolean(sMeta.badge)) || (sMeta.isMultiSpecimen && Boolean(pMeta.badge))),
  );

  const merged: Record<string, JsonValue> = {};
  const normToTargetKey = new Map<string, string>();

  const primaryEntries = Object.entries(primary);
  const secondaryEntries = Object.entries(secondary);
  const secondaryByNorm = new Map<string, { rawKey: string; val: JsonValue }>();

  for (const [rawKey, val] of secondaryEntries) {
    const valStr = formatExtractedValueAsString(val);
    if (!valStr) continue;
    const normKey = normalizeExtractedKeyForMerge(rawKey);
    if (!secondaryByNorm.has(normKey)) {
      secondaryByNorm.set(normKey, { rawKey, val });
    }
  }

  for (const [rawKey, pRawVal] of primaryEntries) {
    const pStr = formatExtractedValueAsString(pRawVal);
    const normKey = normalizeExtractedKeyForMerge(rawKey);
    normToTargetKey.set(normKey, rawKey);

    const secMatch = secondaryByNorm.get(normKey);
    if (!secMatch) {
      if (pStr) {
        if (
          distinctSpecimens &&
          !pMeta.isMultiSpecimen &&
          (isPathologyExtractedFieldKey(normKey) || normKey === 'chan doan lam sang' || normKey === 'clinical diagnosis')
        ) {
          merged[rawKey] = formatSpecimenTaggedValue(pStr, normKey, pMeta);
        } else {
          merged[rawKey] = pRawVal;
        }
      }
      continue;
    }

    secondaryByNorm.delete(normKey);
    const sStr = formatExtractedValueAsString(secMatch.val);

    if (!pStr && sStr) {
      merged[rawKey] =
        distinctSpecimens && !sMeta.isMultiSpecimen
          ? formatSpecimenTaggedValue(sStr, normKey, sMeta)
          : secMatch.val;
      continue;
    }
    if (!sStr) {
      merged[rawKey] = pRawVal;
      continue;
    }

    if (ADMIN_SINGLE_VALUE_EXTRACTED_KEYS.has(normKey)) {
      merged[rawKey] = pRawVal;
      continue;
    }

    if (isExtractedValueAlreadyContained(pStr, sStr)) {
      merged[rawKey] = pRawVal;
      continue;
    }
    if (!distinctSpecimens && isExtractedValueAlreadyContained(sStr, pStr)) {
      merged[rawKey] = secMatch.val;
      continue;
    }

    if (distinctSpecimens) {
      const leftPart = formatSpecimenTaggedValue(pStr, normKey, pMeta);
      const rightPart = formatSpecimenTaggedValue(sStr, normKey, sMeta);
      const useDoubleBreak =
        leftPart.includes('\n') || rightPart.includes('\n') || leftPart.length > 70 || rightPart.length > 70;
      merged[rawKey] = `${leftPart}${useDoubleBreak ? '\n\n' : '\n'}${rightPart}`;
    } else {
      const useDoubleBreak = pStr.length > 70 || sStr.length > 70;
      merged[rawKey] = `${pStr}${useDoubleBreak ? '\n\n' : '\n'}${sStr}`;
    }
  }

  for (const [normKey, { rawKey, val }] of secondaryByNorm.entries()) {
    const targetKey = normToTargetKey.get(normKey) || rawKey;
    const sStr = formatExtractedValueAsString(val);
    if (!sStr) continue;

    if (
      distinctSpecimens &&
      !sMeta.isMultiSpecimen &&
      (isPathologyExtractedFieldKey(normKey) || normKey === 'chan doan lam sang' || normKey === 'clinical diagnosis')
    ) {
      merged[targetKey] = formatSpecimenTaggedValue(sStr, normKey, sMeta);
    } else {
      merged[targetKey] = val;
    }
  }

  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Hợp nhất thông minh 2 sự kiện y tế trùng lặp thành một sự kiện toàn diện nhất
 */
export function mergeHealthEvents(
  existing: HealthEvent,
  incoming: HealthEvent,
  now = new Date().toISOString()
): HealthEvent {
  // Làm sạch cả 2 trước khi gộp
  const cleanExisting = cleanAndDeduplicateEventData(existing);
  const cleanIncoming = cleanAndDeduplicateEventData(incoming);

  // Chọn bản chính (Master dossier: comprehensive_exam > discharge > medical_report > test_result/imaging)
  const existingPriority = getEventTypeMergePriority(cleanExisting.type);
  const incomingPriority = getEventTypeMergePriority(cleanIncoming.type);
  const existingItemCount = collectStructuredClinicalItems(cleanExisting).size;
  const incomingItemCount = collectStructuredClinicalItems(cleanIncoming).size;
  const preferIncomingAsPrimary =
    incomingPriority > existingPriority ||
    (incomingPriority === existingPriority && incomingItemCount > existingItemCount);
  const primary = preferIncomingAsPrimary ? cleanIncoming : cleanExisting;
  const secondary = preferIncomingAsPrimary ? cleanExisting : cleanIncoming;

  // 1. Gộp chẩn đoán (không trùng lặp, chuẩn hóa chính tả y tế và mã ICD-10)
  const mergedDiagnoses = cleanAndDeduplicateDiagnoses([
    ...(primary.diagnoses || []),
    ...(secondary.diagnoses || []),
  ]);

  // 2. Gộp đơn thuốc (cập nhật hoặc bổ sung thuốc mới, giữ đầy đủ liều lượng, số lượng, cách dùng)
  const mergedMedications = cleanAndDeduplicateMedications([
    ...(primary.medications || []),
    ...(secondary.medications || []),
  ]);

  // 3. Gộp chỉ số đo (Metrics) - Chuẩn hóa key để không trùng tên biến thể, bảo toàn giá trị gốc & đơn vị quy đổi
  const metricMap = new Map<string, HealthMetric>();
  for (const m of [...primary.metrics, ...secondary.metrics]) {
    insertMetricIntoDedupMap(metricMap, m);
  }

  // 4. Gộp kết quả chẩn đoán hình ảnh (Imaging Results: Siêu âm, X-quang, CT, MRI, ECG...)
  const imgMap = new Map<string, ImagingResult>();
  for (const img of [...(primary.imagingResults || []), ...(secondary.imagingResults || [])]) {
    const modality = img.modality?.trim() || '';
    const findings = img.findings?.trim() || '';
    const conclusion = img.conclusion?.trim() || '';
    if (!modality && !findings && !conclusion) continue;

    const key = normalizeModalityKey(modality);
    const current = imgMap.get(key);
    if (!current) {
      imgMap.set(key, {
        modality: modality || 'Chẩn đoán hình ảnh',
        findings: deduplicateAdviceText(findings) || findings,
        conclusion: deduplicateAdviceText(conclusion) || conclusion,
      });
    } else {
      let mergedFindings = current.findings || '';
      if (findings && findings !== mergedFindings) {
        if (!mergedFindings) mergedFindings = findings;
        else if (!mergedFindings.includes(findings) && !findings.includes(mergedFindings)) {
          mergedFindings = `${mergedFindings}; ${findings}`;
        } else if (findings.length > mergedFindings.length) {
          mergedFindings = findings;
        }
      }
      const prevConclusion = current.conclusion || '';
      let mergedConclusion = prevConclusion;
      if (conclusion && conclusion !== prevConclusion) {
        if (!prevConclusion) mergedConclusion = conclusion;
        else if (!prevConclusion.includes(conclusion) && !conclusion.includes(prevConclusion)) {
          mergedConclusion = `${prevConclusion}; ${conclusion}`;
        } else {
          mergedConclusion = conclusion.length > prevConclusion.length ? conclusion : prevConclusion;
        }
      }
      imgMap.set(key, {
        modality: current.modality || modality,
        findings: deduplicateAdviceText(mergedFindings) || mergedFindings,
        conclusion: deduplicateAdviceText(mergedConclusion) || mergedConclusion,
      });
    }
  }

  // 5. Gộp Khám thể lực (Physical Exam)
  const mergedPhysicalExam = primary.physicalExam || secondary.physicalExam
    ? {
        height_cm: primary.physicalExam?.height_cm ?? secondary.physicalExam?.height_cm,
        weight_kg: primary.physicalExam?.weight_kg ?? secondary.physicalExam?.weight_kg,
        bmi: primary.physicalExam?.bmi ?? secondary.physicalExam?.bmi,
        bp_mmHg: primary.physicalExam?.bp_mmHg || secondary.physicalExam?.bp_mmHg,
        pulse_bpm: primary.physicalExam?.pulse_bpm ?? secondary.physicalExam?.pulse_bpm,
        temperature_c: primary.physicalExam?.temperature_c ?? secondary.physicalExam?.temperature_c,
        spo2_percent: primary.physicalExam?.spo2_percent ?? secondary.physicalExam?.spo2_percent,
        respiratory_rate_per_min:
          primary.physicalExam?.respiratory_rate_per_min ??
          secondary.physicalExam?.respiratory_rate_per_min,
        classification: primary.physicalExam?.classification || secondary.physicalExam?.classification,
        ...(primary.physicalExam?.needsReview || secondary.physicalExam?.needsReview
          ? {
              needsReview: Boolean(primary.physicalExam?.needsReview || secondary.physicalExam?.needsReview),
              reviewNote: primary.physicalExam?.reviewNote || secondary.physicalExam?.reviewNote,
            }
          : {}),
      }
    : undefined;

  // 6. Lời dặn & Ghi chú (khử trùng lặp câu & mệnh đề thông minh)
  const combinedAdvice = [primary.advice, secondary.advice].filter(Boolean).join('. ');
  const mergedAdvice = deduplicateAdviceText(combinedAdvice);

  const rawNotes = [...(primary.notes?.split('\n') || []), ...(secondary.notes?.split('\n') || [])]
    .map((n) => n.trim())
    .filter((n) => n && !n.includes('Có dữ liệu được trích xuất'));
  const mergedNotes = deduplicateAdviceText(rawNotes.join('. '));

  // 7. Gộp danh sách các tệp nguồn liên kết (additionalSources)
  const rawSources = [
    ...(primary.sourceFileId ? [{ driveFileId: primary.sourceFileId, fileName: primary.sourceFileName }] : []),
    ...(primary.additionalSources || []),
    ...(secondary.sourceFileId ? [{ driveFileId: secondary.sourceFileId, fileName: secondary.sourceFileName }] : []),
    ...(secondary.additionalSources || []),
  ];

  const sourcesMap = new Map<string, { driveFileId: string; fileName: string }>();
  for (const s of rawSources) {
    if (s.driveFileId && !sourcesMap.has(s.driveFileId)) {
      sourcesMap.set(s.driveFileId, { driveFileId: s.driveFileId, fileName: s.fileName || '' });
    }
  }
  const mergedSources = Array.from(sourcesMap.values()).filter(
    (source) => source.driveFileId !== primary.sourceFileId,
  );

  const pickBetterFacility = (a?: string, b?: string): string | undefined => {
    const first = a?.trim();
    const second = b?.trim();
    if (!first) return second || undefined;
    if (!second) return first;
    if (areFacilitiesCompatible(first, second)) {
      const firstNorm = removeVietnameseAccents(normalizeMedicalText(first));
      const secondNorm = removeVietnameseAccents(normalizeMedicalText(second));
      if (secondNorm.includes(firstNorm) && second.length > first.length) return second;
      if (firstNorm.includes(secondNorm) && first.length >= second.length) return first;
      return second.length > first.length ? second : first;
    }
    return first;
  };

  const pickBetterDoctorName = (a?: string, b?: string): string | undefined => {
    const combined = [...splitDoctorNames(a), ...splitDoctorNames(b)];
    if (combined.length === 0) return undefined;

    const deduped: string[] = [];
    for (const candidate of combined) {
      const matchIdx = deduped.findIndex((item) => areSingleDoctorsCompatible(item, candidate));
      if (matchIdx === -1) {
        deduped.push(candidate);
      } else if (candidate.length > deduped[matchIdx].length) {
        deduped[matchIdx] = candidate;
      }
    }
    return deduped.join('; ') || undefined;
  };

  const pickBetterNextFollowUp = (a?: string, b?: string): string | undefined => {
    const first = a?.trim();
    const second = b?.trim();
    if (!first) return second || undefined;
    if (!second) return first;
    const firstMs = parseIsoDateMs(first);
    const secondMs = parseIsoDateMs(second);
    if (firstMs !== null && secondMs !== null) {
      return secondMs > firstMs ? second : first;
    }
    return first;
  };

  const mergedSameDaySameFacilityMultiSpecialist = Boolean(
    primary.date &&
    secondary.date &&
    primary.date === secondary.date &&
    areFacilitiesCompatible(primary.facility, secondary.facility) &&
    areDoctorsExplicitlyDifferent(primary.doctorName, secondary.doctorName) &&
    primary.type !== 'comprehensive_exam' &&
    primary.type !== 'discharge',
  );
  const manuallyTypedEvent = primary.typeManuallySet
    ? primary
    : secondary.typeManuallySet
      ? secondary
      : undefined;
  const resolvedType: HealthEvent['type'] = manuallyTypedEvent
    ? manuallyTypedEvent.type
    : mergedSameDaySameFacilityMultiSpecialist
      ? 'comprehensive_exam'
      : primary.type || secondary.type;
  const resolvedTitle = mergedSameDaySameFacilityMultiSpecialist
    ? 'Hồ sơ khám tổng quát'
    : primary.title || secondary.title;

  const mergedExtractedData = mergeExtractedDataRecords(
    primary.extractedData,
    secondary.extractedData,
  );

  const mergedPatientInfo = mergePatientInfoPair(primary.patientInfo, secondary.patientInfo);
  const mergedLabMetadata = mergeLabMetadataPair(primary.labMetadata, secondary.labMetadata);
  const mergedVitals = mergeVitalsPair(primary.vitals, secondary.vitals);
  const mergedRecommendations = deduplicateRecommendationsList([
    ...(primary.recommendations || []),
    ...(secondary.recommendations || []),
  ]);

  const mergedReviewedAt =
    primary.reviewedAt && secondary.reviewedAt
      ? primary.reviewedAt >= secondary.reviewedAt
        ? primary.reviewedAt
        : secondary.reviewedAt
      : primary.reviewedAt || secondary.reviewedAt;

  const finalPhysicalExam =
    mergedPhysicalExam && mergedReviewedAt
      ? (() => {
          const { needsReview: _pnr, reviewNote: _prn, ...rest } = mergedPhysicalExam;
          return Object.values(rest).some((item) => item !== undefined) ? rest : undefined;
        })()
      : mergedPhysicalExam && Object.values(mergedPhysicalExam).some((item) => item !== undefined)
        ? mergedPhysicalExam
        : undefined;

  const finalMetrics = Array.from(metricMap.values()).map((metric) => {
    if (!mergedReviewedAt || (!metric.needsReview && !metric.reviewNote)) return metric;
    const { needsReview: _mnr, reviewNote: _mrn, ...rest } = metric;
    return rest;
  });

  const { needsReview: _evNr, reviewNote: _evRn, ...primaryWithoutReviewFlags } = primary;

  return cleanAndDeduplicateEventData({
    ...(mergedReviewedAt ? primaryWithoutReviewFlags : primary),
    id: cleanExisting.id,
    sourceFileId: primary.sourceFileId || secondary.sourceFileId,
    sourceFileName: primary.sourceFileName || secondary.sourceFileName,
    title: resolvedTitle,
    documentIssuedDate: primary.documentIssuedDate || secondary.documentIssuedDate,
    date: primary.date || secondary.date,
    type: resolvedType,
    ...(manuallyTypedEvent ? { typeManuallySet: true } : {}),
    facility: pickBetterFacility(primary.facility, secondary.facility),
    doctorName: pickBetterDoctorName(primary.doctorName, secondary.doctorName),
    ...(mergedPatientInfo ? { patientInfo: mergedPatientInfo } : {}),
    ...(mergedLabMetadata ? { labMetadata: mergedLabMetadata } : {}),
    ...(mergedVitals ? { vitals: mergedVitals } : {}),
    additionalSources: mergedSources.length > 0 ? mergedSources : undefined,
    physicalExam: finalPhysicalExam,
    diagnoses: mergedDiagnoses,
    medications: mergedMedications,
    metrics: finalMetrics,
    imagingResults: Array.from(imgMap.values()),
    vaccinations:
      primary.vaccinations?.length || secondary.vaccinations?.length
        ? [...(primary.vaccinations || []), ...(secondary.vaccinations || [])]
        : [],
    hospitalization: cleanHospitalizationRecord(primary.hospitalization) ||
      cleanHospitalizationRecord(secondary.hospitalization),
    ...(mergedExtractedData ? { extractedData: mergedExtractedData } : {}),
    ...(mergedRecommendations ? { recommendations: mergedRecommendations } : { recommendations: undefined }),
    advice: mergedAdvice,
    notes: mergedNotes,
    nextFollowUp: pickBetterNextFollowUp(primary.nextFollowUp, secondary.nextFollowUp),
    expectedResultDate: primary.expectedResultDate || secondary.expectedResultDate,
    expectedResultDescription: Array.from(
      new Set(
        [primary.expectedResultDescription, secondary.expectedResultDescription]
          .filter((item): item is string => Boolean(item && item.trim()))
          .flatMap((item) => item.split(/\s+và\s+/i).map((part) => part.trim()).filter(Boolean)),
      ),
    ).join(' và ') || undefined,
    patientName: primary.patientName || secondary.patientName,
    patientBirthDate: primary.patientBirthDate || secondary.patientBirthDate,
    patientGender: primary.patientGender || secondary.patientGender,
    ...(mergedReviewedAt ? { reviewedAt: mergedReviewedAt } : {}),
    recordedAt: now,
  });
}

export type StructuredEventContainment =
  | 'left_contains_right'
  | 'right_contains_left'
  | 'equivalent'
  | 'none';

function collectStructuredClinicalItems(event: Partial<HealthEvent>): Set<string> {
  const items = new Set<string>();
  for (const diag of event.diagnoses || []) {
    const sig = buildDiagnosisSignature(diag);
    const key = sig.icdRoot || sig.canonical || sig.norm;
    if (key) items.add(`diag:${key}`);
  }
  for (const metric of event.metrics || []) {
    if (!metric || typeof metric.value !== 'number' || !Number.isFinite(metric.value)) continue;
    const key = resolveCanonicalMetricKey(metric);
    if (!key) continue;
    items.add(`metric:${key}:${Number(metric.value).toFixed(2)}`);
  }
  for (const med of event.medications || []) {
    const key = canonicalizeMedicationKey(med.name) || normalizeMedicationName(med.name) || normalizeMedicalText(med.name);
    if (key) items.add(`med:${key}`);
  }
  for (const img of event.imagingResults || []) {
    const key = normalizeModalityKey(img.modality);
    if (key) items.add(`img:${key}`);
  }
  for (const vax of event.vaccinations || []) {
    const key = normalizeMedicalText(vax.vaccineName);
    if (key) items.add(`vax:${key}`);
  }
  return items;
}

export function compareStructuredEventContainment(
  leftEvent: Partial<HealthEvent>,
  rightEvent: Partial<HealthEvent>,
): StructuredEventContainment {
  const leftDate = typeof leftEvent.date === 'string' ? leftEvent.date.trim() : '';
  const rightDate = typeof rightEvent.date === 'string' ? rightEvent.date.trim() : '';
  const dayDiff = getIsoDateDayDiff(leftDate, rightDate);
  if (dayDiff === null || dayDiff > CLINICAL_EPISODE_WINDOW_DAYS) return 'none';

  const leftItems = collectStructuredClinicalItems(leftEvent);
  const rightItems = collectStructuredClinicalItems(rightEvent);
  if (leftItems.size === 0 || rightItems.size === 0) return 'none';

  const minSize = Math.min(leftItems.size, rightItems.size);
  const sameFacility = areFacilitiesCompatible(leftEvent.facility, rightEvent.facility);
  const sameDoctor = areDoctorsCompatible(leftEvent.doctorName, rightEvent.doctorName);
  if (minSize < 2) {
    const leftTitle = normalizeMedicalText(leftEvent.title || '');
    const rightTitle = normalizeMedicalText(rightEvent.title || '');
    const sameContext =
      sameFacility ||
      sameDoctor ||
      (Boolean(leftTitle) && Boolean(rightTitle) && leftTitle === rightTitle);
    if (!sameContext) return 'none';
  }

  let shared = 0;
  for (const item of leftItems) {
    if (rightItems.has(item)) shared += 1;
  }

  const leftInRight = shared / leftItems.size;
  const rightInLeft = shared / rightItems.size;

  if (dayDiff === 0) {
    if (leftInRight >= 0.9 && rightInLeft >= 0.9) return 'equivalent';
    if (leftInRight >= 0.9 && rightInLeft < 0.9) return 'right_contains_left';
    if (rightInLeft >= 0.9 && leftInRight < 0.9) return 'left_contains_right';
    return 'none';
  }

  // Khác ngày trong cùng đợt khám (<= 14 ngày): kiểm tra chặt theo chỉ số định lượng trùng & cơ sở y tế / vai trò hồ sơ.
  // Nếu có chỉ số trùng tên nhưng giá trị đo khác nhau ở hai ngày khác nhau -> đây là diễn biến theo thời gian, không gộp!
  if (countConflictingCanonicalMetrics(leftEvent, rightEvent) > 0) {
    return 'none';
  }
  const leftMetricItems = collectMetricSignatureSet(leftEvent);
  const rightMetricItems = collectMetricSignatureSet(rightEvent);
  let sharedMetrics = 0;
  for (const item of leftMetricItems) {
    if (rightMetricItems.has(item)) sharedMetrics += 1;
  }
  const leftMetricsInRight = leftMetricItems.size > 0 ? sharedMetrics / leftMetricItems.size : 0;
  const rightMetricsInLeft = rightMetricItems.size > 0 ? sharedMetrics / rightMetricItems.size : 0;

  const hasStrongEvidence =
    sharedMetrics >= 4 ||
    ((sameFacility || sameDoctor) && shared >= 3);
  if (!hasStrongEvidence) return 'none';

  const leftMaster = isMasterClinicalEventType(leftEvent.type);
  const rightMaster = isMasterClinicalEventType(rightEvent.type);
  const leftContainedByRight =
    leftInRight >= 0.85 ||
    (sharedMetrics >= 4 && leftMetricsInRight >= 0.85 && rightItems.size >= leftItems.size);
  const rightContainedByLeft =
    rightInLeft >= 0.85 ||
    (sharedMetrics >= 4 && rightMetricsInLeft >= 0.85 && leftItems.size >= rightItems.size);

  if (
    leftContainedByRight &&
    rightContainedByLeft &&
    (sameFacility || sameDoctor || sharedMetrics >= 6) &&
    leftInRight >= 0.9 &&
    rightInLeft >= 0.9
  ) {
    return 'equivalent';
  }
  if (
    leftContainedByRight &&
    (!rightContainedByLeft || (!leftMaster && rightMaster) || rightItems.size > leftItems.size)
  ) {
    return 'right_contains_left';
  }
  if (
    rightContainedByLeft &&
    (!leftContainedByRight || (leftMaster && !rightMaster) || leftItems.size > rightItems.size)
  ) {
    return 'left_contains_right';
  }

  return 'none';
}

function collectStrictEventClinicalItems(event: Partial<HealthEvent>): Set<string> {
  const items = new Set<string>();
  for (const diagnosis of event.diagnoses || []) {
    const signature = buildDiagnosisSignature(diagnosis);
    const key = signature.icd || signature.canonical || signature.norm;
    if (key) items.add(`diagnosis:${removeVietnameseAccents(key).toLowerCase()}`);
  }
  for (const metric of event.metrics || []) {
    const key = resolveCanonicalMetricKey(metric);
    if (!key || metric.value === undefined || metric.value === null) continue;
    const value = typeof metric.value === 'number'
      ? String(metric.value)
      : removeVietnameseAccents(normalizeMedicalText(metric.value)).replace(/,/g, '.');
    const unit = removeVietnameseAccents(normalizeMedicalText(metric.unit || ''));
    items.add(`metric:${key}:${value}:${unit}`);
  }
  for (const medication of event.medications || []) {
    const name = canonicalizeMedicationKey(medication.name) ||
      normalizeMedicationName(medication.name) ||
      normalizeMedicalText(medication.name);
    if (!name) continue;
    items.add(`medication:${name}`);
    for (const [field, value] of [
      ['dosage', medication.dosage],
      ['quantity', medication.quantity],
      ['frequency', medication.frequency],
      ['timing', medication.timing],
      ['duration', medication.duration],
      ['instructions', medication.instructions],
    ] as const) {
      const detail = removeVietnameseAccents(normalizeMedicalText(value || ''));
      if (detail) items.add(`medication-detail:${name}:${field}:${detail}`);
    }
  }
  for (const imaging of event.imagingResults || []) {
    const modality = normalizeModalityKey(imaging.modality);
    const findings = removeVietnameseAccents(normalizeMedicalText(imaging.findings || ''));
    const conclusion = removeVietnameseAccents(normalizeMedicalText(imaging.conclusion || ''));
    if (modality || findings || conclusion) items.add(`imaging:${modality}:${findings}:${conclusion}`);
  }
  return items;
}

function getNormalizedTitleTokens(title?: string): Set<string> {
  const normalizedTitle = removeVietnameseAccents(normalizeMedicalText(title || ''));
  return new Set(normalizedTitle.split(/\s+/).filter(Boolean));
}

export function isStructuredEventSafelyContained(
  candidate: Partial<HealthEvent>,
  container: Partial<HealthEvent>,
): boolean {
  if (!candidate.date || !container.date || getIsoDateDayDiff(candidate.date, container.date) !== 0) {
    return false;
  }
  if (
    candidate.documentIssuedDate !== container.documentIssuedDate &&
    (candidate.documentIssuedDate || container.documentIssuedDate)
  ) {
    return false;
  }
  if (
    candidate.patientBirthDate !== container.patientBirthDate &&
    (candidate.patientBirthDate || container.patientBirthDate)
  ) {
    return false;
  }
  if (
    candidate.patientName &&
    container.patientName &&
    removeVietnameseAccents(normalizeMedicalText(candidate.patientName)) !==
      removeVietnameseAccents(normalizeMedicalText(container.patientName))
  ) {
    return false;
  }

  const candidateTitle = getNormalizedTitleTokens(candidate.title);
  const containerTitle = getNormalizedTitleTokens(container.title);
  if (candidateTitle.size === 0 || containerTitle.size === 0) return false;
  for (const token of candidateTitle) {
    if (!containerTitle.has(token)) return false;
  }

  if (candidate.type && container.type && candidate.type !== container.type) {
    if (collectStrictEventClinicalItems(candidate).size === 0) return false;
  }

  const candidateItems = collectStrictEventClinicalItems(candidate);
  const containerItems = collectStrictEventClinicalItems(container);
  for (const item of candidateItems) {
    if (!containerItems.has(item)) return false;
  }
  return true;
}

export function areSourceEventsSafelyContained(
  timeline: HealthEvent[],
  candidateSourceId: string,
  containerSourceId: string,
): boolean {
  const eventsForSource = (sourceId: string) => timeline.filter((event) =>
    event.sourceFileId === sourceId ||
    event.additionalSources?.some((source) => source.driveFileId === sourceId),
  );
  const candidateEvents = eventsForSource(candidateSourceId);
  const containerEvents = eventsForSource(containerSourceId);
  return candidateEvents.length > 0 &&
    containerEvents.length > 0 &&
    candidateEvents.every((candidate) =>
      containerEvents.some((container) => isStructuredEventSafelyContained(candidate, container)),
    );
}

export function consolidateTimelineEvents(timeline: HealthEvent[]): {
  timeline: HealthEvent[];
  mergedCount: number;
  absorbedEventIds: string[];
  mergedEventIdMap: Record<string, string>;
} {
  if (!timeline || timeline.length <= 1) {
    return {
      timeline: timeline ? timeline.map(cleanAndDeduplicateEventData) : [],
      mergedCount: 0,
      absorbedEventIds: [],
      mergedEventIdMap: {},
    };
  }

  let working = timeline.map(cleanAndDeduplicateEventData);
  let totalMergedCount = 0;
  const rawMergeMap = new Map<string, string>();

  for (let pass = 0; pass < 5; pass++) {
    const prioritizedTimeline = [...working].sort(
      (left, right) =>
        getEventTypeMergePriority(right.type) - getEventTypeMergePriority(left.type) ||
        right.date.localeCompare(left.date) ||
        left.recordedAt.localeCompare(right.recordedAt),
    );

    const consolidated: HealthEvent[] = [];
    let passMergedCount = 0;

    for (const event of prioritizedTimeline) {
      const duplicate = detectDuplicateEvent(consolidated, event);
      const matchIndex = duplicate
        ? consolidated.findIndex((item) => item.id === duplicate.matchedEvent.id)
        : consolidated.findIndex((item) => {
            if (compareStructuredEventContainment(item, event) !== 'none') return true;
            if (!item.date || !event.date || item.date !== event.date) return false;
            const sameFacility = areFacilitiesCompatible(item.facility, event.facility);
            if (sameFacility) return true;
            const sameDoctor = areDoctorsCompatible(item.doctorName, event.doctorName);
            if (!sameDoctor) return false;
            if (areDoctorsExplicitlyDifferent(item.doctorName, event.doctorName)) return false;

            if (isComplementaryEpisodePair(item.type, event.type)) {
              return true;
            }
            const leftDiags = item.diagnoses || [];
            const rightDiags = event.diagnoses || [];
            if (leftDiags.length > 0 && rightDiags.length > 0) {
              const overlap = countOverlappingDiagnoses(leftDiags, rightDiags);
              if (overlap >= Math.min(leftDiags.length, rightDiags.length)) {
                return true;
              }
            }
            return Boolean(
              item.title &&
                event.title &&
                normalizeMedicalText(item.title) === normalizeMedicalText(event.title),
            );
          });

      if (matchIndex === -1) {
        consolidated.push(cleanAndDeduplicateEventData(event));
      } else {
        const target = consolidated[matchIndex];
        consolidated[matchIndex] = cleanAndDeduplicateEventData(mergeHealthEvents(target, event));
        if (event.id !== consolidated[matchIndex].id) {
          rawMergeMap.set(event.id, consolidated[matchIndex].id);
        }
        passMergedCount += 1;
      }
    }

    working = consolidated;
    totalMergedCount += passMergedCount;
    if (passMergedCount === 0) break;
  }

  working.sort(
    (left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt),
  );

  const survivingIds = new Set(working.map((event) => event.id));
  const mergedEventIdMap: Record<string, string> = {};
  for (const [absorbedId, initialTarget] of rawMergeMap.entries()) {
    let cursor = initialTarget;
    const visited = new Set<string>([absorbedId]);
    while (!survivingIds.has(cursor) && rawMergeMap.has(cursor) && !visited.has(cursor)) {
      visited.add(cursor);
      cursor = rawMergeMap.get(cursor)!;
    }
    if (survivingIds.has(cursor)) {
      mergedEventIdMap[absorbedId] = cursor;
    }
  }

  const absorbedEventIds = Array.from(
    new Set(timeline.map((event) => event.id).filter((id) => !survivingIds.has(id))),
  );

  return {
    timeline: working,
    mergedCount: totalMergedCount,
    absorbedEventIds,
    mergedEventIdMap,
  };
}

/**
 * Bảo toàn toàn bộ dữ liệu định lượng, sinh hiệu, hình ảnh, thuốc và tệp gốc khi AI chuẩn hóa danh pháp sự kiện
 * (tránh AI vô tình cắt bớt hoặc làm mất chỉ số tích lũy qua các mốc khám).
 */
export function preserveOrganizedEventClinicalData(
  original: HealthEvent,
  organized: HealthEvent,
): HealthEvent {
  const originalMetrics = Array.isArray(original.metrics) ? original.metrics : [];
  const organizedMetrics = Array.isArray(organized.metrics) ? organized.metrics : [];
  const mergedMetricMap = new Map<string, HealthMetric>();

  for (const origMetric of originalMetrics) {
    const key = resolveCanonicalMetricKey(origMetric);
    if (!key) continue;
    mergedMetricMap.set(key, origMetric);
  }

  for (const orgMetric of organizedMetrics) {
    if (!orgMetric || typeof orgMetric.name !== 'string' || !orgMetric.name.trim()) continue;
    const key = resolveCanonicalMetricKey(orgMetric);
    if (!key) continue;
    const existing = mergedMetricMap.get(key);
    if (!existing) {
      mergedMetricMap.set(key, orgMetric);
    } else {
      mergedMetricMap.set(key, {
        ...mergeMetricRecord(existing, orgMetric),
        name: orgMetric.name.trim() || existing.name,
        standardKey: orgMetric.standardKey || existing.standardKey,
      });
    }
  }

  const mergedPhysicalExam =
    original.physicalExam || organized.physicalExam
      ? {
          height_cm: original.physicalExam?.height_cm ?? organized.physicalExam?.height_cm,
          weight_kg: original.physicalExam?.weight_kg ?? organized.physicalExam?.weight_kg,
          bmi: original.physicalExam?.bmi ?? organized.physicalExam?.bmi,
          bp_mmHg: original.physicalExam?.bp_mmHg || organized.physicalExam?.bp_mmHg,
          pulse_bpm: original.physicalExam?.pulse_bpm ?? organized.physicalExam?.pulse_bpm,
          temperature_c:
            original.physicalExam?.temperature_c ?? organized.physicalExam?.temperature_c,
          spo2_percent:
            original.physicalExam?.spo2_percent ?? organized.physicalExam?.spo2_percent,
          respiratory_rate_per_min:
            original.physicalExam?.respiratory_rate_per_min ??
            organized.physicalExam?.respiratory_rate_per_min,
          classification:
            organized.physicalExam?.classification || original.physicalExam?.classification,
        }
      : undefined;

  const mergedPatientInfo = mergePatientInfoPair(original.patientInfo, organized.patientInfo);
  const mergedLabMetadata = mergeLabMetadataPair(original.labMetadata, organized.labMetadata);
  const mergedVitals = mergeVitalsPair(original.vitals, organized.vitals);
  const mergedRecommendations = deduplicateRecommendationsList([
    ...(original.recommendations || []),
    ...(organized.recommendations || []),
  ]);

  return cleanAndDeduplicateEventData({
    ...original,
    ...organized,
    id: original.id,
    sourceFileId: original.sourceFileId,
    sourceFileName: original.sourceFileName,
    ...(original.additionalSources ? { additionalSources: original.additionalSources } : {}),
    date:
      typeof organized.date === 'string' && organized.date.trim()
        ? organized.date.trim()
        : original.date,
    recordedAt: original.recordedAt,
    ...(mergedPatientInfo ? { patientInfo: mergedPatientInfo } : {}),
    ...(mergedLabMetadata ? { labMetadata: mergedLabMetadata } : {}),
    ...(mergedVitals ? { vitals: mergedVitals } : {}),
    physicalExam: mergedPhysicalExam,
    metrics: Array.from(mergedMetricMap.values()),
    diagnoses:
      Array.isArray(organized.diagnoses) && organized.diagnoses.length > 0
        ? organized.diagnoses
        : original.diagnoses,
    medications:
      Array.isArray(organized.medications) && organized.medications.length > 0
        ? organized.medications
        : original.medications,
    imagingResults:
      Array.isArray(organized.imagingResults) && organized.imagingResults.length > 0
        ? organized.imagingResults
        : original.imagingResults,
    vaccinations:
      Array.isArray(organized.vaccinations) && organized.vaccinations.length > 0
        ? organized.vaccinations
        : original.vaccinations,
    hospitalization: original.hospitalization || organized.hospitalization,
    extractedData:
      mergeExtractedDataRecords(original.extractedData, organized.extractedData) ||
      original.extractedData ||
      organized.extractedData,
    ...(mergedRecommendations ? { recommendations: mergedRecommendations } : {}),
    patientName: original.patientName || organized.patientName,
    patientBirthDate: original.patientBirthDate || organized.patientBirthDate,
    patientGender: original.patientGender || organized.patientGender,
    expectedResultDate: original.expectedResultDate || organized.expectedResultDate,
    expectedResultDescription:
      original.expectedResultDescription || organized.expectedResultDescription,
    ...(original.reviewedAt ? { reviewedAt: original.reviewedAt } : {}),
  });
}
