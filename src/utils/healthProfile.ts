import type {
  FamilyMember,
  HealthDeletionTombstone,
  HealthEvent,
  HealthFamily,
  HealthMetric,
  HealthProfile,
  HealthSource,
  HealthSummaryExtractedEntry,
  JsonValue,
  MedicationDoseLog,
  MedicationOverride,
  MedicationScheduleSettings,
  MedicationSlotId,
} from '../types';
import {
  cleanAndDeduplicateDiagnoses,
  cleanAndDeduplicateEventData,
  consolidateTimelineEvents,
  mergeHealthEvents,
  removeVietnameseAccents,
} from './deduplicationService';
import { extractLabeledFollowUpDates } from './appointmentDateExtraction';
import { formatDateVN } from './formatters';
import {
  classifyHealthEventType,
  cleanHospitalizationRecord,
  HEALTH_EVENT_TYPES,
} from './healthEventType';
import {
  classifyHealthMetricForDisplay,
  formatUnifiedMetricForDisplay,
  getHealthMetricStandardKey,
  parseMetricNumericWithOperator,
} from './healthMetricService';
import {
  extractBloodPressureFromLabeledText,
  isAdviceLeakedBloodPressure,
  isAdviceOrGoalText,
  isBloodPressureRangeOrGoalString,
  normalizeMetricUnitToken,
  sanitizeMetricCrossColumnLeak,
  standardizeMetricKey,
  stripAdviceAndGoalTextForVitals,
} from './healthRecordService';
import { normalizeClinicalStandardKey } from './clinicalProfileNormalizer';
import { createNarrativeSummarySourceSnapshot } from './deepDiveDataPrep';
import { buildCycleSummaryForAi, mergeCycleEntries } from './menstrualCycleService';
import { sanitizeOcrPatientName } from './ocrSubjectRouting';
import { hasPathologyExtractedData } from './timelineDisplayFilter';

const EVENT_TYPES = new Set<HealthEvent['type']>(HEALTH_EVENT_TYPES);

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHealthMetric(value: unknown): value is HealthMetric {
  return Boolean(
    isJsonRecord(value) &&
      isNonEmptyString(value.name) &&
      ((typeof value.value === 'number' && Number.isFinite(value.value)) ||
        (typeof value.value === 'string' && value.value.trim().length > 0)) &&
      typeof value.unit === 'string' &&
      (value.category === undefined || typeof value.category === 'string') &&
      (value.secondaryValue === undefined ||
        (typeof value.secondaryValue === 'number' && Number.isFinite(value.secondaryValue)) ||
        typeof value.secondaryValue === 'string') &&
      (value.secondaryUnit === undefined || typeof value.secondaryUnit === 'string') &&
      (value.interpretationNote === undefined || typeof value.interpretationNote === 'string') &&
      (value.needsAttention === undefined || typeof value.needsAttention === 'boolean') &&
      (value.needsReview === undefined || typeof value.needsReview === 'boolean') &&
      (value.reviewNote === undefined || typeof value.reviewNote === 'string'),
  );
}

function isMedication(value: unknown): boolean {
  return Boolean(
    isJsonRecord(value) &&
      isNonEmptyString(value.name) &&
      ['dosage', 'quantity', 'frequency', 'timing', 'duration', 'instructions'].every(
        (key) => value[key] === undefined || typeof value[key] === 'string',
      ),
  );
}

const VALID_MEDICATION_SLOTS = new Set<MedicationSlotId>(['morning', 'noon', 'afternoon', 'evening']);
const DEFAULT_MEDICATION_SLOT_TIMES: Record<MedicationSlotId, string> = {
  morning: '07:00',
  noon: '11:30',
  afternoon: '17:30',
  evening: '21:00',
};

function isValidTimeHHmm(value: unknown): value is string {
  return typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.trim());
}

function sanitizeMedicationScheduleSettings(raw: unknown): MedicationScheduleSettings | undefined {
  if (!isJsonRecord(raw)) return undefined;
  const rawTimes = isJsonRecord(raw.slotTimes) ? raw.slotTimes : {};
  return {
    reminderEnabled: raw.reminderEnabled !== false,
    slotTimes: {
      morning: isValidTimeHHmm(rawTimes.morning) ? rawTimes.morning.trim() : DEFAULT_MEDICATION_SLOT_TIMES.morning,
      noon: isValidTimeHHmm(rawTimes.noon) ? rawTimes.noon.trim() : DEFAULT_MEDICATION_SLOT_TIMES.noon,
      afternoon: isValidTimeHHmm(rawTimes.afternoon) ? rawTimes.afternoon.trim() : DEFAULT_MEDICATION_SLOT_TIMES.afternoon,
      evening: isValidTimeHHmm(rawTimes.evening) ? rawTimes.evening.trim() : DEFAULT_MEDICATION_SLOT_TIMES.evening,
    },
    updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
      ? raw.updatedAt
      : new Date().toISOString(),
  };
}

