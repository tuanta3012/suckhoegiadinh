import type { FamilyMember, HealthEvent, HealthMetric, HealthProfile, JsonValue } from '../types';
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

const CORE_INDICATOR_KEYWORDS = [
  'GLUCOSE', 'GLU', 'HBA1C',
  'CREATININ', 'CREATININE', 'EGFR', 'UREA',
  'ACID_URIC', 'URIC_ACID', 'URIC',
  'TSH', 'FT4', 'FT3',
  'CHOLESTEROL', 'TRIGLYCERID', 'TRIGLYCERIDE', 'HDL_C', 'HDL', 'LDL_C', 'LDL', 'NON_HDL_C',
  'AST', 'ALT', 'GGT', 'SGOT', 'SGPT',
  'WBC', 'RBC', 'HGB', 'PLT',
  'BLOOD_GROUP', 'RH_FACTOR', 'ABO', 'RHESUS', 'NHOM_MAU',
];

function isCoreIndicator(key: string, name: string): boolean {
  const normKey = key.toUpperCase();
  const normName = name.toUpperCase();
  return CORE_INDICATOR_KEYWORDS.some((kw) => normKey.includes(kw) || normName.includes(kw));
}

function resolveMemberGender(member: any, profile: any): 'male' | 'female' | 'other' | undefined {
  const raw = member?.gender || profile?.member?.gender;
  if (raw === 'male' || raw === 'female' || raw === 'other') return raw;
  return undefined;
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
  const birthDate = member?.birthDate || normalizedProfile?.member?.birthDate || 'N/A';
  const medicalHistory = normalizedProfile?.medicalHistory || { surgeries: [], chronicConditions: [] };

  const timeline: HealthEvent[] = Array.isArray(normalizedProfile?.timeline) ? normalizedProfile.timeline : [];
  const sortedEvents = [...timeline].sort(
    (a, b) =>
      new Date(a.date || a.recordedAt).getTime() -
      new Date(b.date || b.recordedAt).getTime(),
  );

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
              : 'normal';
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
      .slice(0, inFocus3Y ? 25 : 12)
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
            ? { summary: String(evt.hospitalization.treatmentSummary).trim().slice(0, 600) }
            : {}),
          ...(evt.hospitalization.surgicalNotes
            ? { surgery: String(evt.hospitalization.surgicalNotes).trim().slice(0, 600) }
            : {}),
        }
      : undefined;

    const extractedData: Record<string, JsonValue> | undefined =
      distillMedicalExtractedDataForDeepDive(
        evt,
        [...distilled.diagnoses, distilled.advice || ''].filter(Boolean).join(' '),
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
      facility: distilled.facility || evt.facility,
      diag: distilled.diagnoses.slice(0, 20),
      ...(meds.length > 0 ? { meds } : {}),
      ...(metrics.length > 0 ? { metrics: metrics.slice(0, inFocus3Y ? 120 : 60) } : {}),
      ...(imagingResults.length > 0 ? { img: imagingResults.slice(0, 20) } : {}),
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
    .slice(0, 10);

  return {
    p: { n: memberName, g: gender, b: birthDate },
    h: medicalHistory,
    totalEvents: sortedEvents.length,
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
