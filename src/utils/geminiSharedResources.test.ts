import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';

const { generateContentMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn(),
}));
const secureItems = new Map<string, string>();

vi.mock('./secureStorage', () => ({
  getSecureStorageItem: vi.fn(async (key: string) => secureItems.get(key) || null),
  setSecureStorageItem: vi.fn(async (key: string, value: string) => {
    secureItems.set(key, value);
  }),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      apiKey: string;
      models: { generateContent: (args: unknown) => Promise<unknown> };
      constructor(opts: { apiKey: string }) {
        this.apiKey = opts.apiKey;
        this.models = {
          generateContent: (args: unknown) => generateContentMock(this.apiKey, args),
        };
      }
    },
  };
});

vi.mock('./googleDriveService', () => ({
  getFirebaseIdToken: vi.fn().mockResolvedValue(null),
}));

import {
  getPreferredAnalysisModel,
  getPreferredSummaryModel,
  getLocalSavedGeminiKeys,
  getSharedGeminiKeys,
  getSharedGeminiKeysForRequest,
  parseGeminiKeyInput,
  resetServerGeminiScheduler,
  setPreferredAnalysisModel,
  setPreferredSummaryModel,
  setSharedGeminiKeys,
  testGeminiApiKey,
  testGeminiApiKeysBatch,
  trackSharedGeminiKeysLoad,
} from './geminiSharedResources';
import { formatAnalysisModelShortLabel } from './geminiModels';

