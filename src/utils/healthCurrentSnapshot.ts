import type { FamilyMember, HealthEvent, HealthMetric, HealthProfile, Medication } from '../types';
import { normalizeVietnamese } from './formatters';

export interface CurrentHealthSnapshot {
  member: {
    name: string;
    birthYear?: number;
    ageYearsApprox?: number;
    gender?: string;
  };
  bloodType?: string;
  trackedConditions: Array<{ name: string; status?: string; since?: string }>;
  recentDiagnoses: Array<{ name: string; date: string }>;
  latestRegimen?: {
    date: string;
    eventTitle: string;
    medications: Array<{
      name: string;
      dosage?: string;
      frequency?: string;
      timing?: string;
      duration?: string;
      instructions?: string;
    }>;
  };
  notableMetrics: Array<{
    name: string;
    value: number | string;
    unit?: string;
    date: string;
    status?: string;
    referenceRange?: string;
  }>;
  followUp?: {
    date?: string;
    nextFollowUp?: string;
    instructions?: string[];
  };
  dataQualityNotes?: string[];
}

const MAX_SNAPSHOT_CHARACTERS = 3_700;
const MAX_TEXT_LENGTH = 180;
const ABNORMAL_METRIC_STATUSES = new Set([
  'warning_high',
  'warning_low',
  'critical_high',
  'critical_low',
]);

function cleanText(value: unknown, maxLength = MAX_TEXT_LENGTH): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(/\s+/g, ' ').trim();
  return cleaned ? cleaned.slice(0, maxLength) : undefined;
}

function dateValue(value: unknown): number {
  if (typeof value !== 'string' || !value.trim()) return 0;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function eventDate(event: HealthEvent): string {
  return cleanText(event.documentIssuedDate || event.date || event.recordedAt, 40) || '';
}

function sortedEvents(profile: HealthProfile): HealthEvent[] {
  return [...(profile.timeline || [])].sort((left, right) =>
    dateValue(eventDate(right)) - dateValue(eventDate(left)),
  );
}

function birthYear(value: unknown): number | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const match = String(value).match(/\b(19\d{2}|20\d{2})\b/);
  return match ? Number(match[1]) : undefined;
}

function ageFromBirthYear(year: number | undefined, now: Date): number | undefined {
  if (!year || year > now.getFullYear()) return undefined;
  return now.getFullYear() - year;
}

function normalizeGender(value: unknown): string | undefined {
  const normalized = normalizeVietnamese(String(value || '').trim());
  if (['male', 'nam', 'man'].includes(normalized)) return 'nam';
  if (['female', 'nu', 'woman'].includes(normalized)) return 'nữ';
  if (['other', 'khac', 'khác'].includes(normalized)) return 'khác';
  return undefined;
}

function metricIsNotable(metric: HealthMetric): boolean {
  const status = normalizeVietnamese(metric.status || '');
  return Boolean(
    metric.needsAttention ||
    metric.needsReview ||
    ABNORMAL_METRIC_STATUSES.has(status) ||
    (status && status !== 'normal' && status !== 'optimal'),
  );
}

function fitSnapshot(snapshot: CurrentHealthSnapshot): CurrentHealthSnapshot {
  const result: CurrentHealthSnapshot = {
    ...snapshot,
    trackedConditions: [...snapshot.trackedConditions],
    recentDiagnoses: [...snapshot.recentDiagnoses],
    latestRegimen: snapshot.latestRegimen
      ? { ...snapshot.latestRegimen, medications: [...snapshot.latestRegimen.medications] }
      : undefined,
    notableMetrics: [...snapshot.notableMetrics],
    followUp: snapshot.followUp
      ? { ...snapshot.followUp, instructions: snapshot.followUp.instructions?.slice() }
      : undefined,
    dataQualityNotes: snapshot.dataQualityNotes?.slice(),
  };

  const serialize = () => JSON.stringify(result);
  while (serialize().length > MAX_SNAPSHOT_CHARACTERS) {
    if (result.notableMetrics.length > 3) result.notableMetrics.pop();
    else if (result.latestRegimen && result.latestRegimen.medications.length > 3) {
      result.latestRegimen.medications.pop();
    } else if (result.recentDiagnoses.length > 4) result.recentDiagnoses.pop();
    else if (result.trackedConditions.length > 4) result.trackedConditions.pop();
    else if (result.dataQualityNotes?.length) result.dataQualityNotes.pop();
    else {
      if (result.followUp?.instructions?.length) result.followUp.instructions.pop();
      else if (result.latestRegimen?.eventTitle.length) {
        result.latestRegimen.eventTitle = result.latestRegimen.eventTitle.slice(0, 80);
      } else {
        break;
      }
    }
  }
  return result;
}

