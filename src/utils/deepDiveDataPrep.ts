import type { FamilyMember, HealthEvent, HealthMetric, HealthProfile, JsonValue } from '../types';
import {
  consolidateTimelineEvents,
  normalizeMedicalText,
} from './deduplicationService';
import {
  classifyHealthMetricForDisplay,
  formatUnifiedMetricForDisplay,
  getHealthMetricStandardKey,
} from './healthMetricService';
import { sanitizeMetricName } from './healthRecordService';
import { cleanAndNormalizeHealthProfile } from './clinicalProfileNormalizer';
import {
  distillHealthEventForDisplay,
  distillMedicalExtractedDataForDeepDive,
  isBillingOrTechnicalNoiseKey,
  isPathologyExtractedKey,
  stripClinicalTextNoise,
} from './timelineDisplayFilter';
import { buildDailyMedicationSchedule } from './medicationReminderService';
import { buildCurrentHealthSnapshot } from './healthCurrentSnapshot';

const CORE_INDICATOR_KEYWORDS = [
  'GLUCOSE', 'GLU', 'HBA1C',
  'CREATININ', 'CREATININE', 'EGFR', 'UREA',
  'ACID_URIC', 'URIC_ACID', 'URIC',
  'TSH', 'FT4', 'FT3',
  'CHOLESTEROL', 'TRIGLYCERID', 'TRIGLYCERIDE', 'HDL_C', 'HDL', 'LDL_C', 'LDL', 'NON_HDL_C',
  'AST', 'ALT', 'GGT', 'SGOT', 'SGPT', 'ALP',
  'BILIRUBIN', 'ALBUMIN', 'PROTEIN_TOTAL',
  'WBC', 'RBC', 'HGB', 'PLT', 'RETIC',
  'BLOOD_GROUP', 'RH_FACTOR', 'ABO', 'RHESUS', 'NHOM_MAU',
  'HBSAG', 'HBSAB', 'HCV_AB', 'ANTI_HCV', 'HIV',
  'AFP', 'CEA', 'CA_125', 'CA_15_3', 'CA_19_9', 'CA_72_4', 'CYFRA', 'PSA',
  'FERRITIN', 'IRON', 'CRP', 'PROCALCITONIN', 'IPTH',
  'URINE_PRO', 'MICROALBUMIN', 'ACR_URINE',
  'PT_COAG', 'APTT', 'APTT_RATIO', 'INR',
  'NA', 'K', 'CL', 'CALCIUM', 'CA_ION',
];

function isCoreIndicator(key: string, name: string): boolean {
  const normKey = key.toUpperCase();
  const normName = name.toUpperCase();
  return CORE_INDICATOR_KEYWORDS.some((kw) => normKey.includes(kw) || normName.includes(kw));
}

const LOW_YIELD_ECHO_GEOMETRY_KEYS = new Set([
  'AO', 'LAD', 'IVSD', 'LVIDD', 'LVPWD', 'IVSS', 'LVIDS', 'LVPWS',
  'RWT', 'LVM', 'RV', 'TAPSE',
  'E_VAN_HAI_LA', 'A_VAN_HAI_LA', 'DT', 'E_A', 'E_MED', 'E_LAT', 'E_E',
  'VP_VAN_HAI_LA', 'GP_VAN_HAI_LA',
  'VP_VAN_DONG_MACH_CHU', 'GP_VAN_DONG_MACH_CHU',
  'TRVMAX', 'VP_VAN_DONG_MACH_PHOI', 'GP_VAN_DONG_MACH_PHOI',
]);

const HEADLINE_SUMMARY_PANEL_KEYS = new Set([
  'GLUCOSE', 'HBA1C', 'CREATININ', 'EGFR', 'ACID_URIC',
  'AST', 'ALT', 'GGT',
  'CHOLESTEROL', 'LDL_C', 'HDL_C', 'TRIGLYCERID',
  'TSH', 'FT4',
  'WBC', 'HGB', 'PLT',
  'VITAMIN_D', 'HBSAG', 'HBSAB', 'URINE_PRO',
]);

const PRIMARY_CLINICAL_PANEL_KEYS = new Set([
  ...HEADLINE_SUMMARY_PANEL_KEYS,
  'UREA', 'ALP', 'BILIRUBIN_TOTAL', 'ALBUMIN', 'PROTEIN_TOTAL',
  'FT3', 'RBC', 'HCT', 'HCV_AB', 'CRP', 'FERRITIN', 'IRON',
  'BLOOD_GROUP', 'RH_FACTOR',
  'CA_125', 'CA_15_3', 'CA_19_9', 'CEA', 'AFP', 'CYFRA_21_1', 'PSA_TOTAL',
]);

const LOW_YIELD_SUB_METRIC_KEYS = new Set([
  'NEU_#', 'LYM_#', 'MONO_#', 'EOS_#', 'BASO_#', 'IG_#', 'IG_PCT',
  'NRBC', 'NRBC_PCT',
  'RDW_CV', 'RDW_SD', 'MPV', 'PDW', 'P_LCR', 'PCT', 'MCH', 'MCHC',
  'EAG', 'CHOL_HDL_RATIO', 'LDL_HDL_RATIO', 'TG_HDL_RATIO', 'NON_HDL_C',
  'BILIRUBIN_DIRECT', 'BILIRUBIN_INDIRECT',
]);

function isLowYieldNormalMetricKey(key: string): boolean {
  return LOW_YIELD_SUB_METRIC_KEYS.has(key) || (key.startsWith('URINE_') && key !== 'URINE_PRO');
}

function resolveMemberGender(member: any, profile: any): 'male' | 'female' | 'other' | undefined {
  const candidates = [member?.gender, profile?.member?.gender];
  return candidates.find(
    (gender): gender is 'male' | 'female' | 'other' =>
      gender === 'male' || gender === 'female' || gender === 'other',
  );
}

type PersonalContextCategory =
  | 'allergies'
  | 'familyHistory'
  | 'lifestyle'
  | 'currentSymptoms'
  | 'homeMonitoring';

interface PersonalContextEntry {
  label: string;
  value: string;
  date?: string;
  eventTitle?: string;
}