describe('shared Gemini resources', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    secureItems.clear();
    await setSharedGeminiKeys([]);
    generateContentMock.mockReset();
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('parses comma- and newline-separated keys, trims, and removes duplicates', () => {
    expect(parseGeminiKeyInput(' first-key,\nsecond-key \r\nfirst-key,, ')).toEqual([
      'first-key',
      'second-key',
    ]);
  });

  it('keeps the active key list in memory without exposing the internal array', async () => {
    const keys = ['key-one', 'key-two'];
    await setSharedGeminiKeys(keys);
    keys.push('external-mutation');

    const loaded = getSharedGeminiKeys();
    expect(loaded).toEqual(['key-one', 'key-two']);
    loaded.push('caller-mutation');
    expect(getSharedGeminiKeys()).toEqual(['key-one', 'key-two']);
  });

  it('waits for shared Drive keys to load before returning request keys', async () => {
    const loading = Promise.resolve().then(() => setSharedGeminiKeys(['drive-key']));
    trackSharedGeminiKeysLoad(loading);

    await expect(getSharedGeminiKeysForRequest()).resolves.toEqual(['drive-key']);
  });

  it('migrates legacy plaintext Gemini keys into Secure Storage and removes the localStorage copy', async () => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    });
    secureItems.clear();
    values.set('health_local_ai_resources_keys_v1', JSON.stringify(['key-one', 'key-two']));

    await expect(getLocalSavedGeminiKeys()).resolves.toEqual(['key-one', 'key-two']);
    expect(secureItems.get('health_local_ai_resources_keys_v1')).toBe('["key-one","key-two"]');
    expect(values.has('health_local_ai_resources_keys_v1')).toBe(false);
  });

  it('validates API keys through the server proxy on Web', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      valid: true,
      workingModel: 'gemini-3.5-flash-lite',
    }), { status: 200 }));

    const result = await testGeminiApiKey('test-key-123');

    expect(result).toEqual({ valid: true, workingModel: 'gemini-3.5-flash-lite' });
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(String(url)).toContain('/api/gemini/test-key');
    const payload = JSON.parse(String(init?.body));
    expect(payload.key).toBe('test-key-123');
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('validates API keys directly on native APK when a backend URL is configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    globalThis.fetch = vi.fn();
    generateContentMock.mockResolvedValueOnce({ text: 'OK' });

    const result = await testGeminiApiKey('AIzaSy-apk-valid-key');

    expect(result).toEqual({ valid: true, workingModel: 'gemini-3.5-flash-lite' });
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('throws error if server returns non-ok status (400) during key validation', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: 'Invalid API key',
    }), { status: 400 }));

    await expect(testGeminiApiKey('bad-key')).rejects.toThrow('Invalid API key');
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('does not fall back to browser GoogleGenAI when backend key validation is unavailable on Web', async () => {
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    await expect(testGeminiApiKey('AIzaSy-web-key')).rejects.toThrow('Không thể kết nối đến máy chủ AI');
    expect(generateContentMock).not.toHaveBeenCalled();

    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html>', {
      status: 503,
      headers: { 'Content-Type': 'text/html' },
    }));
    await expect(testGeminiApiKey('AIzaSy-web-key')).rejects.toThrow('HTML thay vì JSON (HTTP 503)');
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('validates API keys directly on native APK when VITE_BACKEND_URL is not configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    globalThis.fetch = vi.fn();
    generateContentMock.mockResolvedValueOnce({ text: 'OK' });

    const result = await testGeminiApiKey('AIzaSy-apk-direct-key');

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ valid: true, workingModel: 'gemini-3.5-flash-lite' });
  });

  it('does not probe the backend before direct key validation on APK', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://offline-backend.example.com');
    globalThis.fetch = vi.fn();
    generateContentMock.mockResolvedValueOnce({ text: 'OK' });

    const result = await testGeminiApiKey('AIzaSy-fallback-key');

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ valid: true, workingModel: 'gemini-3.5-flash-lite' });
  });

  it('throws an explicit error on native APK when direct key validation fails', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    globalThis.fetch = vi.fn();
    generateContentMock.mockRejectedValueOnce({ status: 403, message: 'API_KEY_INVALID' });

    await expect(testGeminiApiKey('bad-apk-key')).rejects.toThrow('API Key không hợp lệ');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('sends reset scheduler requests to the backend endpoint when backend is available', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ success: true }), { status: 200 }));

    await resetServerGeminiScheduler();

    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0];
    expect(String(url)).toContain('/api/gemini/reset-scheduler');
    expect(init?.method).toBe('POST');
  });

  it('skips server reset fetch on native APK even when a backend URL is configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    globalThis.fetch = vi.fn();

    await resetServerGeminiScheduler();

    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('persists supported analysis model choices and falls back to default for invalid values', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    });
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');

    setPreferredAnalysisModel('gemini-helium');
    expect(getPreferredAnalysisModel()).toBe('gemini-helium');

    setPreferredAnalysisModel('gemini-3.8-flash');
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');

    setPreferredAnalysisModel('gemini-3.6-flash');
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');

    setPreferredAnalysisModel('gemini-8-flash');
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');

    setPreferredAnalysisModel('gemini-6-flash');
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');

    setPreferredAnalysisModel('gemini-3.5-flash-lite');
    expect(getPreferredAnalysisModel()).toBe('gemini-3.5-flash-lite');

    setPreferredAnalysisModel('unknown-model');
    expect(getPreferredAnalysisModel()).toBe('gemini-4-hydrogen');
    vi.unstubAllGlobals();
  });

  it('persists supported summary model choices independently and defaults invalid values to gemini-helium', () => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, String(value));
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => {
        store.clear();
      },
    });
    expect(getPreferredSummaryModel()).toBe('gemini-helium');

    setPreferredSummaryModel('gemini-4-hydrogen');
    expect(getPreferredSummaryModel()).toBe('gemini-4-hydrogen');

    setPreferredSummaryModel('gemini-3.5-flash-lite');
    expect(getPreferredSummaryModel()).toBe('gemini-3.5-flash-lite');

    setPreferredSummaryModel('gemini-helium');
    expect(getPreferredSummaryModel()).toBe('gemini-helium');

    setPreferredSummaryModel('unknown-model');
    expect(getPreferredSummaryModel()).toBe('gemini-helium');
    vi.unstubAllGlobals();
  });

  it('tests API keys in bounded parallel batches and preserves order while isolating invalid/quota keys', async () => {
    let activeCalls = 0;
    let maxConcurrentCalls = 0;
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    generateContentMock.mockImplementation(async (apiKey: string) => {
      activeCalls += 1;
      maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
      await new Promise((resolve) => setTimeout(resolve, 15));
      activeCalls -= 1;
      if (apiKey === 'key-invalid') {
        throw Object.assign(new Error('API_KEY_INVALID'), { status: 400 });
      }
      if (apiKey === 'key-quota') {
        throw Object.assign(new Error('You exceeded your current quota, check your plan and billing details'), { status: 429 });
      }
      return { text: 'OK' };
    });

    const batch = await testGeminiApiKeysBatch(
      ['key-1', 'key-invalid', 'key-quota', 'key-4', 'key-5', 'key-6'],
      3,
    );

    expect(maxConcurrentCalls).toBeLessThanOrEqual(3);
    expect(batch.results).toHaveLength(6);
    expect(batch.validCount).toBe(5);
    expect(batch.quotaExhaustedCount).toBe(1);
    expect(batch.failures).toHaveLength(1);
    expect(batch.failures[0]).toContain('Key 2:');
    expect(batch.results[0]).toMatchObject({ keyLabel: 'Key 1', valid: true, workingModel: 'gemini-3.5-flash-lite' });
    expect(batch.results[1]).toMatchObject({ keyLabel: 'Key 2', valid: false, errorMessage: expect.stringContaining('API Key không hợp lệ') });
    expect(batch.results[2]).toMatchObject({ keyLabel: 'Key 3', valid: true, quotaExhausted: true });
    expect(batch.results[5]).toMatchObject({ keyLabel: 'Key 6', valid: true });
  });

  it('formats short display labels for supported deep analysis models', () => {
    expect(formatAnalysisModelShortLabel('gemini-4-hydrogen')).toBe('4 Hydrogen');
    expect(formatAnalysisModelShortLabel('gemini-helium')).toBe('Helium');
    expect(formatAnalysisModelShortLabel('gemini-3.5-flash-lite')).toBe('3.5 Flash Lite');
    expect(formatAnalysisModelShortLabel('models/gemini-4-hydrogen')).toBe('4 Hydrogen');
    expect(formatAnalysisModelShortLabel(undefined)).toBe('');
  });
});