export function buildCurrentHealthSnapshot(
  member: FamilyMember,
  profile: HealthProfile,
  now = new Date(),
): CurrentHealthSnapshot {
  const events = sortedEvents(profile);
  const latestEvent = events[0];
  const demographicEvent = events.find((event) =>
    event.patientBirthDate ||
    event.patientGender ||
    event.patientName ||
    event.patientInfo?.birthDate ||
    event.patientInfo?.gender ||
    event.patientInfo?.name,
  );
  const patientInfo = demographicEvent?.patientInfo;
  const profileBirthYear = birthYear(member.birthDate);
  const eventBirthYear = birthYear(
    demographicEvent?.patientBirthDate || patientInfo?.birthDate,
  );
  const memberGender = normalizeGender(member.gender);
  const eventGender = normalizeGender(
    demographicEvent?.patientGender || patientInfo?.gender,
  );
  const dataQualityNotes: string[] = [];

  if (profileBirthYear && eventBirthYear && profileBirthYear !== eventBirthYear) {
    dataQualityNotes.push(
      `Năm sinh trong hồ sơ thành viên (${profileBirthYear}) khác một số lần khám (${eventBirthYear}); ưu tiên hồ sơ thành viên.`,
    );
  }
  if (memberGender && eventGender && memberGender !== eventGender) {
    dataQualityNotes.push(
      'Giới tính trong hồ sơ thành viên không khớp một số lần khám; ưu tiên hồ sơ thành viên.',
    );
  }

  const trackedConditions: CurrentHealthSnapshot['trackedConditions'] = [];
  const seenTrackedConditions = new Set<string>();
  for (const condition of profile.medicalHistory?.chronicConditions || []) {
    if (normalizeVietnamese(condition.status || '') === 'resolved') continue;
    const name = cleanText(condition.condition) || '';
    const key = normalizeVietnamese(name);
    if (!name || !key || seenTrackedConditions.has(key)) continue;
    seenTrackedConditions.add(key);
    trackedConditions.push({
      name,
      ...(cleanText(condition.status) ? { status: cleanText(condition.status) } : {}),
      ...(cleanText(condition.diagnosedYear, 20) ? { since: cleanText(condition.diagnosedYear, 20) } : {}),
    });
    if (trackedConditions.length >= 8) break;
  }
  if (trackedConditions.length < 8 && Array.isArray(profile.aiDeepAnalysis?.chronicSurveillance)) {
    for (const item of profile.aiDeepAnalysis.chronicSurveillance) {
      const record = item as unknown as Record<string, unknown> | undefined;
      const name = cleanText(record?.conditionName ?? record?.condition) || '';
      const key = normalizeVietnamese(name);
      if (!name || !key || seenTrackedConditions.has(key)) continue;
      if (
        Array.from(seenTrackedConditions).some(
          (existing) => existing.includes(key) || key.includes(existing),
        )
      ) {
        continue;
      }
      const status = cleanText(record?.status ?? record?.currentStatus);
      if (normalizeVietnamese(status || '') === 'resolved') continue;
      seenTrackedConditions.add(key);
      trackedConditions.push({
        name,
        ...(status ? { status } : {}),
      });
      if (trackedConditions.length >= 8) break;
    }
  }

  const seenDiagnoses = new Set<string>();
  const recentDiagnoses: CurrentHealthSnapshot['recentDiagnoses'] = [];
  const overflowDiagnoses: Array<{ key: string; entry: { name: string; date: string } }> = [];
  for (const event of events) {
    let addedForEvent = 0;
    for (const diagnosis of event.diagnoses || []) {
      const name = cleanText(diagnosis);
      const key = normalizeVietnamese(name || '');
      if (!name || !key || seenDiagnoses.has(key)) continue;
      seenDiagnoses.add(key);
      const entry = { name, date: eventDate(event) };
      if (addedForEvent < 2 && recentDiagnoses.length < 8) {
        recentDiagnoses.push(entry);
        addedForEvent += 1;
      } else {
        overflowDiagnoses.push({ key, entry });
      }
    }
  }
  if (recentDiagnoses.length < 8 && overflowDiagnoses.length > 0) {
    for (const item of overflowDiagnoses) {
      recentDiagnoses.push(item.entry);
      if (recentDiagnoses.length >= 8) break;
    }
  }

  const latestRegimenEvent = events.find(
    (event) => Array.isArray(event.medications) && event.medications.length > 0,
  );
  const medicationNames = new Set<string>();
  const medications = (latestRegimenEvent?.medications || [])
    .filter((medication) => {
      const key = normalizeVietnamese(medication.name || '');
      if (!key || medicationNames.has(key)) return false;
      medicationNames.add(key);
      return true;
    })
    .slice(0, 10)
    .map((medication: Medication) => ({
      name: cleanText(medication.name) || 'Thuốc chưa rõ tên',
      ...(cleanText(medication.dosage) ? { dosage: cleanText(medication.dosage) } : {}),
      ...(cleanText(medication.frequency) ? { frequency: cleanText(medication.frequency) } : {}),
      ...(cleanText(medication.timing) ? { timing: cleanText(medication.timing) } : {}),
      ...(cleanText(medication.duration) ? { duration: cleanText(medication.duration) } : {}),
      ...(cleanText(medication.instructions) ? { instructions: cleanText(medication.instructions) } : {}),
    }));

  const seenMetrics = new Set<string>();
  const notableMetrics: CurrentHealthSnapshot['notableMetrics'] = [];
  for (const event of events) {
    for (const metric of event.metrics || []) {
      const key = normalizeVietnamese(metric.standardKey || metric.name || '');
      if (!key || seenMetrics.has(key) || !metricIsNotable(metric)) continue;
      seenMetrics.add(key);
      notableMetrics.push({
        name: cleanText(metric.name) || 'Chỉ số',
        value: metric.value,
        ...(cleanText(metric.unit, 60) ? { unit: cleanText(metric.unit, 60) } : {}),
        date: eventDate(event),
        ...(cleanText(metric.status, 60) ? { status: cleanText(metric.status, 60) } : {}),
        ...(cleanText(metric.refRange, 100) ? { referenceRange: cleanText(metric.refRange, 100) } : {}),
      });
      if (notableMetrics.length >= 10) break;
    }
    if (notableMetrics.length >= 10) break;
  }

  if (notableMetrics.length === 0) {
    for (const [key, metric] of Object.entries(profile.summary?.latestMetrics || {})) {
      if (!metricIsNotable(metric)) continue;
      notableMetrics.push({
        name: cleanText(metric.name || key) || key,
        value: metric.value,
        ...(cleanText(metric.unit, 60) ? { unit: cleanText(metric.unit, 60) } : {}),
        date: cleanText(metric.date, 40) || '',
        ...(cleanText(metric.status, 60) ? { status: cleanText(metric.status, 60) } : {}),
        ...(cleanText(metric.refRange, 100) ? { referenceRange: cleanText(metric.refRange, 100) } : {}),
      });
      if (notableMetrics.length >= 10) break;
    }
  }

  const followUpEvent = events.find((event) =>
    Boolean(event.nextFollowUp || event.advice || event.recommendations?.length),
  );
  const followUpDate = cleanText(followUpEvent?.nextFollowUp || profile.summary?.nextFollowUp, 40);
  const instructions = [
    ...(followUpEvent?.recommendations || []).map((item) => cleanText(item)).filter(
      (item): item is string => Boolean(item),
    ),
    ...(cleanText(followUpEvent?.advice) ? [cleanText(followUpEvent?.advice)!] : []),
  ].slice(0, 4);

  const resolvedBirthYear = profileBirthYear || eventBirthYear;
  const gender = memberGender || eventGender;

  return fitSnapshot({
    member: {
      name: cleanText(member.name) || cleanText(demographicEvent?.patientName || patientInfo?.name) || 'Thành viên',
      ...(resolvedBirthYear ? { birthYear: resolvedBirthYear } : {}),
      ...(ageFromBirthYear(resolvedBirthYear, now) !== undefined
        ? { ageYearsApprox: ageFromBirthYear(resolvedBirthYear, now) }
        : {}),
      ...(gender ? { gender } : {}),
    },
    ...(cleanText(profile.summary?.bloodType, 40)
      ? { bloodType: cleanText(profile.summary.bloodType, 40) }
      : {}),
    trackedConditions,
    recentDiagnoses,
    ...(latestRegimenEvent && medications.length > 0
      ? {
          latestRegimen: {
            date: eventDate(latestRegimenEvent),
            eventTitle: cleanText(latestRegimenEvent.title) || 'Đơn/phác đồ gần nhất',
            medications,
          },
        }
      : {}),
    notableMetrics,
    ...(followUpDate || instructions.length > 0
      ? {
          followUp: {
            ...(followUpDate ? { nextFollowUp: followUpDate } : {}),
            ...(followUpEvent ? { date: eventDate(followUpEvent) } : {}),
            ...(instructions.length > 0 ? { instructions } : {}),
          },
        }
      : {}),
    ...(dataQualityNotes.length > 0 ? { dataQualityNotes } : {}),
  });
}