const PERSONAL_CONTEXT_PATTERNS: Record<PersonalContextCategory, RegExp> = {
  allergies: /\b(allerg(?:y|ies)|di ung|tien su di ung)\b/i,
  familyHistory: /\b(family history|tien su gia dinh|gia dinh co)\b/i,
  lifestyle: /\b(lifestyle|loi song|sinh hoat|an uong|hut thuoc|ruou bia|van dong)\b/i,
  currentSymptoms: /\b(current symptoms|current complaint|presenting symptoms|trieu chung hien tai|dau hien tai|khieu nai hien tai)\b/i,
  homeMonitoring: /\b(home monitoring|self monitoring|tu theo doi|tu do|tai nha)\b/i,
};

function normalizeContextKey(value: string): string {
  return normalizeMedicalText(value.replace(/([a-z0-9])([A-Z])/g, '$1 $2'))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd');
}

function contextValueToText(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return value.map(contextValueToText).filter(Boolean).join('; ');
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => {
        const text = contextValueToText(item);
        return text ? `${key}: ${text}` : '';
      })
      .filter(Boolean);
    return entries.join('; ');
  }
  return '';
}

function collectPersonalContext(profile: any, events: HealthEvent[]) {
  const entries: Record<PersonalContextCategory, PersonalContextEntry[]> = {
    allergies: [],
    familyHistory: [],
    lifestyle: [],
    currentSymptoms: [],
    homeMonitoring: [],
  };
  const seen = new Set<string>();
  const addEntry = (
    category: PersonalContextCategory,
    label: string,
    value: unknown,
    event?: HealthEvent,
  ) => {
    if (isBillingOrTechnicalNoiseKey(label)) return;
    const rawText = contextValueToText(value);
    const text = stripClinicalTextNoise(rawText, 220);
    if (!text) return;
    const entryKey = `${category}:${normalizeContextKey(label)}:${normalizeContextKey(text)}:${event?.date || ''}`;
    if (seen.has(entryKey) || entries[category].length >= 5) return;
    seen.add(entryKey);
    entries[category].push({
      label: label.slice(0, 80),
      value: text,
      ...(event?.date ? { date: event.date } : {}),
      ...(event?.title ? { eventTitle: event.title.slice(0, 100) } : {}),
    });
  };
  const visit = (
    value: unknown,
    event?: HealthEvent,
    depth = 0,
  ) => {
    if (!value || typeof value !== 'object' || depth > 5) return;
    if (Array.isArray(value)) {
      value.forEach((item) => visit(item, event, depth + 1));
      return;
    }
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const normalizedKey = normalizeContextKey(key);
      const category = (Object.keys(PERSONAL_CONTEXT_PATTERNS) as PersonalContextCategory[])
        .find((candidate) => PERSONAL_CONTEXT_PATTERNS[candidate].test(normalizedKey));
      if (category) {
        addEntry(category, key, item, event);
      } else {
        visit(item, event, depth + 1);
      }
    }
  };

  const excludedProfileKeys = new Set([
    'timeline',
    'sources',
    'summary',
    'aianalysis',
    'aideepanalysis',
    'medicationlogs',
  ]);
  if (profile && typeof profile === 'object') {
    const relevantProfileData = Object.fromEntries(
      Object.entries(profile).filter(([key]) => !excludedProfileKeys.has(normalizeContextKey(key))),
    );
    visit(relevantProfileData);
  }
  for (const event of events) {
    visit(event.extractedData, event);
    const labeledNotes = [event.notes, event.advice]
      .filter((text): text is string => Boolean(text?.trim()))
      .join('\n');
    const normalizedNotes = normalizeContextKey(labeledNotes);
    const noteCategory = (Object.keys(PERSONAL_CONTEXT_PATTERNS) as PersonalContextCategory[])
      .find((category) => PERSONAL_CONTEXT_PATTERNS[category].test(normalizedNotes));
    if (noteCategory && /[:：]/.test(labeledNotes)) {
      addEntry(noteCategory, 'Ghi chú hồ sơ', labeledNotes, event);
    }

    const looksLikeHomeMonitoring =
      /\b(tai nha|tu do|home monitoring|self monitoring)\b/i.test(
        normalizeContextKey(`${event.title} ${event.notes || ''}`),
      );
    if (looksLikeHomeMonitoring) {
      for (const metric of event.metrics || []) {
        addEntry(
          'homeMonitoring',
          metric.name,
          `${metric.value}${metric.unit ? ` ${metric.unit}` : ''}`,
          event,
        );
      }
      if (event.vitals) addEntry('homeMonitoring', 'Sinh hiệu tự đo', event.vitals, event);
      if (event.physicalExam) addEntry('homeMonitoring', 'Thể trạng tự theo dõi', event.physicalExam, event);
    }
  }

  return Object.fromEntries(
    (Object.keys(entries) as PersonalContextCategory[]).map((category) => [
      category,
      {
        status: entries[category].length > 0 ? 'recorded' : 'not_recorded',
        entries: entries[category],
      },
    ]),
  ) as Record<PersonalContextCategory, { status: 'recorded' | 'not_recorded'; entries: PersonalContextEntry[] }>;
}

function calculateAgeAtDate(birthDate?: string, date?: string): number | undefined {
  if (!birthDate || !date) return undefined;
  const birthDateOnly = birthDate.slice(0, 10);
  const dateOnly = date.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birthDateOnly) || !/^\d{4}-\d{2}-\d{2}$/.test(dateOnly)) {
    return undefined;
  }
  const birth = new Date(`${birthDateOnly}T00:00:00.000Z`);
  const atDate = new Date(`${dateOnly}T00:00:00.000Z`);
  if (
    !Number.isFinite(birth.getTime()) ||
    !Number.isFinite(atDate.getTime()) ||
    birth.toISOString().slice(0, 10) !== birthDateOnly ||
    atDate.toISOString().slice(0, 10) !== dateOnly
  ) {
    return undefined;
  }
  if (atDate < birth) return undefined;
  let age = atDate.getUTCFullYear() - birth.getUTCFullYear();
  if (
    atDate.getUTCMonth() < birth.getUTCMonth() ||
    (atDate.getUTCMonth() === birth.getUTCMonth() && atDate.getUTCDate() < birth.getUTCDate())
  ) {
    age--;
  }
  return age;
}

