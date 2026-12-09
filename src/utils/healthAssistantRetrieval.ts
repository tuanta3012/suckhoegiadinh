import type { FamilyMember, HealthEvent, HealthProfile, HealthSource } from '../types';
import { normalizeVietnamese } from './formatters';
import { digitizationLogger } from './digitizationLogger';
import { buildAssistantMenstrualCycleContext } from './healthAssistantOverview';
import { hashLocalDataIdentifier } from './secureLocalData';
import {
  healthAssistantSearchIndexCache,
  type HealthAssistantSearchIndexCache,
} from './healthAssistantSearchIndexCache';
import { isBillingOrTechnicalNoiseKey, stripClinicalTextNoise } from './timelineDisplayFilter';

export interface HealthAssistantEvidence {
  memberName: string;
  sourceType: 'profile' | 'document';
  sourceTitle: string;
  eventTitle?: string;
  date?: string;
  field?: string;
  excerpt: string;
  completeness?: 'complete' | 'partial';
}

export interface HealthAssistantProfileInput {
  member: FamilyMember;
  profile: HealthProfile;
}

export interface UnindexedHealthSource {
  member: FamilyMember;
  source: HealthSource;
}

export interface RelevantHealthEvent {
  member: FamilyMember;
  event: HealthEvent;
  score: number;
}

export type HealthAssistantRetrievalMode = 'chat' | 'voice';

const MAX_EXCERPT_LENGTH = 700;
const MAX_EVIDENCE_RESULTS = 12;
const MAX_EVIDENCE_PER_SOURCE = 3;
export const MAX_ASSISTANT_EVENT_CHARACTERS = 5_500;
const STOP_WORDS = new Set([
  'cua', 'la', 'va', 'co', 'khong', 'nhu', 'the', 'nao', 'gi', 'bao', 'nhieu',
  'toi', 'minh', 'ban', 'nay', 'do', 've', 'trong', 'voi', 'cho', 'duoc',
  'gan', 'nhat', 'xem', 'ho', 'so', 'thanh', 'vien', 'ket', 'qua',
]);
const CLINICAL_SYNONYM_GROUPS: string[][] = [
  ['sinh thiet', 'mo benh hoc', 'giai phau benh'],
  ['tieu duong', 'dai thao duong', 'duong huyet', 'hba1c', 'glucose'],
  ['men gan', 'ast', 'alt', 'ggt', 'sgot', 'sgpt'],
  ['mo mau', 'roi loan mo mau', 'cholesterol', 'triglyceride', 'triglycerid', 'ldl', 'hdl'],
  ['chuc nang than', 'creatinin', 'creatinine', 'egfr', 'ure'],
  ['axit uric', 'acid uric', 'gout', 'gut'],
  ['tuyen giap', 'tsh', 'ft3', 'ft4'],
  ['cong thuc mau', 'huyet hoc', 'hong cau', 'bach cau', 'tieu cau', 'hemoglobin', 'rbc', 'wbc', 'plt'],
  ['da day', 'hp', 'h pylori', 'helicobacter pylori'],
  ['huyet ap', 'tang huyet ap', 'cao huyet ap'],
  [
    'kinh nguyet',
    'chu ky',
    'chu ky kinh nguyet',
    'hanh kinh',
    'ky kinh',
    'rong kinh',
    'rong huyet',
    'tre kinh',
    'cham kinh',
    'rung trung',
    'phu khoa',
    'menstrual',
    'period',
    'ovulation',
  ],
];

export interface SearchDocument {
  memberId: string;
  memberName: string;
  eventId?: string;
  sourceType: 'profile' | 'document';
  sourceTitle: string;
  eventTitle?: string;
  date?: string;
  field?: string;
  text: string;
  completeness?: 'complete' | 'partial';
  normalizedText: string;
}

interface InvertedSearchIndex {
  documents: SearchDocument[];
  normalizedTitles: string[];
  normalizedEventTitles: string[];
  normalizedFields: string[];
  normalizedPlainTexts: string[];
  tokenSets: Set<string>[];
  inverted: Map<string, number[]>;
}

const profileDocumentCache = new WeakMap<HealthProfile, SearchDocument[]>();
const documentInvertedIndexCache = new WeakMap<SearchDocument[], InvertedSearchIndex>();
const profileFingerprintCache = new WeakMap<HealthProfile, Promise<string>>();
const warmedProfileFingerprintCache = new WeakMap<HealthProfile, string>();
const pendingIndexWarmups = new WeakMap<HealthProfile, Promise<void>>();
export const SEARCH_INDEX_SCHEMA_VERSION = 3;

const NON_CLINICAL_PROFILE_KEYS = new Set([
  'medicationLogs',
  'medicationOverrides',
  'medicationSettings',
  'syncPending',
  'deletedEvents',
  'deletedSources',
  'deletedSourceContributions',
  'deletedCycles',
  'createdAt',
  'updatedAt',
  'dataUpdatedAt',
  'timelineUpdatedAt',
  'cyclesUpdatedAt',
  'cycleSettingsUpdatedAt',
  'medicalHistoryUpdatedAt',
  'lastOcrCompletedAt',
  'aiAnalysisInvalidatedAt',
  'aiAnalysis',
]);

function logSearchIndexCacheWarning(message: string, error?: unknown): void {
  digitizationLogger.log(
    'warn',
    'health_assistant_index_cache',
    message,
    error === undefined
      ? undefined
      : { error: error instanceof Error ? error.message : String(error) },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function tokenizeNormalizedText(normalized: string): string[] {
  if (!normalized) return [];
  return normalized.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

function formatSearchableDates(dateValue?: string): string {
  if (!dateValue || typeof dateValue !== 'string') return '';
  const trimmed = dateValue.trim();
  if (!trimmed) return '';
  const isoMatch = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) {
    const [, year, month, day] = isoMatch;
    const monthNum = String(Number(month));
    const dayNum = String(Number(day));
    return `${year}-${month}-${day} ${day}/${month}/${year} ${dayNum}/${monthNum}/${year} ${month}/${year} ${monthNum}/${year} thang ${monthNum} ${year} thang ${month} ${year}`;
  }
  const vnMatch = trimmed.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (vnMatch) {
    const [, d, m, year] = vnMatch;
    const month = m.padStart(2, '0');
    const day = d.padStart(2, '0');
    return `${year}-${month}-${day} ${day}/${month}/${year} ${Number(d)}/${Number(m)}/${year} ${month}/${year} thang ${Number(m)} ${year}`;
  }
  return trimmed;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesToken(normalizedHaystack: string, token: string, tokenSet?: Set<string>): boolean {
  if (!token || !normalizedHaystack) return false;
  if (tokenSet) {
    if (tokenSet.has(token)) return true;
    if (token.length <= 3) return false;
    for (const candidate of tokenSet) {
      if (candidate.startsWith(token) || (token.length >= 5 && candidate.includes(token))) {
        return true;
      }
    }
    return false;
  }
  if (token.length <= 3) {
    return new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(token)}(?:$|[^a-z0-9])`).test(normalizedHaystack);
  }
  return normalizedHaystack.includes(token);
}

function queryTokens(question: string): string[] {
  const normalizedQuestion = normalizeVietnamese(question);
  const tokens = new Set(
    normalizedQuestion
      .split(/[^\p{L}\p{N}]+/u)
      .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
  );
  // Extract single-character clinical markers (blood types A/B/O, Vitamin C/D/E, Potassium K, Hepatitis A/B/C)
  const rawUpperMatches = question.matchAll(/(?<![\p{L}\p{N}])([ABCDEKO])(?![\p{L}\p{N}])/gu);
  for (const match of rawUpperMatches) {
    const code = match[1].toLowerCase();
    tokens.add(code);
    if (code === 'k') tokens.add('kali');
  }
  const contextualSingleChars = normalizedQuestion.matchAll(
    /\b(?:nhom mau|mau|vitamin|viem gan|chi so|xet nghiem|kali|loai|tuyp|type)\s+([abcdeko])\b/g,
  );
  for (const match of contextualSingleChars) {
    const code = match[1];
    tokens.add(code);
    if (code === 'k') tokens.add('kali');
  }
  for (const group of CLINICAL_SYNONYM_GROUPS) {
    const matchedPhrase = group.some((phrase) =>
      new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(phrase)}(?:$|[^\\p{L}\\p{N}])`, 'u').test(normalizedQuestion),
    );
    if (!matchedPhrase) continue;
    for (const phrase of group) {
      for (const token of phrase.split(' ')) {
        if (token.length > 1 && !STOP_WORDS.has(token)) tokens.add(token);
      }
    }
  }
  return Array.from(tokens);
}

