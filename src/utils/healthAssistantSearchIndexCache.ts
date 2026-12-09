import { Capacitor } from '@capacitor/core';
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem';
import { decryptLocalText, encryptLocalText, hashLocalDataIdentifier } from './secureLocalData';

const SEARCH_INDEX_ROOT = 'health_assistant_search_index_v1';
const WEB_DATABASE_NAME = 'health-assistant-search-index-v1';
const WEB_RECORDS_STORE = 'records';
const WEB_KEYS_STORE = 'keys';
const WEB_KEY_ID = 'search-index-key';
const WEB_ENVELOPE_FORMAT = 'health-search-index-web-v1';

export interface SearchIndexTextStore {
  readText(path: string): Promise<string | null>;
  writeText(path: string, value: string): Promise<void>;
}

export interface SearchIndexCipher {
  encrypt(value: string): Promise<string>;
  decrypt(value: string): Promise<string>;
}

interface WebEncryptedText {
  format: typeof WEB_ENVELOPE_FORMAT;
  iv: string;
  ciphertext: string;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += 32 * 1024) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 32 * 1024));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function openWebDatabase(): Promise<IDBDatabase> {
  if (typeof indexedDB === 'undefined') {
    return Promise.reject(new Error('Trình duyệt không hỗ trợ IndexedDB cho cache chỉ mục.'));
  }
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(WEB_DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(WEB_RECORDS_STORE)) {
        database.createObjectStore(WEB_RECORDS_STORE, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(WEB_KEYS_STORE)) {
        database.createObjectStore(WEB_KEYS_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Không thể mở IndexedDB cho cache chỉ mục.'));
    request.onblocked = () => reject(new Error('IndexedDB cho cache chỉ mục đang bị chặn bởi tab khác.'));
  });
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('Không thể đọc IndexedDB.'));
  });
}

function transactionComplete(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error('Giao dịch IndexedDB thất bại.'));
    transaction.onabort = () => reject(transaction.error || new Error('Giao dịch IndexedDB bị hủy.'));
  });
}

let webKeyPromise: Promise<CryptoKey> | null = null;

async function getWebEncryptionKey(): Promise<CryptoKey> {
  if (!webKeyPromise) {
    webKeyPromise = (async () => {
      if (!globalThis.crypto?.subtle) {
        throw new Error('Trình duyệt không hỗ trợ mã hóa cache chỉ mục.');
      }
      const database = await openWebDatabase();
      const readTransaction = database.transaction(WEB_KEYS_STORE, 'readonly');
      const existing = await requestResult<CryptoKey | undefined>(
        readTransaction.objectStore(WEB_KEYS_STORE).get(WEB_KEY_ID),
      );
      if (existing) return existing;

      const generated = await crypto.subtle.generateKey(
        { name: 'AES-GCM', length: 256 },
        false,
        ['encrypt', 'decrypt'],
      );
      const writeTransaction = database.transaction(WEB_KEYS_STORE, 'readwrite');
      writeTransaction.objectStore(WEB_KEYS_STORE).add(generated, WEB_KEY_ID);
      try {
        await transactionComplete(writeTransaction);
        return generated;
      } catch (error) {
        const retryTransaction = database.transaction(WEB_KEYS_STORE, 'readonly');
        const concurrentlyStored = await requestResult<CryptoKey | undefined>(
          retryTransaction.objectStore(WEB_KEYS_STORE).get(WEB_KEY_ID),
        );
        if (concurrentlyStored) return concurrentlyStored;
        throw error;
      }
    })().catch((error: unknown) => {
      webKeyPromise = null;
      throw error;
    });
  }
  return webKeyPromise;
}

