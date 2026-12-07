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
} from './timelineDisplayFilter';
import { buildDailyMedicationSchedule } from './medicationReminderService';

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
    const text = contextValueToText(value);
    if (!text) return;
    const entryKey = `${category}:${normalizeContextKey(label)}:${normalizeContextKey(text)}:${event?.date || ''}`;
    if (seen.has(entryKey)) return;
    seen.add(entryKey);
    entries[category].push({
      label,
      value: text,
      ...(event?.date ? { date: event.date } : {}),
      ...(event?.title ? { eventTitle: event.title } : {}),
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

  const prunedEvents = sortedEvents.map((evt) => {
    const evtTs = new Date(evt.date || evt.recordedAt || 0).getTime();
    const inFocus3Y = Number.isFinite(evtTs) && evtTs >= focusStartMs;
    if (inFocus3Y) recent3YearsEventCount++;
    else historicalBefore3YearsCount++;

    const distilled = distillHealthEventForDisplay(evt);

    const metrics = distilled.metrics
      .map((m: HealthMetric) => {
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

        // Trong 3 năm gần nhất: giữ toàn bộ chỉ số đã khử trùng; trước 3 năm: giữ toàn bộ chỉ số bất thường thực sự và chỉ số cốt lõi
        if (inFocus3Y || isAbnormal || isCore || m.needsReview) {
          const unified = formatUnifiedMetricForDisplay(m, resolvedGender);
          const refOut = unified.primaryRefRangeText || m.refRange;
          return {
            name: cleanName,
            key: standardKey,
            val: unified.valueText,
            unit: unified.unitText,
            st,
            ...(refOut ? { ref: refOut } : {}),
            ...(m.needsReview
              ? {
                  needsReview: true,
                  ...(m.reviewNote ? { reviewNote: m.reviewNote } : {}),
                }
              : {}),
          };
        }

        return null;
      })
      .filter((m): m is NonNullable<typeof m> => m !== null);

    // Giữ trọn vẹn finding + conclusion sau khi đã gộp bản trùng lặp
    const imagingResults = distilled.imagingResults
      .map((img) => {
        const conclusion = String(img.conclusion || '').trim();
        const finding = String(img.findings || '').trim();
        if (!conclusion && !finding) return null;
        return {
          mod: img.modality || 'Chẩn đoán hình ảnh',
          ...(finding ? { finding } : {}),
          ...(conclusion ? { conclusion } : {}),
        };
      })
      .filter((img): img is NonNullable<typeof img> => img !== null);

    const meds = distilled.medications
      .slice(0, inFocus3Y ? 40 : 20)
      .map((med) => ({
        n: med.name.trim(),
        ...(med.dosage ? { dos: String(med.dosage).trim() } : {}),
        ...(med.frequency ? { freq: String(med.frequency).trim() } : {}),
        ...(med.duration ? { dur: String(med.duration).trim() } : {}),
        ...(med.showInstructions && med.instructions
          ? { inst: String(med.instructions).trim() }
          : {}),
      }));

    const vacc = Array.isArray(evt.vaccinations)
      ? evt.vaccinations
          .filter((v) => v && typeof v.vaccineName === 'string' && v.vaccineName.trim())
          .slice(0, 15)
          .map((v) => ({
            n: v.vaccineName.trim(),
            ...(v.targetDisease ? { target: String(v.targetDisease).trim() } : {}),
            ...(v.doseNumber !== undefined ? { dose: v.doseNumber } : {}),
            ...(v.lotNumber ? { lot: String(v.lotNumber).trim() } : {}),
            ...(v.administeredDate ? { d: v.administeredDate } : {}),
          }))
      : [];

    const hosp = evt.hospitalization && typeof evt.hospitalization === 'object'
      ? {
          ...(evt.hospitalization.admissionDate ? { adm: evt.hospitalization.admissionDate } : {}),
          ...(evt.hospitalization.dischargeDate ? { dis: evt.hospitalization.dischargeDate } : {}),
          ...(evt.hospitalization.department
            ? { dept: String(evt.hospitalization.department).trim() }
            : {}),
          ...(evt.hospitalization.treatmentSummary
            ? { summary: String(evt.hospitalization.treatmentSummary).trim().slice(0, 1500) }
            : {}),
          ...(evt.hospitalization.surgicalNotes
            ? { surgery: String(evt.hospitalization.surgicalNotes).trim().slice(0, 1500) }
            : {}),
        }
      : undefined;

    const extractedData: Record<string, JsonValue> | undefined =
      distillMedicalExtractedDataForDeepDive(
        evt,
        distilled.advice || '',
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
                ...(physicalExam.reviewNote ? { reviewNote: physicalExam.reviewNote } : {}),
              }
            : {}),
        }
      : undefined;

    return {
      d: evt.date,
      inFocus3Y,
      t: evt.title,
      type: evt.type,
      ...(calculateAgeAtDate(birthDate, evt.date || evt.recordedAt) !== undefined
        ? { ageYearsAtEvent: calculateAgeAtDate(birthDate, evt.date || evt.recordedAt) }
        : {}),
      facility: distilled.facility || evt.facility,
      diag: distilled.diagnoses.slice(0, 40),
      ...(meds.length > 0 ? { meds } : {}),
      ...(metrics.length > 0 ? { metrics: metrics.slice(0, inFocus3Y ? 200 : 100) } : {}),
      ...(imagingResults.length > 0 ? { img: imagingResults.slice(0, 30) } : {}),
      ...(vacc.length > 0 ? { vacc } : {}),
      ...(hosp && Object.keys(hosp).length > 0 ? { hosp } : {}),
      ...(extractedData && Object.keys(extractedData).length > 0 ? { ext: extractedData } : {}),
      ...(distilled.advice ? { adv: distilled.advice } : {}),
      ...(distilled.recommendations.length > 0 ? { rec: distilled.recommendations } : {}),
      ...(distilled.notes ? { notes: distilled.notes } : {}),
      ...(distilled.followUpText ? { followUp: distilled.followUpText } : {}),
      ...(evt.expectedResultDate || evt.expectedResultDescription
        ? {
            resultExpected: {
              ...(evt.expectedResultDate ? { date: evt.expectedResultDate } : {}),
              ...(evt.expectedResultDescription ? { item: evt.expectedResultDescription } : {}),
            },
          }
        : {}),
      ...(phys && Object.keys(phys).length > 0 ? { phys } : {}),
      ...(evt.needsReview
        ? {
            needsReview: true,
            ...(evt.reviewNote ? { reviewNote: evt.reviewNote } : {}),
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
    .map((evt) => `${evt.date || 'N/A'} (${evt.title}): ${evt.reviewNote}`)
    .slice(0, 25);

  return {
    p: {
      n: memberName,
      g: gender,
      b: birthDate,
      ...(calculateAgeAtDate(birthDate, new Date().toISOString().slice(0, 10)) !== undefined
        ? { ageYearsNow: calculateAgeAtDate(birthDate, new Date().toISOString().slice(0, 10)) }
        : {}),
    },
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
              ? normalizedProfile.summary.latestDiagnoses.slice(0, 30)
              : [],
            ...(normalizedProfile.summary.bloodType ? { bloodType: normalizedProfile.summary.bloodType } : {}),
            nextFollowUp: normalizedProfile.summary.nextFollowUp,
            ...(Array.isArray(normalizedProfile.summary.clinicalPendingItems) &&
            normalizedProfile.summary.clinicalPendingItems.length > 0
              ? { clinicalPendingItems: normalizedProfile.summary.clinicalPendingItems }
              : {}),
            ...(normalizedProfile.summary.narrative ? { narrative: normalizedProfile.summary.narrative } : {}),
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
  if (!prepared.summary) return prepared;

  const summary = { ...prepared.summary };
  delete summary.narrative;
  delete summary.narrativeUpdatedAt;
  return { ...prepared, summary };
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