/**
 * Tiền xử lý dữ liệu trước khi gửi cho Phân tích Chuyên sâu 4 lớp (AI Deep-Dive):
 * - Áp dụng Clinical JSON Cleaner & Normalizer làm sạch, khử trùng lặp và đồng bộ cờ cảnh báo.
 * - Đọc từ JSON thành viên nguyên bản nhưng KHÔNG làm thay đổi dữ liệu gốc.
 * - Tái sử dụng cơ chế cô đọng chống trùng lặp (chẩn đoán, thuốc, hình ảnh, xét nghiệm, lời dặn).
 * - Tính lại trạng thái bất thường theo chuẩn lâm sàng mới (giới tính, đơn vị tương đương, kết quả định tính).
 * - Loại bỏ nhiễu hành chính nhưng bảo toàn đầy đủ mô tả hình ảnh, giải phẫu bệnh, khuyến nghị và lời dặn y khoa.
 */
export function prepareDataForDeepDive(member: any, profile: any) {
  const normalizedProfile =
    profile && typeof profile === 'object'
      ? cleanAndNormalizeHealthProfile(profile)
      : profile;

  const memberName = member?.name || normalizedProfile?.member?.name || 'Thành viên';
  const resolvedGender = resolveMemberGender(member, normalizedProfile);
  const gender = resolvedGender || 'N/A';
  const birthDateCandidates = [member?.birthDate, normalizedProfile?.member?.birthDate];
  const birthDate = birthDateCandidates.find(
    (value): value is string =>
      typeof value === 'string' &&
      calculateAgeAtDate(value, new Date().toISOString().slice(0, 10)) !== undefined,
  ) || 'N/A';
  const medicalHistory = normalizedProfile?.medicalHistory || { surgeries: [], chronicConditions: [] };

  const timeline: HealthEvent[] = Array.isArray(normalizedProfile?.timeline) ? normalizedProfile.timeline : [];
  const consolidatedTimeline = consolidateTimelineEvents(timeline);
  const sortedEvents = [...consolidatedTimeline.timeline].sort(
    (a, b) =>
      new Date(a.date || a.recordedAt).getTime() -
      new Date(b.date || b.recordedAt).getTime(),
  );
  const personalContext = collectPersonalContext(normalizedProfile, timeline);
  const medicationSchedule = buildDailyMedicationSchedule(normalizedProfile);
  const activeMedicationContext = medicationSchedule.activeMedications.map((medication) => ({
    name: medication.name,
    ...(medication.dosage ? { dosage: medication.dosage } : {}),
    ...(medication.effectiveDosePerIntake
      ? { dosePerIntake: medication.effectiveDosePerIntake }
      : {}),
    ...(medication.effectiveSlots.length > 0
      ? { schedule: medication.effectiveSlots }
      : {}),
    ...(medication.effectiveInstructions
      ? { instructions: medication.effectiveInstructions }
      : {}),
    startDate: medication.effectiveStartDate,
    ...(medication.effectiveEndDate ? { endDate: medication.effectiveEndDate } : {}),
    startDateBasis: medication.override?.startDate ? 'explicit_schedule_date' : 'prescription_event_date',
    ...(medication.eventDiagnoses?.length
      ? { recordedIndication: medication.eventDiagnoses }
      : {}),
    sourceEvent: medication.eventTitle,
    maintenance: medication.isMaintenance,
    actualUseConfirmedToday: medicationSchedule.slots.some((slot) =>
      slot.doses.some((dose) => dose.medicationKey === medication.medicationKey && dose.taken),
    ),
  }));
  const latestMedicationEvent = [...sortedEvents]
    .reverse()
    .find((event) => Array.isArray(event.medications) && event.medications.length > 0);
  const latestRecordedMedicationContext = latestMedicationEvent
    ? {
        eventDate: latestMedicationEvent.date,
        eventTitle: latestMedicationEvent.title,
        ...(latestMedicationEvent.diagnoses?.length
          ? { recordedIndication: latestMedicationEvent.diagnoses }
          : {}),
        medications: latestMedicationEvent.medications.map((medication) => ({
          name: medication.name,
          ...(medication.dosage ? { dosage: medication.dosage } : {}),
          ...(medication.frequency ? { frequency: medication.frequency } : {}),
          ...(medication.duration ? { duration: medication.duration } : {}),
          ...(medication.timing ? { timing: medication.timing } : {}),
          ...(medication.instructions ? { instructions: medication.instructions } : {}),
        })),
      }
    : undefined;
  const currentMedicationContext = {
    status: activeMedicationContext.length > 0
      ? 'tracked_active'
      : latestRecordedMedicationContext
        ? 'latest_prescription_only'
        : 'not_recorded',
    activeAccordingToAppSchedule: activeMedicationContext,
    ...(latestRecordedMedicationContext
      ? { latestRecordedPrescription: latestRecordedMedicationContext }
      : {}),
  };
  const originalEventCount = timeline.length;
  const preparedEventCount = sortedEvents.length;

  const eventTimestamps = sortedEvents
    .map((evt) => new Date(evt.date || evt.recordedAt || 0).getTime())
    .filter((ts) => Number.isFinite(ts) && ts > 0);
  const latestEventMs = eventTimestamps.length > 0 ? Math.max(...eventTimestamps) : 0;
  const focusEndDate = new Date(Math.max(Date.now(), latestEventMs));
  const focusStartDate = new Date(focusEndDate);
  focusStartDate.setFullYear(focusStartDate.getFullYear() - 3);
  const focusStartMs = focusStartDate.getTime();

  let recent3YearsEventCount = 0;
  let historicalBefore3YearsCount = 0;

  const parseNumericMetricVal = (valText: string): number | undefined => {
    const cleaned = valText.replace(/,/g, '.').match(/-?\d+(?:\.\d+)?/);
    if (!cleaned) return undefined;
    const num = Number(cleaned[0]);
    return Number.isFinite(num) ? num : undefined;
  };

  interface PreDistilledMetricEntry {
    name: string;
    key: string;
    seriesKey: string;
    val: string;
    unit: string;
    st: string;
    isAbnormal: boolean;
    isCore: boolean;
    needsReview: boolean;
    reviewNote?: string;
    ref?: string;
    numericVal?: number;
  }

  const perEventDistilled = sortedEvents.map((evt) => {
    const evtTs = new Date(evt.date || evt.recordedAt || 0).getTime();
    const inFocus3Y = Number.isFinite(evtTs) && evtTs >= focusStartMs;
    if (inFocus3Y) recent3YearsEventCount++;
    else historicalBefore3YearsCount++;

    const distilled = distillHealthEventForDisplay(evt);
    const hasCardiacEchoContext =
      distilled.imagingResults.some((img) =>
        /\b(sieu am tim|echocardiogram|doppler tim)\b/i.test(normalizeMedicalText(img.modality)),
      ) ||
      distilled.metrics.filter((metric) =>
        LOW_YIELD_ECHO_GEOMETRY_KEYS.has(getHealthMetricStandardKey(metric).toUpperCase()),
      ).length >= 4;

    const candidateMetrics: PreDistilledMetricEntry[] = distilled.metrics
      .map((m: HealthMetric): PreDistilledMetricEntry | null => {
        const displayOrRaw = distilled.metricDisplayNames.get(m) || String(m.name || '');
        const cleanName = sanitizeMetricName(displayOrRaw);
        const standardKey = getHealthMetricStandardKey(m).toUpperCase();
        const { rangeStatus, isAbnormal } = classifyHealthMetricForDisplay(m, resolvedGender);
        const st =
          rangeStatus !== 'unknown'
            ? rangeStatus
            : isAbnormal
              ? 'abnormal'
              : 'unknown';
        const isCore = isCoreIndicator(standardKey, cleanName);
        if (
          hasCardiacEchoContext &&
          LOW_YIELD_ECHO_GEOMETRY_KEYS.has(standardKey) &&
          !isAbnormal &&
          !m.needsReview &&
          !isCore
        ) {
          return null;
        }
        if (!(inFocus3Y || isAbnormal || isCore || m.needsReview)) {
          return null;
        }
        const unified = formatUnifiedMetricForDisplay(m, resolvedGender);
        const refOut = (unified.primaryRefRangeText || m.refRange || '').trim().slice(0, 80);
        const seriesKey = standardKey && standardKey !== 'OTHER'
          ? standardKey
          : normalizeContextKey(cleanName);
        return {
          name: cleanName.slice(0, 80),
          key: standardKey,
          seriesKey,
          val: String(unified.valueText).slice(0, 60),
          unit: String(unified.unitText || '').slice(0, 32),
          st,
          isAbnormal: isAbnormal || (st !== 'normal' && st !== 'unknown'),
          isCore,
          needsReview: Boolean(m.needsReview),
          ...(m.reviewNote ? { reviewNote: stripClinicalTextNoise(m.reviewNote, 160) } : {}),
          ...(refOut ? { ref: refOut } : {}),
          numericVal: parseNumericMetricVal(String(unified.valueText)),
        };
      })
      .filter((m): m is PreDistilledMetricEntry => m !== null);

    return { evt, inFocus3Y, distilled, candidateMetrics };
  });

  // Track which metrics show abnormal values, status transitions, or notable fluctuations across visits
  const seriesStats = new Map<
    string,
    {
      latestEventIndex: number;
      hasAbnormalOrReview: boolean;
      statuses: Set<string>;
      minVal?: number;
      maxVal?: number;
      distinctTextVals: Set<string>;
    }
  >();

  perEventDistilled.forEach((entry, eventIdx) => {
    for (const metric of entry.candidateMetrics) {
      const existing = seriesStats.get(metric.seriesKey) || {
        latestEventIndex: eventIdx,
        hasAbnormalOrReview: false,
        statuses: new Set<string>(),
        distinctTextVals: new Set<string>(),
      };
      existing.latestEventIndex = eventIdx;
      if (metric.isAbnormal || metric.needsReview) existing.hasAbnormalOrReview = true;
      existing.statuses.add(metric.st);
      if (metric.numericVal !== undefined) {
        existing.minVal = existing.minVal === undefined ? metric.numericVal : Math.min(existing.minVal, metric.numericVal);
        existing.maxVal = existing.maxVal === undefined ? metric.numericVal : Math.max(existing.maxVal, metric.numericVal);
      } else {
        existing.distinctTextVals.add(normalizeContextKey(metric.val));
      }
      seriesStats.set(metric.seriesKey, existing);
    }
  });

  const dynamicSeriesKeys = new Set<string>();
  for (const [seriesKey, stat] of seriesStats.entries()) {
    const isLowYieldSeries = isLowYieldNormalMetricKey(seriesKey);
    const hasNotableNumericChange =
      !isLowYieldSeries &&
      stat.minVal !== undefined &&
      stat.maxVal !== undefined &&
      stat.maxVal !== stat.minVal &&
      (Math.abs(stat.minVal) < 1e-6 ? stat.maxVal > 0 : (stat.maxVal - stat.minVal) / Math.max(Math.abs(stat.minVal), 1e-6) >= 0.15);
    if (
      stat.hasAbnormalOrReview ||
      stat.statuses.size > 1 ||
      hasNotableNumericChange ||
      stat.distinctTextVals.size > 1
    ) {
      dynamicSeriesKeys.add(seriesKey);
    }
  }

  const boundExtractedData = (rawExt?: Record<string, JsonValue>): Record<string, JsonValue> | undefined => {
    if (!rawExt) return undefined;
    const entries = Object.entries(rawExt)
      .filter(([key]) => !isBillingOrTechnicalNoiseKey(key))
      .sort(([keyA], [keyB]) => Number(isPathologyExtractedKey(keyB)) - Number(isPathologyExtractedKey(keyA)));
    const result: Record<string, JsonValue> = {};
    let totalChars = 0;
    for (const [key, val] of entries) {
      if (Object.keys(result).length >= 12) break;
      const isPathology = isPathologyExtractedKey(key);
      const maxFieldChars = isPathology ? 800 : 320;
      let cleanedVal: JsonValue = val;
      if (typeof val === 'string') {
        const cleanedText = stripClinicalTextNoise(val, maxFieldChars);
        if (!cleanedText) continue;
        cleanedVal = cleanedText;
      } else if (Array.isArray(val)) {
        cleanedVal = val.slice(0, 8).map((item) =>
          typeof item === 'string' ? stripClinicalTextNoise(item, 180) : item,
        );
      }
      const nextSerializedLen = JSON.stringify(cleanedVal).length + key.length;
      if (totalChars > 0 && totalChars + nextSerializedLen > 1_600 && !isPathology) {
        continue;
      }
      result[key] = cleanedVal;
      totalChars += nextSerializedLen;
    }
    return Object.keys(result).length > 0 ? result : undefined;
  };

  const prunedEvents = perEventDistilled.map(({ evt, inFocus3Y, distilled, candidateMetrics }, eventIdx) => {
    const metricCap = inFocus3Y ? 30 : 20;
    const candidateForEvent = candidateMetrics.filter((m) => {
      if (m.isAbnormal || m.needsReview || dynamicSeriesKeys.has(m.seriesKey)) {
        return true;
      }
      const stat = seriesStats.get(m.seriesKey);
      return stat?.latestEventIndex === eventIdx;
    });
    const scoreMetricForDeepDive = (m: PreDistilledMetricEntry): number => {
      if (m.isAbnormal || m.needsReview) {
        return 100 + (HEADLINE_SUMMARY_PANEL_KEYS.has(m.key) ? 15 : PRIMARY_CLINICAL_PANEL_KEYS.has(m.key) ? 10 : 0);
      }
      let score = 0;
      if (HEADLINE_SUMMARY_PANEL_KEYS.has(m.key)) score += 35;
      else if (PRIMARY_CLINICAL_PANEL_KEYS.has(m.key)) score += 20;
      if (dynamicSeriesKeys.has(m.seriesKey)) score += 10;
      if (m.isCore) score += 5;
      if (isLowYieldNormalMetricKey(m.key)) score -= 10;
      return score;
    };
    const keepSet =
      candidateForEvent.length > metricCap
        ? new Set(
            [...candidateForEvent]
              .sort((a, b) => scoreMetricForDeepDive(b) - scoreMetricForDeepDive(a))
              .slice(0, metricCap),
          )
        : null;
    const filteredMetrics = (keepSet
      ? candidateForEvent.filter((m) => keepSet.has(m))
      : candidateForEvent
    )
      .sort((a, b) => Number(b.isAbnormal || b.needsReview) - Number(a.isAbnormal || a.needsReview))
      .map((m) => ({
        name: m.name,
        key: m.key,
        val: m.val,
        unit: m.unit,
        st: m.st,
        ...(m.ref && (m.isAbnormal || m.needsReview || m.st !== 'normal') ? { ref: m.ref } : {}),
        ...(m.needsReview
          ? {
              needsReview: true,
              ...(m.reviewNote ? { reviewNote: m.reviewNote } : {}),
            }
          : {}),
      }));

    // Giữ trọn vẹn finding + conclusion (đã làm sạch & giới hạn độ dài hợp lý)
    const imagingResults = distilled.imagingResults
      .map((img) => {
        const conclusion = stripClinicalTextNoise(String(img.conclusion || ''), 250);
        const finding = stripClinicalTextNoise(String(img.findings || ''), 450);
        if (!conclusion && !finding) return null;
        return {
          mod: (img.modality || 'Chẩn đoán hình ảnh').slice(0, 80),
          ...(finding ? { finding } : {}),
          ...(conclusion ? { conclusion } : {}),
        };
      })
      .filter((img): img is NonNullable<typeof img> => img !== null);

    const meds = distilled.medications
      .slice(0, inFocus3Y ? 20 : 12)
      .map((med) => {
        const cleanInst = med.showInstructions && med.instructions
          ? stripClinicalTextNoise(String(med.instructions), 120)
          : '';
        return {
          n: med.name.trim().slice(0, 100),
          ...(med.dosage ? { dos: String(med.dosage).trim().slice(0, 60) } : {}),
          ...(med.frequency ? { freq: String(med.frequency).trim().slice(0, 60) } : {}),
          ...(med.duration ? { dur: String(med.duration).trim().slice(0, 40) } : {}),
          ...(cleanInst ? { inst: cleanInst } : {}),
        };
      });

    const vacc = Array.isArray(evt.vaccinations)
      ? evt.vaccinations
          .filter((v) => v && typeof v.vaccineName === 'string' && v.vaccineName.trim())
          .slice(0, 12)
          .map((v) => ({
            n: v.vaccineName.trim().slice(0, 100),
            ...(v.targetDisease ? { target: String(v.targetDisease).trim().slice(0, 80) } : {}),
            ...(v.doseNumber !== undefined ? { dose: v.doseNumber } : {}),
            ...(v.lotNumber ? { lot: String(v.lotNumber).trim().slice(0, 40) } : {}),
            ...(v.administeredDate ? { d: v.administeredDate } : {}),
          }))
      : [];

    const hospSummary = evt.hospitalization?.treatmentSummary
      ? stripClinicalTextNoise(String(evt.hospitalization.treatmentSummary), 600)
      : '';
    const hospSurgery = evt.hospitalization?.surgicalNotes
      ? stripClinicalTextNoise(String(evt.hospitalization.surgicalNotes), 600)
      : '';
    const hosp = evt.hospitalization && typeof evt.hospitalization === 'object'
      ? {
          ...(evt.hospitalization.admissionDate ? { adm: evt.hospitalization.admissionDate } : {}),
          ...(evt.hospitalization.dischargeDate ? { dis: evt.hospitalization.dischargeDate } : {}),
          ...(evt.hospitalization.department
            ? { dept: String(evt.hospitalization.department).trim().slice(0, 80) }
            : {}),
          ...(hospSummary ? { summary: hospSummary } : {}),
          ...(hospSurgery ? { surgery: hospSurgery } : {}),
        }
      : undefined;

    const guidanceCorpus = [
      distilled.advice || '',
      distilled.recommendations.join(' '),
      distilled.notes || '',
    ]
      .filter(Boolean)
      .join(' ');
    const extractedData = boundExtractedData(
      distillMedicalExtractedDataForDeepDive(evt, guidanceCorpus),
    );

    const physicalExam = evt.physicalExam;
    const phys = physicalExam || evt.vitals
      ? {
          ...((physicalExam?.height_cm ?? evt.vitals?.heightCm) !== undefined &&
          (physicalExam?.height_cm ?? evt.vitals?.heightCm) !== null
            ? { h: physicalExam?.height_cm ?? evt.vitals?.heightCm }
            : {}),
          ...((physicalExam?.weight_kg ?? evt.vitals?.weightKg) !== undefined &&
          (physicalExam?.weight_kg ?? evt.vitals?.weightKg) !== null
            ? { w: physicalExam?.weight_kg ?? evt.vitals?.weightKg }
            : {}),
          ...((physicalExam?.bp_mmHg || evt.vitals?.bloodPressure)
            ? { bp: physicalExam?.bp_mmHg || evt.vitals?.bloodPressure }
            : {}),
          ...((physicalExam?.bmi ?? evt.vitals?.bmi) !== undefined &&
          (physicalExam?.bmi ?? evt.vitals?.bmi) !== null
            ? { bmi: physicalExam?.bmi ?? evt.vitals?.bmi }
            : {}),
          ...((physicalExam?.pulse_bpm ?? evt.vitals?.pulseBpm) !== undefined &&
          (physicalExam?.pulse_bpm ?? evt.vitals?.pulseBpm) !== null
            ? { pulse: physicalExam?.pulse_bpm ?? evt.vitals?.pulseBpm }
            : {}),
          ...((physicalExam?.temperature_c ?? evt.vitals?.temperatureC) !== undefined &&
          (physicalExam?.temperature_c ?? evt.vitals?.temperatureC) !== null
            ? { tempC: physicalExam?.temperature_c ?? evt.vitals?.temperatureC }
            : {}),
          ...((physicalExam?.spo2_percent ?? evt.vitals?.spo2Percent) !== undefined &&
          (physicalExam?.spo2_percent ?? evt.vitals?.spo2Percent) !== null
            ? { spo2: physicalExam?.spo2_percent ?? evt.vitals?.spo2Percent }
            : {}),
          ...((physicalExam?.respiratory_rate_per_min ?? evt.vitals?.respiratoryRatePerMin) !== undefined &&
          (physicalExam?.respiratory_rate_per_min ?? evt.vitals?.respiratoryRatePerMin) !== null
            ? { respRate: physicalExam?.respiratory_rate_per_min ?? evt.vitals?.respiratoryRatePerMin }
            : {}),
          ...(physicalExam?.classification ? { cls: physicalExam.classification } : {}),
          ...(physicalExam?.needsReview
            ? {
                needsReview: true,
                ...(physicalExam.reviewNote ? { reviewNote: stripClinicalTextNoise(physicalExam.reviewNote, 160) } : {}),
              }
            : {}),
        }
      : undefined;

    const cleanAdvice = distilled.advice ? stripClinicalTextNoise(distilled.advice, 500) : '';
    const cleanNotes = distilled.notes ? stripClinicalTextNoise(distilled.notes, 350) : '';
    const cleanRecs = distilled.recommendations
      .map((item) => stripClinicalTextNoise(item, 180))
      .filter(Boolean)
      .slice(0, 8);

    return {
      d: evt.date,
      inFocus3Y,
      t: String(evt.title || '').slice(0, 120),
      type: evt.type,
      ...(calculateAgeAtDate(birthDate, evt.date || evt.recordedAt) !== undefined
        ? { ageYearsAtEvent: calculateAgeAtDate(birthDate, evt.date || evt.recordedAt) }
        : {}),
      facility: (distilled.facility || evt.facility || '').slice(0, 100) || undefined,
      diag: distilled.diagnoses.slice(0, 20).map((d) => d.slice(0, 160)),
      ...(meds.length > 0 ? { meds } : {}),
      ...(filteredMetrics.length > 0 ? { metrics: filteredMetrics } : {}),
      ...(imagingResults.length > 0 ? { img: imagingResults.slice(0, 15) } : {}),
      ...(vacc.length > 0 ? { vacc } : {}),
      ...(hosp && Object.keys(hosp).length > 0 ? { hosp } : {}),
      ...(extractedData && Object.keys(extractedData).length > 0 ? { ext: extractedData } : {}),
      ...(cleanAdvice ? { adv: cleanAdvice } : {}),
      ...(cleanRecs.length > 0 ? { rec: cleanRecs } : {}),
      ...(cleanNotes ? { notes: cleanNotes } : {}),
      ...(distilled.followUpText ? { followUp: distilled.followUpText.slice(0, 120) } : {}),
      ...(evt.expectedResultDate || evt.expectedResultDescription
        ? {
            resultExpected: {
              ...(evt.expectedResultDate ? { date: evt.expectedResultDate } : {}),
              ...(evt.expectedResultDescription ? { item: evt.expectedResultDescription.slice(0, 120) } : {}),
            },
          }
        : {}),
      ...(phys && Object.keys(phys).length > 0 ? { phys } : {}),
      ...(evt.needsReview
        ? {
            needsReview: true,
            ...(evt.reviewNote ? { reviewNote: stripClinicalTextNoise(evt.reviewNote, 160) } : {}),
          }
        : {}),
    };
  });

  const period = sortedEvents.length > 0
    ? {
        from: sortedEvents[0].date || sortedEvents[0].recordedAt || '',
        to: sortedEvents[sortedEvents.length - 1].date || sortedEvents[sortedEvents.length - 1].recordedAt || '',
      }
    : undefined;

  const recentCycles =
    resolvedGender === 'female' && Array.isArray((profile as HealthProfile | undefined)?.cycles)
      ? [...((profile as HealthProfile).cycles || [])]
          .filter((c) => c && c.startDate)
          .sort((a, b) => String(b.startDate).localeCompare(String(a.startDate)))
          .slice(0, 6)
          .map((c) => ({
            start: c.startDate,
            ...(c.endDate ? { end: c.endDate } : {}),
            ...(c.flowLevel ? { flow: c.flowLevel } : {}),
          }))
      : [];

  const reviewAlerts = sortedEvents
    .filter((evt) => Boolean(evt.needsReview && evt.reviewNote))
    .map((evt) => `${evt.date || 'N/A'} (${evt.title}): ${stripClinicalTextNoise(evt.reviewNote, 160)}`)
    .slice(0, 20);

  const snapshotMember: FamilyMember = (member && typeof member === 'object' ? member : normalizedProfile?.member) || {
    id: 'member',
    name: memberName,
    driveFolderId: '',
    profileFileId: '',
  };
  const currentHealthSnapshot = normalizedProfile && typeof normalizedProfile === 'object'
    ? buildCurrentHealthSnapshot(snapshotMember, normalizedProfile as HealthProfile)
    : undefined;

  return {
    p: {
      n: memberName,
      g: gender,
      b: birthDate,
      ...(calculateAgeAtDate(birthDate, new Date().toISOString().slice(0, 10)) !== undefined
        ? { ageYearsNow: calculateAgeAtDate(birthDate, new Date().toISOString().slice(0, 10)) }
        : {}),
    },
    ...(currentHealthSnapshot ? { currentHealthSnapshot } : {}),
    h: medicalHistory,
    totalEvents: originalEventCount,
    preparedEvents: preparedEventCount,
    ...(consolidatedTimeline.mergedCount > 0
      ? {
          episodeConsolidation: {
            originalEvents: originalEventCount,
            consolidatedEvents: preparedEventCount,
            mergedRecords: consolidatedTimeline.mergedCount,
          },
        }
      : {}),
    personalContext,
    currentMedicationContext,
    ...(period ? { period } : {}),
    focusWindow: {
      years: 3,
      from: focusStartDate.toISOString().slice(0, 10),
      to: focusEndDate.toISOString().slice(0, 10),
      recent3YearsEventCount,
      historicalBefore3YearsCount,
    },
    ...(recentCycles.length > 0 ? { cycles: recentCycles } : {}),
    ...(normalizedProfile?.summary
      ? {
          summary: {
            latestEventDate: normalizedProfile.summary.latestEventDate,
            latestDiagnoses: Array.isArray(normalizedProfile.summary.latestDiagnoses)
              ? normalizedProfile.summary.latestDiagnoses.slice(0, 15)
              : [],
            ...(normalizedProfile.summary.bloodType ? { bloodType: normalizedProfile.summary.bloodType } : {}),
            nextFollowUp: normalizedProfile.summary.nextFollowUp,
            ...(Array.isArray(normalizedProfile.summary.clinicalPendingItems) &&
            normalizedProfile.summary.clinicalPendingItems.length > 0
              ? { clinicalPendingItems: normalizedProfile.summary.clinicalPendingItems.slice(0, 15) }
              : {}),
            ...(normalizedProfile.summary.narrative
              ? { narrative: String(normalizedProfile.summary.narrative).slice(0, 700) }
              : {}),
            ...(normalizedProfile.summary.narrativeUpdatedAt
              ? { narrativeUpdatedAt: normalizedProfile.summary.narrativeUpdatedAt }
              : {}),
          },
        }
      : {}),
    ...(reviewAlerts.length > 0 ? { dataReviewAlerts: reviewAlerts } : {}),
    tm: prunedEvents,
  };
}