function sanitizeMedicationOverrides(raw: unknown): Record<string, MedicationOverride> | undefined {
  if (!isJsonRecord(raw)) return undefined;
  const result: Record<string, MedicationOverride> = {};
  for (const [key, item] of Object.entries(raw)) {
    if (!key.trim() || !isJsonRecord(item)) continue;
    const medicationKey =
      typeof item.medicationKey === 'string' && item.medicationKey.trim()
        ? item.medicationKey.trim()
        : key.trim();
    const slots = Array.isArray(item.slots)
      ? Array.from(
          new Set(
            item.slots.filter(
              (slot): slot is MedicationSlotId =>
                typeof slot === 'string' && VALID_MEDICATION_SLOTS.has(slot as MedicationSlotId),
            ),
          ),
        )
      : undefined;
    const startDate =
      typeof item.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(item.startDate.trim())
        ? item.startDate.trim()
        : undefined;
    result[medicationKey] = {
      medicationKey,
      ...(typeof item.paused === 'boolean' ? { paused: item.paused } : {}),
      ...(typeof item.isMaintenance === 'boolean' ? { isMaintenance: item.isMaintenance } : {}),
      ...(slots && slots.length > 0 ? { slots } : {}),
      ...(typeof item.dosePerIntake === 'string' && item.dosePerIntake.trim()
        ? { dosePerIntake: item.dosePerIntake.trim() }
        : {}),
      ...(typeof item.instructions === 'string' && item.instructions.trim()
        ? { instructions: item.instructions.trim() }
        : {}),
      ...(startDate ? { startDate } : {}),
      updatedAt:
        typeof item.updatedAt === 'string' && item.updatedAt.trim()
          ? item.updatedAt
          : new Date().toISOString(),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function sanitizeMedicationLogs(
  raw: unknown,
  referenceNow = new Date().toISOString(),
): Record<string, Record<string, MedicationDoseLog>> | undefined {
  if (!isJsonRecord(raw)) return undefined;
  const refEpoch = Date.parse(referenceNow);
  const cutoffEpoch = Number.isFinite(refEpoch) ? refEpoch - 35 * 86400000 : Date.now() - 35 * 86400000;
  const result: Record<string, Record<string, MedicationDoseLog>> = {};
  for (const [dateKey, dayRaw] of Object.entries(raw)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !isJsonRecord(dayRaw)) continue;
    const dayEpoch = Date.parse(`${dateKey}T12:00:00.000Z`);
    if (Number.isFinite(dayEpoch) && dayEpoch < cutoffEpoch) continue;
    const cleanedDay: Record<string, MedicationDoseLog> = {};
    for (const [doseKey, entry] of Object.entries(dayRaw)) {
      if (!doseKey.trim() || !isJsonRecord(entry) || typeof entry.taken !== 'boolean') continue;
      cleanedDay[doseKey] = {
        taken: entry.taken,
        ...(typeof entry.takenAt === 'string' && entry.takenAt.trim() ? { takenAt: entry.takenAt } : {}),
        updatedAt:
          typeof entry.updatedAt === 'string' && entry.updatedAt.trim()
            ? entry.updatedAt
            : entry.takenAt && typeof entry.takenAt === 'string'
              ? entry.takenAt
              : new Date().toISOString(),
      };
    }
    if (Object.keys(cleanedDay).length > 0) {
      result[dateKey] = cleanedDay;
    }
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function mergeMedicationScheduleSettings(
  current?: MedicationScheduleSettings,
  incoming?: MedicationScheduleSettings,
): MedicationScheduleSettings | undefined {
  const cleanCurrent = sanitizeMedicationScheduleSettings(current);
  const cleanIncoming = sanitizeMedicationScheduleSettings(incoming);
  if (!cleanCurrent) return cleanIncoming;
  if (!cleanIncoming) return cleanCurrent;
  return isTimestampStrictlyAfter(cleanCurrent.updatedAt, cleanIncoming.updatedAt)
    ? cleanCurrent
    : cleanIncoming;
}

function mergeMedicationOverrides(
  current?: Record<string, MedicationOverride>,
  incoming?: Record<string, MedicationOverride>,
): Record<string, MedicationOverride> | undefined {
  const cleanCurrent = sanitizeMedicationOverrides(current) || {};
  const cleanIncoming = sanitizeMedicationOverrides(incoming) || {};
  const keys = new Set([...Object.keys(cleanCurrent), ...Object.keys(cleanIncoming)]);
  const merged: Record<string, MedicationOverride> = {};
  for (const key of keys) {
    const left = cleanCurrent[key];
    const right = cleanIncoming[key];
    if (!left) {
      merged[key] = right;
    } else if (!right) {
      merged[key] = left;
    } else {
      merged[key] = isTimestampStrictlyAfter(left.updatedAt, right.updatedAt) ? left : right;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function mergeMedicationLogs(
  current?: Record<string, Record<string, MedicationDoseLog>>,
  incoming?: Record<string, Record<string, MedicationDoseLog>>,
  now = new Date().toISOString(),
): Record<string, Record<string, MedicationDoseLog>> | undefined {
  const cleanCurrent = sanitizeMedicationLogs(current, now) || {};
  const cleanIncoming = sanitizeMedicationLogs(incoming, now) || {};
  const dateKeys = new Set([...Object.keys(cleanCurrent), ...Object.keys(cleanIncoming)]);
  const merged: Record<string, Record<string, MedicationDoseLog>> = {};
  for (const dateKey of dateKeys) {
    const leftDay = cleanCurrent[dateKey] || {};
    const rightDay = cleanIncoming[dateKey] || {};
    const doseKeys = new Set([...Object.keys(leftDay), ...Object.keys(rightDay)]);
    const mergedDay: Record<string, MedicationDoseLog> = {};
    for (const doseKey of doseKeys) {
      const left = leftDay[doseKey];
      const right = rightDay[doseKey];
      if (!left) {
        mergedDay[doseKey] = right;
      } else if (!right) {
        mergedDay[doseKey] = left;
      } else {
        mergedDay[doseKey] = isTimestampStrictlyAfter(left.updatedAt, right.updatedAt) ? left : right;
      }
    }
    if (Object.keys(mergedDay).length > 0) {
      merged[dateKey] = mergedDay;
    }
  }
  return Object.keys(merged).length > 0 ? merged : undefined;
}

function isImagingResult(value: unknown): boolean {
  return Boolean(
    isJsonRecord(value) &&
      (typeof value.modality === 'string' || typeof value.findings === 'string' || typeof value.conclusion === 'string')
  );
}

function isHealthEvent(value: unknown): value is HealthEvent {
  if (!isJsonRecord(value)) return false;
  return Boolean(
    isNonEmptyString(value.id) &&
      isNonEmptyString(value.sourceFileId) &&
      typeof value.sourceFileName === 'string' &&
      typeof value.type === 'string' &&
      EVENT_TYPES.has(value.type as HealthEvent['type']) &&
      isNonEmptyString(value.title) &&
      typeof value.date === 'string' &&
      Array.isArray(value.diagnoses) &&
      value.diagnoses.every((item) => typeof item === 'string') &&
      Array.isArray(value.medications) &&
      value.medications.every(isMedication) &&
      Array.isArray(value.metrics) &&
      value.metrics.every(isHealthMetric) &&
      (value.imagingResults === undefined || (Array.isArray(value.imagingResults) && value.imagingResults.every(isImagingResult))) &&
      (value.patientInfo === undefined || isJsonRecord(value.patientInfo)) &&
      (value.labMetadata === undefined || isJsonRecord(value.labMetadata)) &&
      (value.vitals === undefined || isJsonRecord(value.vitals)) &&
      (value.recommendations === undefined || (Array.isArray(value.recommendations) && value.recommendations.every((item) => typeof item === 'string'))) &&
      isNonEmptyString(value.recordedAt) &&
      [
        'facility',
        'advice',
        'nextFollowUp',
        'expectedResultDate',
        'expectedResultDescription',
        'notes',
        'patientName',
        'patientBirthDate',
        'patientGender',
        'reviewNote',
        'reviewedAt',
      ].every(
        (key) => value[key] === undefined || typeof value[key] === 'string',
      ) &&
      (value.needsReview === undefined || typeof value.needsReview === 'boolean') &&
      (value.extractedData === undefined || isJsonRecord(value.extractedData)),
  );
}

function isHealthSource(value: unknown): value is HealthSource {
  return Boolean(
    isJsonRecord(value) &&
      isNonEmptyString(value.driveFileId) &&
      typeof value.fileName === 'string' &&
      typeof value.mimeType === 'string' &&
      isNonEmptyString(value.uploadedAt) &&
      (value.status === 'pending' || value.status === 'processed') &&
      (value.needsSync === undefined || typeof value.needsSync === 'boolean') &&
      (value.subjectStatus === undefined || value.subjectStatus === 'unresolved') &&
      (value.digitizedAt === undefined || typeof value.digitizedAt === 'string') &&
      (value.restoredAt === undefined || typeof value.restoredAt === 'string') &&
      (value.rawDeletedAt === undefined || typeof value.rawDeletedAt === 'string') &&
      (value.relocatedToMemberId === undefined || typeof value.relocatedToMemberId === 'string') &&
      (value.fileSize === undefined ||
        (typeof value.fileSize === 'number' && Number.isFinite(value.fileSize))) &&
      (value.fileHash === undefined || typeof value.fileHash === 'string') &&
      (value.originalFileHash === undefined || typeof value.originalFileHash === 'string') &&
      (value.totalPages === undefined || typeof value.totalPages === 'number') &&
      (value.processedPages === undefined || typeof value.processedPages === 'number') &&
      (value.contentIndexPages === undefined ||
        (Array.isArray(value.contentIndexPages) && value.contentIndexPages.every((page) => typeof page === 'string'))) &&
      (value.contentIndexComplete === undefined || typeof value.contentIndexComplete === 'boolean') &&
      (value.mergedIntoFileId === undefined || typeof value.mergedIntoFileId === 'string') &&
      (value.mergedIntoFileName === undefined || typeof value.mergedIntoFileName === 'string') &&
      (value.mergedDisposition === undefined || value.mergedDisposition === 'included' || value.mergedDisposition === 'duplicate') &&
      (value.mergedReason === undefined || typeof value.mergedReason === 'string') &&
      (value.sourceContributions === undefined ||
        (Array.isArray(value.sourceContributions) &&
          value.sourceContributions.every((contribution) =>
            isJsonRecord(contribution) &&
            typeof contribution.fileName === 'string' &&
            typeof contribution.fileHash === 'string' &&
            (contribution.originalFileHash === undefined || typeof contribution.originalFileHash === 'string') &&
            (contribution.hashAlgorithm === 'sha256' || contribution.hashAlgorithm === 'md5') &&
            typeof contribution.uploadedAt === 'string' &&
            (contribution.ocrCompletedAt === undefined || typeof contribution.ocrCompletedAt === 'string') &&
            (contribution.disposition === 'included' || contribution.disposition === 'duplicate') &&
            (contribution.reason === undefined || typeof contribution.reason === 'string') &&
            (contribution.fileSize === undefined || (typeof contribution.fileSize === 'number' && Number.isFinite(contribution.fileSize))) &&
            (contribution.totalPages === undefined || (typeof contribution.totalPages === 'number' && Number.isFinite(contribution.totalPages))) &&
            (contribution.mergedIntoEventId === undefined || typeof contribution.mergedIntoEventId === 'string') &&
            (contribution.sourceDriveFileId === undefined || typeof contribution.sourceDriveFileId === 'string')))),
  );
}

export function createHealthProfile(member: FamilyMember, now = new Date().toISOString()): HealthProfile {
  return {
    schemaVersion: 2,
    member,
    timeline: [],
    sources: [],
    summary: { latestDiagnoses: [], latestMetrics: {} },
    dataUpdatedAt: now,
    createdAt: now,
    updatedAt: now,
  };
}

export function mergeFamilyMembers(
  current: FamilyMember[],
  incoming: FamilyMember[],
  baseline: FamilyMember[] = current,
): FamilyMember[] {
  const members = new Map(current.map((member) => [member.id, member]));
  const baselineById = new Map(baseline.map((member) => [member.id, member]));
  for (const member of incoming) {
    const latest = members.get(member.id);
    const previous = baselineById.get(member.id);
    if (!latest) {
      members.set(member.id, member);
      continue;
    }
    if (!previous) {
      if (JSON.stringify(latest) !== JSON.stringify(member)) {
        throw new Error(`Xung đột đồng bộ: hồ sơ thành viên "${member.name}" có cùng mã nhưng thông tin khác nhau.`);
      }
      continue;
    }

    const mergeField = <K extends keyof FamilyMember>(field: K): FamilyMember[K] => {
      const latestChanged = latest[field] !== previous[field];
      const incomingChanged = member[field] !== previous[field];
      if (latestChanged && incomingChanged && latest[field] !== member[field]) {
        throw new Error(`Xung đột đồng bộ: trường "${String(field)}" của thành viên "${member.name}" đã được sửa trên nhiều thiết bị.`);
      }
      return incomingChanged ? member[field] : latest[field];
    };

    members.set(member.id, {
      id: latest.id,
      name: mergeField('name'),
      email: mergeField('email'),
      gender: mergeField('gender'),
      birthDate: mergeField('birthDate'),
      role: mergeField('role'),
      driveFolderId: mergeField('driveFolderId'),
      profileFileId: mergeField('profileFileId'),
      avatarUrl: mergeField('avatarUrl'),
    });
  }
  return [...members.values()];
}

export function mergeFamilyMemberTombstones(
  ...collections: Array<HealthFamily['deletedMembers']>
): NonNullable<HealthFamily['deletedMembers']> {
  const tombstones = new Map<string, NonNullable<HealthFamily['deletedMembers']>[number]>();
  for (const tombstone of collections.flatMap((collection) => collection || [])) {
    const previous = tombstones.get(tombstone.memberId);
    if (!previous || tombstone.deletedAt > previous.deletedAt) {
      tombstones.set(tombstone.memberId, tombstone);
    }
  }
  return [...tombstones.values()];
}

export function excludeDeletedFamilyMembers(
  members: FamilyMember[],
  tombstones: HealthFamily['deletedMembers'],
): FamilyMember[] {
  const deletedIds = new Set((tombstones || []).map((tombstone) => tombstone.memberId));
  return members.filter((member) => !deletedIds.has(member.id));
}

export function upsertDeletionTombstones(
  ...collections: Array<HealthDeletionTombstone[] | undefined>
): HealthDeletionTombstone[] {
  const tombstones = new Map<string, HealthDeletionTombstone>();
  for (const item of collections.flatMap((collection) => collection || [])) {
    if (!item || typeof item.id !== 'string' || typeof item.deletedAt !== 'string') continue;
    const id = item.id.trim();
    const deletedAt = item.deletedAt.trim();
    if (!id || !deletedAt) continue;
    const previous = tombstones.get(id);
    if (!previous || isTimestampStrictlyAfter(deletedAt, previous.deletedAt)) {
      tombstones.set(id, { id, deletedAt });
    }
  }
  return [...tombstones.values()].sort(
    (left, right) => left.deletedAt.localeCompare(right.deletedAt) || left.id.localeCompare(right.id),
  );
}

export function mergeHealthSourceContributions(
  ...collections: Array<HealthSource['sourceContributions']>
): HealthSource['sourceContributions'] {
  const rawContributions = collections.flatMap((c) => c || []);
  if (rawContributions.length === 0) return undefined;
  const uniqueContributions = new Map<string, NonNullable<HealthSource['sourceContributions']>[number]>();
  for (const item of rawContributions) {
    const key = getHealthSourceContributionIdentity(item);
    const existing = uniqueContributions.get(key);
    if (!existing) {
      uniqueContributions.set(key, item);
    } else {
      const selected = (item.uploadedAt || '') >= (existing.uploadedAt || '') ? item : existing;
      const other = selected === item ? existing : item;
      uniqueContributions.set(key, { ...other, ...selected });
    }
  }
  const merged = [...uniqueContributions.values()];
  return merged.length > 0 ? merged : undefined;
}

export function getHealthSourceContributionIdentity(
  contribution: NonNullable<HealthSource['sourceContributions']>[number],
): string {
  const sourceId = contribution.sourceDriveFileId?.trim();
  const hashKey = contribution.fileHash?.trim().toLowerCase();
  return sourceId
    ? `source:${sourceId}`
    : hashKey
      ? `hash:${contribution.hashAlgorithm}:${hashKey}`
      : `name:${contribution.fileName.trim().toLowerCase()}:${contribution.uploadedAt}`;
}

function filterDismissedSourceContributions(
  sources: HealthSource[],
  dismissedContributions: HealthDeletionTombstone[],
): { sources: HealthSource[]; dismissedContributions: HealthDeletionTombstone[] } {
  const dismissed = new Map(
    upsertDeletionTombstones(dismissedContributions).map((item) => [item.id, item]),
  );
  const filteredSources = sources.map((source) => {
    if (!source.sourceContributions?.length) return source;
    const sourceContributions = source.sourceContributions.filter((contribution) => {
      const id = `source-contribution:${getHealthSourceContributionIdentity(contribution)}`;
      const tombstone = dismissed.get(id);
      if (!tombstone) return true;
      if (isTimestampStrictlyAfter(contribution.ocrCompletedAt || contribution.uploadedAt, tombstone.deletedAt)) {
        dismissed.delete(id);
        return true;
      }
      return false;
    });
    return {
      ...source,
      sourceContributions: sourceContributions.length > 0 ? sourceContributions : undefined,
    };
  });
  return {
    sources: filteredSources,
    dismissedContributions: [...dismissed.values()],
  };
}

export function compareHealthSourceRetention(left: HealthSource, right: HealthSource): number {
  const leftRank = [
    left.contentIndexComplete ? 1 : 0,
    left.contentIndexPages?.length || 0,
    left.processedPages || 0,
    left.totalPages || 0,
    left.status === 'processed' ? 1 : 0,
    left.digitizedAt ? 1 : 0,
    left.fileSize || 0,
  ];
  const rightRank = [
    right.contentIndexComplete ? 1 : 0,
    right.contentIndexPages?.length || 0,
    right.processedPages || 0,
    right.totalPages || 0,
    right.status === 'processed' ? 1 : 0,
    right.digitizedAt ? 1 : 0,
    right.fileSize || 0,
  ];

  for (let index = 0; index < leftRank.length; index++) {
    if (leftRank[index] !== rightRank[index]) return rightRank[index] - leftRank[index];
  }
  return left.uploadedAt.localeCompare(right.uploadedAt) || left.driveFileId.localeCompare(right.driveFileId);
}

function scoreOwnedSourceCandidate(source: HealthSource): number {
  let score = 0;
  if (!source.rawDeletedAt) score += 1000;
  if (source.status === 'processed') score += 500;
  if (source.digitizedAt) score += 200;
  if (typeof source.processedPages === 'number' && source.processedPages > 0) score += 100 + source.processedPages;
  if (source.sourceContributions?.length) score += 20;
  return score;
}

function annotateSourceSyncFlag(source: HealthSource): HealthSource {
  const isUnprocessedPending =
    !source.rawDeletedAt &&
    (source.status === 'pending' || (source.processedPages === 0 && !source.digitizedAt));
  if (isUnprocessedPending) {
    return { ...source, needsSync: true };
  }
  if ('needsSync' in source && source.needsSync !== undefined) {
    const { needsSync: _ignored, ...rest } = source;
    return rest;
  }
  return source;
}

export function normalizeProfileSources(
  sources: HealthSource[],
  memberId?: string,
  existingDeletedSources?: HealthDeletionTombstone[],
  now = new Date().toISOString(),
): {
  sources: HealthSource[];
  deletedSources: HealthDeletionTombstone[];
} {
  const extraTombstones: HealthDeletionTombstone[] = [];
  const ownedById = new Map<string, HealthSource>();

  for (const rawSource of sources) {
    if (!rawSource || !rawSource.driveFileId) continue;
    // Loại bỏ khỏi sources các tài liệu đã chuyển sang hồ sơ thành viên khác
    if (
      rawSource.relocatedToMemberId &&
      (!memberId || rawSource.relocatedToMemberId !== memberId)
    ) {
      extraTombstones.push({
        id: rawSource.driveFileId,
        deletedAt: rawSource.rawDeletedAt || now,
      });
      continue;
    }

    const sanitizedSource: HealthSource =
      rawSource.relocatedToMemberId && memberId && rawSource.relocatedToMemberId === memberId
        ? { ...rawSource, relocatedToMemberId: undefined }
        : rawSource;

    const prev = ownedById.get(sanitizedSource.driveFileId);
    if (!prev) {
      ownedById.set(sanitizedSource.driveFileId, sanitizedSource);
    } else {
      const preferred =
        scoreOwnedSourceCandidate(sanitizedSource) >= scoreOwnedSourceCandidate(prev)
          ? sanitizedSource
          : prev;
      const other = preferred === prev ? sanitizedSource : prev;
      const mergedContribs = mergeHealthSourceContributions(
        other.sourceContributions,
        preferred.sourceContributions,
      );
      ownedById.set(sanitizedSource.driveFileId, {
        ...other,
        ...preferred,
        ...(mergedContribs ? { sourceContributions: mergedContribs } : {}),
      });
    }
  }

  const normalizedSources = [...ownedById.values()]
    .map(annotateSourceSyncFlag)
    .sort((left, right) => left.uploadedAt.localeCompare(right.uploadedAt));

  const activeIds = new Set(normalizedSources.map((s) => s.driveFileId));
  const deletedSources = upsertDeletionTombstones(existingDeletedSources, extraTombstones).filter(
    (item) => !activeIds.has(item.id),
  );

  return { sources: normalizedSources, deletedSources };
}

export function mergeHealthProfiles(
  current: HealthProfile,
  incoming: HealthProfile,
  now = new Date().toISOString(),
): HealthProfile {
  const deletedEventMap = new Map(
    upsertDeletionTombstones(current.deletedEvents, incoming.deletedEvents).map((item) => [item.id, item]),
  );
  const deletedSourceMap = new Map(
    upsertDeletionTombstones(current.deletedSources, incoming.deletedSources).map((item) => [item.id, item]),
  );
  const deletedSourceContributions = upsertDeletionTombstones(
    current.deletedSourceContributions,
    incoming.deletedSourceContributions,
  );
  const deletedCycleMap = new Map(
    upsertDeletionTombstones(current.deletedCycles, incoming.deletedCycles).map((item) => [item.id, item]),
  );

  const sanitizedCurrentTimeline = current.timeline.map(normalizeEventForCanonicalStorage);
  const sanitizedIncomingTimeline = incoming.timeline.map(normalizeEventForCanonicalStorage);

  const events = new Map<string, HealthEvent>();
  for (const event of [...sanitizedCurrentTimeline, ...sanitizedIncomingTimeline]) {
    const previous = events.get(event.id);
    if (!previous) {
      events.set(event.id, event);
      continue;
    }
    if (sameHealthEventContent(previous, event)) {
      if (event.recordedAt > previous.recordedAt) {
        events.set(event.id, event);
      }
      continue;
    }
    // Trùng ID nhưng nội dung khác nhau:
    // Đây là trường hợp một sự kiện đã được chỉnh sửa hoặc hợp nhất (merge/deduplicate).
    // - Nếu một bản ghi có mốc recordedAt mới hơn, ưu tiên bản ghi mới hơn (Last-Write-Wins).
    // - Nếu cả hai có cùng recordedAt, hợp nhất thông minh dữ liệu y tế (mergeHealthEvents)
    //   để bảo toàn trọn vẹn chỉ số, thuốc, chẩn đoán mà không làm mất dữ liệu và không báo lỗi xung đột giả.
    if (event.recordedAt > previous.recordedAt) {
      events.set(event.id, event);
    } else if (previous.recordedAt > event.recordedAt) {
      events.set(event.id, previous);
    } else {
      events.set(event.id, mergeHealthEvents(previous, event, now));
    }
  }

  for (const [eventId, event] of [...events.entries()]) {
    const tombstone = deletedEventMap.get(eventId);
    if (!tombstone) continue;
    if (isTimestampStrictlyAfter(event.recordedAt, tombstone.deletedAt)) {
      deletedEventMap.delete(eventId);
    } else {
      events.delete(eventId);
    }
  }

  const sources = new Map<string, HealthSource>();
  for (const source of [...current.sources, ...incoming.sources]) {
    const previous = sources.get(source.driveFileId);
    if (!previous) {
      sources.set(source.driveFileId, source);
      continue;
    }

    const mergedContributions = mergeHealthSourceContributions(
      previous.sourceContributions,
      source.sourceContributions,
    ) || [];

    const selected = source.status === 'processed' ? source : previous;
    const latestRestoredAt = resolveLatestIsoTimestamp(previous.restoredAt, source.restoredAt);
    sources.set(source.driveFileId, {
      ...previous,
      ...selected,
      ...(latestRestoredAt ? { restoredAt: latestRestoredAt } : {}),
      subjectStatus: selected.status === 'processed'
        ? selected.subjectStatus
        : source.subjectStatus || previous.subjectStatus,
      rawDeletedAt: previous.rawDeletedAt || source.rawDeletedAt,
      relocatedToMemberId: source.relocatedToMemberId || previous.relocatedToMemberId,
      mergedIntoFileId: selected.mergedIntoFileId || source.mergedIntoFileId || previous.mergedIntoFileId,
      mergedIntoFileName: selected.mergedIntoFileName || source.mergedIntoFileName || previous.mergedIntoFileName,
      mergedDisposition: selected.mergedDisposition || source.mergedDisposition || previous.mergedDisposition,
      mergedReason: selected.mergedReason || source.mergedReason || previous.mergedReason,
      ...(mergedContributions.length > 0 ? { sourceContributions: mergedContributions } : {}),
    });
  }

  for (const [sourceId, source] of [...sources.entries()]) {
    const tombstone = deletedSourceMap.get(sourceId);
    if (!tombstone) continue;
    const sourceLatestAt = resolveLatestIsoTimestamp(source.restoredAt, source.digitizedAt, source.uploadedAt);
    if (isTimestampStrictlyAfter(sourceLatestAt, tombstone.deletedAt)) {
      deletedSourceMap.delete(sourceId);
    } else {
      sources.delete(sourceId);
    }
  }

  const profileMemberId = incoming.member?.id || current.member?.id;
  const filteredContributions = filterDismissedSourceContributions(
    [...sources.values()],
    deletedSourceContributions,
  );
  const normalizedSourcesResult = normalizeProfileSources(
    filteredContributions.sources,
    profileMemberId,
    [...deletedSourceMap.values()],
    now,
  );
  const timeline = [...events.values()].sort(
    (left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt),
  );
  const mergedSources = normalizedSourcesResult.sources;
  const mergedDeletedEvents = upsertDeletionTombstones([...deletedEventMap.values()]);
  const mergedDeletedSources = normalizedSourcesResult.deletedSources;
  const mergedDeletedSourceContributions = filteredContributions.dismissedContributions;

  const changedFromCurrent = didTimelineEventsChange(sanitizedCurrentTimeline, timeline);
  const changedFromIncoming = didTimelineEventsChange(sanitizedIncomingTimeline, timeline);
  const timelineChangedOnBothSides = changedFromCurrent && changedFromIncoming;
  const maxEventRecordedAt = resolveLatestIsoTimestamp(
    ...timeline.map((item) => item.recordedAt),
  );

  let timelineUpdatedAt = resolveLatestIsoTimestamp(
    current.timelineUpdatedAt,
    incoming.timelineUpdatedAt,
  );
  if (timelineChangedOnBothSides) {
    timelineUpdatedAt = resolveLatestIsoTimestamp(timelineUpdatedAt, maxEventRecordedAt, now);
  } else if (changedFromCurrent || changedFromIncoming) {
    timelineUpdatedAt = resolveLatestIsoTimestamp(timelineUpdatedAt, maxEventRecordedAt);
  }

  let latestInvalidatedAt = resolveLatestIsoTimestamp(
    current.aiAnalysisInvalidatedAt,
    incoming.aiAnalysisInvalidatedAt,
    timelineChangedOnBothSides ? now : undefined,
  );
  // Handle legacy profiles where one device modified timeline without setting timelineUpdatedAt
  if (
    changedFromCurrent &&
    !incoming.timelineUpdatedAt &&
    !incoming.aiAnalysisInvalidatedAt &&
    current.aiDeepAnalysis
  ) {
    latestInvalidatedAt = resolveLatestIsoTimestamp(
      latestInvalidatedAt,
      incoming.updatedAt,
      maxEventRecordedAt,
    );
  }
  if (
    changedFromIncoming &&
    !current.timelineUpdatedAt &&
    !current.aiAnalysisInvalidatedAt &&
    incoming.aiDeepAnalysis
  ) {
    latestInvalidatedAt = resolveLatestIsoTimestamp(
      latestInvalidatedAt,
      current.updatedAt,
      maxEventRecordedAt,
    );
  }

  const chosenDeepAnalysis = pickNewerByTimestamp(
    current.aiDeepAnalysis,
    incoming.aiDeepAnalysis,
    (item) => item.analyzedAt,
  );
  const getAiBlockTs = (profile: HealthProfile) =>
    profile.aiAnalysis?.analyzedAt ||
    profile.aiDeepAnalysis?.analyzedAt ||
    profile.aiAnalysis?.lastAnalyzedDate;
  const chosenAiAnalysis =
    current.aiAnalysis && incoming.aiAnalysis
      ? isTimestampStrictlyAfter(getAiBlockTs(incoming), getAiBlockTs(current))
        ? incoming.aiAnalysis
        : isTimestampStrictlyAfter(getAiBlockTs(current), getAiBlockTs(incoming))
          ? current.aiAnalysis
          : incoming.aiAnalysis
      : incoming.aiAnalysis || current.aiAnalysis;

  const candidateAnalyzedAt = resolveLatestIsoTimestamp(
    chosenDeepAnalysis?.analyzedAt,
    chosenAiAnalysis?.analyzedAt,
    chosenAiAnalysis?.lastAnalyzedDate,
  );

  const shouldInvalidateAiAnalysis = Boolean(
    (chosenDeepAnalysis || chosenAiAnalysis) &&
      (timeline.length === 0 ||
        (latestInvalidatedAt &&
          (!candidateAnalyzedAt ||
            !isTimestampStrictlyAfter(candidateAnalyzedAt, latestInvalidatedAt))) ||
        (timelineUpdatedAt &&
          (!candidateAnalyzedAt ||
            isTimestampStrictlyAfter(timelineUpdatedAt, candidateAnalyzedAt)))),
  );

  const nextAiDeepAnalysis = shouldInvalidateAiAnalysis ? undefined : chosenDeepAnalysis;
  const nextAiAnalysis = shouldInvalidateAiAnalysis ? undefined : chosenAiAnalysis;
  const nextInvalidatedAt = shouldInvalidateAiAnalysis
    ? resolveLatestIsoTimestamp(latestInvalidatedAt, timelineUpdatedAt, timeline.length === 0 ? now : undefined)
    : !nextAiDeepAnalysis && !nextAiAnalysis
      ? latestInvalidatedAt
      : undefined;

  const currentMedHistoryTs = current.medicalHistory
    ? current.medicalHistoryUpdatedAt || current.updatedAt
    : undefined;
  const incomingMedHistoryTs = incoming.medicalHistory
    ? incoming.medicalHistoryUpdatedAt || incoming.updatedAt
    : undefined;

  let nextMedicalHistory = current.medicalHistory;
  let nextMedicalHistoryUpdatedAt = current.medicalHistoryUpdatedAt;
  if (incoming.medicalHistory && current.medicalHistory) {
    if (isTimestampStrictlyAfter(currentMedHistoryTs, incomingMedHistoryTs)) {
      nextMedicalHistory = current.medicalHistory;
      nextMedicalHistoryUpdatedAt = currentMedHistoryTs;
    } else {
      nextMedicalHistory = incoming.medicalHistory;
      nextMedicalHistoryUpdatedAt = incomingMedHistoryTs;
    }
  } else if (incoming.medicalHistory) {
    nextMedicalHistory = incoming.medicalHistory;
    nextMedicalHistoryUpdatedAt = incomingMedHistoryTs;
  } else if (current.medicalHistory) {
    nextMedicalHistory = current.medicalHistory;
    nextMedicalHistoryUpdatedAt = currentMedHistoryTs;
  }

  const mergedCycles = mergeCycleEntries(
    current.cycles,
    incoming.cycles,
    [...deletedCycleMap.values()],
  );
  for (const cycle of mergedCycles) {
    const tombstone = deletedCycleMap.get(cycle.id);
    if (tombstone && isTimestampStrictlyAfter(cycle.updatedAt, tombstone.deletedAt)) {
      deletedCycleMap.delete(cycle.id);
    }
  }
  const mergedDeletedCycles = upsertDeletionTombstones([...deletedCycleMap.values()]);

  const currentCycleSettingsTs = current.cycleSettings
    ? current.cycleSettingsUpdatedAt || current.updatedAt
    : undefined;
  const incomingCycleSettingsTs = incoming.cycleSettings
    ? incoming.cycleSettingsUpdatedAt || incoming.updatedAt
    : undefined;
  let nextCycleSettings = incoming.cycleSettings || current.cycleSettings;
  let nextCycleSettingsUpdatedAt = incoming.cycleSettingsUpdatedAt || current.cycleSettingsUpdatedAt;
  if (current.cycleSettings && incoming.cycleSettings) {
    if (isTimestampStrictlyAfter(currentCycleSettingsTs, incomingCycleSettingsTs)) {
      nextCycleSettings = current.cycleSettings;
      nextCycleSettingsUpdatedAt = currentCycleSettingsTs;
    } else {
      nextCycleSettings = incoming.cycleSettings;
      nextCycleSettingsUpdatedAt = incomingCycleSettingsTs;
    }
  } else if (incoming.cycleSettings) {
    nextCycleSettings = incoming.cycleSettings;
    nextCycleSettingsUpdatedAt = incomingCycleSettingsTs;
  } else if (current.cycleSettings) {
    nextCycleSettings = current.cycleSettings;
    nextCycleSettingsUpdatedAt = currentCycleSettingsTs;
  }

  const resolvedMember = incoming.member || current.member;
  const reconciledTimeline = reconcileTimelineWithSourceIndexes(timeline, mergedSources, resolvedMember.id);
  const auditedTimeline = auditProfileAnomalies(reconciledTimeline.timeline, resolvedMember);
  const cycleSummary = mergedCycles.length > 0 ? buildCycleSummaryForAi(mergedCycles, nextCycleSettings) : undefined;
  const incomingNarrativeUpdatedAt =
    incoming.summary.narrativeUpdatedAt &&
    Number.isFinite(Date.parse(incoming.summary.narrativeUpdatedAt))
      ? incoming.summary.narrativeUpdatedAt
      : undefined;
  const currentNarrativeUpdatedAt =
    current.summary.narrativeUpdatedAt &&
    Number.isFinite(Date.parse(current.summary.narrativeUpdatedAt))
      ? current.summary.narrativeUpdatedAt
      : undefined;
  const incomingNarrativeIsNewer = incomingNarrativeUpdatedAt
    ? !isTimestampStrictlyAfter(
        currentNarrativeUpdatedAt,
        incomingNarrativeUpdatedAt,
      )
    : !currentNarrativeUpdatedAt;
  const narrative = incomingNarrativeIsNewer
    ? incoming.summary.narrative || current.summary.narrative
    : current.summary.narrative || incoming.summary.narrative;
  const narrativeUpdatedAt = incomingNarrativeIsNewer
    ? incomingNarrativeUpdatedAt || currentNarrativeUpdatedAt
    : currentNarrativeUpdatedAt || incomingNarrativeUpdatedAt;
  const baseSummary = summarizeTimeline(
    auditedTimeline,
    narrative,
    resolvedMember,
  );
  const lastOcrCompletedAt = resolveLatestIsoTimestamp(
    current.lastOcrCompletedAt,
    incoming.lastOcrCompletedAt,
  );

  const nextMedicationSettings = mergeMedicationScheduleSettings(
    current.medicationSettings,
    incoming.medicationSettings,
  );
  const nextMedicationOverrides = mergeMedicationOverrides(
    current.medicationOverrides,
    incoming.medicationOverrides,
  );
  const nextMedicationLogs = mergeMedicationLogs(
    current.medicationLogs,
    incoming.medicationLogs,
    now,
  );

  const mergedProfile: HealthProfile = {
    schemaVersion: 2,
    member: resolvedMember,
    timeline: auditedTimeline,
    ...(timelineUpdatedAt ? { timelineUpdatedAt } : {}),
    sources: mergedSources,
    ...(mergedDeletedEvents.length > 0 ? { deletedEvents: mergedDeletedEvents } : {}),
    ...(mergedDeletedSources.length > 0 ? { deletedSources: mergedDeletedSources } : {}),
    ...(mergedDeletedSourceContributions.length > 0
      ? { deletedSourceContributions: mergedDeletedSourceContributions }
      : {}),
    ...(mergedDeletedCycles.length > 0 ? { deletedCycles: mergedDeletedCycles } : {}),
    summary: {
      ...baseSummary,
      ...(narrativeUpdatedAt ? { narrativeUpdatedAt } : {}),
      ...(cycleSummary ? { menstrualCycleSummary: cycleSummary } : {}),
    },
    ...(mergedCycles.length > 0 ? { cycles: mergedCycles } : {}),
    ...(nextCycleSettings ? { cycleSettings: nextCycleSettings } : {}),
    ...(nextCycleSettingsUpdatedAt ? { cycleSettingsUpdatedAt: nextCycleSettingsUpdatedAt } : {}),
    ...(nextMedicationSettings ? { medicationSettings: nextMedicationSettings } : {}),
    ...(nextMedicationOverrides ? { medicationOverrides: nextMedicationOverrides } : {}),
    ...(nextMedicationLogs ? { medicationLogs: nextMedicationLogs } : {}),
    aiAnalysis: nextAiAnalysis,
    aiDeepAnalysis: nextAiDeepAnalysis,
    ...(nextInvalidatedAt ? { aiAnalysisInvalidatedAt: nextInvalidatedAt } : {}),
    medicalHistory: nextMedicalHistory,
    ...(nextMedicalHistoryUpdatedAt ? { medicalHistoryUpdatedAt: nextMedicalHistoryUpdatedAt } : {}),
    ...(lastOcrCompletedAt ? { lastOcrCompletedAt } : {}),
    createdAt: current.createdAt || incoming.createdAt,
    updatedAt: now,
  };
  const dataUpdatedAt = createNarrativeSummarySourceSnapshot(current) ===
    createNarrativeSummarySourceSnapshot(mergedProfile)
    ? resolveLatestIsoTimestamp(
        getProfileDataUpdatedAt(current),
        getProfileDataUpdatedAt(incoming),
      )
    : now;
  return { ...mergedProfile, dataUpdatedAt };
}

export function getProfileDataUpdatedAt(
  profile: Pick<
    HealthProfile,
    | 'dataUpdatedAt'
    | 'timelineUpdatedAt'
    | 'medicalHistoryUpdatedAt'
    | 'cyclesUpdatedAt'
    | 'cycleSettingsUpdatedAt'
    | 'timeline'
    | 'cycles'
    | 'medicalHistory'
    | 'updatedAt'
  >,
): string | undefined {
  const clinicalTimestamps = [
    profile.dataUpdatedAt,
    profile.timelineUpdatedAt,
    profile.medicalHistoryUpdatedAt,
    profile.cyclesUpdatedAt,
    profile.cycleSettingsUpdatedAt,
    ...profile.timeline.map((event) => event.recordedAt),
    ...(profile.cycles || []).map((cycle) => cycle.updatedAt),
  ].filter((timestamp): timestamp is string =>
    typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)),
  );
  return clinicalTimestamps.length > 0
    ? resolveLatestIsoTimestamp(...clinicalTimestamps)
    : profile.updatedAt;
}

function parseComparableEpoch(value?: string): number | null {
  if (!value || !value.trim()) return null;
  const trimmed = value.trim();
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T00:00:00.000Z`)
    : Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

function resolveLatestIsoTimestamp(...values: Array<string | undefined>): string | undefined {
  let latestValue: string | undefined;
  let latestEpoch = Number.NEGATIVE_INFINITY;
  for (const candidate of values) {
    if (!candidate || !candidate.trim()) continue;
    const epoch = parseComparableEpoch(candidate);
    if (epoch !== null) {
      if (latestValue === undefined || epoch > latestEpoch) {
        latestEpoch = epoch;
        latestValue = candidate;
      }
    } else if (latestValue === undefined || candidate > latestValue) {
      latestValue = candidate;
    }
  }
  return latestValue;
}

function isTimestampStrictlyAfter(later?: string, earlier?: string): boolean {
  if (!later || !later.trim()) return false;
  if (!earlier || !earlier.trim()) return true;
  const laterTrimmed = later.trim();
  const earlierTrimmed = earlier.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(earlierTrimmed) && !/^\d{4}-\d{2}-\d{2}$/.test(laterTrimmed)) {
    return laterTrimmed.slice(0, 10) > earlierTrimmed;
  }
  const laterEpoch = parseComparableEpoch(laterTrimmed);
  const earlierEpoch = parseComparableEpoch(earlierTrimmed);
  if (laterEpoch !== null && earlierEpoch !== null) {
    return laterEpoch > earlierEpoch;
  }
  return laterTrimmed > earlierTrimmed;
}

function pickNewerByTimestamp<T>(
  current: T | undefined,
  incoming: T | undefined,
  getTimestamp: (value: T) => string | undefined,
): T | undefined {
  if (!current) return incoming;
  if (!incoming) return current;
  const currentTs = getTimestamp(current);
  const incomingTs = getTimestamp(incoming);
  if (isTimestampStrictlyAfter(currentTs, incomingTs)) return current;
  return incoming;
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (!value || typeof value !== 'object') {
    return value;
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => [key, canonicalizeJsonValue(item)]),
  );
}

function normalizeEventForContentComparison(event: HealthEvent): Record<string, unknown> {
  const {
    recordedAt: _ignoredRecordedAt,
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
}

function normalizeTimelineSignature(timeline: HealthEvent[]): string {
  return JSON.stringify(
    canonicalizeJsonValue(
      [...timeline]
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((item) => ({
          id: item.id,
          type: item.type,
          title: item.title,
          date: item.date,
          facility: item.facility || '',
          doctorName: item.doctorName || '',
          patientInfo: item.patientInfo && Object.keys(item.patientInfo).length > 0 ? item.patientInfo : null,
          patientName: item.patientName || '',
          patientBirthDate: item.patientBirthDate || '',
          patientGender: item.patientGender || '',
          labMetadata: item.labMetadata && Object.keys(item.labMetadata).length > 0 ? item.labMetadata : null,
          vitals: item.vitals || null,
          physicalExam: item.physicalExam || null,
          diagnoses: item.diagnoses || [],
          medications: item.medications || [],
          metrics: item.metrics || [],
          imagingResults: item.imagingResults || [],
          vaccinations: item.vaccinations || [],
          hospitalization: item.hospitalization || null,
          recommendations: item.recommendations || [],
          advice: item.advice || '',
          nextFollowUp: item.nextFollowUp || '',
          notes: item.notes || '',
          reviewedAt: item.reviewedAt || '',
          extractedData:
            item.extractedData && Object.keys(item.extractedData).length > 0 ? item.extractedData : null,
        })),
    ),
  );
}

function didTimelineEventsChange(left: HealthEvent[], right: HealthEvent[]): boolean {
  if (left.length !== right.length) return true;
  return normalizeTimelineSignature(left) !== normalizeTimelineSignature(right);
}

function sameHealthEventContent(left: HealthEvent, right: HealthEvent): boolean {
  return (
    JSON.stringify(canonicalizeJsonValue(normalizeEventForContentComparison(left))) ===
    JSON.stringify(canonicalizeJsonValue(normalizeEventForContentComparison(right)))
  );
}

export function addHealthSource(profile: HealthProfile, source: HealthSource): HealthProfile {
  if (profile.sources.some((item) => item.driveFileId === source.driveFileId)) return profile;
  const hadTombstone = profile.deletedSources?.some((item) => item.id === source.driveFileId);
  const nextDeletedSources = profile.deletedSources?.filter((item) => item.id !== source.driveFileId);
  const nextSource: HealthSource = hadTombstone && !source.restoredAt
    ? { ...source, restoredAt: new Date().toISOString() }
    : source;
  return {
    ...profile,
    sources: [...profile.sources, nextSource],
    ...(nextDeletedSources && nextDeletedSources.length > 0
      ? { deletedSources: nextDeletedSources }
      : { deletedSources: undefined }),
    updatedAt: source.uploadedAt,
  };
}

export function digitizeHealthSource(
  profile: HealthProfile,
  event: HealthEvent,
  now = new Date().toISOString(),
): HealthProfile {
  const source = profile.sources.find((item) => item.driveFileId === event.sourceFileId);
  if (!source) throw new Error('Không tìm thấy tài liệu gốc trong hồ sơ thành viên.');
  if (!event.title.trim()) throw new Error('Cần nhập tiêu đề của tài liệu y tế.');
  if (profile.timeline.some((item) => item.id === event.id)) {
    throw new Error('Sự kiện này đã có trong dòng thời gian.');
  }

  const cleanedEvent = normalizeEventForCanonicalStorage({ ...event, title: event.title.trim() });
  const timeline = [...profile.timeline, cleanedEvent].sort(
    (left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt),
  );
  const auditedTimeline = auditProfileAnomalies(timeline, profile.member);
  const sources = profile.sources.map((item) =>
    item.driveFileId === event.sourceFileId
      ? annotateSourceSyncFlag({ ...item, status: 'processed' as const, subjectStatus: undefined, digitizedAt: now })
      : item,
  );
  const nextDeletedEvents = profile.deletedEvents?.filter((item) => item.id !== event.id);
  const nextDeletedSources = profile.deletedSources?.filter((item) => item.id !== event.sourceFileId);
  return {
    ...profile,
    timeline: auditedTimeline,
    timelineUpdatedAt: now,
    sources,
    ...(nextDeletedEvents?.length ? { deletedEvents: nextDeletedEvents } : { deletedEvents: undefined }),
    ...(nextDeletedSources?.length ? { deletedSources: nextDeletedSources } : { deletedSources: undefined }),
    summary: summarizeTimeline(auditedTimeline, profile.summary.narrative, profile.member),
    aiDeepAnalysis: undefined,
    aiAnalysis: undefined,
    aiAnalysisInvalidatedAt: now,
    updatedAt: now,
  };
}

export function updateTimelineEventInProfile(
  profile: HealthProfile,
  editedEvent: HealthEvent,
  now = new Date().toISOString(),
): HealthProfile {
  const index = profile.timeline.findIndex((item) => item.id === editedEvent.id);
  if (index === -1) {
    throw new Error('Không tìm thấy sự kiện y tế cần chỉnh sửa.');
  }

  const existing = profile.timeline[index];
  const trimmedTitle = editedEvent.title.trim();
  const editedReviewNote = editedEvent.reviewNote?.trim() || '';
  const shouldKeepEditedReviewWarning =
    editedEvent.needsReview === true &&
    editedReviewNote.length > 0 &&
    editedReviewNote !== (existing.reviewNote || '').trim();
  if (!trimmedTitle) {
    throw new Error('Cần nhập tiêu đề sự kiện y tế.');
  }

  const cleanedEditedPhysicalExam = editedEvent.physicalExam
    ? (() => {
        const { needsReview: _pnr, reviewNote: _prn, ...rest } = editedEvent.physicalExam;
        return Object.values(rest).some((item) => item !== undefined && item !== '')
          ? rest
          : undefined;
      })()
    : undefined;

  const cleanedEditedMetrics = Array.isArray(editedEvent.metrics)
    ? editedEvent.metrics.map((metric) => {
        const { needsReview: _mnr, reviewNote: _mrn, ...rest } = metric;
        return rest;
      })
    : existing.metrics;

  const { needsReview: _existingNr, reviewNote: _existingRn, ...existingBase } = existing;
  const { needsReview: _editedNr, reviewNote: _editedRn, ...editedBase } = editedEvent;

  const normalized = cleanAndDeduplicateEventData({
    ...existingBase,
    ...editedBase,
    id: existing.id,
    sourceFileId: existing.sourceFileId,
    sourceFileName: existing.sourceFileName,
    ...(existing.additionalSources ? { additionalSources: existing.additionalSources } : {}),
    title: trimmedTitle,
    date: editedEvent.date.trim(),
    facility: editedEvent.facility?.trim() || undefined,
    doctorName: editedEvent.doctorName?.trim() || undefined,
    patientName: editedEvent.patientName?.trim() || undefined,
    patientBirthDate: editedEvent.patientBirthDate?.trim() || undefined,
    patientGender: editedEvent.patientGender?.trim() || undefined,
    physicalExam: cleanedEditedPhysicalExam,
    metrics: cleanedEditedMetrics,
    advice: editedEvent.advice?.trim() || undefined,
    nextFollowUp: editedEvent.nextFollowUp?.trim() || undefined,
    notes: editedEvent.notes?.trim() || undefined,
    ...(shouldKeepEditedReviewWarning
      ? { needsReview: true, reviewNote: editedReviewNote }
      : {}),
    reviewedAt: shouldKeepEditedReviewWarning ? undefined : now,
    recordedAt: now,
  });

  const nextTimeline = auditProfileAnomalies(
    profile.timeline
      .map((item) => (item.id === existing.id ? normalized : item))
      .sort((left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt)),
    profile.member,
  );

  return {
    ...profile,
    timeline: nextTimeline,
    timelineUpdatedAt: now,
    summary: summarizeTimeline(nextTimeline, profile.summary.narrative, profile.member),
    aiDeepAnalysis: undefined,
    aiAnalysis: undefined,
    aiAnalysisInvalidatedAt: now,
    updatedAt: now,
  };
}

export function canDeleteRawSource(profile: HealthProfile, sourceFileId: string): boolean {
  const source = profile.sources.find((item) => item.driveFileId === sourceFileId);
  return Boolean(
    source &&
      source.status === 'processed' &&
      !source.relocatedToMemberId &&
      source.digitizedAt &&
      profile.timeline.some((event) => event.sourceFileId === sourceFileId),
  );
}

export function removeHealthSource(
  profile: HealthProfile,
  sourceFileId: string,
  deleteLinkedEvents: boolean,
  now = new Date().toISOString(),
): HealthProfile {
  const removedEvents = deleteLinkedEvents
    ? profile.timeline.filter(
        (event) =>
          event.sourceFileId === sourceFileId ||
          event.additionalSources?.some((source) => source.driveFileId === sourceFileId),
      )
    : [];
  const removedEventIds = removedEvents.map((event) => ({ id: event.id, deletedAt: now }));
  const nextTimeline = removedEvents.length > 0
    ? profile.timeline.filter((event) => !removedEvents.some((removed) => removed.id === event.id))
    : profile.timeline;
  const nextDeletedEvents = upsertDeletionTombstones(profile.deletedEvents, removedEventIds);
  const nextDeletedSources = upsertDeletionTombstones(profile.deletedSources, [
    { id: sourceFileId, deletedAt: now },
  ]);
  const didRemoveEvents = removedEvents.length > 0;
  const nextSources = profile.sources
    .filter((source) => source.driveFileId !== sourceFileId)
    .map((source) => {
      if (!source.sourceContributions?.length) return source;
      const sourceContributions = source.sourceContributions.filter(
        (contribution) => contribution.sourceDriveFileId !== sourceFileId,
      );
      return sourceContributions.length === source.sourceContributions.length
        ? source
        : {
            ...source,
            sourceContributions: sourceContributions.length > 0 ? sourceContributions : undefined,
          };
    });

  return {
    ...profile,
    sources: nextSources,
    timeline: nextTimeline,
    ...(didRemoveEvents ? { timelineUpdatedAt: now } : {}),
    deletedSources: nextDeletedSources,
    ...(nextDeletedEvents.length > 0 ? { deletedEvents: nextDeletedEvents } : {}),
    ...(didRemoveEvents
      ? {
          aiDeepAnalysis: undefined,
          aiAnalysis: undefined,
          aiAnalysisInvalidatedAt: now,
          summary: summarizeTimeline(nextTimeline, profile.summary.narrative, profile.member),
        }
      : {}),
    updatedAt: now,
  };
}

export function removeHealthSourceContribution(
  profile: HealthProfile,
  canonicalSourceId: string,
  contribution: NonNullable<HealthSource['sourceContributions']>[number],
  now = new Date().toISOString(),
): HealthProfile {
  const canonicalSource = profile.sources.find((source) => source.driveFileId === canonicalSourceId);
  if (!canonicalSource) throw new Error('Không tìm thấy tài liệu chính để cập nhật nguồn đã gộp.');

  const identity = getHealthSourceContributionIdentity(contribution);
  const matchesContribution = (item: NonNullable<HealthSource['sourceContributions']>[number]) =>
    getHealthSourceContributionIdentity(item) === identity;
  const currentContributions = canonicalSource.sourceContributions || [];
  const nextContributions = currentContributions.filter((item) => !matchesContribution(item));
  if (nextContributions.length === currentContributions.length) {
    throw new Error('Nguồn đã gộp không còn trong hồ sơ; hãy tải lại danh sách tài liệu.');
  }

  return {
    ...profile,
    deletedSourceContributions: upsertDeletionTombstones(
      profile.deletedSourceContributions,
      [{
        id: `source-contribution:${identity}`,
        deletedAt: now,
      }],
    ),
    sources: profile.sources.map((source) =>
      source.driveFileId === canonicalSourceId
        ? {
            ...source,
            sourceContributions: nextContributions.length > 0 ? nextContributions : undefined,
          }
        : source,
    ),
    updatedAt: now,
  };
}

function normalizeExtractedKey(key: string): string {
  return key
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function isBloodGroupExtractedKey(normalizedKey: string): boolean {
  return (
    normalizedKey === 'nhom_mau' ||
    normalizedKey === 'nhom_mau_abo' ||
    normalizedKey === 'nhom_mau_he_abo' ||
    normalizedKey === 'blood_group' ||
    normalizedKey === 'blood_type' ||
    normalizedKey === 'abo' ||
    normalizedKey === 'abo_group'
  );
}

function isRhesusExtractedKey(normalizedKey: string): boolean {
  return (
    normalizedKey === 'rhesus_factor' ||
    normalizedKey === 'rhesus' ||
    normalizedKey === 'rh_factor' ||
    normalizedKey === 'rh' ||
    normalizedKey === 'yeu_to_rh' ||
    normalizedKey === 'yeu_to_rhesus' ||
    normalizedKey === 'nhom_mau_rh'
  );
}

function isNonEmptySummaryValue(value: unknown): value is JsonValue {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.length > 0;
  if (isJsonRecord(value)) return Object.keys(value).length > 0;
  return false;
}

function extractBloodInfoFromNotes(notes?: string): { bloodGroup?: string; rhFactor?: string } {
  if (!notes || typeof notes !== 'string') return {};
  const aboMatch = notes.match(
    /nh[óo]m\s*m[áa]u(?:\s*\([^)]*\))?(?:\s*t[ựư]\s*[đd][ộo]ng)?\s*[:=]\s*(AB|A|B|O)\b(?:\s*([+-]|Rh\s*(?:Dương|Âm|[+-])))?/i,
  );
  const rhMatch = notes.match(
    /(?:rhesus(?:\s*factor)?|y[ếe]u\s*t[ốo]\s*rh(?:esus)?)\s*[:=]\s*(Dương(?:\s*tính)?|Âm(?:\s*tính)?|Positive|Negative|[+-])/i,
  );
  return {
    bloodGroup: aboMatch?.[1]?.toUpperCase(),
    rhFactor: rhMatch?.[1]?.trim() || aboMatch?.[2]?.replace(/^Rh\s*/i, '').trim(),
  };
}

function parseFlexibleDateParts(raw?: string): { year?: string; iso?: string } {
  if (!raw || typeof raw !== 'string') return {};
  const trimmed = raw.trim();
  if (!trimmed) return {};
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    return { year: isoMatch[1], iso: trimmed };
  }
  const vnMatch = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (vnMatch) {
    const day = vnMatch[1].padStart(2, '0');
    const month = vnMatch[2].padStart(2, '0');
    return { year: vnMatch[3], iso: `${vnMatch[3]}-${month}-${day}` };
  }
  const yearMatch = trimmed.match(/\b(19\d{2}|20\d{2})\b/);
  return yearMatch ? { year: yearMatch[1] } : {};
}

function normalizeComparableGender(raw?: string): 'male' | 'female' | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const norm = raw
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd');
  if (norm === 'male' || norm === 'nam' || norm === 'm') return 'male';
  if (norm === 'female' || norm === 'nu' || norm === 'f') return 'female';
  return undefined;
}

function computeNumericMedian(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function getIsoDaysBetween(leftIso?: string, rightIso?: string): number | null {
  if (!leftIso || !rightIso) return null;
  const leftMs = Date.parse(`${leftIso.slice(0, 10)}T00:00:00.000Z`);
  const rightMs = Date.parse(`${rightIso.slice(0, 10)}T00:00:00.000Z`);
  if (!Number.isFinite(leftMs) || !Number.isFinite(rightMs)) return null;
  return Math.round(Math.abs(rightMs - leftMs) / 86400000);
}

const SOURCE_RECONCILIATION_REVIEW_NOTE_PATTERNS: RegExp[] = [
  /Nguồn OCR bổ sung ghi nhận nhiều giá trị khác nhau cho sinh hiệu \S+ \([^)]+\); cần đối chiếu\.?/gi,
  /Sinh hiệu \S+ trong nguồn (?:(?!; cần đối chiếu\.).)+?; cần đối chiếu\.?/gi,
  /Mốc nextFollowUp hiện có \([^)]+\) khác ngày được gắn nhãn "Tái khám" trên nguồn \([^)]+\); đã ưu tiên ngày có nhãn rõ\.?/gi,
  /Nguồn OCR có nhiều ngày tái khám khác nhau \([^)]+\); cần đối chiếu\.?/gi,
  /Ngày dự kiến trả kết quả OCR \([^)]+\) khác ngày được ghi rõ trên nguồn \([^)]+\); đã ưu tiên ngày trên nguồn\.?/gi,
  /Nguồn OCR ghi nhiều ngày dự kiến trả kết quả \([^)]+\); cần đối chiếu\.?/gi,
  /Ngày [^\n]+? được ghi riêng là ngày dự kiến trả (?:(?!, không phải ngày tái khám).)+?, không phải ngày tái khám\.?/gi,
  /Mốc [^\n]+? trước đây lưu trong nextFollowUp khớp ngày dự kiến trả (?:(?!; đã tách thành ngày kết quả, không phải ngày tái khám).)+?; đã tách thành ngày kết quả, không phải ngày tái khám\.?/gi,
];

function extractSourceReconciliationReviewNotes(reviewNote?: string): string[] {
  if (!reviewNote || !reviewNote.trim()) return [];
  const matches: Array<{ index: number; text: string }> = [];
  for (const pattern of SOURCE_RECONCILIATION_REVIEW_NOTE_PATTERNS) {
    const regex = new RegExp(pattern.source, pattern.flags);
    let match: RegExpExecArray | null;
    while ((match = regex.exec(reviewNote)) !== null) {
      const text = match[0].trim();
      if (text) matches.push({ index: match.index, text });
    }
  }
  matches.sort((a, b) => a.index - b.index);
  return matches.map((item) => item.text);
}

function normalizeBloodPressureComparable(value: string | number | undefined | null): string | null {
  if (value === undefined || value === null) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const match = raw.match(/(\d{2,3})\s*[/-]\s*(\d{2,3})/);
  if (match) {
    return `${Number(match[1])}/${Number(match[2])}`;
  }
  return raw.replace(/\s+/g, '').toLowerCase();
}

function stripEquivalentBloodPressureReviewNotes(reviewNote?: string): { cleaned: string; stripped: boolean } {
  if (!reviewNote || !reviewNote.trim()) return { cleaned: '', stripped: false };
  let stripped = false;
  let next = reviewNote.replace(
    /Sinh hiệu bloodPressure trong nguồn (?:(?!; cần đối chiếu\.).)+?\(([^()]+)\) khác giá trị đã trích xuất \(([^()]+)\); cần đối chiếu\.?/gi,
    (fullMatch, leftRaw: string, rightRaw: string) => {
      const leftNorm = normalizeBloodPressureComparable(leftRaw);
      const rightNorm = normalizeBloodPressureComparable(rightRaw);
      if (leftNorm && rightNorm && leftNorm === rightNorm) {
        stripped = true;
        return '';
      }
      return fullMatch;
    },
  );
  next = next.replace(
    /Nguồn OCR bổ sung ghi nhận nhiều giá trị khác nhau cho sinh hiệu bloodPressure \(([^()]+)\); cần đối chiếu\.?/gi,
    (fullMatch, candidatesRaw: string) => {
      const parts = candidatesRaw
        .split(';')
        .map((part) => normalizeBloodPressureComparable(part))
        .filter((val): val is string => Boolean(val));
      if (parts.length > 0 && new Set(parts).size <= 1) {
        stripped = true;
        return '';
      }
      return fullMatch;
    },
  );
  const cleaned = next.replace(/\s{2,}/g, ' ').trim();
  return { cleaned, stripped };
}

/**
 * Rà soát bất thường hành chính (ngày sinh, giới tính, rác OCR tên), sinh hiệu phi sinh lý
 * và biến động xét nghiệm đơn lẻ để gắn cờ needsReview + reviewNote mà KHÔNG ghi đè số liệu gốc.
 */
export function auditProfileAnomalies(
  timeline: HealthEvent[],
  member?: FamilyMember,
): HealthEvent[] {
  if (!Array.isArray(timeline) || timeline.length === 0) return [];

  const chronological = [...timeline]
    .map((evt, originalIndex) => ({ evt, originalIndex }))
    .sort(
      (a, b) =>
        (a.evt.date || a.evt.recordedAt || '').localeCompare(b.evt.date || b.evt.recordedAt || '') ||
        a.originalIndex - b.originalIndex,
    );

  // 1. Thu thập chuỗi cân nặng & chiều cao để phát hiện giá trị lệch phi sinh lý
  const weights: number[] = [];
  const heights: number[] = [];
  for (const { evt } of chronological) {
    const w = evt.physicalExam?.weight_kg ?? evt.vitals?.weightKg ?? undefined;
    if (typeof w === 'number' && Number.isFinite(w) && w > 5 && w < 300) {
      weights.push(w);
    }
    const h = evt.physicalExam?.height_cm ?? evt.vitals?.heightCm ?? undefined;
    if (typeof h === 'number' && Number.isFinite(h) && h > 40 && h < 250) {
      heights.push(h);
    }
  }
  const medianWeight = weights.length >= 3 ? computeNumericMedian(weights) : undefined;
  const medianHeight = heights.length >= 3 ? computeNumericMedian(heights) : undefined;
  const memberBirthParts = parseFlexibleDateParts(member?.birthDate);
  const memberGender = normalizeComparableGender(member?.gender);
  const memberBirthYear = memberBirthParts.year ? Number(memberBirthParts.year) : undefined;

  // 2. Gom chuỗi lịch sử từng chỉ số xét nghiệm theo standardKey để phát hiện đỉnh đơn lẻ thoáng qua
  interface MetricSeriesItem {
    eventIdx: number;
    metricIdx: number;
    date: string;
    numeric?: number;
    unit: string;
    isAbnormal: boolean;
  }
  const metricSeries = new Map<string, MetricSeriesItem[]>();
  chronological.forEach(({ evt }, chronoIdx) => {
    if (!Array.isArray(evt.metrics)) return;
    evt.metrics.forEach((m, metricIdx) => {
      if (!m || !m.name) return;
      const key = getHealthMetricStandardKey(m);
      if (!key) return;
      const parsedNum = parseMetricNumericWithOperator(m.value)?.num;
      const unifiedMetric = formatUnifiedMetricForDisplay(m, memberGender);
      const unifiedNumeric = parseMetricNumericWithOperator(unifiedMetric.valueText)?.num;
      const { isAbnormal } = classifyHealthMetricForDisplay(m, memberGender);
      const list = metricSeries.get(key) || [];
      list.push({
        eventIdx: chronoIdx,
        metricIdx,
        date: evt.date || '',
        numeric: unifiedNumeric ?? parsedNum,
        unit: normalizeMetricUnitToken(unifiedMetric.unitText || m.unit || ''),
        isAbnormal,
      });
      metricSeries.set(key, list);
    });
  });

  const flaggedMetricLocations = new Map<string, string>();
  for (const [, series] of metricSeries.entries()) {
    if (series.length < 2) continue;
    for (let i = 0; i < series.length; i++) {
      const curr = series[i];
      if (!curr.isAbnormal) continue;
      const prev = i > 0 ? series[i - 1] : undefined;
      const next = i + 1 < series.length ? series[i + 1] : undefined;
      if (!next || next.isAbnormal) continue;

      const daysToNext = getIsoDaysBetween(curr.date, next.date);
      const isShortReturnNormal = daysToNext !== null && daysToNext <= 90;
      const isFlankedNormalReturn =
        Boolean(prev && !prev.isAbnormal) &&
        daysToNext !== null &&
        daysToNext <= 180;

      const nextMetric = series[i + 1];
      const comparableUnits =
        curr.unit === nextMetric.unit || (!curr.unit && !nextMetric.unit);
      const sharpNumericDrop =
        comparableUnits &&
        curr.numeric !== undefined &&
        nextMetric.numeric !== undefined &&
        nextMetric.numeric > 0 &&
        curr.numeric / nextMetric.numeric >= 1.5;

      const highSpikeBetweenNormal =
        (isShortReturnNormal && (sharpNumericDrop || curr.numeric === undefined)) ||
        (isFlankedNormalReturn && (sharpNumericDrop || curr.numeric === undefined));

      if (highSpikeBetweenNormal) {
        flaggedMetricLocations.set(
          `${curr.eventIdx}:${curr.metricIdx}`,
          'Chỉ số tăng vọt đơn lẻ rồi trở về bình thường ở lần đo kế tiếp; cần đối chiếu khả năng sai số mẫu hoặc OCR.',
        );
      }
    }
  }

  const auditedByChronoIdx = chronological.map(({ evt }, chronoIdx) => {
    const eventReasons: string[] = Array.isArray(evt.metrics)
      ? evt.metrics
          .filter((metric) => metric.needsReview && metric.reviewNote)
          .map((metric) => `${metric.name}: ${metric.reviewNote}`)
      : [];

    // Làm sạch tên bệnh nhân dính ký tự rác OCR
    const rawPatientName = evt.patientName || evt.patientInfo?.name;
    const cleanedPatientName = rawPatientName
      ? sanitizeOcrPatientName(rawPatientName) || rawPatientName.trim()
      : undefined;

    const preservedSourceNotes = extractSourceReconciliationReviewNotes(evt.reviewNote);
    const hasNewSourceReview =
      evt.needsReview === true &&
      preservedSourceNotes.length > 0;
    if (typeof evt.reviewedAt === 'string' && evt.reviewedAt.trim() && !hasNewSourceReview) {
      const strippedPhysicalExam = evt.physicalExam
        ? (() => {
            const { needsReview: _nr, reviewNote: _rn, ...rest } = evt.physicalExam;
            return rest;
          })()
        : undefined;
      const hasMetricReviewFlags =
        Array.isArray(evt.metrics) && evt.metrics.some((m) => m.needsReview || m.reviewNote);
      const strippedMetrics = hasMetricReviewFlags
        ? evt.metrics.map((m) => {
            if (!m.needsReview && !m.reviewNote) return m;
            const { needsReview: _mnr, reviewNote: _mrn, ...rest } = m;
            return rest;
          })
        : evt.metrics;
      const reviewedPatientInfo = evt.patientInfo
        ? {
            ...evt.patientInfo,
            ...(cleanedPatientName && evt.patientInfo.name
              ? { name: cleanedPatientName }
              : {}),
          }
        : undefined;
      const { needsReview: _evNr, reviewNote: _evRn, ...restEvt } = evt;
      return {
        ...restEvt,
        ...(cleanedPatientName && evt.patientName ? { patientName: cleanedPatientName } : {}),
        ...(reviewedPatientInfo ? { patientInfo: reviewedPatientInfo } : {}),
        ...(strippedPhysicalExam ? { physicalExam: strippedPhysicalExam } : {}),
        ...(hasMetricReviewFlags ? { metrics: strippedMetrics } : {}),
      };
    }

    // Đối chiếu ngày sinh / năm sinh
    const eventBirthRaw = evt.patientBirthDate || evt.patientInfo?.birthDate;
    const eventBirthParts = parseFlexibleDateParts(eventBirthRaw);
    if (memberBirthParts.year && eventBirthParts.year) {
      if (eventBirthParts.year !== memberBirthParts.year) {
        eventReasons.push(
          `Năm sinh trên phiếu (${eventBirthRaw}) khác hồ sơ (${member?.birthDate}).`,
        );
      } else if (
        memberBirthParts.iso &&
        eventBirthParts.iso &&
        eventBirthParts.iso !== memberBirthParts.iso
      ) {
        eventReasons.push(
          `Ngày sinh trên phiếu (${eventBirthRaw}) khác hồ sơ (${member?.birthDate}).`,
        );
      }
    }

    // Đối chiếu giới tính
    const eventGenderRaw = evt.patientGender || evt.patientInfo?.gender;
    const eventGender = normalizeComparableGender(eventGenderRaw);
    if (memberGender && eventGender && eventGender !== memberGender) {
      eventReasons.push(
        `Giới tính trên phiếu (${eventGenderRaw}) khác hồ sơ (${memberGender === 'male' ? 'Nam' : 'Nữ'}).`,
      );
    }

    // Kiểm tra thể lực (cân nặng / chiều cao / BMI)
    const physReasons: string[] = [];
    const weightKg = evt.physicalExam?.weight_kg ?? evt.vitals?.weightKg ?? undefined;
    const heightCm = evt.physicalExam?.height_cm ?? evt.vitals?.heightCm ?? undefined;

    if (
      medianWeight !== undefined &&
      typeof weightKg === 'number' &&
      Number.isFinite(weightKg)
    ) {
      const diffKg = Math.abs(weightKg - medianWeight);
      const pct = medianWeight > 0 ? diffKg / medianWeight : 0;
      if (diffKg >= 8 && pct >= 0.15) {
        const msg = `Cân nặng (${weightKg} kg) lệch đáng kể so với chuỗi lịch sử (~${Number(medianWeight.toFixed(1))} kg); cần đối chiếu đo đạc/OCR.`;
        physReasons.push(msg);
        eventReasons.push(msg);
      }
    }

    const eventYear = evt.date ? Number(evt.date.slice(0, 4)) : undefined;
    const isAdultAtEvent =
      memberBirthYear !== undefined && eventYear !== undefined
        ? eventYear - memberBirthYear >= 20
        : (medianHeight ?? 0) >= 150;
    if (
      isAdultAtEvent &&
      medianHeight !== undefined &&
      typeof heightCm === 'number' &&
      Number.isFinite(heightCm) &&
      Math.abs(heightCm - medianHeight) >= 6
    ) {
      const msg = `Chiều cao (${heightCm} cm) lệch bất thường so với chuỗi lịch sử (~${Number(medianHeight.toFixed(1))} cm); cần đối chiếu.`;
      physReasons.push(msg);
      eventReasons.push(msg);
    }

    if (
      typeof weightKg === 'number' &&
      typeof heightCm === 'number' &&
      heightCm > 50 &&
      typeof evt.physicalExam?.bmi === 'number'
    ) {
      const calcBmi = weightKg / Math.pow(heightCm / 100, 2);
      if (Math.abs(calcBmi - evt.physicalExam.bmi) >= 2.5) {
        const msg = `BMI ghi nhận (${evt.physicalExam.bmi}) không khớp cân nặng/chiều cao (~${calcBmi.toFixed(1)}).`;
        physReasons.push(msg);
        eventReasons.push(msg);
      }
    }

    // Đối chiếu nhầm lẫn eAG vs Glucose lúc đói & thiếu RBC khi có NRBC trong Huyết học
    const hba1cPctMetric = Array.isArray(evt.metrics)
      ? evt.metrics.find((m) => {
          if (getHealthMetricStandardKey(m) !== 'HBA1C') return false;
          const unitNorm = normalizeMetricUnitToken(m.unit || '');
          const num = parseMetricNumericWithOperator(m.value)?.num;
          return (
            num !== undefined &&
            num >= 3.5 &&
            num <= 20 &&
            (!unitNorm || unitNorm === '%')
          );
        })
      : undefined;
    const hba1cPctValue = hba1cPctMetric
      ? parseMetricNumericWithOperator(hba1cPctMetric.value)?.num
      : undefined;
    const expectedEagMgDl =
      hba1cPctValue !== undefined ? 28.7 * hba1cPctValue - 46.7 : undefined;
    const expectedEagMmol =
      expectedEagMgDl !== undefined ? expectedEagMgDl / 18.0182 : undefined;

    const eventMetricKeys = new Set(
      (Array.isArray(evt.metrics) ? evt.metrics : [])
        .map((m) => getHealthMetricStandardKey(m))
        .filter(Boolean),
    );
    const hasSeparateEagMetric = eventMetricKeys.has('EAG');
    const hasNrbcInEvent = eventMetricKeys.has('NRBC') || eventMetricKeys.has('NRBC_PCT');
    const hasRbcInEvent = eventMetricKeys.has('RBC');
    const redCellSupportCount = ['HGB', 'HCT', 'MCV', 'MCH', 'MCHC', 'RDW_CV', 'RDW_SD'].filter(
      (k) => eventMetricKeys.has(k),
    ).length;
    const isMissingRbcWithNrbc = hasNrbcInEvent && !hasRbcInEvent && redCellSupportCount >= 2;
    const missingRbcNote =
      'Thiếu chỉ số Hồng cầu (RBC) trong bảng Huyết học dù có NRBC và các chỉ số dòng hồng cầu (có thể NRBC đã ghi đè lên RBC khi OCR); cần đối chiếu phiếu gốc.';

    // Kiểm tra chỉ số xét nghiệm đơn lẻ & lỗi gộp OCR
    let metricsChanged = false;
    const nextMetrics = Array.isArray(evt.metrics)
      ? evt.metrics.map((m, metricIdx) => {
          const metricKey = getHealthMetricStandardKey(m);
          const spikeNote = flaggedMetricLocations.get(`${chronoIdx}:${metricIdx}`);
          let collisionNote: string | undefined;

          if (metricKey === 'GLUCOSE') {
            const glucoseNum = parseMetricNumericWithOperator(m.value)?.num;
            const glucoseUnitNorm = normalizeMetricUnitToken(m.unit || '');
            const hasEagNote = /\beag\b|ước\s*lượng\s*glucose\s*máu\s*trung\s*bình/i.test(
              m.interpretationNote || '',
            );

            let matchesAdagEag = false;
            if (
              !hasSeparateEagMetric &&
              glucoseNum !== undefined &&
              expectedEagMmol !== undefined &&
              expectedEagMgDl !== undefined
            ) {
              if (glucoseUnitNorm === 'mg/dl' || (!glucoseUnitNorm && glucoseNum >= 35)) {
                matchesAdagEag = Math.abs(glucoseNum - expectedEagMgDl) <= 2.5;
              } else {
                matchesAdagEag = Math.abs(glucoseNum - expectedEagMmol) <= 0.09;
              }
            }

            if (matchesAdagEag && expectedEagMmol !== undefined && expectedEagMgDl !== undefined) {
              collisionNote = `Giá trị Glucose (${m.value} ${m.unit || ''}) trùng khớp với eAG ước lượng từ HbA1c (${hba1cPctValue}% ≈ ${expectedEagMmol.toFixed(2)} mmol/L / ${Math.round(expectedEagMgDl)} mg/dL); có thể OCR đã lấy nhầm dòng eAG thay cho Glucose lúc đói.`;
            } else if (hasEagNote) {
              collisionNote =
                'Ghi chú diễn giải của Glucose chứa nội dung eAG (ước lượng glucose máu trung bình); cần đối chiếu lại với dòng Glucose lúc đói trên phiếu gốc.';
            } else if (/\bsau\s*an|2h|postprandial/i.test(m.name || '')) {
              collisionNote =
                'Chỉ số mang tên Glucose sau ăn nhưng đang gán mã Glucose lúc đói; cần đối chiếu thời điểm đo.';
            }
          } else if (metricKey === 'CALCIUM') {
            const caNum = parseMetricNumericWithOperator(m.value)?.num;
            const caUnitNorm = normalizeMetricUnitToken(m.unit || '');
            if (
              caNum !== undefined &&
              caNum > 0.5 &&
              caNum <= 1.5 &&
              (caUnitNorm === 'mmol/l' || !caUnitNorm) &&
              (/\bion\b|ca\+\+|canxi\+\+/i.test(m.name || '') || /\bion\b|ca\+\+|canxi\+\+/i.test(m.interpretationNote || ''))
            ) {
              collisionNote = `Giá trị Canxi (${m.value} ${m.unit || ''}) tương ứng với khoảng Canxi ion hóa (1.12 - 1.32 mmol/L) thay vì Canxi toàn phần; có thể OCR đã lấy nhầm dòng Canxi ion.`;
            }
          } else if (metricKey === 'ALBUMIN') {
            const albNum = parseMetricNumericWithOperator(m.value)?.num;
            const albUnitNorm = normalizeMetricUnitToken(m.unit || '');
            if (
              albNum !== undefined &&
              albNum >= 0.5 &&
              albNum <= 3.0 &&
              albUnitNorm !== 'g/dl' &&
              (/\ba\s*\/\s*g\b|ratio|ty\s*le/i.test(m.name || '') || /\ba\s*\/\s*g\b|ratio|ty\s*le/i.test(m.interpretationNote || ''))
            ) {
              collisionNote = `Giá trị Albumin (${m.value} ${m.unit || ''}) tương ứng với Tỷ lệ A/G (1.2 - 2.0) thay vì nồng độ Albumin huyết thanh (35 - 52 g/L); có thể OCR đã lấy nhầm dòng tỷ lệ A/G.`;
            }
          } else if (metricKey === 'BILIRUBIN_TOTAL') {
            if (/\btruc\s*tiep|direct|\btt\b/i.test(m.name || '')) {
              collisionNote =
                'Chỉ số mang tên Bilirubin trực tiếp nhưng đang bị gán mã Bilirubin toàn phần; cần đối chiếu phiếu gốc.';
            }
          } else if (isMissingRbcWithNrbc && (metricKey === 'NRBC' || metricKey === 'NRBC_PCT')) {
            collisionNote = missingRbcNote;
          }

          const combinedMetricNote = [spikeNote, collisionNote].filter(Boolean).join(' ').trim();
          if (combinedMetricNote) {
            metricsChanged = true;
            eventReasons.push(`${m.name}: ${combinedMetricNote}`);
            return {
              ...m,
              needsReview: true,
              reviewNote:
                m.reviewNote && m.reviewNote !== combinedMetricNote && !/(?:tăng vọt đơn lẻ|dòng eAG|ước lượng từ HbA1c|Thiếu chỉ số Hồng cầu \(RBC\)|Canxi ion|Tỷ lệ A\/G|Bilirubin trực tiếp|Glucose sau ăn)/i.test(m.reviewNote)
                  ? `${m.reviewNote} ${combinedMetricNote}`
                  : combinedMetricNote,
            };
          }

          if (
            m.needsReview &&
            typeof m.reviewNote === 'string' &&
            /(?:tăng vọt đơn lẻ|dòng eAG|ước lượng từ HbA1c|Thiếu chỉ số Hồng cầu \(RBC\)|Canxi ion|Tỷ lệ A\/G|Bilirubin trực tiếp|Glucose sau ăn)/i.test(m.reviewNote)
          ) {
            metricsChanged = true;
            const { needsReview: _mnr, reviewNote: _mrn, ...restMetric } = m;
            return restMetric;
          }
          return m;
        })
      : evt.metrics;

    const nextPhysicalExam = evt.physicalExam
      ? physReasons.length > 0
        ? {
            ...evt.physicalExam,
            needsReview: true,
            reviewNote: physReasons.join(' '),
          }
        : evt.physicalExam.needsReview
          ? (() => {
              const { needsReview: _nr, reviewNote: _rn, ...rest } = evt.physicalExam;
              return rest;
            })()
          : evt.physicalExam
      : undefined;

    const nextPatientInfo = evt.patientInfo
      ? {
          ...evt.patientInfo,
          ...(cleanedPatientName && evt.patientInfo.name
            ? { name: cleanedPatientName }
            : {}),
        }
      : undefined;

    const dedupedReasons: string[] = [];
    const seenReasonKeys = new Set<string>();
    const pushUniqueReason = (reason: string) => {
      const trimmed = reason.trim();
      if (!trimmed) return;
      const normalizedKey = removeVietnameseAccents(trimmed).toLowerCase().replace(/\s+/g, ' ').trim();
      if (seenReasonKeys.has(normalizedKey)) return;
      seenReasonKeys.add(normalizedKey);
      dedupedReasons.push(trimmed);
    };
    for (const reason of eventReasons) pushUniqueReason(reason);
    for (const sourceNote of preservedSourceNotes) pushUniqueReason(sourceNote);

    const combinedEventNote = dedupedReasons.length > 0 ? dedupedReasons.join(' ') : undefined;
    const isManagedAnomalyNote =
      typeof evt.reviewNote === 'string' &&
      /(?:Năm sinh|Ngày sinh|Giới tính|Cân nặng|Chiều cao|BMI|tăng vọt đơn lẻ|ước lượng từ HbA1c|dòng eAG|Thiếu chỉ số Hồng cầu \(RBC\)|Canxi ion|Tỷ lệ A\/G|Bilirubin trực tiếp|Glucose sau ăn)/i.test(
        evt.reviewNote,
      );
    const shouldStripAnomalyReview = !combinedEventNote && Boolean(evt.needsReview) && isManagedAnomalyNote;
    const { needsReview: _evNr, reviewNote: _evRn, ...eventBase } = evt;

    return {
      ...(shouldStripAnomalyReview || combinedEventNote ? eventBase : evt),
      ...(cleanedPatientName && evt.patientName ? { patientName: cleanedPatientName } : {}),
      ...(nextPatientInfo ? { patientInfo: nextPatientInfo } : {}),
      ...(nextPhysicalExam ? { physicalExam: nextPhysicalExam } : {}),
      ...(metricsChanged ? { metrics: nextMetrics } : {}),
      ...(combinedEventNote
        ? { needsReview: true, reviewNote: combinedEventNote }
        : {}),
    };
  });

  // Restore original order from input if needed, or maintain chronological order consistently
  const result = new Array<HealthEvent>(timeline.length);
  chronological.forEach(({ originalIndex }, chronoIdx) => {
    result[originalIndex] = auditedByChronoIdx[chronoIdx];
  });
  return result;
}

function collectClinicalPendingItems(chronologicalTimeline: HealthEvent[]): string[] {
  const items: string[] = [];
  const seen = new Set<string>();
  const pushUnique = (text: string) => {
    const clean = text.replace(/\s+/g, ' ').trim();
    const key = removeVietnameseAccents(clean)
      .toLowerCase()
      .replace(/^theo doi tu \d{1,2}[/-]\d{1,2}[/-]\d{4}:\s*/, '')
      .replace(/[.,;:!?()[\]{}"']/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || !key || seen.has(key)) return;
    seen.add(key);
    items.push(clean);
  };

  for (let i = 0; i < chronologicalTimeline.length; i++) {
    const evt = chronologicalTimeline[i];
    const laterEvents = chronologicalTimeline.slice(i + 1);
    const dateLabel = evt.date ? formatDateVN(evt.date) : 'chưa rõ ngày';

    // 1. Chờ kết quả giải phẫu bệnh / sinh thiết / tế bào học chưa có kết quả ở lần sau
    const combinedClinicalText = [
      evt.title,
      ...(evt.diagnoses || []),
      evt.advice,
      evt.notes,
      ...(evt.recommendations || []),
      ...(evt.imagingResults || []).map((img) => `${img.findings || ''} ${img.conclusion || ''}`),
      ...(evt.extractedData ? Object.values(evt.extractedData).map((v) => String(v ?? '')) : []),
    ]
      .filter(Boolean)
      .join(' ');

    const hasSameEventMergedPathology =
      hasPathologyExtractedData(evt.extractedData) &&
      Object.entries(evt.extractedData || {}).some(([k, v]) => {
        if (!v || typeof v !== 'string') return false;
        const normKey = removeVietnameseAccents(k.toLowerCase());
        const isActualPathologyFindingKey =
          /\b(?:nhan xet dai the|mo ta dai the|grossdescription|nhan xet vi the|mo ta vi the|microscopicdescription|ket luan giai phau benh|ket qua giai phau benh|ket luan mo benh hoc|ket qua mo benh hoc|pathologicaldiagnosis|ket qua sinh thiet|ket qua choc hut)\b/.test(
            normKey.replace(/[_-]+/g, ' '),
          );
        return isActualPathologyFindingKey && v.trim().length > 0;
      });

    const isPathologyPending = /(?:giải\s*phẫu\s*bệnh|sinh\s*thiết|mô\s*bệnh\s*học|tế\s*bào)/i.test(
      evt.expectedResultDescription || combinedClinicalText,
    );

    const hasFollowUpPathology =
      (isPathologyPending && hasSameEventMergedPathology) ||
      laterEvents.some((later) => {
        const laterText = [
          later.title,
          later.notes,
          ...(later.diagnoses || []),
          ...(later.extractedData ? Object.values(later.extractedData).map((v) => String(v ?? '')) : []),
        ]
          .filter(Boolean)
          .join(' ');
        return (
          /(?:giải\s*phẫu\s*bệnh|sinh\s*thiết|mô\s*bệnh\s*học)/i.test(laterText) &&
          !/chờ\s*(?:kết\s*quả|kq)|chưa\s*có\s*kết\s*quả/i.test(laterText)
        );
      });

    if (
      evt.expectedResultDate &&
      !hasFollowUpPathology
    ) {
      const description = evt.expectedResultDescription || 'Kết quả cần theo dõi';
      pushUnique(`${description} dự kiến ${formatDateVN(evt.expectedResultDate)}.`);
    }

    if (
      !evt.expectedResultDate &&
      /chờ\s*(?:kết\s*quả|kq)\s*(?:giải\s*phẫu\s*bệnh|sinh\s*thiết|tế\s*bào|hpv|mô\s*bệnh\s*học|xét\s*nghiệm)|chưa\s*có\s*kết\s*quả\s*(?:giải\s*phẫu\s*bệnh|sinh\s*thiết)/i.test(
        combinedClinicalText,
      )
    ) {
      if (!hasFollowUpPathology) {
        pushUnique(`Chờ đối chiếu kết quả giải phẫu bệnh/sinh thiết từ sự kiện ngày ${dateLabel} (${evt.title}).`);
      }
    }

    // 2. Đơn thuốc trống thuốc (hoặc đợt khám có dặn dùng thuốc nhưng chưa trích xuất được danh sách thuốc)
    const isPrescriptionDoc = evt.type === 'prescription' || /đơn\s*thuốc/i.test(evt.title);
    const hasNoMeds = !Array.isArray(evt.medications) || evt.medications.length === 0;
    const mentionsTakingMeds =
      typeof evt.advice === 'string' && /uống\s*thuốc|theo\s*đơn|dùng\s*thuốc/i.test(evt.advice);
    if (hasNoMeds && (isPrescriptionDoc || (evt.diagnoses.length > 0 && mentionsTakingMeds))) {
      pushUnique(`Đơn thuốc/đợt khám ngày ${dateLabel} (${evt.title}) chưa ghi nhận chi tiết thuốc điều trị.`);
    }

    // 3. Khuyến nghị kiểm tra lại / tiêm nhắc lại mà chưa thấy dữ liệu kiểm tra kế tiếp
    const recCandidates = [
      ...(evt.recommendations || []),
      ...(typeof evt.advice === 'string' ? evt.advice.split(/[\n.;]+/) : []),
    ]
      .map((s) => s.trim())
      .filter(Boolean);

    for (const sentence of recCandidates) {
      const isRepeatOrBooster =
        /(?:kiểm\s*tra\s*lại|xét\s*nghiệm\s*lại|tái\s*khám|theo\s*dõi|tiêm\s*nhắc|nhắc\s*lại|siêu\s*âm\s*lại|nội\s*soi\s*lại)/i.test(
          sentence,
        );
      if (!isRepeatOrBooster || sentence.length < 8 || sentence.length > 180) continue;

      const mentionsHba1c = /hba1c/i.test(sentence);
      const mentionsHbsab = /hbsab|viêm\s*gan\s*b/i.test(sentence);
      if (!mentionsHba1c && !mentionsHbsab) continue;
      const fulfilledLater = laterEvents.some((later) => {
        if (mentionsHba1c) {
          return (later.metrics || []).some((m) => getHealthMetricStandardKey(m) === 'HBA1C');
        }
        if (mentionsHbsab) {
          return (
            (later.vaccinations || []).some((v) => /viêm\s*gan\s*b|hep\s*b|engerix|gene\s*hbvax/i.test(`${v.vaccineName} ${v.targetDisease || ''}`)) ||
            (later.metrics || []).some((m) => getHealthMetricStandardKey(m) === 'HBSAB')
          );
        }
        return false;
      });

      if (!fulfilledLater) {
        pushUnique(`Theo dõi từ ${dateLabel}: ${sentence}`);
      }
    }
  }

  return items.slice(0, 8);
}

export function summarizeTimeline(
  timeline: HealthEvent[],
  narrative?: string,
  member?: FamilyMember,
): HealthProfile['summary'] {
  const chronologicalTimeline = [...timeline].sort((a, b) =>
    (a?.date || a?.recordedAt || '').localeCompare(b?.date || b?.recordedAt || ''),
  );
  const latest = [...timeline]
    .filter((event) => event.date)
    .sort((a, b) => b.date.localeCompare(a.date))[0];
  const latestMetrics: Record<string, HealthMetric & { date: string }> = {};
  const latestExtractedData: Record<string, HealthSummaryExtractedEntry> = {};

  for (const event of chronologicalTimeline) {
    if (!event) continue;
    const eventDate = event.date || '';

    if (Array.isArray(event.metrics)) {
      for (const rawMetric of event.metrics) {
        if (!rawMetric) continue;
        const metric = sanitizeMetricCrossColumnLeak(rawMetric);
        let resolvedValue: number | string | undefined;
        if (typeof metric.value === 'number' && Number.isFinite(metric.value)) {
          resolvedValue = metric.value;
        } else if (typeof metric.value === 'string') {
          const trimmedVal = metric.value.trim();
          if (!trimmedVal) continue;
          if (/^-?\d+(?:[.,]\d+)?$/.test(trimmedVal)) {
            const parsedNum = Number(trimmedVal.replace(',', '.'));
            resolvedValue = Number.isFinite(parsedNum) ? parsedNum : trimmedVal;
          } else {
            resolvedValue = trimmedVal;
          }
        }
        if (resolvedValue === undefined) continue;

        const rawKey = metric.standardKey || metric.name || '';
        const stdKey = normalizeClinicalStandardKey(rawKey, metric.name, metric.unit, metric.category);
        if (!stdKey) continue;

        const { rangeStatus, isAbnormal } = classifyHealthMetricForDisplay(
          { ...metric, value: resolvedValue, standardKey: stdKey },
          member?.gender,
        );

        const previous = latestMetrics[stdKey];
        if (!previous || !previous.date || (eventDate && eventDate >= previous.date)) {
          latestMetrics[stdKey] = {
            ...metric,
            value: resolvedValue,
            standardKey: stdKey,
            ...(rangeStatus !== 'unknown' ? { status: rangeStatus } : {}),
            needsAttention: isAbnormal,
            date: eventDate,
          };
        }
      }
    }

    if (isJsonRecord(event.extractedData)) {
      for (const [rawKey, rawVal] of Object.entries(event.extractedData)) {
        const cleanKey = rawKey.trim();
        if (!cleanKey || !isNonEmptySummaryValue(rawVal)) continue;

        const existingEntry = latestExtractedData[cleanKey];
        if (!existingEntry || !existingEntry.date || (eventDate && eventDate >= existingEntry.date)) {
          latestExtractedData[cleanKey] = {
            key: cleanKey,
            value: typeof rawVal === 'string' ? rawVal.trim() : rawVal,
            date: eventDate,
            ...(event.title ? { eventTitle: event.title } : {}),
          };
        }

        const normKey = normalizeExtractedKey(cleanKey);
        const strVal = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (strVal && isBloodGroupExtractedKey(normKey)) {
          const prevBg = latestMetrics.BLOOD_GROUP;
          if (!prevBg || !prevBg.date || (eventDate && eventDate >= prevBg.date)) {
            latestMetrics.BLOOD_GROUP = {
              name: 'Nhóm máu',
              standardKey: 'BLOOD_GROUP',
              value: strVal,
              unit: '',
              date: eventDate,
            };
          }
        } else if (strVal && isRhesusExtractedKey(normKey)) {
          const prevRh = latestMetrics.RH_FACTOR;
          if (!prevRh || !prevRh.date || (eventDate && eventDate >= prevRh.date)) {
            latestMetrics.RH_FACTOR = {
              name: 'Yếu tố Rh',
              standardKey: 'RH_FACTOR',
              value: strVal,
              unit: '',
              date: eventDate,
            };
          }
        }
      }
    }

    const fromNotes = extractBloodInfoFromNotes(event.notes);
    if (fromNotes.bloodGroup) {
      const prevBg = latestMetrics.BLOOD_GROUP;
      if (!prevBg || !prevBg.date || (eventDate && eventDate > prevBg.date)) {
        latestMetrics.BLOOD_GROUP = {
          name: 'Nhóm máu',
          standardKey: 'BLOOD_GROUP',
          value: fromNotes.bloodGroup,
          unit: '',
          date: eventDate,
        };
      }
    }
    if (fromNotes.rhFactor) {
      const prevRh = latestMetrics.RH_FACTOR;
      if (!prevRh || !prevRh.date || (eventDate && eventDate > prevRh.date)) {
        latestMetrics.RH_FACTOR = {
          name: 'Yếu tố Rh',
          standardKey: 'RH_FACTOR',
          value: fromNotes.rhFactor,
          unit: '',
          date: eventDate,
        };
      }
    }
  }

  const bloodGroupValue =
    typeof latestMetrics.BLOOD_GROUP?.value === 'string'
      ? latestMetrics.BLOOD_GROUP.value.trim()
      : '';
  const rhFactorValue =
    typeof latestMetrics.RH_FACTOR?.value === 'string'
      ? latestMetrics.RH_FACTOR.value.trim()
      : '';
  const bloodType = bloodGroupValue
    ? rhFactorValue && !/rh|[+-]|dương|âm/i.test(bloodGroupValue)
      ? `${bloodGroupValue} (Rh ${rhFactorValue})`
      : bloodGroupValue
    : undefined;

  // Chọn lịch tái khám hợp lệ theo trình tự thời gian (không giữ lịch cũ đã có các đợt khám sau vượt qua)
  const latestEventDateIso = latest?.date || '';
  const todayIso = new Date().toISOString().slice(0, 10);
  const followUp = [...chronologicalTimeline]
    .reverse()
    .map((event) => ({
      eventDate: event.date || '',
      nextFollowUp: typeof event.nextFollowUp === 'string' ? event.nextFollowUp.trim() : '',
    }))
    .find((candidate) => {
      if (!candidate.nextFollowUp) return false;
      const parsedFollowUp = parseFlexibleDateParts(candidate.nextFollowUp);
      if (parsedFollowUp.iso && latestEventDateIso) {
        if (parsedFollowUp.iso < todayIso) {
          const elapsedMs =
            Date.parse(`${todayIso}T00:00:00Z`) - Date.parse(`${parsedFollowUp.iso}T00:00:00Z`);
          const elapsedDays = Math.floor(elapsedMs / 86400000);
          // Keep a recently elapsed appointment visible briefly for follow-up context.
          // Older appointments are stale and must not be presented as the next follow-up.
          if (!Number.isFinite(elapsedDays) || elapsedDays > 30) return false;
        }
        // Nếu đã có sự kiện khám xảy ra sau ngày hẹn (và sau ngày đặt hẹn), mốc hẹn cũ đã qua thời hiệu
        if (latestEventDateIso > parsedFollowUp.iso && latestEventDateIso > candidate.eventDate) {
          return false;
        }
        return true;
      }
      if (parsedFollowUp.iso && parsedFollowUp.iso < todayIso) return false;
      // Chuỗi tương đối (VD "Sau 3 tháng") chỉ hợp lệ nếu đến từ lần khám mới nhất
      return !latestEventDateIso || !candidate.eventDate || candidate.eventDate >= latestEventDateIso;
    })?.nextFollowUp;

  const clinicalPendingItems = collectClinicalPendingItems(chronologicalTimeline);
  const pendingNarrativeMarker = '\n\nMục cần theo dõi:';
  const baseNarrative = typeof narrative === 'string'
    ? narrative.split(/(?:^|\n\n)Mục cần theo dõi:/)[0].trim()
    : '';
  const syncedNarrative = clinicalPendingItems.length > 0
    ? `${baseNarrative ? `${baseNarrative}${pendingNarrativeMarker}` : 'Mục cần theo dõi:'} ${clinicalPendingItems.join(' ')}`
    : baseNarrative || undefined;

  let latestDiagnoses: string[] = [];
  for (let i = chronologicalTimeline.length - 1; i >= 0; i--) {
    const evt = chronologicalTimeline[i];
    if (Array.isArray(evt.diagnoses) && evt.diagnoses.length > 0) {
      const cleaned = cleanAndDeduplicateDiagnoses(evt.diagnoses);
      if (cleaned.length > 0) {
        latestDiagnoses = cleaned;
        break;
      }
    }
  }
  if (latestDiagnoses.length === 0 && latest?.diagnoses) {
    latestDiagnoses = cleanAndDeduplicateDiagnoses(latest.diagnoses);
  }

  return {
    latestEventDate: latest?.date,
    latestDiagnoses,
    latestMetrics,
    ...(Object.keys(latestExtractedData).length > 0 ? { latestExtractedData } : {}),
    ...(bloodType ? { bloodType } : {}),
    nextFollowUp: followUp,
    ...(clinicalPendingItems.length > 0 ? { clinicalPendingItems } : {}),
    narrative: syncedNarrative,
  };
}

function normalizeEventForCanonicalStorage(event: HealthEvent): HealthEvent {
  const sanitized = sanitizeTimelineEvent({
    ...event,
    ...(EVENT_TYPES.has(event.type) ? { __preserveExplicitType: event.type } : {}),
  });
  return sanitized || cleanAndDeduplicateEventData(event);
}

function sanitizeTimelineEvent(raw: any): HealthEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const eventDateIso = normalizeSourceDate(typeof raw.date === 'string' ? raw.date : '');
  const rawNextFollowUp = typeof raw.nextFollowUp === 'string' ? raw.nextFollowUp.trim() : '';
  const nextFollowUpIso = normalizeSourceDate(rawNextFollowUp);
  const invalidFollowUpDate = Boolean(
    eventDateIso && nextFollowUpIso && nextFollowUpIso <= eventDateIso,
  );
  const invalidFollowUpNote = invalidFollowUpDate
    ? nextFollowUpIso === eventDateIso
      ? `Ngày tái khám ${nextFollowUpIso} trùng ngày khám/phát hành tài liệu nên đã bị loại khỏi lịch tái khám.`
      : `Ngày tái khám ${nextFollowUpIso} không sau ngày sự kiện ${eventDateIso} nên đã bị loại khỏi lịch tái khám.`
    : undefined;
  const existingReviewNote =
    typeof raw.reviewNote === 'string' && raw.reviewNote.trim() ? raw.reviewNote.trim() : undefined;
  const reviewNote = [
    existingReviewNote,
    invalidFollowUpNote &&
    !existingReviewNote?.toLowerCase().includes(invalidFollowUpNote.toLowerCase())
      ? invalidFollowUpNote
      : undefined,
  ]
    .filter((note): note is string => Boolean(note))
    .join(' ');
  const preservedType =
    typeof raw.__preserveExplicitType === 'string' && EVENT_TYPES.has(raw.__preserveExplicitType)
      ? (raw.__preserveExplicitType as HealthEvent['type'])
      : undefined;
  const manuallySetType =
    raw.typeManuallySet === true && EVENT_TYPES.has(raw.type)
      ? (raw.type as HealthEvent['type'])
      : undefined;
  const type = preservedType || manuallySetType || classifyHealthEventType(raw, raw.sourceFileName) ||
    (EVENT_TYPES.has(raw.type) ? raw.type : 'medical_report');
  const rawPhysicalExam = isJsonRecord(raw.physicalExam)
    ? {
        height_cm: typeof raw.physicalExam.height_cm === 'number' ? raw.physicalExam.height_cm : undefined,
        weight_kg: typeof raw.physicalExam.weight_kg === 'number' ? raw.physicalExam.weight_kg : undefined,
        bmi: typeof raw.physicalExam.bmi === 'number' ? raw.physicalExam.bmi : undefined,
        bp_mmHg: typeof raw.physicalExam.bp_mmHg === 'string' && raw.physicalExam.bp_mmHg.trim()
          ? raw.physicalExam.bp_mmHg.trim()
          : undefined,
        pulse_bpm: typeof raw.physicalExam.pulse_bpm === 'number' ? raw.physicalExam.pulse_bpm : undefined,
        temperature_c: typeof raw.physicalExam.temperature_c === 'number' ? raw.physicalExam.temperature_c : undefined,
        spo2_percent: typeof raw.physicalExam.spo2_percent === 'number' ? raw.physicalExam.spo2_percent : undefined,
        respiratory_rate_per_min:
          typeof raw.physicalExam.respiratory_rate_per_min === 'number'
            ? raw.physicalExam.respiratory_rate_per_min
            : undefined,
        classification: typeof raw.physicalExam.classification === 'string' && raw.physicalExam.classification.trim()
          ? raw.physicalExam.classification.trim()
          : undefined,
        ...(typeof raw.physicalExam.needsReview === 'boolean' ? { needsReview: raw.physicalExam.needsReview } : {}),
        ...(typeof raw.physicalExam.reviewNote === 'string' && raw.physicalExam.reviewNote.trim()
          ? { reviewNote: raw.physicalExam.reviewNote.trim() }
          : {}),
      }
    : undefined;
  const physicalExam =
    rawPhysicalExam && Object.values(rawPhysicalExam).some((item) => item !== undefined)
      ? rawPhysicalExam
      : undefined;
  const vaccinations = Array.isArray(raw.vaccinations)
    ? raw.vaccinations.flatMap((item: any) => {
        if (!isJsonRecord(item) || !isNonEmptyString(item.vaccineName)) return [];
        return [{
          vaccineName: item.vaccineName,
          targetDisease: typeof item.targetDisease === 'string' ? item.targetDisease : undefined,
          doseNumber: typeof item.doseNumber === 'string' || typeof item.doseNumber === 'number'
            ? item.doseNumber
            : undefined,
          lotNumber: typeof item.lotNumber === 'string' ? item.lotNumber : undefined,
          manufacturer: typeof item.manufacturer === 'string' ? item.manufacturer : undefined,
          injectionSite: typeof item.injectionSite === 'string' ? item.injectionSite : undefined,
          administeredDate: typeof item.administeredDate === 'string' ? item.administeredDate : '',
          nextDoseDate: typeof item.nextDoseDate === 'string' ? item.nextDoseDate : null,
          reactionNotes: typeof item.reactionNotes === 'string' ? item.reactionNotes : undefined,
        }];
      })
    : [];
  const additionalSources = Array.isArray(raw.additionalSources)
    ? raw.additionalSources.flatMap((item: any) => {
        if (!isJsonRecord(item) || !isNonEmptyString(item.driveFileId)) return [];
        if (String(item.driveFileId) === String(raw.sourceFileId || 'legacy_source')) return [];
        return [{
          driveFileId: String(item.driveFileId),
          fileName:
            typeof item.fileName === 'string' && item.fileName.trim()
              ? item.fileName
              : 'Tài liệu y tế',
        }];
      })
    : [];
  const hospitalization = cleanHospitalizationRecord(raw.hospitalization);
  const rawPatientInfo = isJsonRecord(raw.patientInfo) ? raw.patientInfo : undefined;
  const normalizedPatientInfo = rawPatientInfo
    ? {
        ...rawPatientInfo,
        ...(typeof rawPatientInfo.name === 'string' && rawPatientInfo.name.trim()
          ? { name: sanitizeOcrPatientName(rawPatientInfo.name) || rawPatientInfo.name.trim() }
          : {}),
      }
    : undefined;
  const patientInfo =
    normalizedPatientInfo && Object.keys(normalizedPatientInfo).length > 0
      ? normalizedPatientInfo
      : undefined;
  const labMetadata =
    isJsonRecord(raw.labMetadata) && Object.keys(raw.labMetadata).length > 0
      ? raw.labMetadata
      : undefined;
  const vitals = isJsonRecord(raw.vitals)
    ? {
        bloodPressure: typeof raw.vitals.bloodPressure === 'string' && raw.vitals.bloodPressure.trim() ? raw.vitals.bloodPressure.trim() : null,
        heightCm: typeof raw.vitals.heightCm === 'number' && Number.isFinite(raw.vitals.heightCm) ? raw.vitals.heightCm : null,
        weightKg: typeof raw.vitals.weightKg === 'number' && Number.isFinite(raw.vitals.weightKg) ? raw.vitals.weightKg : null,
        ...(typeof raw.vitals.pulseBpm === 'number' && Number.isFinite(raw.vitals.pulseBpm)
          ? { pulseBpm: raw.vitals.pulseBpm }
          : {}),
        ...(typeof raw.vitals.bmi === 'number' && Number.isFinite(raw.vitals.bmi)
          ? { bmi: raw.vitals.bmi }
          : {}),
        ...(typeof raw.vitals.temperatureC === 'number' && Number.isFinite(raw.vitals.temperatureC)
          ? { temperatureC: raw.vitals.temperatureC }
          : {}),
        ...(typeof raw.vitals.spo2Percent === 'number' && Number.isFinite(raw.vitals.spo2Percent)
          ? { spo2Percent: raw.vitals.spo2Percent }
          : {}),
        ...(typeof raw.vitals.respiratoryRatePerMin === 'number' &&
        Number.isFinite(raw.vitals.respiratoryRatePerMin)
          ? { respiratoryRatePerMin: raw.vitals.respiratoryRatePerMin }
          : {}),
      }
    : undefined;
  const recommendations = Array.isArray(raw.recommendations)
    ? raw.recommendations.filter((item: unknown): item is string => typeof item === 'string' && item.trim().length > 0).map((item: string) => item.trim())
    : undefined;
  const cleanedPatientName = raw.patientName
    ? sanitizeOcrPatientName(String(raw.patientName)) || String(raw.patientName).trim()
    : undefined;
  const extractedData =
    isJsonRecord(raw.extractedData) && Object.keys(raw.extractedData).length > 0
      ? raw.extractedData
      : undefined;
  return cleanAndDeduplicateEventData({
    id: String(raw.id || `event_${crypto.randomUUID().slice(0, 8)}`),
    sourceFileId: String(raw.sourceFileId || 'legacy_source'),
    sourceFileName: String(raw.sourceFileName || 'Tài liệu y tế'),
    ...(additionalSources.length > 0 ? { additionalSources } : {}),
    type,
    ...(manuallySetType ? { typeManuallySet: true } : {}),
    title: String(raw.title || 'Kết quả khám y tế'),
    documentIssuedDate: raw.documentIssuedDate ? String(raw.documentIssuedDate) : undefined,
    date: typeof raw.date === 'string' ? raw.date : '',
    diagnoses: Array.isArray(raw.diagnoses) ? raw.diagnoses.map(String) : [],
    medications: Array.isArray(raw.medications) ? raw.medications : [],
    metrics: Array.isArray(raw.metrics) ? raw.metrics : [],
    imagingResults: Array.isArray(raw.imagingResults) ? raw.imagingResults : [],
    vaccinations,
    hospitalization,
    recordedAt: String(raw.recordedAt || new Date().toISOString()),
    facility: raw.facility ? String(raw.facility) : undefined,
    doctorName: raw.doctorName ? String(raw.doctorName) : undefined,
    customCategory: raw.customCategory ? String(raw.customCategory) : undefined,
    ...(patientInfo ? { patientInfo } : {}),
    ...(labMetadata ? { labMetadata } : {}),
    ...(vitals ? { vitals } : {}),
    physicalExam,
    ...(recommendations && recommendations.length > 0 ? { recommendations } : {}),
    advice: raw.advice ? String(raw.advice) : undefined,
    nextFollowUp: rawNextFollowUp && !invalidFollowUpDate ? rawNextFollowUp : undefined,
    expectedResultDate: raw.expectedResultDate ? String(raw.expectedResultDate) : undefined,
    expectedResultDescription: raw.expectedResultDescription
      ? String(raw.expectedResultDescription).trim()
      : undefined,
    notes: raw.notes ? String(raw.notes) : undefined,
    patientName: cleanedPatientName,
    patientBirthDate: raw.patientBirthDate ? String(raw.patientBirthDate) : undefined,
    patientGender: raw.patientGender ? String(raw.patientGender) : undefined,
    ...(invalidFollowUpDate
      ? { needsReview: true }
      : typeof raw.needsReview === 'boolean'
        ? { needsReview: raw.needsReview }
        : {}),
    ...(reviewNote ? { reviewNote } : {}),
    ...(typeof raw.reviewedAt === 'string' && raw.reviewedAt.trim() ? { reviewedAt: raw.reviewedAt.trim() } : {}),
    ...(extractedData ? { extractedData } : {}),
  }) as HealthEvent;
}

function sanitizeHealthSource(raw: any): HealthSource | null {
  if (!raw || typeof raw !== 'object' || !raw.driveFileId) return null;
  return {
    driveFileId: String(raw.driveFileId),
    fileName: String(raw.fileName || 'Tài liệu y tế'),
    mimeType: String(raw.mimeType || 'application/octet-stream'),
    uploadedAt: String(raw.uploadedAt || new Date().toISOString()),
    status: raw.status === 'processed' ? 'processed' : 'pending',
    ...(typeof raw.needsSync === 'boolean' ? { needsSync: raw.needsSync } : {}),
    subjectStatus: raw.subjectStatus === 'unresolved' ? 'unresolved' : undefined,
    digitizedAt: raw.digitizedAt ? String(raw.digitizedAt) : undefined,
    restoredAt: raw.restoredAt ? String(raw.restoredAt) : undefined,
    rawDeletedAt: raw.rawDeletedAt ? String(raw.rawDeletedAt) : undefined,
    relocatedToMemberId: raw.relocatedToMemberId ? String(raw.relocatedToMemberId) : undefined,
    fileSize: typeof raw.fileSize === 'number' ? raw.fileSize : undefined,
    fileHash: raw.fileHash ? String(raw.fileHash) : undefined,
    originalFileHash: raw.originalFileHash ? String(raw.originalFileHash) : undefined,
    totalPages: typeof raw.totalPages === 'number' ? raw.totalPages : undefined,
    processedPages: typeof raw.processedPages === 'number' ? raw.processedPages : undefined,
    contentIndexPages: Array.isArray(raw.contentIndexPages)
      ? raw.contentIndexPages.filter((page: unknown): page is string => typeof page === 'string')
      : undefined,
    contentIndexComplete: typeof raw.contentIndexComplete === 'boolean' ? raw.contentIndexComplete : undefined,
    mergedIntoFileId: raw.mergedIntoFileId ? String(raw.mergedIntoFileId) : undefined,
    mergedIntoFileName: raw.mergedIntoFileName ? String(raw.mergedIntoFileName) : undefined,
    mergedDisposition:
      raw.mergedDisposition === 'duplicate' || raw.mergedDisposition === 'included'
        ? raw.mergedDisposition
        : undefined,
    mergedReason: raw.mergedReason ? String(raw.mergedReason) : undefined,
    sourceContributions: Array.isArray(raw.sourceContributions)
      ? (() => {
          const valid = (raw.sourceContributions.filter((contribution: unknown) =>
            isJsonRecord(contribution) &&
            typeof contribution.fileName === 'string' &&
            typeof contribution.fileHash === 'string' &&
            (contribution.hashAlgorithm === 'sha256' || contribution.hashAlgorithm === 'md5') &&
            typeof contribution.uploadedAt === 'string' &&
            (contribution.disposition === 'included' || contribution.disposition === 'duplicate'),
          ) as NonNullable<HealthSource['sourceContributions']>).map((contribution) => ({
            fileName: contribution.fileName,
            fileHash: contribution.fileHash,
            ...(typeof contribution.originalFileHash === 'string'
              ? { originalFileHash: contribution.originalFileHash }
              : {}),
            hashAlgorithm: contribution.hashAlgorithm,
            uploadedAt: contribution.uploadedAt,
            ...(typeof contribution.ocrCompletedAt === 'string'
              ? { ocrCompletedAt: contribution.ocrCompletedAt }
              : {}),
            disposition: contribution.disposition,
            ...(typeof contribution.reason === 'string' ? { reason: contribution.reason } : {}),
            ...(typeof contribution.fileSize === 'number' && Number.isFinite(contribution.fileSize)
              ? { fileSize: contribution.fileSize }
              : {}),
            ...(typeof contribution.totalPages === 'number' && Number.isFinite(contribution.totalPages)
              ? { totalPages: contribution.totalPages }
              : {}),
            ...(typeof contribution.mergedIntoEventId === 'string'
              ? { mergedIntoEventId: contribution.mergedIntoEventId }
              : {}),
            ...(typeof contribution.sourceDriveFileId === 'string'
              ? { sourceDriveFileId: contribution.sourceDriveFileId }
              : {}),
          }));

          return mergeHealthSourceContributions(valid) || [];
        })()
      : undefined,
  };
}

interface RecoveredVitals {
  bloodPressure?: string;
  heightCm?: number;
  weightKg?: number;
  pulseBpm?: number;
  bmi?: number;
  temperatureC?: number;
  spo2Percent?: number;
  respiratoryRatePerMin?: number;
}

function extractLabeledNumber(
  text: string,
  labelPattern: string,
  valuePattern = '\\d{1,3}(?:[.,]\\d+)?',
): number | undefined {
  const match = text.match(new RegExp(`(?:^|[^a-z])(?:${labelPattern})\\s*[:=\\-]?\\s*(${valuePattern})`, 'i'));
  if (!match) return undefined;
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) ? value : undefined;
}

function extractSourceVitals(text: string): RecoveredVitals {
  const safeText = stripAdviceAndGoalTextForVitals(text);
  const normalized = removeVietnameseAccents(safeText).toLowerCase().replace(/\r/g, '\n');
  const result: RecoveredVitals = {};
  const bloodPressure = extractBloodPressureFromLabeledText(text);
  if (bloodPressure) result.bloodPressure = bloodPressure;

  const heightCm = extractLabeledNumber(normalized, 'chieu cao|height');
  if (heightCm !== undefined && heightCm >= 50 && heightCm <= 250) result.heightCm = heightCm;
  const weightKg = extractLabeledNumber(normalized, 'can nang|weight');
  if (weightKg !== undefined && weightKg >= 2 && weightKg <= 300) result.weightKg = weightKg;
  const pulseBpm = extractLabeledNumber(normalized, 'mach|pulse');
  if (pulseBpm !== undefined && pulseBpm >= 25 && pulseBpm <= 250) result.pulseBpm = pulseBpm;
  const bmi = extractLabeledNumber(normalized, 'bmi|chi so khoi co the');
  if (bmi !== undefined && bmi >= 5 && bmi <= 100) result.bmi = bmi;
  const temperatureC = extractLabeledNumber(normalized, 'nhiet do|temperature');
  if (temperatureC !== undefined && temperatureC >= 30 && temperatureC <= 45) {
    result.temperatureC = temperatureC;
  }
  const spo2Percent = extractLabeledNumber(normalized, 'spo\\s*2|do bao hoa oxy|oxygen saturation');
  if (spo2Percent !== undefined && spo2Percent >= 50 && spo2Percent <= 100) {
    result.spo2Percent = spo2Percent;
  }
  const respiratoryRatePerMin = extractLabeledNumber(normalized, 'nhip tho|respiratory rate');
  if (respiratoryRatePerMin !== undefined && respiratoryRatePerMin >= 4 && respiratoryRatePerMin <= 80) {
    result.respiratoryRatePerMin = respiratoryRatePerMin;
  }
  return result;
}

function normalizeSourceDate(rawDate: string): string | undefined {
  return parseFlexibleDateParts(rawDate).iso;
}

function reconcileTimelineWithSourceIndexes(
  timeline: HealthEvent[],
  sources: HealthSource[],
  memberId: string,
): { timeline: HealthEvent[]; changed: boolean } {
  let changed = false;
  const reconciledTimeline = timeline.map((event) => {
    const linkedIds = new Set([
      event.sourceFileId,
      ...(event.additionalSources || []).map((source) => source.driveFileId),
      ...sources.flatMap((source) =>
        source.sourceContributions
          ?.filter((contribution) => contribution.mergedIntoEventId === event.id)
          .map((contribution) => contribution.sourceDriveFileId || '') || [],
      ),
    ]);
    const relatedSources = sources.filter(
      (source) =>
        (!source.relocatedToMemberId || source.relocatedToMemberId === memberId) &&
        (linkedIds.has(source.driveFileId) ||
          Boolean(source.mergedIntoFileId && linkedIds.has(source.mergedIntoFileId))),
    );

    const { cleaned: sanitizedExistingReviewNote, stripped: strippedFalsePositiveBp } =
      stripEquivalentBloodPressureReviewNotes(event.reviewNote);

    const reviewedEpoch = parseComparableEpoch(event.reviewedAt);
    const hasUnreviewedSource =
      relatedSources.length > 0 &&
      (reviewedEpoch === null ||
        relatedSources.some((source) => {
          if (source.status !== 'processed') return false;
          const sourceEpoch = parseComparableEpoch(source.digitizedAt || source.uploadedAt);
          return sourceEpoch === null || sourceEpoch > reviewedEpoch;
        }));

    const sourceTexts = relatedSources
      .filter((source) => source.status === 'processed')
      .flatMap((source) => source.contentIndexPages || []);
    const sourceText = sourceTexts.join('\n');
    const sourceTextWithPageBreaks = sourceTexts.join('\f');
    const recoveredByField: Partial<Record<keyof RecoveredVitals, Array<{ value: string | number; source: string }>>> = {};
    for (const source of relatedSources) {
      if (source.status !== 'processed') continue;
      const vitals = extractSourceVitals((source.contentIndexPages || []).join('\f'));
      for (const [field, value] of Object.entries(vitals) as Array<[keyof RecoveredVitals, string | number]>) {
        const values = recoveredByField[field] || [];
        values.push({ value, source: source.fileName });
        recoveredByField[field] = values;
      }
    }

    const appointmentDates = new Set<string>();
    const resultDates = new Map<string, Set<string>>();
    const normalizedSourceText = removeVietnameseAccents(sourceText).toLowerCase();
    const eventDateIso = normalizeSourceDate(event.date || '');
    const documentIssuedDateIso = normalizeSourceDate(event.documentIssuedDate || '');
    const appointmentReferenceDate = documentIssuedDateIso || eventDateIso;
    if (relatedSources.length > 0) {
      for (const date of extractLabeledFollowUpDates(sourceText, appointmentReferenceDate)) {
        if (eventDateIso && date <= eventDateIso) continue;
        appointmentDates.add(date);
      }
      let dateMatch: RegExpExecArray | null;
      const resultPattern =
        /(?:ket qua\s+)?(giai phau benh|sinh thiet|mo benh hoc|te bao hoc)[\s\S]{0,100}?(?:du kien|expected)[\s\S]{0,60}?(\d{1,2}[/-]\d{1,2}[/-]\d{4})/g;
      while ((dateMatch = resultPattern.exec(normalizedSourceText))) {
        const date = normalizeSourceDate(dateMatch[2]);
        if (!date) continue;
        const label = /sinh thiet/.test(dateMatch[1])
          ? 'Kết quả sinh thiết'
          : /te bao hoc/.test(dateMatch[1])
            ? 'Kết quả tế bào học'
            : 'Kết quả giải phẫu bệnh';
        const labels = resultDates.get(date) || new Set<string>();
        labels.add(label);
        resultDates.set(date, labels);
      }
    }

    const nextVitals = event.vitals
      ? { ...event.vitals }
      : { bloodPressure: null, heightCm: null, weightKg: null };
    const nextPhysicalExam = event.physicalExam ? { ...event.physicalExam } : {};
    const hasOtherPhysicalExamVitals = Boolean(
      nextPhysicalExam.height_cm !== undefined ||
        nextPhysicalExam.weight_kg !== undefined ||
        nextPhysicalExam.pulse_bpm !== undefined ||
        nextPhysicalExam.bmi !== undefined ||
        nextPhysicalExam.temperature_c !== undefined ||
        nextPhysicalExam.spo2_percent !== undefined ||
        nextPhysicalExam.respiratory_rate_per_min !== undefined ||
        nextVitals.heightCm != null ||
        nextVitals.weightKg != null ||
        nextVitals.pulseBpm != null,
    );
    const sourceMeasuredBp =
      typeof recoveredByField.bloodPressure?.[0]?.value === 'string'
        ? recoveredByField.bloodPressure[0].value
        : undefined;
    const bpAdviceCheckContext = {
      advice: event.advice,
      recommendations: event.recommendations,
      notes: event.notes,
      extraSourceText: sourceTextWithPageBreaks || undefined,
      type: event.type,
      sourceMeasuredBp,
      hasSourcePages: sourceText.trim().length > 0,
      hasOtherPhysicalExamVitals,
      isReviewed: Boolean(event.reviewedAt?.trim()),
    };
    let clearedAdviceLeakedBp = false;
    if (
      nextPhysicalExam.bp_mmHg &&
      isAdviceLeakedBloodPressure(nextPhysicalExam.bp_mmHg, bpAdviceCheckContext)
    ) {
      delete nextPhysicalExam.bp_mmHg;
      clearedAdviceLeakedBp = true;
    }
    if (
      nextVitals.bloodPressure &&
      isAdviceLeakedBloodPressure(nextVitals.bloodPressure, bpAdviceCheckContext)
    ) {
      nextVitals.bloodPressure = null;
      clearedAdviceLeakedBp = true;
    }
    const nextMetrics = Array.isArray(event.metrics)
      ? event.metrics.filter((metric) => {
          if (!metric || typeof metric.name !== 'string') return true;
          const label = removeVietnameseAccents(`${metric.standardKey || ''} ${metric.name}`).toLowerCase();
          const isBpMetric =
            label.includes('huyet ap') || label.includes('blood pressure') || /\bbp\b/.test(label);
          if (!isBpMetric) return true;
          if (isAdviceOrGoalText(metric.name)) {
            clearedAdviceLeakedBp = true;
            return false;
          }
          const rawVal = String(metric.value ?? '');
          if (
            isBloodPressureRangeOrGoalString(rawVal) ||
            isAdviceLeakedBloodPressure(rawVal, bpAdviceCheckContext)
          ) {
            clearedAdviceLeakedBp = true;
            return false;
          }
          return true;
        })
      : event.metrics;
    const reviewNotes: string[] = [];
    const numericTolerance: Partial<Record<keyof RecoveredVitals, number>> = {
      heightCm: 1,
      weightKg: 1,
      pulseBpm: 5,
      bmi: 1,
      temperatureC: 0.3,
      spo2Percent: 2,
      respiratoryRatePerMin: 2,
    };
    if (hasUnreviewedSource) {
      for (const [field, candidates] of Object.entries(recoveredByField) as Array<
        [keyof RecoveredVitals, Array<{ value: string | number; source: string }>]
      >) {
        const uniqueValues = new Map<string, { value: string | number; source: string }>();
        for (const candidate of candidates) {
          const mapKey =
            field === 'bloodPressure'
              ? normalizeBloodPressureComparable(candidate.value) ?? String(candidate.value)
              : String(candidate.value);
          uniqueValues.set(mapKey, candidate);
        }
        if (uniqueValues.size > 1) {
          reviewNotes.push(
            `Nguồn OCR bổ sung ghi nhận nhiều giá trị khác nhau cho sinh hiệu ${field} (${[...uniqueValues.values()]
              .map((item) => `${item.value} – ${item.source}`)
              .join('; ')}); cần đối chiếu.`,
          );
          continue;
        }
        const candidate = [...uniqueValues.values()][0];
        if (!candidate) continue;

        const physicalValue =
          field === 'bloodPressure'
            ? nextPhysicalExam.bp_mmHg
            : field === 'heightCm'
              ? nextPhysicalExam.height_cm
              : field === 'weightKg'
                ? nextPhysicalExam.weight_kg
                : field === 'pulseBpm'
                  ? nextPhysicalExam.pulse_bpm
                  : field === 'bmi'
                    ? nextPhysicalExam.bmi
                    : field === 'temperatureC'
                      ? nextPhysicalExam.temperature_c
                      : field === 'spo2Percent'
                        ? nextPhysicalExam.spo2_percent
                        : nextPhysicalExam.respiratory_rate_per_min;
        const snapshotValue =
          field === 'bloodPressure'
            ? nextVitals.bloodPressure
            : field === 'heightCm'
              ? nextVitals.heightCm
              : field === 'weightKg'
                ? nextVitals.weightKg
                : field === 'pulseBpm'
                  ? nextVitals.pulseBpm
                  : field === 'bmi'
                    ? nextVitals.bmi
                    : field === 'temperatureC'
                      ? nextVitals.temperatureC
                      : field === 'spo2Percent'
                        ? nextVitals.spo2Percent
                        : nextVitals.respiratoryRatePerMin;
        const existingValue = physicalValue ?? snapshotValue;
        const differs =
          existingValue !== undefined &&
          existingValue !== null &&
          (field === 'bloodPressure'
            ? normalizeBloodPressureComparable(existingValue) !==
              normalizeBloodPressureComparable(candidate.value)
            : Math.abs(Number(existingValue) - Number(candidate.value)) >
              (numericTolerance[field] || 0));
        if (differs) {
          reviewNotes.push(
            `Sinh hiệu ${field} trong nguồn ${candidate.source} (${candidate.value}) khác giá trị đã trích xuất (${existingValue}); cần đối chiếu.`,
          );
          continue;
        }

        if (field === 'bloodPressure') {
          if (!nextPhysicalExam.bp_mmHg) nextPhysicalExam.bp_mmHg = String(candidate.value);
          if (!nextVitals.bloodPressure) nextVitals.bloodPressure = String(candidate.value);
        } else {
          const numericValue = Number(candidate.value);
          if (field === 'heightCm') {
            if (nextPhysicalExam.height_cm === undefined) nextPhysicalExam.height_cm = numericValue;
            if (nextVitals.heightCm === null) nextVitals.heightCm = numericValue;
          } else if (field === 'weightKg') {
            if (nextPhysicalExam.weight_kg === undefined) nextPhysicalExam.weight_kg = numericValue;
            if (nextVitals.weightKg === null) nextVitals.weightKg = numericValue;
          } else if (field === 'pulseBpm') {
            if (nextPhysicalExam.pulse_bpm === undefined) nextPhysicalExam.pulse_bpm = numericValue;
            if (nextVitals.pulseBpm == null) nextVitals.pulseBpm = numericValue;
          } else if (field === 'bmi') {
            if (nextPhysicalExam.bmi === undefined) nextPhysicalExam.bmi = numericValue;
            if (nextVitals.bmi == null) nextVitals.bmi = numericValue;
          } else if (field === 'temperatureC') {
            if (nextPhysicalExam.temperature_c === undefined) nextPhysicalExam.temperature_c = numericValue;
            if (nextVitals.temperatureC == null) nextVitals.temperatureC = numericValue;
          } else if (field === 'spo2Percent') {
            if (nextPhysicalExam.spo2_percent === undefined) nextPhysicalExam.spo2_percent = numericValue;
            if (nextVitals.spo2Percent == null) nextVitals.spo2Percent = numericValue;
          } else {
            if (nextPhysicalExam.respiratory_rate_per_min === undefined) {
              nextPhysicalExam.respiratory_rate_per_min = numericValue;
            }
            if (nextVitals.respiratoryRatePerMin == null) {
              nextVitals.respiratoryRatePerMin = numericValue;
            }
          }
        }
      }
    }

    const originalNextFollowUp = event.nextFollowUp;
    let nextFollowUp = event.nextFollowUp;
    let expectedResultDate = event.expectedResultDate;
    let expectedResultDescription = event.expectedResultDescription;

    if (hasUnreviewedSource) {
      if (appointmentDates.size === 1) {
        const explicitAppointment = [...appointmentDates][0];
        if (nextFollowUp !== explicitAppointment) {
          if (nextFollowUp) {
            reviewNotes.push(
              `Mốc nextFollowUp hiện có (${nextFollowUp}) khác ngày được gắn nhãn "Tái khám" trên nguồn (${explicitAppointment}); đã ưu tiên ngày có nhãn rõ.`,
            );
          }
          nextFollowUp = explicitAppointment;
        }
      } else if (appointmentDates.size > 1) {
        reviewNotes.push(
          `Nguồn OCR có nhiều ngày tái khám khác nhau (${[...appointmentDates].join(', ')}); cần đối chiếu.`,
        );
      }

      if (resultDates.size === 1) {
        const [date, labels] = [...resultDates.entries()][0];
        if (expectedResultDate && expectedResultDate !== date) {
          reviewNotes.push(
            `Ngày dự kiến trả kết quả OCR (${expectedResultDate}) khác ngày được ghi rõ trên nguồn (${date}); đã ưu tiên ngày trên nguồn.`,
          );
        }
        expectedResultDate = date;
        expectedResultDescription = [...labels].join(' và ');
      } else if (resultDates.size > 1) {
        reviewNotes.push(
          `Nguồn OCR ghi nhiều ngày dự kiến trả kết quả (${[...resultDates.keys()].join(', ')}); cần đối chiếu.`,
        );
      }

      const documentDates = new Set(
        [eventDateIso, documentIssuedDateIso]
          .filter((date): date is string => Boolean(date)),
      );
      const normalizedNextFollowUp = normalizeSourceDate(nextFollowUp || '');
      if (
        normalizedNextFollowUp &&
        documentDates.has(normalizedNextFollowUp) &&
        !appointmentDates.has(normalizedNextFollowUp)
      ) {
        reviewNotes.push(
          `Ngày ${normalizedNextFollowUp} trùng ngày khám/phát hành tài liệu nhưng không có nhãn hẹn khám rõ; đã bỏ khỏi lịch tái khám.`,
        );
        nextFollowUp = appointmentDates.size === 1 ? [...appointmentDates][0] : undefined;
      }

      if (nextFollowUp && expectedResultDate && nextFollowUp === expectedResultDate) {
        const isExplicitAppointment =
          appointmentDates.size === 1 && [...appointmentDates][0] === nextFollowUp;
        if (!isExplicitAppointment) {
          reviewNotes.push(
            `Ngày ${nextFollowUp} được ghi riêng là ngày dự kiến trả ${expectedResultDescription || 'kết quả'}, không phải ngày tái khám.`,
          );
          nextFollowUp = appointmentDates.size === 1 ? [...appointmentDates][0] : undefined;
        }
      }
      if (
        originalNextFollowUp &&
        expectedResultDate &&
        normalizeSourceDate(originalNextFollowUp) === expectedResultDate &&
        appointmentDates.size === 1 &&
        originalNextFollowUp !== nextFollowUp
      ) {
        reviewNotes.push(
          `Mốc ${originalNextFollowUp} trước đây lưu trong nextFollowUp khớp ngày dự kiến trả ${expectedResultDescription || 'kết quả'}; đã tách thành ngày kết quả, không phải ngày tái khám.`,
        );
      }
    }

    const recoveredAny =
      clearedAdviceLeakedBp ||
      JSON.stringify(canonicalizeJsonValue(nextVitals)) !==
        JSON.stringify(canonicalizeJsonValue(event.vitals || { bloodPressure: null, heightCm: null, weightKg: null })) ||
      JSON.stringify(canonicalizeJsonValue(nextPhysicalExam)) !==
        JSON.stringify(canonicalizeJsonValue(event.physicalExam || {})) ||
      (Array.isArray(nextMetrics) && Array.isArray(event.metrics) && nextMetrics.length !== event.metrics.length) ||
      nextFollowUp !== event.nextFollowUp ||
      expectedResultDate !== event.expectedResultDate ||
      expectedResultDescription !== event.expectedResultDescription;
    const hasMissingRelatedSource = relatedSources.some(
      (source) =>
        source.driveFileId !== event.sourceFileId &&
        !event.additionalSources?.some((item) => item.driveFileId === source.driveFileId),
    );
    if (
      !recoveredAny &&
      reviewNotes.length === 0 &&
      !strippedFalsePositiveBp &&
      !hasMissingRelatedSource
    ) return event;

    const linkedSources = new Map(
      (event.additionalSources || []).map((source) => [source.driveFileId, source]),
    );
    for (const source of relatedSources) {
      if (source.driveFileId !== event.sourceFileId) {
        linkedSources.set(source.driveFileId, {
          driveFileId: source.driveFileId,
          fileName: source.fileName,
        });
      }
    }
    const normalizeReviewNote = (value: string) =>
      removeVietnameseAccents(value).toLowerCase().replace(/\s+/g, ' ').trim();
    const cleanedReviewNoteForBp = clearedAdviceLeakedBp
      ? sanitizedExistingReviewNote
          .replace(/Sinh hiệu bloodPressure trong nguồn (?:(?!; cần đối chiếu\.).)+?; cần đối chiếu\.?/gi, '')
          .replace(/Nguồn OCR bổ sung ghi nhận nhiều giá trị khác nhau cho sinh hiệu bloodPressure \([^()]+\); cần đối chiếu\.?/gi, '')
          .replace(/\s{2,}/g, ' ')
          .trim()
      : sanitizedExistingReviewNote;
    const normalizedSanitizedReviewNote = normalizeReviewNote(cleanedReviewNoteForBp);
    const newReviewNotes = reviewNotes.filter(
      (note) => !normalizedSanitizedReviewNote.includes(normalizeReviewNote(note)),
    );
    const reviewNote = [cleanedReviewNoteForBp, ...newReviewNotes].filter(Boolean).join(' ');
    const {
      needsReview: _prevNr,
      reviewNote: _prevRn,
      nextFollowUp: _prevNextFollowUp,
      expectedResultDate: _prevExpectedResultDate,
      expectedResultDescription: _prevExpectedResultDescription,
      ...eventWithoutReconciledMeta
    } = event;
    const baseEvent = strippedFalsePositiveBp || clearedAdviceLeakedBp
      ? eventWithoutReconciledMeta
      : {
          ...eventWithoutReconciledMeta,
          ...(event.needsReview !== undefined ? { needsReview: event.needsReview } : {}),
          ...(event.reviewNote !== undefined ? { reviewNote: event.reviewNote } : {}),
        };
    const reconciledEvent: HealthEvent = {
      ...baseEvent,
      ...(Array.isArray(nextMetrics) ? { metrics: nextMetrics } : {}),
      ...(Object.keys(nextPhysicalExam).length > 0 ? { physicalExam: nextPhysicalExam } : {}),
      ...(Object.values(nextVitals).some((value) => value !== null && value !== undefined)
        ? { vitals: nextVitals }
        : event.vitals
          ? { vitals: nextVitals }
          : {}),
      ...(linkedSources.size > 0 ? { additionalSources: [...linkedSources.values()] } : {}),
      ...(nextFollowUp ? { nextFollowUp } : {}),
      ...(expectedResultDate ? { expectedResultDate } : {}),
      ...(expectedResultDescription ? { expectedResultDescription } : {}),
      ...(reviewNotes.length > 0
        ? { needsReview: true, reviewNote }
        : (strippedFalsePositiveBp || clearedAdviceLeakedBp) && reviewNote
          ? { ...(event.needsReview ? { needsReview: true } : {}), reviewNote }
          : {}),
    };
    if (
      JSON.stringify(canonicalizeJsonValue(reconciledEvent)) !==
      JSON.stringify(canonicalizeJsonValue(event))
    ) {
      changed = true;
    }
    return reconciledEvent;
  });
  return { timeline: reconciledTimeline, changed };
}

export function parseHealthProfile(value: unknown, member: FamilyMember): HealthProfile {
  if (!value || typeof value !== 'object') throw new Error('Tệp hồ sơ trên Drive không phải JSON hợp lệ.');
  const data = value as any;
  if (data.timeline !== undefined && !Array.isArray(data.timeline)) {
    throw new Error('Danh sách sự kiện trong hồ sơ không hợp lệ.');
  }
  if (data.sources !== undefined && !Array.isArray(data.sources)) {
    throw new Error('Danh sách tài liệu nguồn trong hồ sơ không hợp lệ.');
  }
  const rawTimeline = Array.isArray(data.timeline) ? data.timeline : [];
  const rawSources = Array.isArray(data.sources) ? data.sources : [];

  const timeline: HealthEvent[] = rawTimeline.map((item: any) => {
    if (!isJsonRecord(item) || (item.metrics !== undefined && !Array.isArray(item.metrics)) ||
      (item.diagnoses !== undefined && !Array.isArray(item.diagnoses)) ||
      (item.medications !== undefined && !Array.isArray(item.medications)) ||
      (item.imagingResults !== undefined && !Array.isArray(item.imagingResults))) {
      throw new Error('Hồ sơ có sự kiện thiếu trường bắt buộc hoặc chứa dữ liệu không hợp lệ.');
    }
    const event = sanitizeTimelineEvent(item);
    if (!event || !isHealthEvent(event)) {
      throw new Error('Hồ sơ có sự kiện thiếu trường bắt buộc hoặc chứa dữ liệu không hợp lệ.');
    }
    return event;
  });

  const sources: HealthSource[] = rawSources.map((item: any) => {
    if (!isJsonRecord(item) || !isNonEmptyString(item.driveFileId) ||
      !isNonEmptyString(item.fileName) || !isNonEmptyString(item.mimeType) ||
      !isNonEmptyString(item.uploadedAt) ||
      (item.status !== 'pending' && item.status !== 'processed')) {
      throw new Error('Hồ sơ có tài liệu nguồn thiếu trường bắt buộc hoặc chứa dữ liệu không hợp lệ.');
    }
    const source = sanitizeHealthSource(item);
    if (!source || !isHealthSource(source)) {
      throw new Error('Hồ sơ có tài liệu nguồn thiếu trường bắt buộc hoặc chứa dữ liệu không hợp lệ.');
    }
    return source;
  });

  const deletedEvents = upsertDeletionTombstones(
    Array.isArray(data.deletedEvents) ? data.deletedEvents : undefined,
  );
  const rawDeletedSources = upsertDeletionTombstones(
    Array.isArray(data.deletedSources) ? data.deletedSources : undefined,
  );
  const rawDeletedSourceContributions = upsertDeletionTombstones(
    Array.isArray(data.deletedSourceContributions) ? data.deletedSourceContributions : undefined,
  );
  const deletedCycles = upsertDeletionTombstones(
    Array.isArray(data.deletedCycles) ? data.deletedCycles : undefined,
  );

  const normalizedMember: FamilyMember = { ...(data.member || member), ...member };
  const reconciledTimeline = reconcileTimelineWithSourceIndexes(timeline, sources, normalizedMember.id);
  const auditedTimeline = auditProfileAnomalies(reconciledTimeline.timeline, normalizedMember);
  const filteredContributions = filterDismissedSourceContributions(
    sources,
    rawDeletedSourceContributions,
  );
  const normalizedSourcesResult = normalizeProfileSources(
    filteredContributions.sources,
    normalizedMember.id,
    rawDeletedSources,
  );

  const rawCycles = Array.isArray(data.cycles)
    ? mergeCycleEntries([], data.cycles, deletedCycles)
    : undefined;
  const cycleSettings = data.cycleSettings && typeof data.cycleSettings === 'object' ? data.cycleSettings : undefined;
  const cycleSummary = rawCycles && rawCycles.length > 0 ? buildCycleSummaryForAi(rawCycles, cycleSettings) : undefined;

  const normalized: HealthProfile = {
    schemaVersion: 2,
    member: normalizedMember,
    timeline: auditedTimeline,
    ...(reconciledTimeline.changed
      ? { timelineUpdatedAt: new Date().toISOString() }
      : typeof data.timelineUpdatedAt === 'string'
        ? { timelineUpdatedAt: data.timelineUpdatedAt }
        : {}),
    sources: normalizedSourcesResult.sources,
    ...(deletedEvents.length > 0 ? { deletedEvents } : {}),
    ...(normalizedSourcesResult.deletedSources.length > 0
      ? { deletedSources: normalizedSourcesResult.deletedSources }
      : {}),
    ...(filteredContributions.dismissedContributions.length > 0
      ? { deletedSourceContributions: filteredContributions.dismissedContributions }
      : {}),
    ...(deletedCycles.length > 0 ? { deletedCycles } : {}),
    summary: data.summary || { latestDiagnoses: [], latestMetrics: {} },
    ...(rawCycles && rawCycles.length > 0 ? { cycles: rawCycles } : {}),
    ...(cycleSettings ? { cycleSettings } : {}),
    ...(typeof data.cycleSettingsUpdatedAt === 'string'
      ? { cycleSettingsUpdatedAt: data.cycleSettingsUpdatedAt }
      : {}),
    ...(sanitizeMedicationScheduleSettings(data.medicationSettings)
      ? { medicationSettings: sanitizeMedicationScheduleSettings(data.medicationSettings) }
      : {}),
    ...(sanitizeMedicationOverrides(data.medicationOverrides)
      ? { medicationOverrides: sanitizeMedicationOverrides(data.medicationOverrides) }
      : {}),
    ...(sanitizeMedicationLogs(data.medicationLogs)
      ? { medicationLogs: sanitizeMedicationLogs(data.medicationLogs) }
      : {}),
    aiAnalysis: data.aiAnalysis,
    aiDeepAnalysis: data.aiDeepAnalysis,
    ...(typeof data.aiAnalysisInvalidatedAt === 'string'
      ? { aiAnalysisInvalidatedAt: data.aiAnalysisInvalidatedAt }
      : {}),
    medicalHistory: data.medicalHistory,
    ...(typeof data.medicalHistoryUpdatedAt === 'string'
      ? { medicalHistoryUpdatedAt: data.medicalHistoryUpdatedAt }
      : {}),
    ...(typeof data.dataUpdatedAt === 'string'
      ? { dataUpdatedAt: data.dataUpdatedAt }
      : {}),
    ...(typeof data.lastOcrCompletedAt === 'string'
      ? { lastOcrCompletedAt: data.lastOcrCompletedAt }
      : {}),
    createdAt: data.createdAt || new Date().toISOString(),
    updatedAt: data.updatedAt || new Date().toISOString(),
  };
  return {
    ...normalized,
    summary: {
      ...summarizeTimeline(
        normalized.timeline,
        reconciledTimeline.changed ? undefined : normalized.summary?.narrative,
        normalizedMember,
      ),
      ...(!reconciledTimeline.changed && typeof normalized.summary?.narrativeUpdatedAt === 'string'
        ? { narrativeUpdatedAt: normalized.summary.narrativeUpdatedAt }
        : {}),
      ...(cycleSummary ? { menstrualCycleSummary: cycleSummary } : {}),
    },
  };
}

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function isNarrativeSummaryCurrent(
  profile: Pick<
    HealthProfile,
    | 'summary'
    | 'dataUpdatedAt'
    | 'timelineUpdatedAt'
    | 'medicalHistoryUpdatedAt'
    | 'cyclesUpdatedAt'
    | 'cycleSettingsUpdatedAt'
    | 'timeline'
    | 'cycles'
    | 'medicalHistory'
    | 'updatedAt'
  >,
): boolean {
  const narrative = profile.summary?.narrative?.trim();
  const narrativeUpdatedAt = profile.summary?.narrativeUpdatedAt;
  if (!narrative || !narrativeUpdatedAt || !Number.isFinite(Date.parse(narrativeUpdatedAt))) {
    return false;
  }
  const latestDataUpdatedAt = getProfileDataUpdatedAt(profile);
  return Boolean(
    latestDataUpdatedAt &&
      Number.isFinite(Date.parse(latestDataUpdatedAt)) &&
      Date.parse(narrativeUpdatedAt) >= Date.parse(latestDataUpdatedAt),
  );
}

export function mergeDuplicateMemberProfiles(
  primary: FamilyMember,
  primaryProfile: HealthProfile,
  duplicate: FamilyMember,
  duplicateProfile: HealthProfile,
  now = new Date().toISOString(),
): {
  mergedMember: FamilyMember;
  mergedProfile: HealthProfile;
  absorbedEventIds: string[];
} {
  const mergedMember: FamilyMember = {
    ...primary,
    email: primary.email?.trim() || duplicate.email?.trim() || undefined,
    birthDate: primary.birthDate?.trim() || duplicate.birthDate?.trim() || undefined,
    gender:
      primary.gender && primary.gender !== 'other'
        ? primary.gender
        : duplicate.gender || primary.gender,
    role:
      primary.role && primary.role !== 'other'
        ? primary.role
        : duplicate.role || primary.role,
    avatarUrl: primary.avatarUrl || duplicate.avatarUrl,
  };

  const sourcesById = new Map<string, HealthSource>();
  for (const source of [...primaryProfile.sources, ...duplicateProfile.sources]) {
    const sanitizedSource: HealthSource =
      source.relocatedToMemberId === primary.id || source.relocatedToMemberId === duplicate.id
        ? { ...source, relocatedToMemberId: undefined }
        : source;
    const previous = sourcesById.get(sanitizedSource.driveFileId);
    if (!previous) {
      sourcesById.set(sanitizedSource.driveFileId, sanitizedSource);
      continue;
    }
    const mergedContributions = mergeHealthSourceContributions(
      previous.sourceContributions,
      sanitizedSource.sourceContributions,
    ) || [];
    const selected = sanitizedSource.status === 'processed' ? sanitizedSource : previous;
    sourcesById.set(sanitizedSource.driveFileId, {
      ...previous,
      ...selected,
      subjectStatus:
        selected.status === 'processed'
          ? selected.subjectStatus
          : sanitizedSource.subjectStatus || previous.subjectStatus,
      ...(mergedContributions.length > 0 ? { sourceContributions: mergedContributions } : {}),
    });
  }

  const eventsById = new Map<string, HealthEvent>();
  for (const event of [...primaryProfile.timeline, ...duplicateProfile.timeline]) {
    const previous = eventsById.get(event.id);
    if (!previous) {
      eventsById.set(event.id, event);
    } else if (sameHealthEventContent(previous, event)) {
      if (event.recordedAt > previous.recordedAt) eventsById.set(event.id, event);
    } else {
      const mergedEvent = mergeHealthEvents(previous, event, now);
      eventsById.set(event.id, {
        ...mergedEvent,
        recordedAt: event.recordedAt > previous.recordedAt ? event.recordedAt : previous.recordedAt,
      });
    }
  }

  const consolidated = consolidateTimelineEvents([...eventsById.values()]);
  const consolidatedTimeline = [...consolidated.timeline].sort(
    (left, right) => left.date.localeCompare(right.date) || left.recordedAt.localeCompare(right.recordedAt),
  );
  const absorbedEventIds = duplicateProfile.timeline.map((event) => event.id);

  const activeEventIds = new Set(consolidatedTimeline.map((event) => event.id));
  const mergedDeletedEvents = upsertDeletionTombstones(
    primaryProfile.deletedEvents,
    duplicateProfile.deletedEvents,
  ).filter((item) => !activeEventIds.has(item.id));
  const rawDeletedSources = upsertDeletionTombstones(
    primaryProfile.deletedSources,
    duplicateProfile.deletedSources,
  );
  const rawDeletedSourceContributions = upsertDeletionTombstones(
    primaryProfile.deletedSourceContributions,
    duplicateProfile.deletedSourceContributions,
  );
  const filteredContributions = filterDismissedSourceContributions(
    [...sourcesById.values()],
    rawDeletedSourceContributions,
  );
  const normalizedSourcesResult = normalizeProfileSources(
    filteredContributions.sources,
    mergedMember.id,
    rawDeletedSources,
    now,
  );
  const mergedDeletedSources = normalizedSourcesResult.deletedSources;
  const mergedDeletedSourceContributions = filteredContributions.dismissedContributions;

  const primarySurgeries = primaryProfile.medicalHistory?.surgeries || [];
  const dupSurgeries = duplicateProfile.medicalHistory?.surgeries || [];
  const surgeryMap = new Map<string, (typeof primarySurgeries)[number]>();
  for (const item of [...primarySurgeries, ...dupSurgeries]) {
    const key = `${item.procedure.trim().toLowerCase()}::${(item.year || '').trim()}`;
    if (!surgeryMap.has(key)) surgeryMap.set(key, item);
  }

  const primaryConditions = primaryProfile.medicalHistory?.chronicConditions || [];
  const dupConditions = duplicateProfile.medicalHistory?.chronicConditions || [];
  const conditionMap = new Map<string, (typeof primaryConditions)[number]>();
  for (const item of [...primaryConditions, ...dupConditions]) {
    const key = item.condition.trim().toLowerCase();
    if (!conditionMap.has(key)) conditionMap.set(key, item);
  }

  const mergedMedicalHistory =
    surgeryMap.size > 0 || conditionMap.size > 0
      ? {
          surgeries: [...surgeryMap.values()],
          chronicConditions: [...conditionMap.values()],
        }
      : undefined;

  const timelineGrew =
    duplicateProfile.timeline.length > 0 ||
    didTimelineEventsChange(primaryProfile.timeline, consolidatedTimeline);

  const auditedConsolidatedTimeline = auditProfileAnomalies(consolidatedTimeline, mergedMember);
  const lastOcrCompletedAt = resolveLatestIsoTimestamp(
    primaryProfile.lastOcrCompletedAt,
    duplicateProfile.lastOcrCompletedAt,
  );

  const mergedProfile: HealthProfile = {
    schemaVersion: 2,
    member: mergedMember,
    timeline: auditedConsolidatedTimeline,
    ...(timelineGrew
      ? { timelineUpdatedAt: now }
      : primaryProfile.timelineUpdatedAt
        ? { timelineUpdatedAt: primaryProfile.timelineUpdatedAt }
        : {}),
    sources: normalizedSourcesResult.sources,
    ...(mergedDeletedEvents.length > 0 ? { deletedEvents: mergedDeletedEvents } : {}),
    ...(mergedDeletedSources.length > 0 ? { deletedSources: mergedDeletedSources } : {}),
    ...(mergedDeletedSourceContributions.length > 0
      ? { deletedSourceContributions: mergedDeletedSourceContributions }
      : {}),
    summary: summarizeTimeline(
      auditedConsolidatedTimeline,
      primaryProfile.summary.narrative || duplicateProfile.summary.narrative,
      mergedMember,
    ),
    ...(timelineGrew
      ? {
          aiAnalysis: undefined,
          aiDeepAnalysis: undefined,
          aiAnalysisInvalidatedAt: now,
        }
      : {
          aiAnalysis: primaryProfile.aiAnalysis,
          aiDeepAnalysis: primaryProfile.aiDeepAnalysis,
          ...(primaryProfile.aiAnalysisInvalidatedAt
            ? { aiAnalysisInvalidatedAt: primaryProfile.aiAnalysisInvalidatedAt }
            : {}),
        }),
    medicalHistory: mergedMedicalHistory,
    ...(mergedMedicalHistory
      ? {
          medicalHistoryUpdatedAt: resolveLatestIsoTimestamp(
            primaryProfile.medicalHistoryUpdatedAt,
            duplicateProfile.medicalHistoryUpdatedAt,
            now,
          ),
        }
      : {}),
    ...(mergeMedicationScheduleSettings(primaryProfile.medicationSettings, duplicateProfile.medicationSettings)
      ? {
          medicationSettings: mergeMedicationScheduleSettings(
            primaryProfile.medicationSettings,
            duplicateProfile.medicationSettings,
          ),
        }
      : {}),
    ...(mergeMedicationOverrides(primaryProfile.medicationOverrides, duplicateProfile.medicationOverrides)
      ? {
          medicationOverrides: mergeMedicationOverrides(
            primaryProfile.medicationOverrides,
            duplicateProfile.medicationOverrides,
          ),
        }
      : {}),
    ...(mergeMedicationLogs(primaryProfile.medicationLogs, duplicateProfile.medicationLogs, now)
      ? {
          medicationLogs: mergeMedicationLogs(
            primaryProfile.medicationLogs,
            duplicateProfile.medicationLogs,
            now,
          ),
        }
      : {}),
    ...(lastOcrCompletedAt ? { lastOcrCompletedAt } : {}),
    createdAt: primaryProfile.createdAt || duplicateProfile.createdAt || now,
    updatedAt: now,
  };

  return {
    mergedMember,
    mergedProfile,
    absorbedEventIds,
  };
}

