import { Capacitor } from '@capacitor/core';
import { buildApiUrl } from './apiConfig';
import { readApiJson } from './apiResponse';
import { clearSharedGeminiRequestContext } from './geminiRequestContext';
import { testGeminiApiKeyDirect } from './geminiUnifiedExecutor';
import { getFirebaseIdToken } from './googleDriveService';
import { createApiRequestId } from './apiRequestId';
import { digitizationLogger } from './digitizationLogger';
import {
  getSecureStorageItem,
  setSecureStorageItem,
} from './secureStorage';
import {
  DEFAULT_ANALYSIS_MODEL,
  DEFAULT_SUMMARY_MODEL,
  normalizeAnalysisModelId,
  normalizeSummaryModelId,
  type AnalysisModelId,
  type SummaryModelId,
} from './geminiModels';

const LOCAL_AI_KEYS_STORAGE_KEY = 'health_local_ai_resources_keys_v1';
const DEFAULT_KEY_TEST_CONCURRENCY = 4;

export interface GeminiKeyTestBatchResult {
  failures: string[];
  quotaExhaustedCount: number;
  validCount: number;
  durationMs: number;
  results: Array<{
    keyLabel: string;
    valid: boolean;
    workingModel?: string;
    quotaExhausted?: boolean;
    durationMs: number;
    errorMessage?: string;
  }>;
}

export function parseGeminiKeyInput(input: string): string[] {
  return Array.from(new Set(input.split(/[,\r\n]+/).map((key) => key.trim()).filter(Boolean)));
}

export async function getLocalSavedGeminiKeys(): Promise<string[]> {
  const secureValue = await getSecureStorageItem(LOCAL_AI_KEYS_STORAGE_KEY);
  if (secureValue !== null) {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(LOCAL_AI_KEYS_STORAGE_KEY);
    try {
      const parsed = JSON.parse(secureValue);
      return Array.isArray(parsed) ? parseGeminiKeyInput(parsed.join(',')) : [];
    } catch (error) {
      throw new Error('Danh sách Gemini API key trong Secure Storage không hợp lệ.', { cause: error });
    }
  }

  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(LOCAL_AI_KEYS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const keys = Array.isArray(parsed) ? parseGeminiKeyInput(parsed.join(',')) : [];
    await setSecureStorageItem(LOCAL_AI_KEYS_STORAGE_KEY, JSON.stringify(keys));
    localStorage.removeItem(LOCAL_AI_KEYS_STORAGE_KEY);
    return keys;
  } catch (error) {
    throw new Error('Không thể di chuyển Gemini API key cũ sang Secure Storage.', { cause: error });
  }
}

export async function saveLocalGeminiKeys(keys: string[]): Promise<void> {
  const cleanKeys = parseGeminiKeyInput(keys.join(','));
  await setSecureStorageItem(LOCAL_AI_KEYS_STORAGE_KEY, JSON.stringify(cleanKeys));
  if (typeof localStorage !== 'undefined') localStorage.removeItem(LOCAL_AI_KEYS_STORAGE_KEY);
}

let sharedGeminiKeys: string[] = [];
let sharedGeminiKeysLoad: Promise<void> | null = null;

export async function setSharedGeminiKeys(keys: string[]): Promise<void> {
  const cleanKeys = parseGeminiKeyInput(keys.join(','));
  sharedGeminiKeys = cleanKeys;
  sharedGeminiKeysLoad = null;
  await saveLocalGeminiKeys(cleanKeys);
}

export function trackSharedGeminiKeysLoad(load: Promise<void>): void {
  sharedGeminiKeysLoad = load;
}

export function getSharedGeminiKeys(): string[] {
  return [...sharedGeminiKeys];
}

export async function getSharedGeminiKeysForRequest(): Promise<string[]> {
  if (sharedGeminiKeysLoad) {
    await sharedGeminiKeysLoad;
  }
  if (sharedGeminiKeys.length === 0) {
    sharedGeminiKeys = await getLocalSavedGeminiKeys();
  }
  return getSharedGeminiKeys();
}