export function prepareNarrativeSummaryInput(member: unknown, profile: unknown) {
  const prepared = prepareDataForDeepDive(member, profile);

  const summary = prepared.summary
    ? (() => {
        const nextSummary = { ...prepared.summary };
        delete nextSummary.narrative;
        delete nextSummary.narrativeUpdatedAt;
        return nextSummary;
      })()
    : undefined;

  const recordedPersonalContext = Object.fromEntries(
    Object.entries(prepared.personalContext || {}).filter(([, val]) => val?.status === 'recorded'),
  );

  const activeMedsCompact = prepared.currentMedicationContext.activeAccordingToAppSchedule
    .slice(0, 10)
    .map((m) => ({
      name: m.name,
      ...(m.dosage ? { dosage: m.dosage } : {}),
      startDate: m.startDate,
      maintenance: m.maintenance,
    }));

  const latestRxCompact = prepared.currentMedicationContext.latestRecordedPrescription
    ? {
        eventDate: prepared.currentMedicationContext.latestRecordedPrescription.eventDate,
        eventTitle: prepared.currentMedicationContext.latestRecordedPrescription.eventTitle,
        medications: prepared.currentMedicationContext.latestRecordedPrescription.medications
          .slice(0, 8)
          .map((m) => ({
            name: m.name,
            ...(m.dosage ? { dosage: m.dosage } : {}),
          })),
      }
    : undefined;

  const scoreNarrativePathologyKey = (rawKey: string): number => {
    const k = normalizeContextKey(rawKey);
    if (/ket luan|pathologicaldiagnosis|pathologicalconclusion|pathologyresult|ket qua giai phau|ket qua cat lanh/.test(k)) {
      return 3;
    }
    if (/vi the|dai the|immunohistochemistry|margins|dien cat|histolog|microscopic|gross/.test(k)) {
      return 2;
    }
    if (/vi tri|biopsy site|sinh thiet/.test(k)) {
      return 1;
    }
    if (/nhuom|staining|pathcode|ma so lame|lame/.test(k)) {
      return -1;
    }
    return 0;
  };

  const totalPreparedEvents = prepared.tm.length;
  const compactEvents = prepared.tm.map((evt, idx) => {
    const isLatestEvent = idx === totalPreparedEvents - 1;
    const isLatestWindow = idx >= Math.max(0, totalPreparedEvents - 3);
    const metricLimit = isLatestEvent ? 20 : 12;
    const rawMetrics = evt.metrics || [];
    const scoreNarrativeMetric = (m: (typeof rawMetrics)[number]): number => {
      const isFlagged = Boolean(m.needsReview || (m.st !== 'normal' && m.st !== 'unknown'));
      if (isFlagged) {
        return 100 + (HEADLINE_SUMMARY_PANEL_KEYS.has(m.key) ? 15 : PRIMARY_CLINICAL_PANEL_KEYS.has(m.key) ? 10 : 0);
      }
      let score = 0;
      if (HEADLINE_SUMMARY_PANEL_KEYS.has(m.key)) score += 35;
      else if (PRIMARY_CLINICAL_PANEL_KEYS.has(m.key)) score += 20;
      if (isCoreIndicator(m.key, m.name)) score += 5;
      if (isLowYieldNormalMetricKey(m.key)) score -= 10;
      return score;
    };
    const prioritizedMetrics = rawMetrics
      .filter((m) => {
        const isFlagged = m.needsReview || (m.st !== 'normal' && m.st !== 'unknown');
        return isFlagged || isLatestEvent;
      })
      .sort((a, b) => scoreNarrativeMetric(b) - scoreNarrativeMetric(a))
      .slice(0, metricLimit)
      .map((m) => ({
        name: m.name,
        key: m.key,
        val: m.val,
        unit: m.unit,
        st: m.st,
        ...(m.ref && (m.needsReview || (m.st !== 'normal' && m.st !== 'unknown')) ? { ref: m.ref } : {}),
        ...(m.needsReview ? { needsReview: true } : {}),
      }));

    const compactImaging = (evt.img || [])
      .slice(0, 8)
      .map((img) => {
        const conclusion = img.conclusion ? stripClinicalTextNoise(img.conclusion, 220) : '';
        const keepShortFinding =
          img.finding &&
          (!conclusion ||
            (/\d/.test(img.finding) && !/\d/.test(conclusion) && conclusion.length < 60));
        return {
          mod: img.mod,
          ...(conclusion ? { conclusion } : {}),
          ...(keepShortFinding && img.finding ? { finding: stripClinicalTextNoise(img.finding, 160) } : {}),
        };
      });

    const compactExt = evt.ext
      ? Object.fromEntries(
          Object.entries(evt.ext)
            .filter(([k]) => isPathologyExtractedKey(k))
            .sort(([kA], [kB]) => scoreNarrativePathologyKey(kB) - scoreNarrativePathologyKey(kA))
            .slice(0, 3)
            .map(([k, v]) => [
              k,
              typeof v === 'string'
                ? stripClinicalTextNoise(v, scoreNarrativePathologyKey(k) >= 3 ? 320 : 220)
                : v,
            ]),
        )
      : undefined;

    const cleanAdv = isLatestWindow && evt.adv ? stripClinicalTextNoise(evt.adv, 260) : '';
    const cleanRecs =
      isLatestWindow && evt.rec && evt.rec.length > 0
        ? evt.rec
            .slice(0, 2)
            .map((item) => stripClinicalTextNoise(item, 180))
            .filter(Boolean)
        : [];

    return {
      d: evt.d,
      inFocus3Y: evt.inFocus3Y,
      t: evt.t,
      type: evt.type,
      diag: (evt.diag || []).slice(0, 8),
      ...(evt.meds && evt.meds.length > 0
        ? {
            meds: evt.meds.slice(0, 8).map((med) => ({
              n: med.n,
              ...(med.dos ? { dos: med.dos } : {}),
            })),
          }
        : {}),
      ...(prioritizedMetrics.length > 0 ? { metrics: prioritizedMetrics } : {}),
      ...(compactImaging.length > 0 ? { img: compactImaging } : {}),
      ...(evt.vacc && evt.vacc.length > 0 ? { vacc: evt.vacc.slice(0, 6) } : {}),
      ...(evt.hosp ? { hosp: evt.hosp } : {}),
      ...(compactExt && Object.keys(compactExt).length > 0 ? { ext: compactExt } : {}),
      ...(cleanAdv ? { adv: cleanAdv } : {}),
      ...(cleanRecs.length > 0 ? { rec: cleanRecs } : {}),
      ...(evt.followUp ? { followUp: evt.followUp } : {}),
      ...(evt.resultExpected ? { resultExpected: evt.resultExpected } : {}),
      ...(evt.needsReview ? { needsReview: true } : {}),
    };
  });

  return {
    p: prepared.p,
    h: prepared.h,
    totalEvents: prepared.totalEvents,
    preparedEvents: prepared.preparedEvents,
    ...(prepared.episodeConsolidation ? { episodeConsolidation: prepared.episodeConsolidation } : {}),
    ...(Object.keys(recordedPersonalContext).length > 0 ? { personalContext: recordedPersonalContext } : {}),
    currentMedicationContext: {
      status: prepared.currentMedicationContext.status,
      activeAccordingToAppSchedule: activeMedsCompact,
      ...(latestRxCompact ? { latestRecordedPrescription: latestRxCompact } : {}),
    },
    ...(prepared.period ? { period: prepared.period } : {}),
    focusWindow: prepared.focusWindow,
    ...(prepared.cycles && prepared.cycles.length > 0 ? { cycles: prepared.cycles.slice(0, 3) } : {}),
    ...(summary ? { summary } : {}),
    ...(prepared.dataReviewAlerts && prepared.dataReviewAlerts.length > 0
      ? { dataReviewAlerts: prepared.dataReviewAlerts.slice(0, 5) }
      : {}),
    tm: compactEvents,
  };
}