function splitIntoSearchableChunks(value: string): string[] {
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return [];
  if (text.length <= MAX_EXCERPT_LENGTH) return [text];

  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + MAX_EXCERPT_LENGTH, text.length);
    if (end < text.length) {
      const sentenceEnd = text.lastIndexOf('. ', end);
      const clauseEnd = text.lastIndexOf('; ', end);
      const boundary = Math.max(sentenceEnd, clauseEnd);
      if (boundary > start + MAX_EXCERPT_LENGTH * 0.55) end = boundary + 1;
    }
    chunks.push(text.slice(start, end).trim());
    if (end >= text.length) break;
    start = Math.max(start + 1, end - 120);
  }
  return chunks;
}

function collectLeafDocuments(
  value: unknown,
  add: (field: string, text: string) => void,
  path: string,
): void {
  if (typeof value === 'string') {
    const cleaned = stripClinicalTextNoise(value);
    if (cleaned) add(path, cleaned);
    return;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    add(path, String(value));
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => collectLeafDocuments(item, add, `${path}[${index}]`));
    return;
  }
  if (!isRecord(value)) return;

  for (const [key, nestedValue] of Object.entries(value)) {
    if (
      /^(?:id|sourceFileId|driveFileId|localFileId|sourceDriveFileId|fileHash|originalFileHash|createdAt|updatedAt|recordedAt|syncPending)$/i.test(key) ||
      isBillingOrTechnicalNoiseKey(key)
    ) {
      continue;
    }
    collectLeafDocuments(nestedValue, add, path ? `${path}.${key}` : key);
  }
}

function eventsForSource(
  profile: HealthProfile,
  source: HealthSource,
): HealthEvent[] {
  const sourceIds = new Set([
    source.driveFileId,
    ...(source.sourceContributions || [])
      .map((item) => item.sourceDriveFileId)
      .filter((id): id is string => Boolean(id)),
  ]);
  const eventIds = new Set(
    (source.sourceContributions || [])
      .map((item) => item.mergedIntoEventId)
      .filter((id): id is string => Boolean(id)),
  );
  return profile.timeline.filter((event) =>
    eventIds.has(event.id) ||
    sourceIds.has(event.sourceFileId) ||
    event.additionalSources?.some((item) => sourceIds.has(item.driveFileId)),
  );
}

function formatEventMetricLine(metric: NonNullable<HealthEvent['metrics']>[number]): string {
  const parts = [`${metric.name}: ${metric.value}${metric.unit ? ` ${metric.unit}` : ''}`];
  const metaParts: string[] = [];
  if (metric.status) metaParts.push(metric.status);
  if (metric.needsAttention) metaParts.push('cần chú ý');
  if (metric.refRange) metaParts.push(`tham chiếu ${metric.refRange}`);
  if (metaParts.length > 0) parts.push(`(${metaParts.join(', ')})`);
  if (metric.interpretationNote) parts.push(`- ${stripClinicalTextNoise(metric.interpretationNote)}`);
  if (metric.reviewNote) parts.push(`- ${stripClinicalTextNoise(metric.reviewNote)}`);
  return parts.join(' ').trim();
}

function formatEventMedicationLine(med: NonNullable<HealthEvent['medications']>[number]): string {
  const details = [
    med.dosage ? `liều ${med.dosage}` : '',
    med.frequency || '',
    med.timing || '',
    med.duration ? `trong ${med.duration}` : '',
    med.quantity ? `SL ${med.quantity}` : '',
    med.instructions ? stripClinicalTextNoise(med.instructions) : '',
  ].filter(Boolean);
  return details.length > 0 ? `${med.name}: ${details.join(', ')}` : med.name;
}

function getOrCreateInvertedIndex(documents: SearchDocument[]): InvertedSearchIndex {
  const cached = documentInvertedIndexCache.get(documents);
  if (cached) return cached;

  const normalizedTitles: string[] = new Array(documents.length);
  const normalizedEventTitles: string[] = new Array(documents.length);
  const normalizedFields: string[] = new Array(documents.length);
  const normalizedPlainTexts: string[] = new Array(documents.length);
  const tokenSets: Set<string>[] = new Array(documents.length);
  const inverted = new Map<string, number[]>();

  for (let i = 0; i < documents.length; i++) {
    const doc = documents[i];
    normalizedTitles[i] = normalizeVietnamese(doc.sourceTitle);
    normalizedEventTitles[i] = normalizeVietnamese(doc.eventTitle || '');
    normalizedFields[i] = normalizeVietnamese(doc.field || '');
    normalizedPlainTexts[i] = normalizeVietnamese(doc.text);

    const tokens = new Set(tokenizeNormalizedText(doc.normalizedText));
    tokenSets[i] = tokens;
    for (const token of tokens) {
      const list = inverted.get(token);
      if (list) list.push(i);
      else inverted.set(token, [i]);
    }
  }

  const index: InvertedSearchIndex = {
    documents,
    normalizedTitles,
    normalizedEventTitles,
    normalizedFields,
    normalizedPlainTexts,
    tokenSets,
    inverted,
  };
  documentInvertedIndexCache.set(documents, index);
  return index;
}

function findCandidateIndices(index: InvertedSearchIndex, tokens: string[]): Set<number> {
  const candidates = new Set<number>();
  for (const token of tokens) {
    const exact = index.inverted.get(token);
    if (exact) {
      for (const idx of exact) candidates.add(idx);
    }
    if (token.length >= 4) {
      for (const [vocabKey, indices] of index.inverted.entries()) {
        if (vocabKey === token) continue;
        if (vocabKey.startsWith(token) || (token.length >= 5 && vocabKey.includes(token))) {
          for (const idx of indices) candidates.add(idx);
        }
      }
    }
  }
  return candidates;
}

