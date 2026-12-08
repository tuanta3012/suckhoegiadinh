import {
  getSecureStorageItem,
  setSecureStorageItem,
} from './secureStorage';

const LOCAL_DATA_KEY_STORAGE_NAME = 'health_local_data_encryption_key_v1';
const ENVELOPE_FORMAT = 'health-local-data-v1';
let encryptionKeyPromise: Promise<CryptoKey> | null = null;

interface EncryptedLocalText {
  format: typeof ENVELOPE_FORMAT;
  iv: string;
  ciphertext: string;
}

interface EncryptedLocalBytes {
  format: 'health-local-bytes-v1';
  iv: string;
  ciphertext: string;
}

function getCrypto(): Crypto {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Thiết bị không hỗ trợ mã hóa dữ liệu ngoại tuyến an toàn.');
  }
  return globalThis.crypto;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 32 * 1024;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function getEncryptionKey(): Promise<CryptoKey> {
  if (!encryptionKeyPromise) {
    encryptionKeyPromise = (async () => {
      const cryptoApi = getCrypto();
      let serializedKey = await getSecureStorageItem(LOCAL_DATA_KEY_STORAGE_NAME);
      if (!serializedKey) {
        const keyBytes = cryptoApi.getRandomValues(new Uint8Array(32));
        serializedKey = bytesToBase64(keyBytes);
        await setSecureStorageItem(LOCAL_DATA_KEY_STORAGE_NAME, serializedKey);
      }
      const keyBytes = base64ToBytes(serializedKey);
      if (keyBytes.length !== 32) {
        throw new Error('Khóa mã hóa dữ liệu ngoại tuyến không hợp lệ.');
      }
      return cryptoApi.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, [
        'encrypt',
        'decrypt',
      ]);
    })().catch((error: unknown) => {
      encryptionKeyPromise = null;
      throw error;
    });
  }
  return encryptionKeyPromise;
}

export function isEncryptedLocalText(value: string): boolean {
  try {
    const parsed = JSON.parse(value) as Partial<EncryptedLocalText>;
    return parsed.format === ENVELOPE_FORMAT &&
      typeof parsed.iv === 'string' &&
      typeof parsed.ciphertext === 'string';
  } catch {
    return false;
  }
}

export async function encryptLocalText(value: string): Promise<string> {
  const cryptoApi = getCrypto();
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await getEncryptionKey(),
    new TextEncoder().encode(value),
  );
  return JSON.stringify({
    format: ENVELOPE_FORMAT,
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  } satisfies EncryptedLocalText);
}

export async function decryptLocalText(value: string): Promise<string> {
  if (!isEncryptedLocalText(value)) {
    throw new Error('Dữ liệu ngoại tuyến không có định dạng mã hóa được hỗ trợ.');
  }
  const envelope = JSON.parse(value) as EncryptedLocalText;
  try {
    const plaintext = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) },
      await getEncryptionKey(),
      base64ToBytes(envelope.ciphertext),
    );
    return new TextDecoder().decode(plaintext);
  } catch (error) {
    throw new Error('Không thể giải mã dữ liệu ngoại tuyến; dữ liệu gốc được giữ nguyên.', {
      cause: error,
    });
  }
}

export async function encryptLocalBytes(value: Uint8Array): Promise<string> {
  const cryptoApi = getCrypto();
  const iv = cryptoApi.getRandomValues(new Uint8Array(12));
  const ciphertext = await cryptoApi.subtle.encrypt(
    { name: 'AES-GCM', iv },
    await getEncryptionKey(),
    value,
  );
  return JSON.stringify({
    format: 'health-local-bytes-v1',
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  } satisfies EncryptedLocalBytes);
}

export function isEncryptedLocalBytes(value: string): boolean {
  try {
    const parsed = JSON.parse(value) as Partial<EncryptedLocalBytes>;
    return parsed.format === 'health-local-bytes-v1' &&
      typeof parsed.iv === 'string' &&
      typeof parsed.ciphertext === 'string';
  } catch {
    return false;
  }
}

export async function decryptLocalBytes(value: string): Promise<Uint8Array> {
  if (!isEncryptedLocalBytes(value)) {
    throw new Error('Dữ liệu tệp ngoại tuyến không có định dạng mã hóa được hỗ trợ.');
  }
  const envelope = JSON.parse(value) as EncryptedLocalBytes;
  try {
    const plaintext = await getCrypto().subtle.decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.iv) },
      await getEncryptionKey(),
      base64ToBytes(envelope.ciphertext),
    );
    return new Uint8Array(plaintext);
  } catch (error) {
    throw new Error('Không thể giải mã tệp ngoại tuyến; dữ liệu gốc được giữ nguyên.', {
      cause: error,
    });
  }
}

export async function hashLocalDataIdentifier(value: string): Promise<string> {
  const digest = await getCrypto().subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToBase64(new Uint8Array(digest))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function clearSecureLocalDataKeyForTests(): void {
  encryptionKeyPromise = null;
}
