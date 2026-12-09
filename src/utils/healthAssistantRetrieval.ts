import type { FamilyMember, HealthEvent, HealthProfile, HealthSource } from '../types';
import { normalizeVietnamese } from './formatters';
import { digitizationLogger } from './digitizationLogger';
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
const CLINICAL_TERM_SYNONYMS = [
  { phrase: 'sinh thiet', synonyms: ['mo benh hoc', 'giai phau benh'] },
  { phrase: 'mo benh hoc', synonyms: ['sinh thiet', 'giai phau benh'] },
  { phrase: 'giai phau benh', synonyms: ['sinh thiet', 'mo benh hoc'] },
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

const profileDocumentCache = new WeakMap<HealthProfile, SearchDocument[]>();
const profileFingerprintCache = new WeakMap<HealthProfile, Promise<string>>();
const warmedProfileFingerprintCache = new WeakMap<HealthProfile, string>();
const pendingIndexWarmups = new WeakMap<HealthProfile, Promise<void>>();
const SEARCH_INDEX_SCHEMA_VERSION = 1;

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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMatchesToken(normalizedHaystack: string, token: string): boolean {
  if (!token || !normalizedHaystack) return false;
  if (token.length === 1) {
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
  for (const { phrase, synonyms } of CLINICAL_TERM_SYNONYMS) {
    if (!new RegExp(`(?:^|\\s)${phrase}(?:\\s|$)`).test(normalizedQuestion)) continue;
    for (const synonym of synonyms) {
      for (const token of synonym.split(' ')) {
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
    const pushDocument = (document: Omit<SearchDocument, 'normalizedText'>) => {
      profileDocuments.push({
        ...document,
        normalizedText: normalizeVietnamese(
          `${document.sourceTitle} ${document.eventTitle || ''} ${document.field || ''} ${document.text}`,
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
    ) => {
      collectLeafDocuments(value, (field, text) => {
        for (const chunk of splitIntoSearchableChunks(text)) {
          pushDocument({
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
          });
        }
      }, '');
    };

    const { timeline, sources, ...otherProfileFields } = profile;
    addTree(otherProfileFields, 'profile', 'Hồ sơ sức khỏe');

    for (const event of timeline || []) {
      addTree(
        event,
        'profile',
        event.title || 'Sự kiện y tế',
        event.date,
        'timeline',
        undefined,
        undefined,
        event.id,
      );
    }

    for (const source of sources || []) {
      const linkedEvents = eventsForSource(profile, source);
      const relatedEvents: Array<HealthEvent | undefined> = linkedEvents.length > 0
        ? linkedEvents
        : [undefined];
      const pageTexts = source.contentIndexPages || [];
      const { contentIndexPages: _pages, ...sourceMetadata } = source;
      for (const event of relatedEvents) {
        pageTexts.forEach((pageText, pageIndex) => {
          const cleanedPageText = stripClinicalTextNoise(pageText);
          if (!cleanedPageText) return;
          for (const chunk of splitIntoSearchableChunks(cleanedPageText)) {
            pushDocument({
              memberId: member.id,
              memberName: member.name,
              sourceType: 'document',
              sourceTitle: source.fileName || event?.sourceFileName || 'Tài liệu y tế',
              ...(event?.id ? { eventId: event.id } : {}),
              ...(event?.title ? { eventTitle: event.title } : {}),
              date: event?.documentIssuedDate || event?.date || source.digitizedAt || source.uploadedAt,
              field: `Nội dung OCR, trang ${pageIndex + 1}${event?.title ? ` · Sự kiện ${event.title}` : ''}`,
              text: chunk,
              completeness: source.contentIndexComplete ? 'complete' : 'partial',
            });
          }
        });

        addTree(
          sourceMetadata,
          'document',
          source.fileName || 'Tài liệu y tế',
          event?.documentIssuedDate || event?.date || source.uploadedAt,
          'Thông tin tài liệu',
          undefined,
          event?.title,
          event?.id,
        );
      }
    }
    profileDocumentCache.set(profile, profileDocuments);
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

async function getProfileFingerprint(entry: HealthAssistantProfileInput): Promise<string> {
  const cached = profileFingerprintCache.get(entry.profile);
  if (cached) return cached;
  const fingerprintPromise = hashLocalDataIdentifier(JSON.stringify({
    member: entry.member,
    profile: entry.profile,
  }));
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

function scoreDocument(document: SearchDocument, normalizedQuestion: string, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const matches = tokens.filter((token) => textMatchesToken(document.normalizedText, token));
  if (matches.length === 0) return 0;

  const coverage = matches.length / tokens.length;
  const exactPhrase = normalizeVietnamese(document.text).includes(normalizedQuestion);
  const normalizedTitle = normalizeVietnamese(document.sourceTitle);
  const normalizedEventTitle = normalizeVietnamese(document.eventTitle || '');
  const normalizedField = normalizeVietnamese(document.field || '');
  const titleMatches = tokens.filter((token) => textMatchesToken(normalizedTitle, token)).length;
  const eventTitleMatches = tokens.filter((token) => textMatchesToken(normalizedEventTitle, token)).length;
  const fieldMatches = tokens.filter((token) => textMatchesToken(normalizedField, token)).length;
  const completenessBoost = document.completeness === 'complete' ? 1 : 0;
  return coverage * 12 + matches.length * 2 + titleMatches * 8 + eventTitleMatches * 3 +
    fieldMatches + (exactPhrase ? 8 : 0) + completenessBoost;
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

  const scored = buildSearchDocuments(entries)
    .map((document) => ({ document, score: scoreDocument(document, normalizedQuestion, tokens) }))
    .filter((item) => item.score > 0)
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
  const scores = new Map<string, { memberId: string; eventId: string; score: number }>();
  for (const document of buildSearchDocuments(entries)) {
    if (!document.eventId || document.sourceType !== 'profile') continue;
    const score = scoreDocument(document, normalizeVietnamese(question).trim(), tokens);
    if (score <= 0) continue;
    const key = `${document.memberId}\u0000${document.eventId}`;
    const current = scores.get(key);
    if (current) current.score = Math.max(current.score, score);
    else scores.set(key, { memberId: document.memberId, eventId: document.eventId, score });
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
      ].filter((date): date is string => Boolean(date));
      const fileDateMatches = tokens.filter((token) =>
        normalizeVietnamese(indexedSourceDates.join(' ')).includes(token),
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