function buildSearchDocuments(
  entries: readonly HealthAssistantProfileInput[],
  forceRebuild = false,
): SearchDocument[] {
  const documents: SearchDocument[] = [];
  for (const { member, profile } of entries) {
    const cachedDocuments = forceRebuild ? undefined : profileDocumentCache.get(profile);
    if (cachedDocuments) {
      documents.push(...cachedDocuments);
      continue;
    }
    const profileDocuments: SearchDocument[] = [];
    const pushDocument = (
      document: Omit<SearchDocument, 'normalizedText'>,
      extraSearchableText = '',
      includeTitleInSearch = true,
    ) => {
      const dateTokens = formatSearchableDates(document.date);
      const titleForSearch = includeTitleInSearch
        ? `${document.sourceTitle} ${document.eventTitle || ''}`
        : '';
      profileDocuments.push({
        ...document,
        normalizedText: normalizeVietnamese(
          `${titleForSearch} ${document.field || ''} ${dateTokens} ${document.text} ${extraSearchableText}`,
        ),
      });
    };
    const addTree = (
      value: unknown,
      sourceType: SearchDocument['sourceType'],
      sourceTitle: string,
      date?: string,
      prefix = '',
      completeness?: SearchDocument['completeness'],
      eventTitle?: string,
      eventId?: string,
      extraSearchableText = '',
    ) => {
      collectLeafDocuments(value, (field, text) => {
        for (const chunk of splitIntoSearchableChunks(text)) {
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType,
              sourceTitle,
              ...(eventId ? { eventId } : {}),
              ...(eventTitle ? { eventTitle } : {}),
              date,
              field: prefix ? `${prefix}.${field}` : field,
              text: chunk,
              completeness,
            },
            extraSearchableText,
          );
        }
      }, '');
    };

    const otherProfileFields: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(profile as unknown as Record<string, unknown>)) {
      if (
        key === 'timeline' ||
        key === 'sources' ||
        key === 'cycles' ||
        key === 'cycleSettings' ||
        NON_CLINICAL_PROFILE_KEYS.has(key)
      ) {
        continue;
      }
      otherProfileFields[key] = value;
    }
    addTree(otherProfileFields, 'profile', 'Hồ sơ sức khỏe');

    const cycleContext = buildAssistantMenstrualCycleContext(profile, 24);
    if (cycleContext) {
      const flowLabels: Record<string, string> = {
        light: 'ít',
        medium: 'trung bình / vừa',
        heavy: 'nhiều',
      };
      const regularityLabels: Record<string, string> = {
        regular: 'đều',
        irregular: 'không đều',
        insufficient_data: 'chưa đủ dữ liệu đánh giá độ đều',
      };
      const summaryText = [
        'Sức khỏe kinh nguyệt & Chu kỳ kinh nguyệt:',
        typeof cycleContext.assessment === 'string' ? `Đánh giá: ${cycleContext.assessment}.` : '',
        typeof cycleContext.lastPeriodStart === 'string'
          ? `Kỳ kinh gần nhất bắt đầu: ${cycleContext.lastPeriodStart}.`
          : '',
        typeof cycleContext.nextPredictedPeriod === 'string'
          ? `Dự kiến kỳ tiếp theo: ${cycleContext.nextPredictedPeriod}.`
          : '',
        typeof cycleContext.currentCycleDay === 'number'
          ? `Ngày thứ ${cycleContext.currentCycleDay} của chu kỳ hiện tại.`
          : '',
        typeof cycleContext.averageCycleLengthDays === 'number'
          ? `Độ dài chu kỳ trung bình: ${cycleContext.averageCycleLengthDays} ngày.`
          : '',
        typeof cycleContext.averagePeriodLengthDays === 'number'
          ? `Độ dài kỳ hành kinh trung bình: ${cycleContext.averagePeriodLengthDays} ngày.`
          : '',
        typeof cycleContext.regularityStatus === 'string'
          ? `Tính đều đặn: ${regularityLabels[cycleContext.regularityStatus] || cycleContext.regularityStatus}.`
          : '',
        cycleContext.isInPeriodToday ? 'Đang trong kỳ hành kinh hôm nay.' : '',
        cycleContext.isFertileToday ? 'Đang trong giai đoạn dễ thụ thai.' : '',
        cycleContext.isOverdue ? 'Đang trễ kinh so với dự kiến.' : '',
        cycleContext.hasMenorrhagia ? 'Có ghi nhận dấu hiệu rong kinh.' : '',
        typeof cycleContext.recordedCycleCount === 'number'
          ? `Tổng số chu kỳ đã ghi nhận: ${cycleContext.recordedCycleCount}.`
          : '',
      ]
        .filter(Boolean)
        .join(' ');
      const extraDates = [
        formatSearchableDates(
          typeof cycleContext.lastPeriodStart === 'string' ? cycleContext.lastPeriodStart : undefined,
        ),
        formatSearchableDates(
          typeof cycleContext.nextPredictedPeriod === 'string'
            ? cycleContext.nextPredictedPeriod
            : undefined,
        ),
      ]
        .filter(Boolean)
        .join(' ');
      for (const chunk of splitIntoSearchableChunks(summaryText)) {
        pushDocument(
          {
            memberId: member.id,
            memberName: member.name,
            sourceType: 'profile',
            sourceTitle: 'Theo dõi chu kỳ kinh nguyệt',
            date:
              typeof cycleContext.lastPeriodStart === 'string'
                ? cycleContext.lastPeriodStart
                : undefined,
            field: 'chu_ky_kinh_nguyet.tong_quan',
            text: chunk,
          },
          `suc khoe kinh nguyet chu ky hanh kinh ky kinh phu khoa ${extraDates}`,
        );
      }

      const sortedCycles = [...(profile.cycles || [])].sort((a, b) =>
        (a.startDate || '').localeCompare(b.startDate || ''),
      );
      for (const cycle of sortedCycles) {
        const symptomsText =
          Array.isArray(cycle.symptoms) && cycle.symptoms.length > 0
            ? `Triệu chứng: ${cycle.symptoms
                .map((symptom) => stripClinicalTextNoise(symptom))
                .filter(Boolean)
                .join(', ')}.`
            : '';
        const cycleLine = [
          `Chu kỳ kinh nguyệt bắt đầu ngày ${cycle.startDate}`,
          cycle.endDate ? `kết thúc ngày ${cycle.endDate}` : 'chưa ghi ngày kết thúc',
          cycle.flowLevel ? `lượng kinh: ${flowLabels[cycle.flowLevel] || cycle.flowLevel}` : '',
          symptomsText,
        ]
          .filter(Boolean)
          .join(' · ');
        const cycleDates = [
          formatSearchableDates(cycle.startDate),
          formatSearchableDates(cycle.endDate),
        ]
          .filter(Boolean)
          .join(' ');
        for (const chunk of splitIntoSearchableChunks(cycleLine)) {
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'profile',
              sourceTitle: 'Lịch sử chu kỳ kinh nguyệt',
              date: cycle.startDate,
              field: 'chu_ky_kinh_nguyet.lich_su',
              text: chunk,
            },
            `suc khoe kinh nguyet chu ky hanh kinh ky kinh ${cycleDates}`,
          );
        }
      }
    }

    for (const event of profile.timeline || []) {
      const eventDate = event.documentIssuedDate || event.date;
      const eventTitle = event.title || 'Sự kiện y tế';
      const eventContextExtra = `${eventTitle} ${event.facility || ''} ${event.doctorName || ''} ${event.sourceFileName || ''}`;

      const headerParts = [
        `[${event.type}] ${eventTitle}`,
        eventDate ? `Ngày: ${eventDate}` : '',
        event.facility ? `Cơ sở: ${event.facility}` : '',
        event.doctorName ? `Bác sĩ: ${event.doctorName}` : '',
        event.customCategory ? `Nhóm: ${event.customCategory}` : '',
        event.diagnoses?.length ? `Chẩn đoán: ${event.diagnoses.join('; ')}` : '',
        event.nextFollowUp ? `Tái khám: ${event.nextFollowUp}` : '',
        event.expectedResultDate ? `Hẹn trả kết quả: ${event.expectedResultDate}` : '',
        event.expectedResultDescription ? stripClinicalTextNoise(event.expectedResultDescription) : '',
        event.advice ? `Lời dặn: ${stripClinicalTextNoise(event.advice)}` : '',
        event.recommendations?.length ? `Khuyến nghị: ${event.recommendations.map((r) => stripClinicalTextNoise(r)).join('; ')}` : '',
        event.notes ? `Ghi chú: ${stripClinicalTextNoise(event.notes)}` : '',
        event.reviewNote ? `Lưu ý rà soát: ${stripClinicalTextNoise(event.reviewNote)}` : '',
      ].filter(Boolean);
      if (headerParts.length > 0) {
        for (const chunk of splitIntoSearchableChunks(headerParts.join(' · '))) {
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'profile',
              sourceTitle: eventTitle,
              eventId: event.id,
              date: eventDate,
              field: 'timeline.tong_quan',
              text: chunk,
            },
            eventContextExtra,
          );
        }
      }

      if (event.metrics?.length) {
        for (const metric of event.metrics) {
          const line = formatEventMetricLine(metric);
          if (!line) continue;
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'profile',
              sourceTitle: eventTitle,
              eventId: event.id,
              date: eventDate,
              field: `timeline.chi_so.${metric.name}`,
              text: line,
            },
            `${metric.standardKey || ''} ${metric.category || ''}`,
            false,
          );
        }
      }

      if (event.medications?.length) {
        for (const med of event.medications) {
          const line = formatEventMedicationLine(med);
          if (!line) continue;
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'profile',
              sourceTitle: eventTitle,
              eventId: event.id,
              date: eventDate,
              field: `timeline.thuoc.${med.name}`,
              text: line,
            },
            '',
            false,
          );
        }
      }

      if (event.imagingResults?.length) {
        for (const img of event.imagingResults) {
          const line = `${img.modality}: ${stripClinicalTextNoise(img.findings)}${img.conclusion ? ` · Kết luận: ${stripClinicalTextNoise(img.conclusion)}` : ''}`;
          for (const chunk of splitIntoSearchableChunks(line)) {
            pushDocument(
              {
                memberId: member.id,
                memberName: member.name,
                sourceType: 'profile',
                sourceTitle: eventTitle,
                eventId: event.id,
                date: eventDate,
                field: `timeline.chan_doan_hinh_anh.${img.modality}`,
                text: chunk,
              },
              eventContextExtra,
            );
          }
        }
      }

      if (event.vaccinations?.length) {
        for (const vac of event.vaccinations) {
          const line = [
            vac.vaccineName,
            vac.targetDisease ? `phòng ${vac.targetDisease}` : '',
            vac.doseNumber !== undefined ? `mũi ${vac.doseNumber}` : '',
            vac.administeredDate ? `ngày tiêm ${vac.administeredDate}` : '',
            vac.nextDoseDate ? `mũi tiếp ${vac.nextDoseDate}` : '',
          ].filter(Boolean).join(', ');
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'profile',
              sourceTitle: eventTitle,
              eventId: event.id,
              date: vac.administeredDate || eventDate,
              field: `timeline.tiem_chung.${vac.vaccineName}`,
              text: line,
            },
            eventContextExtra,
          );
        }
      }

      if (event.hospitalization) {
        const hosp = event.hospitalization;
        const line = [
          hosp.department ? `Khoa ${hosp.department}` : '',
          hosp.admissionDate ? `Nhập viện ${hosp.admissionDate}` : '',
          hosp.dischargeDate ? `Ra viện ${hosp.dischargeDate}` : '',
          hosp.treatmentSummary ? stripClinicalTextNoise(hosp.treatmentSummary) : '',
          hosp.surgicalNotes ? `Phẫu thuật/thủ thuật: ${stripClinicalTextNoise(hosp.surgicalNotes)}` : '',
        ].filter(Boolean).join(' · ');
        if (line) {
          for (const chunk of splitIntoSearchableChunks(line)) {
            pushDocument(
              {
                memberId: member.id,
                memberName: member.name,
                sourceType: 'profile',
                sourceTitle: eventTitle,
                eventId: event.id,
                date: eventDate,
                field: 'timeline.noi_tru',
                text: chunk,
              },
              eventContextExtra,
            );
          }
        }
      }

      const structuredExtras = {
        ...(event.vitals ? { vitals: event.vitals } : {}),
        ...(event.physicalExam ? { physicalExam: event.physicalExam } : {}),
        ...(event.labMetadata ? { labMetadata: event.labMetadata } : {}),
        ...(event.patientInfo ? { patientInfo: event.patientInfo } : {}),
        ...(event.extractedData ? { extractedData: event.extractedData } : {}),
      };
      if (Object.keys(structuredExtras).length > 0) {
        addTree(
          structuredExtras,
          'profile',
          eventTitle,
          eventDate,
          'timeline',
          undefined,
          undefined,
          event.id,
          eventContextExtra,
        );
      }
    }

    const seenSourceIds = new Set<string>();
    for (const source of profile.sources || []) {
      if (source.driveFileId && seenSourceIds.has(source.driveFileId)) continue;
      if (source.driveFileId) seenSourceIds.add(source.driveFileId);

      const linkedEvents = eventsForSource(profile, source);
      const primaryEvent = linkedEvents[0];
      const allEventTitles = linkedEvents.map((e) => e.title).filter(Boolean).join(' · ');
      const allEventDatesExtra = linkedEvents
        .map((e) => formatSearchableDates(e.documentIssuedDate || e.date))
        .filter(Boolean)
        .join(' ');
      const primaryDate = primaryEvent?.documentIssuedDate || primaryEvent?.date || source.digitizedAt || source.uploadedAt;
      const pageTexts = source.contentIndexPages || [];
      const { contentIndexPages: _pages, ...sourceMetadata } = source;

      pageTexts.forEach((pageText, pageIndex) => {
        const cleanedPageText = stripClinicalTextNoise(pageText);
        if (!cleanedPageText) return;
        for (const chunk of splitIntoSearchableChunks(cleanedPageText)) {
          pushDocument(
            {
              memberId: member.id,
              memberName: member.name,
              sourceType: 'document',
              sourceTitle: source.fileName || primaryEvent?.sourceFileName || 'Tài liệu y tế',
              ...(primaryEvent?.id ? { eventId: primaryEvent.id } : {}),
              ...(primaryEvent?.title ? { eventTitle: primaryEvent.title } : {}),
              date: primaryDate,
              field: `Nội dung OCR, trang ${pageIndex + 1}${allEventTitles ? ` · Sự kiện ${allEventTitles}` : ''}`,
              text: chunk,
              completeness: source.contentIndexComplete ? 'complete' : 'partial',
            },
            `${allEventTitles} ${allEventDatesExtra}`,
          );
        }
      });

      addTree(
        sourceMetadata,
        'document',
        source.fileName || 'Tài liệu y tế',
        primaryDate,
        'Thông tin tài liệu',
        undefined,
        primaryEvent?.title,
        primaryEvent?.id,
        `${allEventTitles} ${allEventDatesExtra}`,
      );
    }

    profileDocumentCache.set(profile, profileDocuments);
    getOrCreateInvertedIndex(profileDocuments);
    documents.push(...profileDocuments);
  }
  return documents;
}