export function createNarrativeSummarySourceSnapshot(
  profile: Pick<
    HealthProfile,
    'member' | 'summary' | 'timeline' | 'timelineUpdatedAt' | 'medicalHistory' | 'cycles'
  >,
): string {
  const sortObjectKeys = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(sortObjectKeys);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, sortObjectKeys(item)]),
    );
  };
  const normalizeTimelineEventForSnapshot = (event: HealthEvent) => {
    const {
      vaccinations,
      imagingResults,
      recommendations,
      additionalSources,
      extractedData,
      patientInfo,
      labMetadata,
      ...rest
    } = event;
    return {
      ...rest,
      vaccinations: vaccinations || [],
      imagingResults: imagingResults || [],
      ...(recommendations && recommendations.length > 0 ? { recommendations } : {}),
      ...(additionalSources && additionalSources.length > 0 ? { additionalSources } : {}),
      ...(extractedData && Object.keys(extractedData).length > 0 ? { extractedData } : {}),
      ...(patientInfo && Object.keys(patientInfo).length > 0 ? { patientInfo } : {}),
      ...(labMetadata && Object.keys(labMetadata).length > 0 ? { labMetadata } : {}),
    };
  };
  const data = {
    member: {
      id: profile.member?.id,
      name: profile.member?.name,
      gender: profile.member?.gender,
      birthDate: profile.member?.birthDate,
    },
    medicalHistory: profile.medicalHistory || null,
    timeline: [...profile.timeline]
      .sort((left, right) => left.id.localeCompare(right.id))
      .map(normalizeTimelineEventForSnapshot),
    cycles: [...(profile.cycles || [])].sort((left, right) => left.id.localeCompare(right.id)),
  };
  return JSON.stringify(sortObjectKeys(data));
}
