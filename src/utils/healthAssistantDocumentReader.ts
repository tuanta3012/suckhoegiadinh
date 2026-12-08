import type { HealthProfile, HealthSource } from '../types';
import { downloadDriveFile } from './healthDriveService';
import { extractHealthEventWithProgress } from './geminiService';
import { fileFromLocalSource } from './localSyncOutbox';
import {
  findRelevantUnindexedHealthSources,
  type HealthAssistantProfileInput,
} from './healthAssistantRetrieval';
import { normalizeVietnamese } from './formatters';

export interface HealthAssistantDocumentReadFailure {
  memberName: string;
  fileName: string;
  message: string;
}

export interface PreparedHealthAssistantProfiles {
  entries: HealthAssistantProfileInput[];
  failures: HealthAssistantDocumentReadFailure[];
}

const successfulOcrCache = new Map<string, {
  contentIndexPages: string[];
  contentIndexComplete: boolean;
  totalPages?: number;
  processedPages?: number;
}>();

function isLocalSource(source: HealthSource): boolean {
  return source.driveFileId.startsWith('local_file_');
}

function getSourceCacheKey(source: HealthSource): string {
  return `${source.driveFileId}:${source.fileHash || source.originalFileHash || source.uploadedAt}`;
}

async function readSourceForAssistant(
  member: HealthAssistantProfileInput['member'],
  source: HealthSource,
  localSourceOwnerKey?: string,
) {
  const cacheKey = getSourceCacheKey(source);
  const cached = successfulOcrCache.get(cacheKey);
  if (cached) return cached;

  const file = isLocalSource(source)
    ? await fileFromLocalSource(source.driveFileId, localSourceOwnerKey || 'apk-local-device')
    : await (async () => {
        const blob = await downloadDriveFile(source.driveFileId);
        return new File([blob], source.fileName, {
          type: source.mimeType || blob.type || 'application/octet-stream',
        });
      })();
  const result = await extractHealthEventWithProgress(file, member, undefined, { isAutoDetect: false });
  const ocrResult = {
    contentIndexPages: result.contentIndexPages,
    contentIndexComplete: result.contentIndexComplete,
    totalPages: result.totalPages,
    processedPages: result.processedPages,
  };
  if (ocrResult.contentIndexPages.length > 0) successfulOcrCache.set(cacheKey, ocrResult);
  return ocrResult;
}

export async function prepareHealthAssistantProfiles(
  question: string,
  entries: readonly HealthAssistantProfileInput[],
  options: {
    canReadDriveSources: boolean;
    localSourceOwnerKey?: string;
    onProgress?: (progress: {
      memberName: string;
      fileName: string;
      current: number;
      total: number;
    }) => void;
  },
): Promise<PreparedHealthAssistantProfiles> {
  const normalizedQuestion = normalizeVietnamese(question);
  const asksForAllDocuments =
    /(?:tat ca|toan bo|danh sach|moi|cac)\b/.test(normalizedQuestion) &&
    /(?:tai lieu|file|phieu)/.test(normalizedQuestion);
  const candidates = findRelevantUnindexedHealthSources(
    question,
    entries,
    asksForAllDocuments ? 8 : 3,
  );
  if (candidates.length === 0) return { entries: [...entries], failures: [] };

  const preparedEntries = new Map(
    entries.map((entry) => [entry.member.id, { ...entry, profile: entry.profile }]),
  );
  const failures: HealthAssistantDocumentReadFailure[] = [];

  await Promise.all(candidates.map(async ({ member, source }, index) => {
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
      const result = await readSourceForAssistant(member, source, options.localSourceOwnerKey);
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
      failures.push({
        memberName: member.name,
        fileName: source.fileName,
        message: error instanceof Error ? error.message : 'Không thể đọc tài liệu gốc.',
      });
    }
  }));

  return {
    entries: entries.map((entry) => preparedEntries.get(entry.member.id) || entry),
    failures,
  };
}

export function clearHealthAssistantDocumentOcrCacheForTests(): void {
  successfulOcrCache.clear();
}