function isSearchDocument(value: unknown): value is SearchDocument {
  if (!isRecord(value)) return false;
  return (
    typeof value.memberId === 'string' &&
    typeof value.memberName === 'string' &&
    (value.sourceType === 'profile' || value.sourceType === 'document') &&
    typeof value.sourceTitle === 'string' &&
    typeof value.text === 'string' &&
    typeof value.normalizedText === 'string' &&
    (value.eventId === undefined || typeof value.eventId === 'string') &&
    (value.eventTitle === undefined || typeof value.eventTitle === 'string') &&
    (value.date === undefined || typeof value.date === 'string') &&
    (value.field === undefined || typeof value.field === 'string') &&
    (value.completeness === undefined || value.completeness === 'complete' || value.completeness === 'partial')
  );
}

function parsePersistedSearchIndex(
  serialized: string,
  fingerprint: string,
): SearchDocument[] | null {
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    return null;
  }
  if (
    !isRecord(value) ||
    value.version !== SEARCH_INDEX_SCHEMA_VERSION ||
    value.fingerprint !== fingerprint ||
    !Array.isArray(value.documents) ||
    !value.documents.every(isSearchDocument)
  ) {
    return null;
  }
  return value.documents;
}

function extractClinicalFingerprintPayload(entry: HealthAssistantProfileInput): Record<string, unknown> {
  const clinicalProfile: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entry.profile as unknown as Record<string, unknown>)) {
    if (NON_CLINICAL_PROFILE_KEYS.has(key)) continue;
    clinicalProfile[key] = value;
  }
  return {
    member: {
      id: entry.member.id,
      name: entry.member.name,
      birthDate: entry.member.birthDate,
      gender: entry.member.gender,
      role: entry.member.role,
    },
    profile: clinicalProfile,
  };
}

