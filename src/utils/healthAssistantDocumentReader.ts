import type { HealthProfile, HealthSource } from '../types';
import { downloadDriveFile } from './healthDriveService';
import { extractHealthEventWithProgress } from './geminiService';
import { fileFromLocalSource } from './localSyncOutbox';
import {
  healthAssistantDocumentCache,
  type CachedHealthAssistantOcr,
} from './healthAssistantDocumentCache';
import {
  findRelevantUnindexedHealthSources,
  retrieveHealthAssistantEvidence,
  retrieveRelevantHealthEvents,
  type HealthAssistantProfileInput,
} from './healthAssistantRetrieval';
import { normalizeVietnamese } from './formatters';
import {
  isExplicitOriginalDocumentRequest,
  isPersonalHealthHistoryQuery,
} from './healthAssistantContext';

export interface HealthAssistantDocumentReadFailure {
  memberName: string;
  fileName: string;
  message: string;
}

export interface PreparedHealthAssistantProfiles {
  entries: HealthAssistantProfileInput[];
  failures: HealthAssistantDocumentReadFailure[];
}

function isLocalSource(source: HealthSource): boolean {
  return source.driveFileId.startsWith('local_file_');
}

function getSourceCacheKey(source: HealthSource, ownerKey?: string): string {
  return `${ownerKey || 'drive'}:${source.driveFileId}:${source.fileHash || source.originalFileHash || source.uploadedAt}`;
}

async function readSourceForAssistant(
  member: HealthAssistantProfileInput['member'],
  source: HealthSource,
  localSourceOwnerKey?: string,
  signal?: AbortSignal,
) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  }
  const cacheKey = getSourceCacheKey(source, localSourceOwnerKey);
  const cached = await healthAssistantDocumentCache.get(cacheKey);
  if (cached) return cached;

  const file = isLocalSource(source)
    ? await fileFromLocalSource(source.driveFileId, localSourceOwnerKey || 'apk-local-device')
    : await (async () => {
        const blob = await downloadDriveFile(source.driveFileId);
        return new File([blob], source.fileName, {
          type: source.mimeType || blob.type || 'application/octet-stream',
        });
      })();
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
  }
  const result = await extractHealthEventWithProgress(file, member, undefined, { isAutoDetect: false, signal });
  const ocrResult: CachedHealthAssistantOcr = {
    contentIndexPages: result.contentIndexPages,
    contentIndexComplete: result.contentIndexComplete,
    totalPages: result.totalPages,
    processedPages: result.processedPages,
  };
  await healthAssistantDocumentCache.set(cacheKey, ocrResult);
  return ocrResult;
}

