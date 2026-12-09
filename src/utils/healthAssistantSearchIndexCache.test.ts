import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureItems = new Map<string, string>();

vi.mock('./secureStorage', () => ({
  getSecureStorageItem: vi.fn(async (key: string) => secureItems.get(key) || null),
  setSecureStorageItem: vi.fn(async (key: string, value: string) => {
    secureItems.set(key, value);
  }),
}));

import {
  createHealthAssistantSearchIndexCache,
  type SearchIndexCipher,
  type SearchIndexTextStore,
} from './healthAssistantSearchIndexCache';
import {
  clearSecureLocalDataKeyForTests,
  decryptLocalText,
  encryptLocalText,
} from './secureLocalData';

class MemoryTextStore implements SearchIndexTextStore {
  readonly values = new Map<string, string>();

  async readText(path: string): Promise<string | null> {
    return this.values.get(path) ?? null;
  }

  async writeText(path: string, value: string): Promise<void> {
    this.values.set(path, value);
  }
}

const localCipher: SearchIndexCipher = {
  encrypt: encryptLocalText,
  decrypt: decryptLocalText,
};

describe('health assistant search index cache', () => {
  beforeEach(() => {
    secureItems.clear();
    clearSecureLocalDataKeyForTests();
  });

  it('persists encrypted index data across cache instances', async () => {
    const store = new MemoryTextStore();
    const firstCache = createHealthAssistantSearchIndexCache(store, localCipher, () => true);
    const serialized = JSON.stringify({
      version: 1,
      documents: [{ text: 'Thông tin sức khỏe nhạy cảm' }],
    });

    await firstCache.set('member-private-id', serialized);
    const [storedPath] = [...store.values.keys()];
    const storedValue = store.values.get(storedPath) || '';
    expect(storedPath).not.toContain('member-private-id');
    expect(storedValue).not.toContain('Thông tin sức khỏe nhạy cảm');

    const nextCache = createHealthAssistantSearchIndexCache(store, localCipher, () => true);
    await expect(nextCache.get('member-private-id')).resolves.toBe(serialized);
  });

  it('keeps a memory-only cache when durable storage is disabled', async () => {
    const store = new MemoryTextStore();
    const cache = createHealthAssistantSearchIndexCache(store, localCipher, () => false);

    await cache.set('member-id', 'index');

    await expect(cache.get('member-id')).resolves.toBe('index');
    expect(store.values.size).toBe(0);
  });
});