async function getProfileFingerprint(entry: HealthAssistantProfileInput): Promise<string> {
  const cached = profileFingerprintCache.get(entry.profile);
  if (cached) return cached;
  const fingerprintPromise = hashLocalDataIdentifier(
    JSON.stringify(extractClinicalFingerprintPayload(entry)),
  );
  profileFingerprintCache.set(entry.profile, fingerprintPromise);
  return fingerprintPromise;
}

async function warmProfileSearchIndex(
  entry: HealthAssistantProfileInput,
  cache: HealthAssistantSearchIndexCache,
): Promise<void> {
  const { member, profile } = entry;
  const pending = pendingIndexWarmups.get(profile);
  if (pending) return pending;

  const warmup = (async () => {
    const fingerprint = await getProfileFingerprint(entry);
    if (
      profileDocumentCache.has(profile) &&
      warmedProfileFingerprintCache.get(profile) === fingerprint
    ) {
      return;
    }

    let restoredDocuments: SearchDocument[] | null = null;
    try {
      const serialized = await cache.get(member.id);
      if (serialized !== null) {
        restoredDocuments = parsePersistedSearchIndex(serialized, fingerprint);
        if (!restoredDocuments) {
          logSearchIndexCacheWarning('Cache chỉ mục đã cũ hoặc không hợp lệ; đang dựng lại từ hồ sơ nguồn.');
        }
      }
    } catch (error) {
      logSearchIndexCacheWarning('Không thể đọc cache chỉ mục; đang dựng lại từ hồ sơ nguồn.', error);
    }

    if (restoredDocuments) {
      profileDocumentCache.set(profile, restoredDocuments);
      getOrCreateInvertedIndex(restoredDocuments);
    } else {
      buildSearchDocuments([entry], true);
      const documents = profileDocumentCache.get(profile) || [];
      try {
        await cache.set(member.id, JSON.stringify({
          version: SEARCH_INDEX_SCHEMA_VERSION,
          fingerprint,
          documents,
        }));
      } catch (error) {
        logSearchIndexCacheWarning('Không thể lưu cache chỉ mục; tiếp tục tra cứu trong bộ nhớ phiên này.', error);
      }
    }
    warmedProfileFingerprintCache.set(profile, fingerprint);
  })().finally(() => {
    pendingIndexWarmups.delete(profile);
  });
  pendingIndexWarmups.set(profile, warmup);
  return warmup;
}

export async function ensureHealthAssistantSearchIndex(
  entries: readonly HealthAssistantProfileInput[],
  cache: HealthAssistantSearchIndexCache = healthAssistantSearchIndexCache,
): Promise<void> {
  await Promise.all(entries.map((entry) => warmProfileSearchIndex(entry, cache)));
}

function scoreDocumentIndexed(
  index: InvertedSearchIndex,
  docIdx: number,
  normalizedQuestion: string,
  tokens: string[],
): number {
  if (tokens.length === 0) return 0;
  const document = index.documents[docIdx];
  const docTokenSet = index.tokenSets[docIdx];
  const matches = tokens.filter((token) => textMatchesToken(document.normalizedText, token, docTokenSet));
  if (matches.length === 0) return 0;

  const isLeafItem =
    Boolean(document.field?.startsWith('timeline.chi_so.')) ||
    Boolean(document.field?.startsWith('timeline.thuoc.'));
  const coverage = matches.length / tokens.length;
  const exactPhrase = normalizedQuestion.length > 0 && index.normalizedPlainTexts[docIdx].includes(normalizedQuestion);
  const normalizedTitle = index.normalizedTitles[docIdx];
  const normalizedEventTitle = index.normalizedEventTitles[docIdx];
  const normalizedField = index.normalizedFields[docIdx];
  const titleMatches = isLeafItem
    ? 0
    : tokens.filter((token) => textMatchesToken(normalizedTitle, token)).length;
  const eventTitleMatches = isLeafItem
    ? 0
    : tokens.filter((token) => textMatchesToken(normalizedEventTitle, token)).length;
  const fieldMatches = tokens.filter((token) => textMatchesToken(normalizedField, token)).length;
  const normalizedMember = normalizeVietnamese(document.memberName);
  const memberMatches = tokens.filter((token) => textMatchesToken(normalizedMember, token)).length;
  const completenessBoost = document.completeness === 'complete' ? 1 : 0;
  return coverage * 12 + matches.length * 2 + titleMatches * 8 + eventTitleMatches * 3 +
    fieldMatches + memberMatches * 4 + (exactPhrase ? 8 : 0) + completenessBoost;
}

