import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import {
  decryptLocalText,
  encryptLocalText,
  hashLocalDataIdentifier,
} from './secureLocalData';

const OCR_CACHE_ROOT = 'health_assistant_ocr_cache_v1';

export interface CachedHealthAssistantOcr {
  contentIndexPages: string[];
  contentIndexComplete: boolean;
  totalPages?: number;
  processedPages?: number;
}

export interface HealthAssistantOcrCacheStore {
  readText(path: string): Promise<string>;
  writeText(path: string, value: string): Promise<void>;
}

const filesystemStore: HealthAssistantOcrCacheStore = {
  async readText(path) {
    const result = await Filesystem.readFile({
      path,
      directory: Directory.Data,
      encoding: Encoding.UTF8,
    });
    if (typeof result.data !== 'string') {
      throw new Error('Không thể đọc bộ nhớ OCR cục bộ.');
    }
    return result.data;
  },
  async writeText(path, value) {
    await Filesystem.writeFile({
      path,
      directory: Directory.Data,
      data: value,
      encoding: Encoding.UTF8,
      recursive: true,
    });
  },
};

function cloneResult(value: CachedHealthAssistantOcr): CachedHealthAssistantOcr {
  return {
    contentIndexPages: [...value.contentIndexPages],
    contentIndexComplete: value.contentIndexComplete,
    ...(value.totalPages !== undefined ? { totalPages: value.totalPages } : {}),
    ...(value.processedPages !== undefined ? { processedPages: value.processedPages } : {}),
  };
}

function parseCachedOcr(value: unknown): CachedHealthAssistantOcr {
  if (
    !value ||
    typeof value !== 'object' ||
    !('contentIndexPages' in value) ||
    !Array.isArray(value.contentIndexPages) ||
    value.contentIndexPages.some((page) => typeof page !== 'string') ||
    !('contentIndexComplete' in value) ||
    typeof value.contentIndexComplete !== 'boolean'
  ) {
    throw new Error('Bản OCR lưu cục bộ không hợp lệ.');
  }
  const cached = value as CachedHealthAssistantOcr;
  return cloneResult(cached);
}

export function createHealthAssistantDocumentCache(
  store: HealthAssistantOcrCacheStore = filesystemStore,
  shouldPersist: () => boolean = () => Capacitor.isNativePlatform(),
) {
  const memory = new Map<string, CachedHealthAssistantOcr>();

  async function cachePath(identity: string): Promise<string> {
    return `${OCR_CACHE_ROOT}/${await hashLocalDataIdentifier(identity)}.json`;
  }

  return {
    async get(identity: string): Promise<CachedHealthAssistantOcr | null> {
      const inMemory = memory.get(identity);
      if (inMemory) return cloneResult(inMemory);
      if (!shouldPersist()) return null;

      const path = await cachePath(identity);
      let serialized: string;
      try {
        serialized = await store.readText(path);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error || '');
        if (/does not exist|not found|no such file|ENOENT/i.test(message)) return null;
        throw new Error('Không thể đọc cache OCR đã mã hóa trên thiết bị.', { cause: error });
      }

      const plaintext = await decryptLocalText(serialized);
      let parsed: unknown;
      try {
        parsed = JSON.parse(plaintext);
      } catch (error) {
        throw new Error('Dữ liệu cache OCR cục bộ bị hỏng.', { cause: error });
      }
      const result = parseCachedOcr(parsed);
      memory.set(identity, result);
      return cloneResult(result);
    },

    async set(identity: string, value: CachedHealthAssistantOcr): Promise<void> {
      const result = parseCachedOcr(value);
      if (result.contentIndexPages.length === 0) return;
      if (shouldPersist()) {
        const path = await cachePath(identity);
        await store.writeText(path, await encryptLocalText(JSON.stringify(result)));
      }
      memory.set(identity, result);
    },

    clearMemory(): void {
      memory.clear();
    },
  };
}

export const healthAssistantDocumentCache = createHealthAssistantDocumentCache();