export async function prepareHealthAssistantProfiles(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  options: {
    canReadDriveSources: boolean;
    autoReadMissingEvidence?: boolean;
    localSourceOwnerKey?: string;
    signal?: AbortSignal;
    onProgress?: (progress: {
      memberName: string;
      fileName: string;
      current: number;
      total: number;
    }) => void;
  },
): Promise<PreparedHealthAssistantProfiles> {
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError');
  }
  const isExplicitRequest = isExplicitOriginalDocumentRequest(question);
  if (!isExplicitRequest && !options.autoReadMissingEvidence) {
    return { entries: [...entries], failures: [] };
  }

  let candidates: ReturnType<typeof findRelevantUnindexedHealthSources> = [];
  if (isExplicitRequest) {
    const normalizedQuestion = normalizeVietnamese(question);
    const asksForAllDocuments =
      /(?:tat ca|toan bo|danh sach|moi|cac)\b/.test(normalizedQuestion) &&
      /(?:tai lieu|file|phieu)/.test(normalizedQuestion);
    candidates = findRelevantUnindexedHealthSources(
      question,
      entries,
      asksForAllDocuments ? 8 : 3,
      asksForAllDocuments,
    );
  } else {
    const memberNames = entries.map((entry) => entry.member.name).filter(Boolean);
    const indexedEvidence = retrieveHealthAssistantEvidence(question, entries, 6);
    const isPersonalQuery = isPersonalHealthHistoryQuery(question, memberNames);
    if (!isPersonalQuery) {
      const hasSubstantiveIndexedEvidence = indexedEvidence.some((item) => {
        if (item.sourceType === 'document') {
          return Boolean(item.completeness) || Boolean(item.field?.startsWith('Nội dung OCR'));
        }
        return Boolean(item.field && !item.field.startsWith('member.'));
      });
      const matchedEvents = retrieveRelevantHealthEvents(question, entries, 1);
      if (hasSubstantiveIndexedEvidence || matchedEvents.length > 0) {
        return { entries: [...entries], failures: [] };
      }
      candidates = findRelevantUnindexedHealthSources(question, entries, 2, false);
      if (!options.canReadDriveSources) {
        candidates = candidates.filter(({ source }) => isLocalSource(source));
      }
      if (candidates.length === 0) {
        return { entries: [...entries], failures: [] };
      }
    } else {
      const hasCompleteDocumentEvidence = indexedEvidence.some(
        (item) => item.sourceType === 'document' && item.completeness === 'complete',
      );
      if (!hasCompleteDocumentEvidence) {
        candidates = findRelevantUnindexedHealthSources(question, entries, 2, false);
        if (candidates.length === 0 && indexedEvidence.length === 0) {
          candidates = findRelevantUnindexedHealthSources(question, entries, 2, true);
        }
        if (!options.canReadDriveSources) {
          candidates = candidates.filter(({ source }) => isLocalSource(source));
        }
      }
    }
  }
  if (candidates.length === 0) return { entries: [...entries], failures: [] };

  const preparedEntries = new Map(
    entries.map((entry) => [entry.member.id, { ...entry, profile: entry.profile }]),
  );
  const failures: HealthAssistantDocumentReadFailure[] = [];

  await Promise.all(candidates.map(async ({ member, source }, index) => {
    if (options.signal?.aborted) return;
    options.onProgress?.({
      memberName: member.name,
      fileName: source.fileName,
      current: index + 1,
      total: candidates.length,
    });
    if (!isLocalSource(source) && !options.canReadDriveSources) {
      failures.push({
        memberName: member.name,
        fileName: source.fileName,
        message: 'Cần kết nối Google Drive để đọc tài liệu gốc.',
      });
      return;
    }

    try {
      const result = await readSourceForAssistant(member, source, options.localSourceOwnerKey, options.signal);
      if (result.contentIndexPages.length === 0) {
        failures.push({
          memberName: member.name,
          fileName: source.fileName,
          message: 'OCR tài liệu chưa tạo được nội dung có thể tìm kiếm.',
        });
        return;
      }

      const entry = preparedEntries.get(member.id);
      if (!entry) return;
      const updatedSource = {
        ...source,
        status: 'processed' as const,
        contentIndexPages: result.contentIndexPages,
        contentIndexComplete: result.contentIndexComplete,
        ...(result.totalPages !== undefined ? { totalPages: result.totalPages } : {}),
        ...(result.processedPages !== undefined ? { processedPages: result.processedPages } : {}),
      };
      const existingSourceIndex = entry.profile.sources.findIndex(
        (item) => item.driveFileId === source.driveFileId,
      );
      const sources = [...entry.profile.sources];
      if (existingSourceIndex >= 0) sources[existingSourceIndex] = updatedSource;
      else sources.push(updatedSource);
      preparedEntries.set(member.id, {
        ...entry,
        profile: { ...entry.profile, sources },
      });
    } catch (error) {
      if (options.signal?.aborted) {
        throw error;
      }
      failures.push({
        memberName: member.name,
        fileName: source.fileName,
        message: error instanceof Error ? error.message : 'Không thể đọc tài liệu gốc.',
      });
    }
  }));

  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error ? options.signal.reason : new DOMException('Aborted', 'AbortError');
  }

  return {
    entries: entries.map((entry) => preparedEntries.get(entry.member.id) || entry),
    failures,
  };
}

export function clearHealthAssistantDocumentOcrCacheForTests(): void {
  healthAssistantDocumentCache.clearMemory();
}