function queryIndexedDocuments(
  entries: readonly HealthAssistantProfileInput[],
  normalizedQuestion: string,
  tokens: string[],
): Array<{ document: SearchDocument; score: number }> {
  const scored: Array<{ document: SearchDocument; score: number }> = [];
  for (const entry of entries) {
    const profileDocs = buildSearchDocuments([entry]);
    const index = getOrCreateInvertedIndex(profileDocs);
    const candidateIndices = findCandidateIndices(index, tokens);
    for (const docIdx of candidateIndices) {
      const score = scoreDocumentIndexed(index, docIdx, normalizedQuestion, tokens);
      if (score > 0) {
        scored.push({ document: index.documents[docIdx], score });
      }
    }
  }
  return scored;
}

function sanitizeAssistantValue(value: unknown, depth = 0): unknown {
  if (typeof value === 'string') {
    const cleaned = stripClinicalTextNoise(value, 320);
    return cleaned || undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  if (depth >= 4) return undefined;
  if (Array.isArray(value)) {
    return value.slice(0, 10)
      .map((item) => sanitizeAssistantValue(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (!isRecord(value)) return undefined;

  const entries = Object.entries(value)
    .filter(([key]) =>
      !/^(?:id|driveFileId|localFileId|sourceDriveFileId|fileHash|originalFileHash|createdAt|updatedAt|recordedAt|syncPending)$/i.test(key) &&
      !isBillingOrTechnicalNoiseKey(key),
    )
    .slice(0, 16);
  return Object.fromEntries(entries.flatMap(([key, item]) => {
    const sanitized = sanitizeAssistantValue(item, depth + 1);
    return sanitized === undefined ? [] : [[key, sanitized]];
  }));
}

export function sanitizeHealthAssistantValue(value: unknown): unknown {
  return sanitizeAssistantValue(value);
}

export function sanitizeHealthEventForAssistant(
  event: HealthEvent,
  options: { includeSourceIds?: boolean; maxCharacters?: number } = {},
): Record<string, unknown> {
  const maxCharacters = Math.max(1_000, options.maxCharacters ?? MAX_ASSISTANT_EVENT_CHARACTERS);
  const includeSourceIds = options.includeSourceIds ?? true;
  const result: Record<string, unknown> = {
    ...(event.type ? { type: event.type } : {}),
    ...(event.title ? { title: event.title.slice(0, 240) } : {}),
    ...(event.date ? { date: event.date.slice(0, 40) } : {}),
    ...(event.documentIssuedDate ? { documentIssuedDate: event.documentIssuedDate.slice(0, 40) } : {}),
    ...(event.sourceFileName ? { sourceFileName: event.sourceFileName.slice(0, 240) } : {}),
    ...(includeSourceIds && event.sourceFileId ? { sourceFileId: event.sourceFileId.slice(0, 200) } : {}),
    ...(event.additionalSources?.length
      ? {
          additionalSources: event.additionalSources.slice(0, 8).map((source) => ({
            ...(source.fileName ? { fileName: source.fileName.slice(0, 240) } : {}),
            ...(includeSourceIds && source.driveFileId
              ? { driveFileId: source.driveFileId.slice(0, 200) }
              : {}),
          })),
        }
      : {}),
  };
  const clinicalFields: Array<keyof HealthEvent> = [
    'facility',
    'doctorName',
    'customCategory',
    'patientInfo',
    'labMetadata',
    'vitals',
    'physicalExam',
    'diagnoses',
    'medications',
    'metrics',
    'imagingResults',
    'vaccinations',
    'hospitalization',
    'recommendations',
    'advice',
    'nextFollowUp',
    'expectedResultDate',
    'expectedResultDescription',
    'notes',
    'patientName',
    'patientBirthDate',
    'patientGender',
    'extractedData',
    'needsReview',
    'reviewNote',
  ];
  for (const field of clinicalFields) {
    const value = event[field];
    if (value === undefined || value === null || value === '') continue;
    const sanitized = sanitizeAssistantValue(value);
    if (sanitized !== undefined) result[field] = sanitized;
  }

  const serialize = () => JSON.stringify(result);
  const lowPriorityFields: Array<keyof HealthEvent> = [
    'reviewNote',
    'notes',
    'extractedData',
    'imagingResults',
    'hospitalization',
    'physicalExam',
    'vaccinations',
    'labMetadata',
    'patientInfo',
    'recommendations',
    'advice',
    'expectedResultDescription',
  ];
  for (const field of lowPriorityFields) {
    if (serialize().length <= maxCharacters) break;
    delete result[field];
  }
  for (const field of ['metrics', 'medications', 'diagnoses'] as const) {
    if (serialize().length <= maxCharacters) break;
    const items = result[field];
    if (!Array.isArray(items)) continue;
    while (items.length > 1 && serialize().length > maxCharacters) items.pop();
  }
  if (serialize().length > maxCharacters) {
    for (const field of ['title', 'sourceFileName', 'sourceFileId'] as const) {
      if (typeof result[field] === 'string') result[field] = result[field].slice(0, 80);
      if (serialize().length <= maxCharacters) break;
    }
  }
  return result;
}

function queryMatchesText(tokens: string[], value: unknown): boolean {
  const normalized = normalizeVietnamese(String(value || ''));
  return tokens.some((token) => textMatchesToken(normalized, token));
}

function summarizeHealthEventForVoice(event: HealthEvent, question: string): Record<string, unknown> {
  const tokens = queryTokens(question);
  const normalizedQuestion = normalizeVietnamese(question);
  const metricMatches = (event.metrics || []).filter((metric) =>
    queryMatchesText(tokens, `${metric.name} ${metric.standardKey || ''} ${metric.category || ''}`),
  );
  const genericMetricTokens = new Set([
    'bat', 'thuong', 'dang', 'chu', 'y', 'gan', 'day', 'moi', 'nhat',
    'chi', 'so', 'xet', 'nghiem', 'ket', 'qua', 'nao',
  ]);
  const isGenericMetricQuery =
    /(?:chi so|xet nghiem|ket qua)/.test(normalizedQuestion) &&
    tokens.every((token) => genericMetricTokens.has(token));
  const metrics = (metricMatches.length > 0
    ? metricMatches
    : isGenericMetricQuery
      ? (event.metrics || []).filter((metric) =>
          metric.needsAttention ||
          (metric.status !== 'normal' && metric.status !== 'optimal'),
        )
      : []
  ).slice(0, 5);
  const diagnosisMatches = (event.diagnoses || []).filter((diagnosis) =>
    queryMatchesText(tokens, diagnosis),
  );
  const diagnoses = (diagnosisMatches.length > 0 ? diagnosisMatches : event.diagnoses || []).slice(0, 4);
  const medicationTopic = /(?:thuoc|don|lieu|uong|phac do)/.test(normalizedQuestion);
  const medicationMatches = medicationTopic
    ? (event.medications || []).filter((medication) =>
        queryMatchesText(tokens, `${medication.name} ${medication.dosage || ''}`),
      )
    : [];
  const medications = (medicationMatches.length > 0
    ? medicationMatches
    : event.medications || []
  ).slice(0, medicationTopic ? 4 : 3);

  const imagingMatches = (event.imagingResults || []).filter((img) =>
    queryMatchesText(tokens, `${img.modality} ${img.findings} ${img.conclusion}`),
  );
  const imagingResults = (imagingMatches.length > 0 ? imagingMatches : event.imagingResults || []).slice(0, 3);

  const vaccinationMatches = (event.vaccinations || []).filter((vac) =>
    queryMatchesText(tokens, `${vac.vaccineName} ${vac.targetDisease || ''}`),
  );
  const vaccinations = (vaccinationMatches.length > 0 ? vaccinationMatches : event.vaccinations || []).slice(0, 3);

  const sanitizedExtracted = event.extractedData && isRecord(event.extractedData)
    ? Object.entries(event.extractedData)
        .filter(([key]) => !isBillingOrTechnicalNoiseKey(key))
        .sort(([keyA, valA], [keyB, valB]) => {
          const matchA = queryMatchesText(tokens, `${keyA} ${JSON.stringify(valA)}`) ? 1 : 0;
          const matchB = queryMatchesText(tokens, `${keyB} ${JSON.stringify(valB)}`) ? 1 : 0;
          return matchB - matchA;
        })
        .slice(0, 4)
        .reduce<Record<string, unknown>>((acc, [key, value]) => {
          const sanitized = sanitizeAssistantValue(value);
          if (sanitized !== undefined) acc[key.slice(0, 80)] = sanitized;
          return acc;
        }, {})
    : undefined;

  const hasVitals = event.vitals && Object.values(event.vitals).some((v) => v !== null && v !== undefined && v !== '');
  const hasPhysicalExam =
    event.physicalExam && Object.values(event.physicalExam).some((v) => v !== null && v !== undefined && v !== '');

  const summary: Record<string, unknown> = {
    ...(event.title ? { title: event.title.slice(0, 120) } : {}),
    ...(event.documentIssuedDate || event.date
      ? { date: (event.documentIssuedDate || event.date).slice(0, 40) }
      : {}),
    ...(event.facility ? { facility: event.facility.slice(0, 100) } : {}),
    ...(event.doctorName ? { doctorName: event.doctorName.slice(0, 80) } : {}),
    ...(event.sourceFileName ? { sourceFileName: event.sourceFileName.slice(0, 160) } : {}),
    ...(diagnoses.length > 0 ? { diagnoses: diagnoses.map((item) => item.slice(0, 140)) } : {}),
    ...(metrics.length > 0
      ? {
          metrics: metrics.map((metric) => ({
            name: metric.name.slice(0, 100),
            value: typeof metric.value === 'string' ? metric.value.slice(0, 100) : metric.value,
            ...(metric.unit ? { unit: metric.unit.slice(0, 40) } : {}),
            ...(event.documentIssuedDate || event.date
              ? { date: (event.documentIssuedDate || event.date).slice(0, 40) }
              : {}),
            ...(metric.status ? { status: metric.status.slice(0, 60) } : {}),
            ...(metric.refRange ? { referenceRange: metric.refRange.slice(0, 80) } : {}),
          })),
        }
      : {}),
    ...(medications.length > 0
      ? {
          medications: medications.map((medication) => ({
            name: medication.name.slice(0, 100),
            ...(medication.dosage ? { dosage: medication.dosage.slice(0, 80) } : {}),
            ...(medication.frequency ? { frequency: medication.frequency.slice(0, 80) } : {}),
            ...(medication.timing ? { timing: medication.timing.slice(0, 80) } : {}),
          })),
        }
      : {}),
    ...(imagingResults.length > 0
      ? {
          imagingResults: imagingResults.map((img) => ({
            modality: img.modality.slice(0, 80),
            findings: img.findings.replace(/\s+/g, ' ').slice(0, 200),
            conclusion: img.conclusion.replace(/\s+/g, ' ').slice(0, 200),
          })),
        }
      : {}),
    ...(vaccinations.length > 0
      ? {
          vaccinations: vaccinations.map((vac) => ({
            vaccineName: vac.vaccineName.slice(0, 100),
            ...(vac.targetDisease ? { targetDisease: vac.targetDisease.slice(0, 80) } : {}),
            ...(vac.doseNumber !== undefined ? { doseNumber: vac.doseNumber } : {}),
            administeredDate: vac.administeredDate.slice(0, 40),
            ...(vac.nextDoseDate ? { nextDoseDate: vac.nextDoseDate.slice(0, 40) } : {}),
          })),
        }
      : {}),
    ...(event.hospitalization
      ? {
          hospitalization: {
            ...(event.hospitalization.admissionDate ? { admissionDate: event.hospitalization.admissionDate.slice(0, 40) } : {}),
            ...(event.hospitalization.dischargeDate ? { dischargeDate: event.hospitalization.dischargeDate.slice(0, 40) } : {}),
            ...(event.hospitalization.department ? { department: event.hospitalization.department.slice(0, 80) } : {}),
            ...(event.hospitalization.treatmentSummary
              ? { treatmentSummary: event.hospitalization.treatmentSummary.replace(/\s+/g, ' ').slice(0, 200) }
              : {}),
            ...(event.hospitalization.surgicalNotes
              ? { surgicalNotes: event.hospitalization.surgicalNotes.replace(/\s+/g, ' ').slice(0, 160) }
              : {}),
          },
        }
      : {}),
    ...(hasVitals ? { vitals: sanitizeAssistantValue(event.vitals) } : {}),
    ...(hasPhysicalExam ? { physicalExam: sanitizeAssistantValue(event.physicalExam) } : {}),
    ...(sanitizedExtracted && Object.keys(sanitizedExtracted).length > 0 ? { extractedData: sanitizedExtracted } : {}),
    ...(event.nextFollowUp ? { nextFollowUp: event.nextFollowUp.slice(0, 60) } : {}),
    ...(event.expectedResultDate ? { expectedResultDate: event.expectedResultDate.slice(0, 60) } : {}),
    ...(event.advice ? { advice: event.advice.replace(/\s+/g, ' ').slice(0, 220) } : {}),
    ...(event.recommendations?.length
      ? { recommendations: event.recommendations.slice(0, 3).map((rec) => rec.replace(/\s+/g, ' ').slice(0, 120)) }
      : {}),
  };

  // Bound serialized Voice event size to keep WebSocket tool payloads fast
  const maxVoiceChars = 2_400;
  for (const field of ['recommendations', 'physicalExam', 'vitals', 'advice', 'extractedData'] as const) {
    if (JSON.stringify(summary).length <= maxVoiceChars) break;
    delete summary[field];
  }
  return summary;
}

export function retrieveAssistantMatchedEvents(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  mode: HealthAssistantRetrievalMode,
): Array<Record<string, unknown>> {
  const maxEvents = mode === 'voice' ? 3 : 4;
  return retrieveRelevantHealthEvents(question, entries, maxEvents).map(({ event }) =>
    mode === 'voice'
      ? summarizeHealthEventForVoice(event, question)
      : sanitizeHealthEventForAssistant(event),
  );
}

export function retrieveHealthAssistantEvidence(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  limit = MAX_EVIDENCE_RESULTS,
  maxExcerptLength = MAX_EXCERPT_LENGTH,
): HealthAssistantEvidence[] {
  const tokens = queryTokens(question);
  if (tokens.length === 0 || entries.length === 0 || limit <= 0) return [];
  const normalizedQuestion = normalizeVietnamese(question).trim();

  const scored = queryIndexedDocuments(entries, normalizedQuestion, tokens)
    .sort((left, right) => right.score - left.score);
  const groupedBySource = new Map<string, typeof scored>();
  for (const item of scored) {
    const sourceKey = `${item.document.memberName}\u0000${item.document.sourceTitle}`;
    const sourceItems = groupedBySource.get(sourceKey) || [];
    sourceItems.push(item);
    groupedBySource.set(sourceKey, sourceItems);
  }
  const sourceGroups = [...groupedBySource.entries()].sort(
    (left, right) =>
      right[1][0].score - left[1][0].score ||
      left[1][0].document.sourceTitle.localeCompare(right[1][0].document.sourceTitle),
  );
  const results: HealthAssistantEvidence[] = [];
  const seen = new Set<string>();

  for (let sourceRank = 0; sourceRank < MAX_EVIDENCE_PER_SOURCE; sourceRank++) {
    for (const [sourceKey, sourceItems] of sourceGroups) {
      const item = sourceItems[sourceRank];
      if (!item) continue;
      const { document } = item;
      const identity = `${sourceKey}\u0000${document.field}\u0000${document.text}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      results.push({
        memberName: document.memberName,
        sourceType: document.sourceType,
        sourceTitle: document.sourceTitle,
        ...(document.eventTitle ? { eventTitle: document.eventTitle } : {}),
        ...(document.date ? { date: document.date } : {}),
        ...(document.field ? { field: document.field } : {}),
        excerpt: document.text.slice(0, Math.max(80, maxExcerptLength)),
        ...(document.completeness ? { completeness: document.completeness } : {}),
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function retrieveRelevantHealthEvents(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  limit = 6,
): RelevantHealthEvent[] {
  const tokens = queryTokens(question);
  if (tokens.length === 0 || entries.length === 0 || limit <= 0) return [];

  const entryByMemberId = new Map(entries.map((entry) => [entry.member.id, entry]));
  const normalizedQuestion = normalizeVietnamese(question).trim();
  const scores = new Map<string, { memberId: string; eventId: string; score: number }>();
  for (const { document, score } of queryIndexedDocuments(entries, normalizedQuestion, tokens)) {
    const isOcrChunk =
      document.sourceType === 'document' &&
      Boolean(document.field?.startsWith('Nội dung OCR'));
    if (!document.eventId || (document.sourceType !== 'profile' && !isOcrChunk)) continue;
    const adjustedScore = document.sourceType === 'profile' ? score : score * 0.8;
    const key = `${document.memberId}\u0000${document.eventId}`;
    const current = scores.get(key);
    if (current) current.score = Math.max(current.score, adjustedScore);
    else scores.set(key, { memberId: document.memberId, eventId: document.eventId, score: adjustedScore });
  }

  return [...scores.values()]
    .map(({ memberId, eventId, score }) => {
      const entry = entryByMemberId.get(memberId);
      const event = entry?.profile.timeline.find((item) => item.id === eventId);
      return entry && event ? { member: entry.member, event, score } : undefined;
    })
    .filter((item): item is RelevantHealthEvent => Boolean(item))
    .sort((left, right) =>
      right.score - left.score ||
      (Date.parse(right.event.documentIssuedDate || right.event.date || right.event.recordedAt) || 0) -
        (Date.parse(left.event.documentIssuedDate || left.event.date || left.event.recordedAt) || 0),
    )
    .slice(0, limit);
}

export function findRelevantUnindexedHealthSources(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  limit = 3,
  includeAllLinkedSources = false,
): UnindexedHealthSource[] {
  const tokens = queryTokens(question);
  if (tokens.length === 0 || limit <= 0) return [];
  const relevantEvents = retrieveRelevantHealthEvents(question, entries, Math.max(12, limit * 4));
  const eventScores = new Map(
    relevantEvents.map(({ member, event, score }) => [`${member.id}\u0000${event.id}`, score]),
  );
  const candidates = new Map<string, UnindexedHealthSource & { score: number }>();
  const filenameTokens = tokens.filter((token) => !['da', 'day'].includes(token));

  for (const { member, profile } of entries) {
    const knownSourceIds = new Set(
      (profile.sources || []).flatMap((source) => [
        source.driveFileId,
        ...(source.sourceContributions || [])
          .map((contribution) => contribution.sourceDriveFileId)
          .filter((id): id is string => Boolean(id)),
      ]),
    );
    const considerSource = (source: HealthSource) => {
      if (source.contentIndexComplete && source.contentIndexPages?.length) return;
      const linkedEvents = eventsForSource(profile, source);
      const linkedEventScores = linkedEvents
        .map((event) => eventScores.get(`${member.id}\u0000${event.id}`) || 0)
        .filter((score) => score > 0);
      const sourceFileNames = [
        source.fileName,
        ...(source.sourceContributions || []).map((contribution) => contribution.fileName),
      ];
      const normalizedFileNames = sourceFileNames.map(normalizeVietnamese);
      const fileNameMatches = filenameTokens.filter((token) =>
        normalizedFileNames.some((fileName) => fileName.includes(token)),
      ).length;
      const indexedSourceDates = [
        source.digitizedAt,
        source.uploadedAt,
        ...(source.sourceContributions || []).map((contribution) => contribution.uploadedAt),
        ...(source.sourceContributions || []).map((contribution) => contribution.ocrCompletedAt),
      ]
        .filter((date): date is string => Boolean(date))
        .flatMap((date) => [date, formatSearchableDates(date)]);
      const normalizedSourceDates = normalizeVietnamese(indexedSourceDates.join(' '));
      const fileDateMatches = tokens.filter((token) =>
        textMatchesToken(normalizedSourceDates, token),
      ).length;
      const minimumDirectFilenameMatches = Math.min(2, filenameTokens.length);

      if (
        (linkedEventScores.length === 0 && fileNameMatches < minimumDirectFilenameMatches) ||
        (linkedEventScores.length > 0 && fileNameMatches < minimumDirectFilenameMatches &&
          !includeAllLinkedSources)
      ) {
        return;
      }

      const key = `${member.id}\u0000${source.driveFileId}`;
      const score =
        Math.max(0, ...linkedEventScores) +
        fileNameMatches * 8 +
        fileDateMatches * 5;
      const existing = candidates.get(key);
      if (!existing || score > existing.score) {
        candidates.set(key, { member, source, score });
      }
    };

    for (const source of profile.sources || []) {
      considerSource(source);
    }

    for (const event of profile.timeline || []) {
      const eventSources = [
        { driveFileId: event.sourceFileId, fileName: event.sourceFileName },
        ...(event.additionalSources || []),
      ];
      for (const attachedSource of eventSources) {
        if (!attachedSource.driveFileId || knownSourceIds.has(attachedSource.driveFileId)) continue;
        knownSourceIds.add(attachedSource.driveFileId);
        const fileName = attachedSource.fileName || 'Tài liệu y tế';
        considerSource({
          driveFileId: attachedSource.driveFileId,
          fileName,
          mimeType: /\.pdf$/i.test(fileName)
            ? 'application/pdf'
            : /\.(?:jpe?g|png|webp)$/i.test(fileName)
              ? 'image/jpeg'
              : 'application/octet-stream',
          uploadedAt: event.documentIssuedDate || event.date || profile.updatedAt,
          status: 'pending',
        });
      }
    }
  }
  return [...candidates.values()]
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(({ member, source }) => ({ member, source }));
}