function isNativeApkRuntime(): boolean {
  return (
    Capacitor.isNativePlatform() ||
    import.meta.env.VITE_APP_MODE === 'apk' ||
    import.meta.env.VITE_APP_MODE === 'play'
  );
}

async function runDirectGeminiKeyTest(
  cleanKey: string,
): Promise<{ valid: boolean; workingModel?: string; quotaExhausted?: boolean }> {
  const direct = await testGeminiApiKeyDirect(cleanKey);
  if (!direct.valid) {
    throw new Error(direct.error || 'API key không hợp lệ.');
  }
  return {
    valid: true,
    workingModel: direct.workingModel,
    ...(direct.quotaExhausted ? { quotaExhausted: true } : {}),
  };
}

export async function resetServerGeminiScheduler(): Promise<void> {
  clearSharedGeminiRequestContext();
  if (isNativeApkRuntime()) {
    return;
  }
  try {
    const url = buildApiUrl('/api/gemini/reset-scheduler');
    const headers: Record<string, string> = {};
    const token = await getFirebaseIdToken().catch(() => null);
    if (token) headers.Authorization = `Bearer ${token}`;
    await fetch(url, { method: 'POST', headers });
  } catch {
    // Best-effort reset on server; ignore transient network errors.
  }
}

/**
 * Validate keys through the Web proxy or the Gemini SDK directly on native APK.
 */
export async function testGeminiApiKey(key: string): Promise<{ valid: boolean; workingModel?: string; quotaExhausted?: boolean }> {
  const cleanKey = key.trim();
  if (!cleanKey) {
    throw new Error('API key không được để trống.');
  }

  if (isNativeApkRuntime()) {
    return await runDirectGeminiKeyTest(cleanKey);
  }

  const requestId = createApiRequestId();
  const startedAt = Date.now();
  let response: Response;
  try {
    const url = buildApiUrl('/api/gemini/test-key');
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Request-Id': requestId,
    };
    const token = await getFirebaseIdToken().catch(() => null);
    if (token) headers.Authorization = `Bearer ${token}`;
    digitizationLogger.log('info', 'api_request_start', 'Bắt đầu kiểm tra key qua Gemini gateway.', {
      requestId,
      endpoint: 'test-key',
    });
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({ key: cleanKey }),
    });
  } catch (error) {
    digitizationLogger.log('warn', 'api_request_failed', 'Không kết nối được gateway khi kiểm tra key.', {
      requestId,
      endpoint: 'test-key',
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: Date.now() - startedAt,
    }, Date.now() - startedAt);
    if (isNativeApkRuntime()) {
      return await runDirectGeminiKeyTest(cleanKey);
    }
    throw new Error('Không thể kết nối đến máy chủ AI để kiểm tra API key. Vui lòng thử lại.', { cause: error });
  }

  const contentType = response.headers.get('content-type')?.toLowerCase() || '';
  if (
    isNativeApkRuntime() &&
    (response.status === 404 ||
      response.status === 502 ||
      response.status === 503 ||
      response.status === 504 ||
      contentType.includes('text/html'))
  ) {
    digitizationLogger.log('warn', 'api_request_failed', 'Gateway không sẵn sàng trên APK; kiểm tra key trực tiếp.', {
      requestId,
      endpoint: 'test-key',
      status: response.status,
      durationMs: Date.now() - startedAt,
    }, Date.now() - startedAt);
    return await runDirectGeminiKeyTest(cleanKey);
  }

  try {
    const result = await readApiJson<{
      valid: boolean;
      workingModel?: string;
      quotaExhausted?: boolean;
    }>(response, 'Server Gemini (test-key)');
    digitizationLogger.log('info', 'api_request_complete', 'Kiểm tra key qua gateway hoàn tất.', {
      requestId,
      endpoint: 'test-key',
      status: response.status,
      durationMs: Date.now() - startedAt,
    }, Date.now() - startedAt);
    return result;
  } catch (error) {
    digitizationLogger.log('error', 'api_response_error', 'Gateway trả lỗi khi kiểm tra key.', {
      requestId,
      endpoint: 'test-key',
      status: response.status,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      durationMs: Date.now() - startedAt,
    }, Date.now() - startedAt);
    throw error;
  }
}