const webCipher: SearchIndexCipher = {
  async encrypt(value) {
    if (!globalThis.crypto?.subtle) {
      throw new Error('Trình duyệt không hỗ trợ mã hóa cache chỉ mục.');
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv },
      await getWebEncryptionKey(),
      new TextEncoder().encode(value),
    );
    return JSON.stringify({
      format: WEB_ENVELOPE_FORMAT,
      iv: bytesToBase64(iv),
      ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
    } satisfies WebEncryptedText);
  },
  async decrypt(value) {
    let envelope: Partial<WebEncryptedText>;
    try {
      envelope = JSON.parse(value) as Partial<WebEncryptedText>;
    } catch (error) {
      throw new Error('Cache chỉ mục trên trình duyệt không đúng định dạng.', { cause: error });
    }
    if (
      envelope.format !== WEB_ENVELOPE_FORMAT ||
      typeof envelope.iv !== 'string' ||
      typeof envelope.ciphertext !== 'string'
    ) {
      throw new Error('Cache chỉ mục trên trình duyệt không có định dạng mã hóa được hỗ trợ.');
    }
    try {
      const plaintext = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) },
        await getWebEncryptionKey(),
        base64ToBytes(envelope.ciphertext),
      );
      return new TextDecoder().decode(plaintext);
    } catch (error) {
      throw new Error('Không thể giải mã cache chỉ mục trên trình duyệt.', { cause: error });
    }
  },
};

const filesystemStore: SearchIndexTextStore = {
  async readText(path) {
    try {
      const result = await Filesystem.readFile({
        path,
        directory: Directory.Data,
        encoding: Encoding.UTF8,
      });
      if (typeof result.data !== 'string') {
        throw new Error('Không thể đọc cache chỉ mục cục bộ.');
      }
      return result.data;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error || '');
      if (/does not exist|not found|no such file|ENOENT/i.test(message)) return null;
      throw new Error('Không thể đọc cache chỉ mục đã mã hóa trên thiết bị.', { cause: error });
    }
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

const indexedDbStore: SearchIndexTextStore = {
  async readText(path) {
    const database = await openWebDatabase();
    const transaction = database.transaction(WEB_RECORDS_STORE, 'readonly');
    const result = await requestResult<{ id: string; value: string } | undefined>(
      transaction.objectStore(WEB_RECORDS_STORE).get(path),
    );
    return result?.value ?? null;
  },
  async writeText(path, value) {
    const database = await openWebDatabase();
    const transaction = database.transaction(WEB_RECORDS_STORE, 'readwrite');
    transaction.objectStore(WEB_RECORDS_STORE).put({ id: path, value });
    await transactionComplete(transaction);
  },
};

export interface HealthAssistantSearchIndexCache {
  get(identity: string): Promise<string | null>;
  set(identity: string, value: string): Promise<void>;
  clearMemory(): void;
}

export function createHealthAssistantSearchIndexCache(
  store: SearchIndexTextStore,
  cipher: SearchIndexCipher,
  shouldPersist: () => boolean,
): HealthAssistantSearchIndexCache {
  const memory = new Map<string, string>();

  async function cachePath(identity: string): Promise<string> {
    return `${SEARCH_INDEX_ROOT}/${await hashLocalDataIdentifier(identity)}.json`;
  }

  return {
    async get(identity) {
      const inMemory = memory.get(identity);
      if (inMemory !== undefined) return inMemory;
      if (!shouldPersist()) return null;
      const encrypted = await store.readText(await cachePath(identity));
      if (encrypted === null) return null;
      const plaintext = await cipher.decrypt(encrypted);
      memory.set(identity, plaintext);
      return plaintext;
    },
    async set(identity, value) {
      if (shouldPersist()) {
        await store.writeText(await cachePath(identity), await cipher.encrypt(value));
      }
      memory.set(identity, value);
    },
    clearMemory() {
      memory.clear();
    },
  };
}

const nativeCipher: SearchIndexCipher = {
  encrypt: encryptLocalText,
  decrypt: decryptLocalText,
};

export const healthAssistantSearchIndexCache = createHealthAssistantSearchIndexCache(
  Capacitor.isNativePlatform() ? filesystemStore : indexedDbStore,
  Capacitor.isNativePlatform() ? nativeCipher : webCipher,
  () => Capacitor.isNativePlatform() || typeof indexedDB !== 'undefined',
);
