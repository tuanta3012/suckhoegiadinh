import { beforeEach, describe, expect, it, vi } from 'vitest';

const secureItems = new Map<string, string>();

vi.mock('./secureStorage', () => ({
  getSecureStorageItem: vi.fn(async (key: string) => secureItems.get(key) || null),
  setSecureStorageItem: vi.fn(async (key: string, value: string) => {
    secureItems.set(key, value);
  }),
}));

import {
  clearSecureLocalDataKeyForTests,
  decryptLocalText,
  encryptLocalText,
  hashLocalDataIdentifier,
  isEncryptedLocalText,
} from './secureLocalData';

describe('secure local data encryption', () => {
  beforeEach(() => {
    secureItems.clear();
    clearSecureLocalDataKeyForTests();
  });

  it('encrypts and decrypts with a persisted secure key', async () => {
    const plaintext = JSON.stringify({ memberName: 'Lan', notes: 'Thông tin sức khỏe nhạy cảm' });
    const encrypted = await encryptLocalText(plaintext);

    expect(encrypted).not.toContain('Thông tin sức khỏe nhạy cảm');
    expect(isEncryptedLocalText(encrypted)).toBe(true);
    await expect(decryptLocalText(encrypted)).resolves.toBe(plaintext);
    expect(secureItems.size).toBe(1);
  });

  it('rejects tampered ciphertext instead of returning corrupted data', async () => {
    const encrypted = await encryptLocalText('original');
    const envelope = JSON.parse(encrypted) as { ciphertext: string };
    envelope.ciphertext = `${envelope.ciphertext.slice(0, -4)}AAAA`;

    await expect(decryptLocalText(JSON.stringify(envelope)))
      .rejects.toThrow('Không thể giải mã dữ liệu ngoại tuyến');
  });

  it('creates stable opaque cache identifiers', async () => {
    const first = await hashLocalDataIdentifier('drive-file-id:sha256');

    await expect(hashLocalDataIdentifier('drive-file-id:sha256')).resolves.toBe(first);
    await expect(hashLocalDataIdentifier('another-file-id:sha256')).resolves.not.toBe(first);
    expect(first).not.toContain('drive-file-id');
  });
});
