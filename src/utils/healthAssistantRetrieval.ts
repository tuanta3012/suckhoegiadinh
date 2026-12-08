import type { FamilyMember, HealthProfile, HealthSource } from '../types';
import { normalizeVietnamese } from './formatters';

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

const MAX_EXCERPT_LENGTH = 900;
const MAX_EVIDENCE_RESULTS = 12;
const MAX_EVIDENCE_PER_SOURCE = 3;
const STOP_WORDS = new Set([
  'cua', 'la', 'va', 'co', 'khong', 'nhu', 'the', 'nao', 'gi', 'bao', 'nhieu',
  'toi', 'minh', 'ban', 'nay', 'do', 've', 'trong', 'voi', 'cho', 'duoc',
  'gan', 'nhat', 'xem', 'ho', 'so', 'thanh', 'vien', 'ket', 'qua',
]);

interface SearchDocument {
  memberName: string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function queryTokens(question: string): string[] {
  return Array.from(
    new Set(
      normalizeVietnamese(question)
        .split(/[^\p{L}\p{N}]+/u)
        .filter((token) => token.length > 1 && !STOP_WORDS.has(token)),
    ),
  );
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
    if (value.trim()) add(path, value);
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
      /^(?:id|sourceFileId|driveFileId|localFileId|sourceDriveFileId|fileHash|originalFileHash|createdAt|updatedAt|recordedAt|syncPending)$/i.test(key)
    ) {
      continue;
    }
    collectLeafDocuments(nestedValue, add, path ? `${path}.${key}` : key);
  }
}

function eventForSource(
  profile: HealthProfile,
  source: HealthSource,
): HealthProfile['timeline'][number] | undefined {
  const sourceIds = new Set([
    source.driveFileId,
    ...(source.sourceContributions || [])
      .map((item) => item.sourceDriveFileId)
      .filter((id): id is string => Boolean(id)),
  ]);
  return profile.timeline.find((event) =>
    sourceIds.has(event.sourceFileId) ||
    event.additionalSources?.some((item) => sourceIds.has(item.driveFileId)),
  );
}

function buildSearchDocuments(
  entries: readonly HealthAssistantProfileInput[],
): SearchDocument[] {
  const documents: SearchDocument[] = [];
  for (const { member, profile } of entries) {
    const cachedDocuments = profileDocumentCache.get(profile);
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
    ) => {
      collectLeafDocuments(value, (field, text) => {
        for (const chunk of splitIntoSearchableChunks(text)) {
          pushDocument({
            memberName: member.name,
            sourceType,
            sourceTitle,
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
      );
    }

    for (const source of sources || []) {
      const event = eventForSource(profile, source);
      const pageTexts = source.contentIndexPages || [];
      pageTexts.forEach((pageText, pageIndex) => {
        for (const chunk of splitIntoSearchableChunks(pageText)) {
          pushDocument({
            memberName: member.name,
            sourceType: 'document',
            sourceTitle: source.fileName || event?.sourceFileName || 'Tài liệu y tế',
            ...(event?.title ? { eventTitle: event.title } : {}),
            date: event?.documentIssuedDate || event?.date || source.digitizedAt || source.uploadedAt,
            field: `Nội dung OCR, trang ${pageIndex + 1}${event?.title ? ` · Sự kiện ${event.title}` : ''}`,
            text: chunk,
            completeness: source.contentIndexComplete ? 'complete' : 'partial',
          });
        }
      });

      const { contentIndexPages: _pages, ...sourceMetadata } = source;
      addTree(
        sourceMetadata,
        'document',
        source.fileName || 'Tài liệu y tế',
        event?.documentIssuedDate || event?.date || source.uploadedAt,
        'Thông tin tài liệu',
        undefined,
        event?.title,
      );
    }
    profileDocumentCache.set(profile, profileDocuments);
    documents.push(...profileDocuments);
  }
  return documents;
}

function scoreDocument(document: SearchDocument, normalizedQuestion: string, tokens: string[]): number {
  if (tokens.length === 0) return 0;
  const matches = tokens.filter((token) => document.normalizedText.includes(token));
  if (matches.length === 0) return 0;

  const coverage = matches.length / tokens.length;
  const exactPhrase = normalizeVietnamese(document.text).includes(normalizedQuestion);
  const titleMatches = tokens.filter((token) =>
    normalizeVietnamese(document.sourceTitle).includes(token),
  ).length;
  const eventTitleMatches = tokens.filter((token) =>
    normalizeVietnamese(document.eventTitle || '').includes(token),
  ).length;
  const fieldMatches = tokens.filter((token) =>
    normalizeVietnamese(document.field || '').includes(token),
  ).length;
  const completenessBoost = document.completeness === 'complete' ? 1 : 0;
  return coverage * 12 + matches.length * 2 + titleMatches * 8 + eventTitleMatches * 3 +
    fieldMatches + (exactPhrase ? 8 : 0) + completenessBoost;
}

export function retrieveHealthAssistantEvidence(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  limit = MAX_EVIDENCE_RESULTS,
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
        excerpt: document.text,
        ...(document.completeness ? { completeness: document.completeness } : {}),
      });
      if (results.length >= limit) return results;
    }
  }
  return results;
}

export function findRelevantUnindexedHealthSources(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  limit = 3,
): UnindexedHealthSource[] {
  const tokens = queryTokens(question);
  if (tokens.length === 0) return [];
  const candidates: Array<UnindexedHealthSource & { score: number }> = [];

  for (const { member, profile } of entries) {
    const perMember: Array<UnindexedHealthSource & { score: number }> = [];
    const knownSourceIds = new Set((profile.sources || []).map((source) => source.driveFileId));
    for (const source of profile.sources || []) {
      if (source.contentIndexComplete && source.contentIndexPages?.length) continue;
      const event = eventForSource(profile, source);
      const metadata = normalizeVietnamese(
        [
          source.fileName,
          event?.title,
          event?.date,
          event?.sourceFileName,
          ...(event?.diagnoses || []),
          ...(event?.recommendations || []),
        ].filter(Boolean).join(' '),
      );
      const matchedTokens = tokens.filter((token) => metadata.includes(token));
      if (matchedTokens.length === 0) continue;
      perMember.push({
        member,
        source,
        score: matchedTokens.length * 4 + matchedTokens.length / tokens.length * 8,
      });
    }
    for (const event of profile.timeline || []) {
      for (const attachedSource of event.additionalSources || []) {
        if (knownSourceIds.has(attachedSource.driveFileId)) continue;
        knownSourceIds.add(attachedSource.driveFileId);
        const metadata = normalizeVietnamese(
          [
            attachedSource.fileName,
            event.title,
            event.date,
            event.sourceFileName,
            ...(event.diagnoses || []),
            ...(event.recommendations || []),
          ].filter(Boolean).join(' '),
        );
        const matchedTokens = tokens.filter((token) => metadata.includes(token));
        if (matchedTokens.length === 0) continue;
        const fileName = attachedSource.fileName || 'Tài liệu y tế';
        perMember.push({
          member,
          source: {
            driveFileId: attachedSource.driveFileId,
            fileName,
            mimeType: /\.pdf$/i.test(fileName)
              ? 'application/pdf'
              : /\.(?:jpe?g|png|webp)$/i.test(fileName)
                ? 'image/jpeg'
                : 'application/octet-stream',
            uploadedAt: event.date || profile.updatedAt,
            status: 'pending',
          },
          score: matchedTokens.length * 4 + matchedTokens.length / tokens.length * 8,
        });
      }
    }
    candidates.push(...perMember);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, limit);
}