export async function testGeminiApiKeysBatch(
  keys: string[],
  concurrency = DEFAULT_KEY_TEST_CONCURRENCY,
): Promise<GeminiKeyTestBatchResult> {
  const startedAt = Date.now();
  const cleanKeys = parseGeminiKeyInput(keys.join(','));
  const workerCount = Math.max(1, Math.min(concurrency, cleanKeys.length || 1));
  const results = new Array<GeminiKeyTestBatchResult['results'][number]>(cleanKeys.length);

  digitizationLogger.log('info', 'ai_resources_key_test_start', `Bắt đầu kiểm tra song song ${cleanKeys.length} Gemini API key.`, {
    totalKeys: cleanKeys.length,
    concurrency: workerCount,
  });

  let nextIndex = 0;
  const runWorker = async () => {
    while (true) {
      const currentIndex = nextIndex;
      nextIndex += 1;
      if (currentIndex >= cleanKeys.length) return;
      const key = cleanKeys[currentIndex];
      const keyLabel = `Key ${currentIndex + 1}`;
      const keyStart = Date.now();
      try {
        const testResult = await testGeminiApiKey(key);
        results[currentIndex] = {
          keyLabel,
          valid: testResult.valid,
          workingModel: testResult.workingModel,
          quotaExhausted: Boolean(testResult.quotaExhausted),
          durationMs: Date.now() - keyStart,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'Lỗi không xác định.';
        results[currentIndex] = {
          keyLabel,
          valid: false,
          durationMs: Date.now() - keyStart,
          errorMessage: reason,
        };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  const failures = results
    .filter((item) => !item.valid)
    .map((item) => `${item.keyLabel}: ${item.errorMessage || 'Lỗi không xác định.'}`);
  const quotaExhaustedCount = results.filter((item) => item.valid && item.quotaExhausted).length;
  const validCount = results.filter((item) => item.valid).length;
  const durationMs = Date.now() - startedAt;

  digitizationLogger.log(
    failures.length > 0 ? 'warn' : 'info',
    'ai_resources_key_test_complete',
    `Kiểm tra ${cleanKeys.length} API key hoàn tất trong ${durationMs}ms (hợp lệ: ${validCount}, hết quota test: ${quotaExhaustedCount}, lỗi: ${failures.length}).`,
    {
      totalKeys: cleanKeys.length,
      validCount,
      quotaExhaustedCount,
      failedCount: failures.length,
      concurrency: workerCount,
      results,
    },
    durationMs,
  );

  return {
    failures,
    quotaExhaustedCount,
    validCount,
    durationMs,
    results,
  };
}

const LOCAL_ANALYSIS_MODEL_STORAGE_KEY = 'health_preferred_analysis_model_v1';
const LOCAL_SUMMARY_MODEL_STORAGE_KEY = 'health_preferred_summary_model_v1';

export function getPreferredAnalysisModel(): AnalysisModelId {
  if (typeof localStorage === 'undefined') return DEFAULT_ANALYSIS_MODEL;
  const saved = localStorage.getItem(LOCAL_ANALYSIS_MODEL_STORAGE_KEY);
  return normalizeAnalysisModelId(saved) ?? DEFAULT_ANALYSIS_MODEL;
}

export function setPreferredAnalysisModel(model: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(
    LOCAL_ANALYSIS_MODEL_STORAGE_KEY,
    normalizeAnalysisModelId(model) ?? DEFAULT_ANALYSIS_MODEL,
  );
}

export function getPreferredSummaryModel(): SummaryModelId {
  if (typeof localStorage === 'undefined') return DEFAULT_SUMMARY_MODEL;
  const saved = localStorage.getItem(LOCAL_SUMMARY_MODEL_STORAGE_KEY);
  return normalizeSummaryModelId(saved) ?? DEFAULT_SUMMARY_MODEL;
}

export function setPreferredSummaryModel(model: string): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(
    LOCAL_SUMMARY_MODEL_STORAGE_KEY,
    normalizeSummaryModelId(model) ?? DEFAULT_SUMMARY_MODEL,
  );
}
