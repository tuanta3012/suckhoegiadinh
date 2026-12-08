import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureItems = new Map<string, string>();

vi.mock('./secureStorage', () => ({
  getSecureStorageItem: vi.fn(async (key: string) => secureItems.get(key) || null),
  setSecureStorageItem: vi.fn(async (key: string, value: string) => {
    secureItems.set(key, value);
  }),
}));

import {
  createHealthAssistantDocumentCache,
  type HealthAssistantOcrCacheStore,
} from './healthAssistantDocumentCache';
import { clearSecureLocalDataKeyForTests } from './secureLocalData';

class MemoryCacheStore implements HealthAssistantOcrCacheStore {
  readonly files = new Map<string, string>();
  async readText(path: string) {
    const value = this.files.get(path);
    if (value === undefined) throw new Error('not found');
    return value;
  }
  async writeText(path: string, value: string) {
    this.files.set(path, value);
  }
}

describe('health assistant OCR cache', () => {
  beforeEach(() => {
    secureItems.clear();
    clearSecureLocalDataKeyForTests();
  });

  it('persists encrypted OCR by document identity across cache instances', async () => {
    const store = new MemoryCacheStore();
    const firstSession = createHealthAssistantDocumentCache(store, () => true);
    const result = {
      contentIndexPages: ['Kết luận mô bệnh học không phát hiện tế bào ác tính.'],
      contentIndexComplete: true,
      totalPages: 2,
      processedPages: 2,
    };

    await firstSession.set('member:file-id:sha256-hash', result);
    const [storedPath] = [...store.files.keys()];
    const storedValue = store.files.get(storedPath) || '';
    expect(storedValue).not.toContain('mô bệnh học');

    const nextSession = createHealthAssistantDocumentCache(store, () => true);
    await expect(nextSession.get('member:file-id:sha256-hash')).resolves.toEqual(result);
    await expect(nextSession.get('member:file-id:changed-hash')).resolves.toBeNull();
  });

  it('returns memory-only cache results when persistence is disabled', async () => {
    const store = new MemoryCacheStore();
    const cache = createHealthAssistantDocumentCache(store, () => false);
    const result = {
      contentIndexPages: ['OCR text'],
      contentIndexComplete: false,
    };

    await cache.set('file-id:hash', result);
    await expect(cache.get('file-id:hash')).resolves.toEqual(result);
    expect(store.files.size).toBe(0);
  });
});
