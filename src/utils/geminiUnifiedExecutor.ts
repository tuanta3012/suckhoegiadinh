import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { digitizationLogger } from './digitizationLogger';
import {
  GeminiQuotaScheduler,
  getMsUntilNextPacificMidnight,
  type GeminiQuota,
  type GeminiTask,
} from './geminiQuotaScheduler';
import {
  getOrCreateSharedGeminiRequestContext,
  type GeminiRequestContext,
} from './geminiRequestContext';
import {
  buildHealthResearchCitations,
  HEALTH_RESEARCH_SYSTEM_INSTRUCTION,
  type HealthAssistantResearch,
} from './healthAiPrompts';
import { createMedicalSearchQuery, type HealthAssistantHistoryMessage } from './healthAssistantContext';
import { isRequestCancelledError } from './geminiErrorMessages';
import { normalizeAnalysisModelId, normalizeModelName, TASK_MODELS } from './geminiModels';
import { sleep } from './healthRecordService';

export { TASK_MODELS } from './geminiModels';

export const GEMINI_TIMEOUTS = {
  analysisAttemptMs: 75_000,
  digitizationAttemptMs: 300_000,
  analysisTotalMs: 270_000,
  ocrTotalMs: 600_000,
  projectCooldownMs: 3_000,
} as const;

export function getAttemptTimeout(task: GeminiTask): number {
  return task === 'digitization'
    ? GEMINI_TIMEOUTS.digitizationAttemptMs
    : GEMINI_TIMEOUTS.analysisAttemptMs;
}

function getMinimumAttemptDuration(
  task: GeminiTask,
  attemptTimeoutMs?: number,
  totalBudgetMs?: number,
): number {
  const attemptCap = attemptTimeoutMs || getAttemptTimeout(task);
  if (totalBudgetMs && totalBudgetMs > 0) {
    return Math.min(attemptCap, Math.max(2_000, Math.floor(totalBudgetMs / 6)), 10_000);
  }
  return Math.min(10_000, attemptCap);
}

function getRawErrorText(error: unknown): { errorName: string; errorMessage: string } {
  if (!error) {
    return { errorName: 'UnknownError', errorMessage: 'Unknown error' };
  }
  if (error instanceof Error) {
    return {
      errorName: error.name || 'Error',
      errorMessage: error.message || String(error),
    };
  }
  if (typeof error === 'object') {
    const obj = error as Record<string, any>;
    const msg = typeof obj.message === 'string'
      ? obj.message
      : typeof obj.error?.message === 'string'
      ? obj.error.message
      : JSON.stringify(obj);
    return {
      errorName: typeof obj.name === 'string' ? obj.name : 'ObjectError',
      errorMessage: msg,
    };
  }
  return { errorName: typeof error, errorMessage: String(error) };
}

function getErrorCategory(details: ReturnType<typeof describeGeminiError>): string {
  if (details.isInvalidKey) return 'invalid_key';
  if (details.isDailyQuota) return 'daily_quota';
  if (details.isPlanOrBillingQuota) return 'plan_or_billing_quota';
  if (details.isRateLimit) return 'rate_limit';
  if (details.isTransient) return 'transient';
  return 'provider_or_scheduler_error';
}

function buildCallerCancellationError(signal?: AbortSignal): Error {
  const reason = signal?.reason;
  if (
    reason instanceof Error &&
    reason.message &&
    !/signal is aborted without reason/i.test(reason.message)
  ) {
    return reason;
  }
  return Object.assign(new Error('Yêu cầu AI đã bị hủy.'), { name: 'AbortError' });
}

function buildAttemptTimeoutError(model: string, timeoutMs: number, cause?: unknown): Error {
  return Object.assign(
    new Error(`Lần gọi ${model} vượt quá thời gian chờ (${Math.max(1, Math.round(timeoutMs / 1000))}s).`),
    {
      name: 'TimeoutError',
      status: 504,
      ...(cause !== undefined ? { cause } : {}),
    },
  );
}

function isCallerCancellation(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (signal && !signal.aborted) {
    return false;
  }
  if (
    error instanceof Error &&
    (error.name === 'TimeoutError' ||
      error.name === 'AbortError' ||
      /signal is aborted without reason/i.test(error.message))
  ) {
    return false;
  }
  return isRequestCancelledError(error, signal);
}

function isNetworkOrTimeoutBeforeProvider(error: unknown): boolean {
  const { errorName, errorMessage } = getRawErrorText(error);
  return (
    errorName === 'TypeError' ||
    errorName === 'TimeoutError' ||
    errorName === 'AbortError' ||
    /failed to fetch|networkerror|load failed|network request failed|attempt timed out|stream timed out|vượt quá thời gian chờ|signal is aborted without reason|econnreset|etimedout|enotfound/i.test(
      errorMessage,
    )
  );
}

const MODEL_RPM_QUOTAS: Record<string, number> = {
  'gemini-4-hydrogen': 5,
  'gemini-helium': 15,
  'gemini-3.5-flash-lite': 15,
};

export function getModelQuota(model: string): GeminiQuota {
  const normalized = normalizeModelName(model);
  const rpm = MODEL_RPM_QUOTAS[normalized] ?? 15;
  return { rpm };
}

export function getTaskQuota(task: GeminiTask): GeminiQuota {
  return getModelQuota(TASK_MODELS[task][0]);
}

const RPD_EXPLICIT_REGEX =
  /(?:\brpd\b|\bper[\s_-]*day\b|requests?[\s_-]*per[\s_-]*day|RequestsPerDay|GenerateRequestsPerDay|\bdaily\b|quota[^.\n]{0,80}(?:day|daily)|generate.*requests.*per.*day)/i;

function serializeErrorDetailsText(rawDetails: unknown): string {
  if (!rawDetails) return '';
  if (typeof rawDetails === 'string') return rawDetails;
  try {
    return JSON.stringify(rawDetails);
  } catch {
    return '';
  }
}

export function describeGeminiError(error: unknown): {
  status?: number;
  message: string;
  isInvalidKey: boolean;
  isDailyQuota: boolean;
  isPlanOrBillingQuota: boolean;
  isRateLimit: boolean;
  isTransient: boolean;
} {
  if (!error) {
    return {
      message: 'Lỗi không xác định khi kết nối với máy chủ AI.',
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: false,
    };
  }

  let candidateMessage = '';
  let statusValue: number | string | undefined;
  const structuredDetailsChunks: string[] = [];

  if (typeof error === 'string') {
    candidateMessage = error;
  } else if (error && typeof error === 'object') {
    const obj = error as Record<string, any>;
    statusValue = obj.status ?? obj.code ?? obj.error?.status ?? obj.error?.code;
    const rawDetails = obj.details ?? obj.error?.details;
    const detailsText = serializeErrorDetailsText(rawDetails);
    if (detailsText) structuredDetailsChunks.push(detailsText);
    candidateMessage = typeof obj.message === 'string'
      ? obj.message
      : typeof obj.error?.message === 'string'
      ? obj.error.message
      : String(error);
  } else {
    candidateMessage = String(error);
  }

  for (let depth = 0; depth < 3; depth++) {
    const trimmed = candidateMessage.trim();
    if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          if (!statusValue) {
            statusValue = parsed.error?.code || parsed.error?.status || parsed.code || parsed.status;
          }
          const nestedDetailsText = serializeErrorDetailsText(parsed.error?.details ?? parsed.details);
          if (nestedDetailsText) structuredDetailsChunks.push(nestedDetailsText);
          if (typeof parsed.error?.message === 'string') {
            candidateMessage = parsed.error.message;
          } else if (typeof parsed.error === 'string') {
            candidateMessage = parsed.error;
          } else if (typeof parsed.message === 'string') {
            candidateMessage = parsed.message;
          } else {
            break;
          }
        } else {
          break;
        }
      } catch {
        break;
      }
    } else {
      break;
    }
  }

  const structuredDetailsText = structuredDetailsChunks.join(' ');
  let statusCode = typeof statusValue === 'number' ? statusValue : Number(statusValue);
  if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
    statusCode = 0;
  }

  const isAllKeysDailyQuotaMessage =
    /All configured Gemini API keys have exhausted daily quota/i.test(candidateMessage);
  if (isAllKeysDailyQuotaMessage) {
    return {
      status: 429,
      message: 'Tất cả API key trong Tài nguyên AI đều đã hết quota RPD theo phản hồi từ Gemini API cho mô hình này. Vui lòng kiểm tra quota RPD trên Google AI Studio hoặc bổ sung key khác.',
      isInvalidKey: false,
      isDailyQuota: true,
      isPlanOrBillingQuota: false,
      isRateLimit: true,
      isTransient: false,
    };
  }

  const isInternalSchedulerMessage =
    /Timed out waiting for an available.*quota slot|No RPM capacity remains|No available projects remain/i.test(
      candidateMessage,
    );
  if (/Timed out waiting for an available.*quota slot/i.test(candidateMessage)) {
    return {
      status: 503,
      message: 'Bộ điều phối AI đang bận và chưa cấp được lượt gọi Gemini. Đây chưa phải xác nhận Google đã hết quota; vui lòng thử lại sau.',
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: true,
    };
  }

  if (/Chưa có Gemini API key trong Tài nguyên AI/i.test(candidateMessage)) {
    return {
      status: statusCode || 400,
      message: candidateMessage.trim(),
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: false,
    };
  }

  const isProxyGenerationDisabled = /PROXY_GENERATION_DISABLED/i.test(candidateMessage);
  if (isProxyGenerationDisabled) {
    return {
      status: statusCode || 502,
      message: 'Môi trường trình duyệt preview không hỗ trợ gọi trực tiếp generateContent (PROXY_GENERATION_DISABLED). Web/Preview phải gọi qua máy chủ backend.',
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: false,
    };
  }

  const isDeadline =
    !isInternalSchedulerMessage && (
      statusCode === 504 ||
      statusValue === 'DEADLINE_EXCEEDED' ||
      /DEADLINE_EXCEEDED|504|Deadline expired|deadline|attempt timed out|stream timed out|vượt quá thời gian chờ/i.test(candidateMessage)
    );
  const isOverloaded =
    !isInternalSchedulerMessage && (
      statusCode === 503 ||
      statusValue === 'UNAVAILABLE' ||
      /503|UNAVAILABLE|high demand|overloaded|temporarily unavailable/i.test(candidateMessage)
    );
  const isRateLimit =
    !isInternalSchedulerMessage && (
      statusCode === 429 ||
      statusValue === 'RESOURCE_EXHAUSTED' ||
      /429|RESOURCE_EXHAUSTED|(?<!\w)quota(?!\s*slot)|rate limit/i.test(candidateMessage)
    );
  const isModelUnsupported =
    statusCode === 404 ||
    /is not found for API version|models\/[^\s]+ is not found|not supported for generateContent|model.{0,40}(not found|unsupported|not available|does not exist)/i.test(
      candidateMessage,
    );
  const isInvalidKey =
    !isModelUnsupported &&
    (statusCode === 401 ||
      statusCode === 403 ||
      /API_KEY_INVALID|API_KEY_SERVICE_BLOCKED|API_KEY_ANDROID_APP_BLOCKED|API_KEY_IOS_APP_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|PERMISSION_DENIED|unauthorized|invalid api key|api key not valid|api key expired/i.test(
        candidateMessage,
      ));
  const hasRetryDelayHint = /retry(?:\s+in)?\s+\d+(?:\.\d+)?\s*s/i.test(candidateMessage);
  const isDailyQuota =
    isRateLimit &&
    (
      RPD_EXPLICIT_REGEX.test(candidateMessage) ||
      RPD_EXPLICIT_REGEX.test(structuredDetailsText) ||
      /hết quota ngày/i.test(candidateMessage)
    );
  const isPlanOrBillingQuota =
    isRateLimit &&
    !isDailyQuota &&
    !hasRetryDelayHint &&
    (
      (/exceeded your current quota/i.test(candidateMessage) &&
        /check your plan and billing details/i.test(candidateMessage)) ||
      /vượt hạn mức sử dụng hoặc gói hiện tại/i.test(candidateMessage)
    );
  const isTransient =
    !isInternalSchedulerMessage && (
      isDeadline ||
      isOverloaded ||
      statusCode === 408 ||
      statusCode === 500 ||
      statusCode === 502 ||
      statusValue === 'INTERNAL' ||
      /502|500|408|INTERNAL|timeout|timed out|failed to fetch|networkerror|load failed|network request failed|econnreset|etimedout|socket hang up|empty response|empty stream/i.test(
        candidateMessage,
      )
    );

  if (isDeadline) {
    return {
      status: 504,
      message: 'Yêu cầu AI xử lý bị quá thời gian chờ từ máy chủ Google (504 Deadline Exceeded). Vui lòng thử lại.',
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: true,
    };
  }

  if (isOverloaded) {
    return {
      status: 503,
      message: 'Máy chủ AI Google hiện đang bận hoặc quá tải (503 Service Unavailable). Vui lòng thử lại sau ít giây.',
      isInvalidKey: false,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: true,
    };
  }

  if (isRateLimit) {
    return {
      status: 429,
      message: isDailyQuota
        ? 'Gemini API báo API key đã hết quota ngày (RPD / 429 RESOURCE_EXHAUSTED). Vui lòng thử lại sau khi reset quota hoặc dùng key khác.'
        : isPlanOrBillingQuota
        ? 'Gemini API báo vượt hạn mức sử dụng hoặc gói hiện tại (429 RESOURCE_EXHAUSTED). Vui lòng kiểm tra plan/billing trên Google AI Studio hoặc thử lại sau.'
        : 'Gemini đang giới hạn tần suất gọi (429). Vui lòng thử lại sau ít phút.',
      isInvalidKey: false,
      isDailyQuota,
      isPlanOrBillingQuota,
      isRateLimit: true,
      isTransient: false,
    };
  }

  if (isInvalidKey) {
    return {
      status: statusCode || 403,
      message: 'API Key không hợp lệ hoặc đã bị vô hiệu hóa.',
      isInvalidKey: true,
      isDailyQuota: false,
      isPlanOrBillingQuota: false,
      isRateLimit: false,
      isTransient: false,
    };
  }

  return {
    status: statusCode || undefined,
    message: candidateMessage.trim() || 'Lỗi xử lý dịch vụ Gemini API.',
    isInvalidKey: false,
    isDailyQuota: false,
    isPlanOrBillingQuota: false,
    isRateLimit: false,
    isTransient,
  };
}

export function parseRetryAfterMs(error: unknown): number {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const seconds = raw.match(/retry(?:\s+in)?\s+(\d+(?:\.\d+)?)\s*s/i);
  return seconds ? Math.min(60_000, Math.max(1_000, Number(seconds[1]) * 1_000)) : 5_000;
}

export function recordProjectFailure(
  scheduler: GeminiQuotaScheduler,
  projectId: string,
  model: string,
  error: unknown,
  disableInvalidProject = true,
  disableUnavailableModel = true,
  disablePlanQuotaModel = false,
): boolean {
  const details = describeGeminiError(error);
  if (details.isRateLimit || details.status === 429) {
    if (details.isDailyQuota) {
      const msUntilReset = getMsUntilNextPacificMidnight();
      scheduler.markModelUnavailable(projectId, model, msUntilReset, 'rpd', details.message);
    } else if (details.isPlanOrBillingQuota && disableUnavailableModel && disablePlanQuotaModel) {
      scheduler.markModelUnavailable(projectId, model, 5 * 60_000, 'unavailable', details.message);
    } else {
      scheduler.markRateLimited(projectId, model, parseRetryAfterMs(error));
    }
    return true;
  }
  if (details.isInvalidKey) {
    if (disableInvalidProject) {
      scheduler.markProjectUnavailable(
        projectId,
        undefined,
        'API key trong Tài nguyên AI không hợp lệ hoặc đã bị vô hiệu hóa (401/403). Vui lòng kiểm tra lại key trong Tài nguyên AI.',
      );
    }
    return true;
  }
  if (/PROXY_GENERATION_DISABLED/i.test(details.message)) {
    return false;
  }
  if (details.status === 404 || /not found for API version|not supported for generateContent|model.{0,40}(not found|unsupported|not available|does not exist)/i.test(details.message)) {
    if (disableUnavailableModel) {
      scheduler.markModelUnavailable(
        projectId,
        model,
        undefined,
        'unavailable',
        `Mô hình ${model} hiện không khả dụng hoặc chưa được hỗ trợ trên API key của bạn (404). Hãy chọn model khác trong Tài nguyên AI.`,
      );
    }
    return true;
  }
  return details.status !== 400;
}

export function recordLiveProjectFailure(
  scheduler: GeminiQuotaScheduler,
  projectId: string,
  error: unknown,
): ReturnType<typeof describeGeminiError> {
  const details = describeGeminiError(error);
  const liveModel = 'gemini-4-live';
  if (details.isInvalidKey) {
    scheduler.markProjectUnavailable(
      projectId,
      undefined,
      'API key trong Tài nguyên AI không hợp lệ hoặc đã bị vô hiệu hóa (401/403). Vui lòng kiểm tra lại key trong Tài nguyên AI.',
    );
  } else if (details.isDailyQuota) {
    scheduler.markModelUnavailable(
      projectId,
      liveModel,
      getMsUntilNextPacificMidnight(),
      'rpd',
      details.message,
    );
  } else if (details.isPlanOrBillingQuota) {
    scheduler.markRateLimited(projectId, liveModel, 60_000);
  } else if (details.isRateLimit || details.status === 429) {
    scheduler.markRateLimited(projectId, liveModel, parseRetryAfterMs(error));
  }
  return details;
}

export function createGeminiSdkClient(apiKey: string, timeoutMs?: number): GoogleGenAI {
  const isNodeServer = typeof window === 'undefined';
  if (isNodeServer) {
    return new GoogleGenAI({
      apiKey,
      httpOptions: {
        ...(timeoutMs ? { timeout: timeoutMs } : {}),
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });
  }
  return new GoogleGenAI({ apiKey });
}

export interface GeminiToolCall {
  id?: string;
  name: string;
  args: Record<string, unknown>;
}

export interface GeminiToolResponse {
  id?: string;
  name: string;
  response: Record<string, unknown>;
}

export class GeminiToolCallsPendingError extends Error {
  calls: GeminiToolCall[];
  modelContent: { role: string; parts: unknown[] };
  contentsUsed: Array<Record<string, unknown>>;
  modelUsed: string;
  projectId: string;

  constructor(params: {
    calls: GeminiToolCall[];
    modelContent: { role: string; parts: unknown[] };
    contentsUsed: Array<Record<string, unknown>>;
    modelUsed: string;
    projectId: string;
  }) {
    super('Gemini requested client tool execution.');
    this.name = 'GeminiToolCallsPendingError';
    this.calls = params.calls;
    this.modelContent = params.modelContent;
    this.contentsUsed = params.contentsUsed;
    this.modelUsed = params.modelUsed;
    this.projectId = params.projectId;
  }
}

export function normalizeGeminiContentsForTurn(rawContents: unknown): Array<Record<string, unknown>> {
  if (typeof rawContents === 'string') {
    return [{ role: 'user', parts: [{ text: rawContents }] }];
  }
  if (Array.isArray(rawContents)) {
    const looksLikeContentTurns =
      rawContents.length > 0 &&
      rawContents.every(
        (item) =>
          Boolean(item) &&
          typeof item === 'object' &&
          'parts' in (item as Record<string, unknown>) &&
          Array.isArray((item as Record<string, unknown>).parts),
      );
    if (looksLikeContentTurns) {
      return rawContents as Array<Record<string, unknown>>;
    }
    return [{ role: 'user', parts: rawContents }];
  }
  if (rawContents && typeof rawContents === 'object') {
    const record = rawContents as Record<string, unknown>;
    if (Array.isArray(record.parts)) {
      return [record];
    }
    return [{ role: 'user', parts: [record] }];
  }
  return [{ role: 'user', parts: [{ text: String(rawContents ?? '') }] }];
}

function normalizeModelFunctionCalls(rawCalls: unknown): GeminiToolCall[] {
  if (!Array.isArray(rawCalls)) return [];
  return rawCalls
    .map((call): GeminiToolCall | null => {
      if (!call || typeof call !== 'object') return null;
      const obj = call as Record<string, unknown>;
      if (typeof obj.name !== 'string' || !obj.name.trim()) return null;
      return {
        ...(typeof obj.id === 'string' && obj.id ? { id: obj.id } : {}),
        name: obj.name.trim(),
        args: obj.args && typeof obj.args === 'object' && !Array.isArray(obj.args)
          ? (obj.args as Record<string, unknown>)
          : {},
      };
    })
    .filter((item): item is GeminiToolCall => item !== null);
}

export interface GeminiAttemptTelemetry {
  model: string;
  projectId: string;
  status: number | 'ok' | 'timeout' | 'error';
  durationMs: number;
  pass?: number;
  attemptInPass?: number;
  thinkingLevel?: string;
  streaming?: boolean;
  ttftMs?: number;
  chunkCount?: number;
  responseChars?: number;
  timeoutBudgetMs?: number;
  remainingTotalMs?: number;
  errorCategory?: string;
  errorName?: string;
  errorMessage?: string;
  backoffMs?: number;
  wasFallback: boolean;
}

export interface UnifiedExecuteOptions {
  task: GeminiTask;
  contents: unknown;
  systemInstruction?: string;
  responseMimeType?: string;
  temperature?: number;
  timeoutMs?: number;
  attemptTimeoutMs?: number;
  onProgress?: (message: string) => void;
  onAttempt?: (attempt: GeminiAttemptTelemetry) => void;
  onFirstChunk?: (info: { model: string; projectId: string; ttftMs: number; firstChunkLength: number }) => void;
  signal?: AbortSignal;
  preferredProjectId?: string;
  preferredModel?: string;
  fallbackModels?: string[];
  responseSchema?: unknown;
  generationConfig?: Record<string, unknown>;
  tools?: unknown[];
  onToolCall?: (calls: GeminiToolCall[]) => Promise<GeminiToolResponse[]>;
  maxToolRounds?: number;
  clientGeminiKeys?: string[];
  requestContext?: GeminiRequestContext;
  requestId?: string;
  onGroundingChunks?: (chunks: unknown) => void;
  maxPoolPasses?: number;
  shouldStopRetrying?: (error: unknown) => boolean;
  skipFailurePenalties?: boolean;
  nonFatal?: boolean;
}

function resolveThinkingConfigForAttempt(
  targetSdkModel: string,
  task: GeminiTask,
  existingConfig: unknown,
  passIndex: number,
  attemptNumber: number,
): { thinkingConfig?: { thinkingLevel: unknown }; thinkingLevelLabel: string } {
  if (existingConfig && typeof existingConfig === 'object' && 'thinkingLevel' in existingConfig) {
    return {
      thinkingConfig: existingConfig as { thinkingLevel: unknown },
      thinkingLevelLabel: String((existingConfig as { thinkingLevel: unknown }).thinkingLevel || 'override'),
    };
  }
  if (!targetSdkModel.includes('gemini-4')) {
    return { thinkingLevelLabel: 'default' };
  }
  const isFirstAttempt = passIndex === 0 && attemptNumber <= 1;
  const level = task === 'analysis' ? (isFirstAttempt ? ThinkingLevel.HIGH : ThinkingLevel.MEDIUM) : ThinkingLevel.LOW;
  return {
    thinkingConfig: { thinkingLevel: level },
    thinkingLevelLabel: String(level),
  };
}

async function callGeminiSingleAttempt(
  apiKey: string,
  model: string,
  projectId: string,
  options: UnifiedExecuteOptions,
  deadline: number,
  minimumAttemptMs: number,
  signal?: AbortSignal,
  passIndex = 0,
  attemptNumber = 1,
): Promise<{ text: string; thinkingLevel: string; calculatedTimeoutMs: number }> {
  if (signal?.aborted) throw buildCallerCancellationError(signal);

  const remainingTime = deadline - Date.now();
  const requestedAttemptTimeout = options.attemptTimeoutMs || getAttemptTimeout(options.task);
  if (remainingTime < minimumAttemptMs) {
    throw buildAttemptTimeoutError(model, Math.max(1_000, remainingTime));
  }

  const calculatedTimeoutMs = Math.min(requestedAttemptTimeout, remainingTime);

  const attemptController = new AbortController();
  let attemptTimedOut = false;
  const cancelAttempt = () => attemptController.abort(buildCallerCancellationError(signal));
  signal?.addEventListener('abort', cancelAttempt, { once: true });
  const attemptTimeout = setTimeout(() => {
    attemptTimedOut = true;
    attemptController.abort(buildAttemptTimeoutError(model, calculatedTimeoutMs));
  }, calculatedTimeoutMs);

  try {
    const targetSdkModel = normalizeModelName(model);
    const ai = createGeminiSdkClient(apiKey, calculatedTimeoutMs);
    const config: Record<string, unknown> = {
      ...options.generationConfig,
      abortSignal: attemptController.signal,
    };
    if (options.tools && options.tools.length > 0 && !config.tools) {
      config.tools = options.tools;
    }
    if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
    if (options.responseMimeType) config.responseMimeType = options.responseMimeType;
    if (options.responseSchema) config.responseSchema = options.responseSchema;
    if (targetSdkModel.includes('flash-lite') && typeof options.temperature === 'number') {
      config.temperature = options.temperature;
    }
    const { thinkingConfig, thinkingLevelLabel } = resolveThinkingConfigForAttempt(
      targetSdkModel,
      options.task,
      config.thinkingConfig,
      passIndex,
      attemptNumber,
    );
    if (!config.thinkingConfig && thinkingConfig) {
      config.thinkingConfig = thinkingConfig;
    }

    const maxToolRounds = options.tools?.length ? (options.maxToolRounds ?? 2) : 0;
    let currentContents: unknown = options.contents;

    for (let toolRound = 0; toolRound <= maxToolRounds; toolRound++) {
      const response = await ai.models.generateContent({
        model: targetSdkModel,
        contents: currentContents as any,
        config,
      });
      if (options.onGroundingChunks) {
        options.onGroundingChunks(response.candidates?.[0]?.groundingMetadata?.groundingChunks);
      }

      const functionCalls = normalizeModelFunctionCalls(response.functionCalls);
      if (functionCalls.length > 0) {
        const rawCandidateContent = response.candidates?.[0]?.content as
          | { role?: string; parts?: unknown[] }
          | undefined;
        const modelContent = {
          role: rawCandidateContent?.role || 'model',
          parts:
            Array.isArray(rawCandidateContent?.parts) && rawCandidateContent.parts.length > 0
              ? rawCandidateContent.parts
              : functionCalls.map((call) => ({
                  functionCall: {
                    ...(call.id ? { id: call.id } : {}),
                    name: call.name,
                    args: call.args,
                  },
                })),
        };
        if (!options.onToolCall || toolRound >= maxToolRounds) {
          throw new GeminiToolCallsPendingError({
            calls: functionCalls,
            modelContent,
            contentsUsed: normalizeGeminiContentsForTurn(currentContents),
            modelUsed: model,
            projectId,
          });
        }
        const toolResponses = await options.onToolCall(functionCalls);
        const functionResponseParts = toolResponses.map((item) => ({
          functionResponse: {
            ...(item.id ? { id: item.id } : {}),
            name: item.name,
            response: item.response,
          },
        }));
        currentContents = [
          ...normalizeGeminiContentsForTurn(currentContents),
          modelContent,
          { role: 'user', parts: functionResponseParts },
        ];
        continue;
      }

      const text = response.text || '';
      if (!text.trim()) throw new Error('Gemini returned an empty response.');
      return { text, thinkingLevel: thinkingLevelLabel, calculatedTimeoutMs };
    }

    throw new Error('Gemini exceeded maximum tool call rounds without final answer.');
  } catch (error) {
    if (error instanceof GeminiToolCallsPendingError) {
      throw error;
    }
    if (signal?.aborted) {
      throw buildCallerCancellationError(signal);
    }
    if (attemptTimedOut) {
      throw buildAttemptTimeoutError(model, calculatedTimeoutMs, error);
    }
    if (
      error instanceof Error &&
      (error.name === 'AbortError' || /signal is aborted without reason/i.test(error.message))
    ) {
      throw buildAttemptTimeoutError(model, calculatedTimeoutMs, error);
    }
    throw error;
  } finally {
    clearTimeout(attemptTimeout);
    signal?.removeEventListener('abort', cancelAttempt);
  }
}

function resolveCandidateModels(options: UnifiedExecuteOptions): string[] {
  const rawPreferred = options.preferredModel
    ? normalizeModelName(options.preferredModel)
    : undefined;
  const defaultTaskModels = TASK_MODELS[options.task]?.length
    ? TASK_MODELS[options.task]
    : ['gemini-3.5-flash-lite'];
  const primaryCandidate = rawPreferred || defaultTaskModels[0];

  if (Array.isArray(options.fallbackModels)) {
    return [
      primaryCandidate,
      ...options.fallbackModels
        .map((m) => normalizeModelName(m))
        .filter((m) => m !== primaryCandidate),
    ];
  }
  if (rawPreferred) {
    return [rawPreferred];
  }
  return [...defaultTaskModels];
}

/**
 * Single unified Gemini orchestrator shared identically by Server (/server.ts)
 * and Standalone APK Client (geminiService.ts).
 * Uses GeminiQuotaScheduler for RPM queueing and provider-confirmed RPD failover,
 * multi-key rotation, cooldowns, invalid-key exclusion, and pool-pass retries.
 */
export async function executeGeminiWithPool(
  options: UnifiedExecuteOptions,
): Promise<{ text: string; modelUsed: string; projectId: string }> {
  const requestStartedAt = Date.now();
  const { projects, scheduler } = options.requestContext
    || getOrCreateSharedGeminiRequestContext(options.clientGeminiKeys);

  const candidateModels = resolveCandidateModels(options);
  const primaryModel = candidateModels[0];
  const totalBudgetMs = options.timeoutMs
    || (options.task === 'digitization' ? GEMINI_TIMEOUTS.ocrTotalMs : GEMINI_TIMEOUTS.analysisTotalMs);
  const deadline = Date.now() + totalBudgetMs;
  const minimumAttemptMs = getMinimumAttemptDuration(options.task, options.attemptTimeoutMs, totalBudgetMs);
  const maxPoolPasses = options.maxPoolPasses ?? 4;
  let lastError: Error | null = null;
  let lastAttemptedModel = primaryModel;
  let allModelsExhaustedDailyQuota = projects.length > 0;

  digitizationLogger.log('info', 'gemini_request_start', 'Bắt đầu tác vụ Gemini.', {
    requestId: options.requestId,
    task: options.task,
    model: primaryModel,
    candidateModels,
    keyCount: projects.length,
    maxPoolPasses,
    timeoutMs: totalBudgetMs,
    attemptTimeoutMs: options.attemptTimeoutMs || getAttemptTimeout(options.task),
    rpmLimit: getModelQuota(primaryModel).rpm,
    schedulerSnapshot: scheduler.getDiagnosticsSnapshot(primaryModel, getModelQuota(primaryModel)),
  });

  modelLoop:
  for (let modelIdx = 0; modelIdx < candidateModels.length; modelIdx++) {
    if (options.signal?.aborted) throw buildCallerCancellationError(options.signal);
    if (Date.now() >= deadline - minimumAttemptMs) break;

    const targetModel = candidateModels[modelIdx];
    lastAttemptedModel = targetModel;
    const quota = getModelQuota(targetModel);
    const dailyQuotaExhaustedProjectIds = new Set<string>();
    const modelWideTransientProjects = new Set<string>();
    let stoppedForCallerFallback = false;
    let escalateToNextModel = false;
    let abortLockedModelOverload = false;

    const remainingFallbackModels = candidateModels.length - 1 - modelIdx;
    const totalRemainingMs = deadline - Date.now();
    const modelBudgetMs =
      remainingFallbackModels > 0
        ? Math.max(
            minimumAttemptMs,
            Math.min(
              totalRemainingMs - Math.min(remainingFallbackModels * minimumAttemptMs, Math.floor(totalRemainingMs * 0.4)),
              Math.floor(totalRemainingMs * 0.55),
            ),
          )
        : totalRemainingMs;
    const modelDeadline = Math.min(deadline, Date.now() + modelBudgetMs);
    const lockedModelOverloadThreshold =
      remainingFallbackModels === 0 && projects.length >= 3 ? Math.min(4, projects.length) : 0;

    if (modelIdx > 0) {
      options.onProgress?.(
        `Mô hình ${candidateModels[modelIdx - 1]} đang bận hoặc quá thời gian; tự động chuyển sang ${targetModel}...`,
      );
      await sleep(Math.min(500, Math.max(100, modelDeadline - Date.now() - minimumAttemptMs)), options.signal);
    }

    for (let pass = 0; pass < maxPoolPasses; pass++) {
      if (options.signal?.aborted) throw buildCallerCancellationError(options.signal);
      if (Date.now() >= modelDeadline - minimumAttemptMs) break;

      const attemptedProjectIds = new Set<string>();
      let sawRetryableFailureInPass = false;
      let sawAbortForFallback = false;
      let consecutive503Count = 0;

      while (
        new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size < projects.length &&
        Date.now() < modelDeadline - minimumAttemptMs
      ) {
        if (options.signal?.aborted) throw buildCallerCancellationError(options.signal);

        const remainingAcquireMs = Math.max(1, modelDeadline - Date.now() - minimumAttemptMs);
        const acquireTimeoutMs = remainingAcquireMs;
        const excludedProjectIds = new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]);

        let lease: Awaited<ReturnType<GeminiQuotaScheduler['acquire']>>;
        try {
          lease = await scheduler.acquire(
            options.task,
            targetModel,
            quota,
            excludedProjectIds,
            acquireTimeoutMs,
            options.preferredProjectId && !attemptedProjectIds.has(options.preferredProjectId)
              ? options.preferredProjectId
              : undefined,
            options.signal,
          );
        } catch (err) {
          if (isRequestCancelledError(err, options.signal)) throw err;
          if (!lastError) {
            lastError = err instanceof Error ? err : new Error(String(err));
          }
          const errInfo = getRawErrorText(err);
          digitizationLogger.log('warn', 'gemini_slot_wait_failed', `Không cấp được slot gọi Gemini: ${errInfo.errorMessage}`, {
            requestId: options.requestId,
            task: options.task,
            model: targetModel,
            pass: pass + 1,
            status: describeGeminiError(err).status,
            errorName: errInfo.errorName,
            errorMessage: errInfo.errorMessage,
            schedulerSnapshot: scheduler.getDiagnosticsSnapshot(targetModel, quota, excludedProjectIds),
          });
          break;
        }

        const { project } = lease;
        attemptedProjectIds.add(project.id);
        const attemptInPass = attemptedProjectIds.size;
        const attemptStartedAt = Date.now();
        const remainingTimeAtStart = Math.max(0, modelDeadline - attemptStartedAt);
        const calculatedTimeoutMs = Math.min(
          options.attemptTimeoutMs || getAttemptTimeout(options.task),
          remainingTimeAtStart,
        );
        const { thinkingLevelLabel } = resolveThinkingConfigForAttempt(
          normalizeModelName(targetModel),
          options.task,
          options.generationConfig?.thinkingConfig,
          pass,
          attemptInPass,
        );
        let refundRpm = false;
        digitizationLogger.log('info', 'gemini_attempt_start', 'Bắt đầu gọi Gemini provider.', {
          requestId: options.requestId,
          task: options.task,
          model: targetModel,
          projectId: project.id,
          pass: pass + 1,
          attempt: attemptInPass,
          poolSize: projects.length,
          thinkingLevel: thinkingLevelLabel,
          calculatedTimeoutMs,
          remainingBudgetMs: remainingTimeAtStart,
          streaming: false,
        });

        let shouldDelay503Ms = 0;
        try {
          options.onProgress?.(`Đang xử lý bằng ${targetModel} (${project.id})`);
          const { text } = await callGeminiSingleAttempt(
            project.apiKey,
            targetModel,
            project.id,
            options,
            modelDeadline,
            minimumAttemptMs,
            options.signal,
            pass,
            attemptInPass,
          );
          const attemptDurationMs = Date.now() - attemptStartedAt;
          const remainingAfter = Math.max(0, modelDeadline - Date.now());
          options.onAttempt?.({
            model: targetModel,
            projectId: project.id,
            status: 'ok',
            durationMs: attemptDurationMs,
            pass: pass + 1,
            attemptInPass,
            thinkingLevel: thinkingLevelLabel,
            streaming: false,
            responseChars: text.length,
            timeoutBudgetMs: calculatedTimeoutMs,
            remainingTotalMs: remainingAfter,
            wasFallback: modelIdx > 0,
          });
          digitizationLogger.log(
            'info',
            'gemini_attempt_complete',
            'Gemini provider trả kết quả thành công.',
            {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: project.id,
              pass: pass + 1,
              attempt: attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              responseChars: text.length,
              remainingBudgetMs: remainingAfter,
              durationMs: attemptDurationMs,
            },
            attemptDurationMs,
          );
          digitizationLogger.log(
            'info',
            'gemini_request_complete',
            'Tác vụ Gemini hoàn tất.',
            {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: project.id,
              pass: pass + 1,
              thinkingLevel: thinkingLevelLabel,
              responseChars: text.length,
              durationMs: Date.now() - requestStartedAt,
            },
            Date.now() - requestStartedAt,
          );
          return { text, modelUsed: targetModel, projectId: project.id };
        } catch (error) {
          if (error instanceof GeminiToolCallsPendingError) {
            throw error;
          }
          if (isCallerCancellation(error, options.signal)) {
            refundRpm = true;
            digitizationLogger.log('warn', 'gemini_attempt_cancelled', 'Đã hủy lần gọi Gemini.', {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: project.id,
              pass: pass + 1,
              attempt: attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              durationMs: Date.now() - attemptStartedAt,
            });
            throw options.signal?.aborted ? buildCallerCancellationError(options.signal) : error;
          }
          refundRpm = isNetworkOrTimeoutBeforeProvider(error);
          const details = describeGeminiError(error);
          const errInfo = getRawErrorText(error);
          const errCategory = getErrorCategory(details);
          const attemptDurationMs = Date.now() - attemptStartedAt;
          const remainingAfter = Math.max(0, modelDeadline - Date.now());
          lastError =
            error instanceof Error
              ? error
              : Object.assign(new Error(details.message), {
                  status: details.status,
                  cause: error,
                });

          const stopForFallback = options.shouldStopRetrying?.(error) === true;
          if (details.isDailyQuota) {
            dailyQuotaExhaustedProjectIds.add(project.id);
            const msUntilReset = getMsUntilNextPacificMidnight();
            scheduler.markModelUnavailable(project.id, targetModel, msUntilReset, 'rpd', details.message);
          }
          if (stopForFallback && !details.isDailyQuota) {
            sawAbortForFallback = true;
            stoppedForCallerFallback = true;
          } else if (!options.skipFailurePenalties) {
            const shouldRetry = recordProjectFailure(
              scheduler,
              project.id,
              targetModel,
              error,
              true,
              options.task !== 'digitization' || candidateModels.length > 1,
              candidateModels.length > 1,
            );
            if (details.isTransient) {
              if (!isNetworkOrTimeoutBeforeProvider(error)) {
                scheduler.markProjectCooldown(project.id, GEMINI_TIMEOUTS.projectCooldownMs);
              }
              sawRetryableFailureInPass = true;
            } else if (details.isRateLimit && !details.isDailyQuota && !details.isPlanOrBillingQuota) {
              sawRetryableFailureInPass = true;
            }

            if (!shouldRetry) {
              options.onAttempt?.({
                model: targetModel,
                projectId: project.id,
                status: details.status || 'error',
                durationMs: attemptDurationMs,
                pass: pass + 1,
                attemptInPass,
                thinkingLevel: thinkingLevelLabel,
                streaming: false,
                timeoutBudgetMs: calculatedTimeoutMs,
                remainingTotalMs: remainingAfter,
                errorCategory: errCategory,
                errorName: errInfo.errorName,
                errorMessage: errInfo.errorMessage,
                wasFallback: modelIdx > 0,
              });
              throw lastError;
            }
          }

          if (
            remainingFallbackModels > 0 &&
            projects.length >= 2 &&
            !stopForFallback &&
            (details.status === 503 || details.status === 504)
          ) {
            modelWideTransientProjects.add(project.id);
            if (modelWideTransientProjects.size >= 2) {
              escalateToNextModel = true;
            }
          }

          if (
            remainingFallbackModels === 0 &&
            lockedModelOverloadThreshold > 0 &&
            !stopForFallback &&
            details.status === 503
          ) {
            modelWideTransientProjects.add(project.id);
            if (modelWideTransientProjects.size >= lockedModelOverloadThreshold) {
              abortLockedModelOverload = true;
            }
          }

          if (details.status === 503 && !stopForFallback && !escalateToNextModel && !abortLockedModelOverload) {
            consecutive503Count += 1;
            const remainingProjectsInPass =
              projects.length - new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size;
            if (remainingProjectsInPass > 0) {
              const baseDelay = Math.min(1_500, 450 + (consecutive503Count - 1) * 350);
              const jitter = Math.floor(Math.random() * 250);
              const maxAffordable = Math.max(0, modelDeadline - Date.now() - minimumAttemptMs - 250);
              shouldDelay503Ms = Math.min(1_500, baseDelay + jitter, maxAffordable);
            }
          } else {
            consecutive503Count = 0;
          }

          options.onAttempt?.({
            model: targetModel,
            projectId: project.id,
            status: details.status === 504 ? 'timeout' : (details.status || 'error'),
            durationMs: attemptDurationMs,
            pass: pass + 1,
            attemptInPass,
            thinkingLevel: thinkingLevelLabel,
            streaming: false,
            timeoutBudgetMs: calculatedTimeoutMs,
            remainingTotalMs: remainingAfter,
            errorCategory: errCategory,
            errorName: errInfo.errorName,
            errorMessage: errInfo.errorMessage,
            ...(shouldDelay503Ms >= 150 ? { backoffMs: shouldDelay503Ms } : {}),
            wasFallback: modelIdx > 0,
          });

          digitizationLogger.log(
            'warn',
            'gemini_attempt_error',
            `Gemini provider thất bại (${project.id}): ${errInfo.errorMessage}`,
            {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: project.id,
              pass: pass + 1,
              attempt: attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              calculatedTimeoutMs,
              remainingBudgetMs: remainingAfter,
              status: details.status,
              errorName: errInfo.errorName,
              errorMessage: errInfo.errorMessage,
              errorCategory: errCategory,
              durationMs: attemptDurationMs,
            },
            attemptDurationMs,
          );

          if (escalateToNextModel) {
            digitizationLogger.log(
              'warn',
              'gemini_model_fallback_escalated',
              `Mô hình ${targetModel} liên tiếp gặp sự cố (${details.status}) trên ${modelWideTransientProjects.size} key; chuyển sớm sang mô hình dự phòng ${candidateModels[modelIdx + 1]}.`,
              {
                requestId: options.requestId,
                task: options.task,
                failedModel: targetModel,
                nextModel: candidateModels[modelIdx + 1],
                affectedProjectIds: Array.from(modelWideTransientProjects),
                remainingTotalMs: Math.max(0, deadline - Date.now()),
              },
            );
            break;
          }

          if (abortLockedModelOverload) {
            digitizationLogger.log(
              'warn',
              'gemini_model_overload_abort',
              `Mô hình ${targetModel} liên tiếp báo quá tải (503) trên ${modelWideTransientProjects.size} API key; dừng thử sớm để tránh chờ lâu.`,
              {
                requestId: options.requestId,
                task: options.task,
                model: targetModel,
                affectedProjectIds: Array.from(modelWideTransientProjects),
                remainingTotalMs: Math.max(0, deadline - Date.now()),
              },
            );
            options.onProgress?.(`Mô hình ${targetModel} đang quá tải diện rộng (503); đã dừng thử sớm.`);
            break;
          }

          options.onProgress?.(`${project.id} gặp sự cố; tự động chuyển sang key khả dụng kế tiếp...`);
        } finally {
          lease.release({ refundRpm });
        }

        if (shouldDelay503Ms >= 150) {
          await sleep(shouldDelay503Ms, options.signal);
        }
      }

      const skippedKeysInPass = Math.max(
        0,
        projects.length - new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size,
      );
      if (skippedKeysInPass > 0 && Date.now() >= modelDeadline - minimumAttemptMs) {
        digitizationLogger.log('warn', 'gemini_deadline_reached', `Hết ngân sách thời gian ở lượt ${pass + 1}/${maxPoolPasses}; còn ${skippedKeysInPass}/${projects.length} key chưa thử.`, {
          requestId: options.requestId,
          task: options.task,
          model: targetModel,
          pass: pass + 1,
          attemptedKeysCount: attemptedProjectIds.size,
          skippedKeysCount: skippedKeysInPass,
          remainingBudgetMs: Math.max(0, modelDeadline - Date.now()),
        });
      }

      if (
        abortLockedModelOverload ||
        escalateToNextModel ||
        sawAbortForFallback ||
        !sawRetryableFailureInPass ||
        pass >= maxPoolPasses - 1 ||
        Date.now() >= modelDeadline - minimumAttemptMs
      ) {
        break;
      }

      const backoffMs = Math.min(
        Math.pow(2, pass + 1) * 1_500,
        10_000,
        Math.max(1_000, modelDeadline - Date.now() - minimumAttemptMs),
      );
      options.onProgress?.(`Tất cả API key đều đang bận; thử lại lượt ${pass + 2}/${maxPoolPasses} sau ${Math.ceil(backoffMs / 1000)}s...`);
      await sleep(backoffMs, options.signal);
    }

    if (dailyQuotaExhaustedProjectIds.size !== projects.length) {
      allModelsExhaustedDailyQuota = false;
    }

    if (stoppedForCallerFallback) {
      break modelLoop;
    }
  }

  if (projects.length > 0 && allModelsExhaustedDailyQuota) {
    const error = new Error(`All configured Gemini API keys have exhausted daily quota for ${lastAttemptedModel}.`);
    digitizationLogger.log(
      'warn',
      'gemini_request_failed',
      'Tất cả key Gemini đều báo hết quota ngày (RPD) từ Gemini API.',
      {
        requestId: options.requestId,
        task: options.task,
        model: lastAttemptedModel,
        keyCount: projects.length,
        durationMs: Date.now() - requestStartedAt,
        status: 429,
        errorCategory: 'daily_quota',
        errorMessage: error.message,
      },
    );
    throw error;
  }
  const finalError = lastError || new Error(`Đã hết thời gian chờ xử lý cho mô hình ${lastAttemptedModel}. Vui lòng thử lại sau.`);
  const finalDetails = describeGeminiError(finalError);
  const finalErrInfo = getRawErrorText(finalError);
  digitizationLogger.log(
    options.nonFatal || finalDetails.isTransient || finalDetails.isRateLimit || finalDetails.status === 429
      ? 'warn'
      : 'error',
    'gemini_request_failed',
    `Tác vụ Gemini thất bại: ${finalErrInfo.errorMessage}`,
    {
      requestId: options.requestId,
      task: options.task,
      model: lastAttemptedModel,
      keyCount: projects.length,
      durationMs: Date.now() - requestStartedAt,
      status: finalDetails.status,
      errorName: finalErrInfo.errorName,
      errorMessage: finalErrInfo.errorMessage,
      errorCategory: getErrorCategory(finalDetails),
      schedulerSnapshot: scheduler.getDiagnosticsSnapshot(lastAttemptedModel, getModelQuota(lastAttemptedModel)),
    },
  );
  throw finalError;
}

export async function executeGeminiStreamWithPool(
  options: UnifiedExecuteOptions,
  onChunk: (chunk: string, modelUsed: string) => void,
): Promise<{ text: string; modelUsed: string; projectId: string }> {
  const requestStartedAt = Date.now();
  const { projects, scheduler } = options.requestContext
    || getOrCreateSharedGeminiRequestContext(options.clientGeminiKeys);

  const candidateModels = resolveCandidateModels(options);
  const primaryModel = candidateModels[0];
  const totalBudgetMs = options.timeoutMs || GEMINI_TIMEOUTS.analysisTotalMs;
  const deadline = Date.now() + totalBudgetMs;
  const minimumAttemptMs = getMinimumAttemptDuration(options.task, options.attemptTimeoutMs, totalBudgetMs);
  const maxPoolPasses = options.maxPoolPasses ?? 4;
  let lastError: Error | null = null;
  let lastAttemptedModel = primaryModel;
  let allModelsExhaustedDailyQuota = projects.length > 0;

  digitizationLogger.log('info', 'gemini_stream_start', 'Bắt đầu luồng Gemini.', {
    requestId: options.requestId,
    task: options.task,
    model: primaryModel,
    candidateModels,
    keyCount: projects.length,
    maxPoolPasses,
    timeoutMs: totalBudgetMs,
    attemptTimeoutMs: options.attemptTimeoutMs || getAttemptTimeout(options.task),
    rpmLimit: getModelQuota(primaryModel).rpm,
    schedulerSnapshot: scheduler.getDiagnosticsSnapshot(primaryModel, getModelQuota(primaryModel)),
  });

  for (let modelIdx = 0; modelIdx < candidateModels.length; modelIdx++) {
    if (options.signal?.aborted) throw new Error('Gemini stream was cancelled.');
    if (Date.now() >= deadline - minimumAttemptMs) break;

    const targetModel = candidateModels[modelIdx];
    lastAttemptedModel = targetModel;
    const quota = getModelQuota(targetModel);
    const dailyQuotaExhaustedProjectIds = new Set<string>();
    const modelWideTransientProjects = new Set<string>();
    let escalateToNextModel = false;
    let abortLockedModelOverload = false;

    const remainingFallbackModels = candidateModels.length - 1 - modelIdx;
    const totalRemainingMs = deadline - Date.now();
    const modelBudgetMs =
      remainingFallbackModels > 0
        ? Math.max(
            minimumAttemptMs,
            Math.min(
              totalRemainingMs - Math.min(remainingFallbackModels * minimumAttemptMs, Math.floor(totalRemainingMs * 0.4)),
              Math.floor(totalRemainingMs * 0.55),
            ),
          )
        : totalRemainingMs;
    const modelDeadline = Math.min(deadline, Date.now() + modelBudgetMs);
    const lockedModelOverloadThreshold =
      remainingFallbackModels === 0 && projects.length >= 3 ? Math.min(4, projects.length) : 0;

    if (modelIdx > 0) {
      await sleep(Math.min(300, Math.max(50, modelDeadline - Date.now() - minimumAttemptMs)), options.signal);
    }

    for (let pass = 0; pass < maxPoolPasses; pass++) {
      if (options.signal?.aborted) throw new Error('Gemini stream was cancelled.');
      if (Date.now() >= modelDeadline - minimumAttemptMs) break;

      const attemptedProjectIds = new Set<string>();
      let sawRetryableFailureInPass = false;

      while (
        new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size < projects.length &&
        Date.now() < modelDeadline - minimumAttemptMs
      ) {
        if (options.signal?.aborted) throw new Error('Gemini stream was cancelled.');

        const remainingAcquireMs = Math.max(1, modelDeadline - Date.now() - minimumAttemptMs);
        const streamAcquireTimeoutMs = remainingAcquireMs;
        const excludedProjectIds = new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]);

        let lease: Awaited<ReturnType<GeminiQuotaScheduler['acquire']>>;
        try {
          lease = await scheduler.acquire(
            options.task,
            targetModel,
            quota,
            excludedProjectIds,
            streamAcquireTimeoutMs,
            undefined,
            options.signal,
          );
        } catch (error) {
          if (isRequestCancelledError(error, options.signal)) throw error;
          if (!lastError) {
            lastError = error instanceof Error ? error : new Error(String(error));
          }
          const errInfo = getRawErrorText(error);
          digitizationLogger.log('warn', 'gemini_stream_slot_wait_failed', `Không cấp được slot gọi Gemini stream: ${errInfo.errorMessage}`, {
            requestId: options.requestId,
            task: options.task,
            model: targetModel,
            pass: pass + 1,
            status: describeGeminiError(error).status,
            errorName: errInfo.errorName,
            errorMessage: errInfo.errorMessage,
            schedulerSnapshot: scheduler.getDiagnosticsSnapshot(targetModel, quota, excludedProjectIds),
          });
          break;
        }

        attemptedProjectIds.add(lease.project.id);
        const attemptInPass = attemptedProjectIds.size;
        const attemptStartedAt = Date.now();
        const remainingTime = Math.max(1_000, modelDeadline - attemptStartedAt);
        const requestedAttemptTimeout = options.attemptTimeoutMs || getAttemptTimeout(options.task);
        const calculatedTimeoutMs = Math.min(requestedAttemptTimeout, remainingTime);
        const targetSdkModel = normalizeModelName(targetModel);
        const { thinkingConfig, thinkingLevelLabel } = resolveThinkingConfigForAttempt(
          targetSdkModel,
          options.task,
          options.generationConfig?.thinkingConfig,
          pass,
          attemptInPass,
        );

        digitizationLogger.log('info', 'gemini_stream_attempt_start', 'Bắt đầu lần gọi Gemini dạng stream.', {
          requestId: options.requestId,
          task: options.task,
          model: targetModel,
          projectId: lease.project.id,
          pass: pass + 1,
          attempt: attemptInPass,
          poolSize: projects.length,
          thinkingLevel: thinkingLevelLabel,
          calculatedTimeoutMs,
          remainingBudgetMs: remainingTime,
          streaming: true,
        });

        const attemptController = new AbortController();
        let attemptTimedOut = false;
        const cancelAttempt = () => attemptController.abort(buildCallerCancellationError(options.signal));
        options.signal?.addEventListener('abort', cancelAttempt, { once: true });

        let attemptTimeout: ReturnType<typeof setTimeout> | undefined;
        const armAttemptIdleTimer = (waitMs: number) => {
          if (attemptTimeout) clearTimeout(attemptTimeout);
          const boundedWaitMs = Math.max(1_000, Math.min(waitMs, Math.max(1_000, modelDeadline - Date.now())));
          attemptTimeout = setTimeout(() => {
            attemptTimedOut = true;
            attemptController.abort(buildAttemptTimeoutError(targetModel, boundedWaitMs));
          }, boundedWaitMs);
        };
        armAttemptIdleTimer(calculatedTimeoutMs);

        let hasOutput = false;
        let fullText = '';
        let chunkCount = 0;
        let ttftMs: number | undefined;
        let refundRpm = false;
        let shouldDelay503Ms = 0;

        try {
          options.onProgress?.(`Đang xử lý luồng ${targetModel} (${lease.project.id})`);
          const ai = createGeminiSdkClient(lease.project.apiKey, Math.max(calculatedTimeoutMs, remainingTime));
          const config: Record<string, unknown> = {
            ...options.generationConfig,
            abortSignal: attemptController.signal,
          };
          if (options.tools && options.tools.length > 0 && !config.tools) {
            config.tools = options.tools;
          }
          if (options.systemInstruction) config.systemInstruction = options.systemInstruction;
          if (options.responseMimeType) config.responseMimeType = options.responseMimeType;
          if (options.responseSchema) config.responseSchema = options.responseSchema;
          if (targetSdkModel.includes('flash-lite') && typeof options.temperature === 'number') {
            config.temperature = options.temperature;
          }
          if (!config.thinkingConfig && thinkingConfig) {
            config.thinkingConfig = thinkingConfig;
          }

          const maxToolRounds = options.tools?.length ? (options.maxToolRounds ?? 2) : 0;
          let currentContents: unknown = options.contents;

          for (let toolRound = 0; toolRound <= maxToolRounds; toolRound++) {
            const streamResult = await ai.models.generateContentStream({
              model: targetSdkModel,
              contents: currentContents as any,
              config,
            });

            const collectedModelParts: unknown[] = [];
            const collectedCalls: GeminiToolCall[] = [];

            for await (const chunk of streamResult) {
              if (options.signal?.aborted) throw buildCallerCancellationError(options.signal);
              if (attemptTimedOut) throw buildAttemptTimeoutError(targetModel, calculatedTimeoutMs);
              if (attemptController.signal.aborted) throw buildAttemptTimeoutError(targetModel, calculatedTimeoutMs);

              const chunkParts = (chunk.candidates?.[0]?.content as { parts?: unknown[] } | undefined)?.parts;
              if (Array.isArray(chunkParts) && chunkParts.length > 0) {
                collectedModelParts.push(...chunkParts);
              }
              const chunkCalls = normalizeModelFunctionCalls((chunk as { functionCalls?: unknown }).functionCalls);
              if (chunkCalls.length > 0) {
                collectedCalls.push(...chunkCalls);
              }

              const piece = chunk.text || '';
              if (piece) {
                chunkCount += 1;
                if (!hasOutput) {
                  hasOutput = true;
                  ttftMs = Date.now() - attemptStartedAt;
                  options.onFirstChunk?.({
                    model: targetModel,
                    projectId: lease.project.id,
                    ttftMs,
                    firstChunkLength: piece.length,
                  });
                  digitizationLogger.log('info', 'gemini_stream_first_chunk', `Nhận chunk đầu tiên từ ${targetModel} (${lease.project.id}) sau ${ttftMs}ms.`, {
                    requestId: options.requestId,
                    task: options.task,
                    model: targetModel,
                    projectId: lease.project.id,
                    pass: pass + 1,
                    attempt: attemptInPass,
                    thinkingLevel: thinkingLevelLabel,
                    ttftMs,
                    firstChunkLength: piece.length,
                  }, ttftMs);
                }
                // Once stream chunks arrive, keep an idle guard between chunks rather than aborting active generation mid-JSON
                armAttemptIdleTimer(Math.min(45_000, Math.max(15_000, calculatedTimeoutMs)));
                fullText += piece;
                onChunk(piece, targetModel);
              }
            }

            if (collectedCalls.length > 0) {
              const modelContent = {
                role: 'model',
                parts:
                  collectedModelParts.length > 0
                    ? collectedModelParts
                    : collectedCalls.map((call) => ({
                        functionCall: {
                          ...(call.id ? { id: call.id } : {}),
                          name: call.name,
                          args: call.args,
                        },
                      })),
              };
              if (!options.onToolCall || toolRound >= maxToolRounds) {
                throw new GeminiToolCallsPendingError({
                  calls: collectedCalls,
                  modelContent,
                  contentsUsed: normalizeGeminiContentsForTurn(currentContents),
                  modelUsed: targetModel,
                  projectId: lease.project.id,
                });
              }
              const toolResponses = await options.onToolCall(collectedCalls);
              const functionResponseParts = toolResponses.map((item) => ({
                functionResponse: {
                  ...(item.id ? { id: item.id } : {}),
                  name: item.name,
                  response: item.response,
                },
              }));
              currentContents = [
                ...normalizeGeminiContentsForTurn(currentContents),
                modelContent,
                { role: 'user', parts: functionResponseParts },
              ];
              continue;
            }

            if (!hasOutput) throw new Error('Gemini returned an empty stream.');
            const attemptDurationMs = Date.now() - attemptStartedAt;
            const remainingAfter = Math.max(0, modelDeadline - Date.now());
            options.onAttempt?.({
              model: targetModel,
              projectId: lease.project.id,
              status: 'ok',
              durationMs: attemptDurationMs,
              pass: pass + 1,
              attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              streaming: true,
              ttftMs,
              chunkCount,
              responseChars: fullText.length,
              timeoutBudgetMs: calculatedTimeoutMs,
              remainingTotalMs: remainingAfter,
              wasFallback: modelIdx > 0,
            });
            digitizationLogger.log(
              'info',
              'gemini_stream_attempt_complete',
              'Gemini stream hoàn tất.',
              {
                requestId: options.requestId,
                task: options.task,
                model: targetModel,
                projectId: lease.project.id,
                pass: pass + 1,
                attempt: attemptInPass,
                thinkingLevel: thinkingLevelLabel,
                ttftMs,
                chunkCount,
                responseChars: fullText.length,
                remainingBudgetMs: remainingAfter,
                durationMs: attemptDurationMs,
              },
              attemptDurationMs,
            );
            digitizationLogger.log(
              'info',
              'gemini_stream_complete',
              'Luồng Gemini hoàn tất.',
              {
                requestId: options.requestId,
                task: options.task,
                model: targetModel,
                projectId: lease.project.id,
                pass: pass + 1,
                thinkingLevel: thinkingLevelLabel,
                ttftMs,
                chunkCount,
                responseChars: fullText.length,
                durationMs: Date.now() - requestStartedAt,
              },
              Date.now() - requestStartedAt,
            );
            return { text: fullText, modelUsed: targetModel, projectId: lease.project.id };
          }
          throw new Error('Gemini exceeded maximum tool call rounds without final stream answer.');
        } catch (rawError) {
          if (rawError instanceof GeminiToolCallsPendingError) {
            throw rawError;
          }
          const error =
            !options.signal?.aborted &&
            (attemptTimedOut || (
              rawError instanceof Error &&
              (rawError.name === 'AbortError' || /signal is aborted without reason/i.test(rawError.message))
            ))
              ? buildAttemptTimeoutError(targetModel, calculatedTimeoutMs, rawError)
              : rawError;
          if (isCallerCancellation(error, options.signal)) {
            refundRpm = true;
            digitizationLogger.log('warn', 'gemini_stream_cancelled', 'Đã hủy luồng Gemini.', {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: lease.project.id,
              pass: pass + 1,
              attempt: attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              chunkCount,
              durationMs: Date.now() - attemptStartedAt,
            });
            throw options.signal?.aborted ? buildCallerCancellationError(options.signal) : error;
          }
          refundRpm = !hasOutput && isNetworkOrTimeoutBeforeProvider(error);
          const details = describeGeminiError(error);
          const errInfo = getRawErrorText(error);
          const errCategory = getErrorCategory(details);
          const attemptDurationMs = Date.now() - attemptStartedAt;
          const remainingAfter = Math.max(0, modelDeadline - Date.now());
          lastError =
            error instanceof Error
              ? error
              : Object.assign(new Error(details.message), {
                  status: details.status,
                  cause: error,
                });
          const shouldRetry = options.skipFailurePenalties
            ? true
            : recordProjectFailure(
                scheduler,
                lease.project.id,
                targetModel,
                error,
                true,
                candidateModels.length > 1 || options.task !== 'digitization',
                candidateModels.length > 1,
              );
          if (details.isDailyQuota) {
            dailyQuotaExhaustedProjectIds.add(lease.project.id);
          } else if (details.isTransient) {
            if (!isNetworkOrTimeoutBeforeProvider(error)) {
              scheduler.markProjectCooldown(lease.project.id, GEMINI_TIMEOUTS.projectCooldownMs);
            }
            sawRetryableFailureInPass = true;
          } else if (details.isRateLimit && !details.isPlanOrBillingQuota) {
            sawRetryableFailureInPass = true;
          }

          if (
            remainingFallbackModels > 0 &&
            projects.length >= 2 &&
            !hasOutput &&
            (details.status === 503 || details.status === 504)
          ) {
            modelWideTransientProjects.add(lease.project.id);
            if (modelWideTransientProjects.size >= 2) {
              escalateToNextModel = true;
            }
          }

          if (
            remainingFallbackModels === 0 &&
            lockedModelOverloadThreshold > 0 &&
            !hasOutput &&
            details.status === 503
          ) {
            modelWideTransientProjects.add(lease.project.id);
            if (modelWideTransientProjects.size >= lockedModelOverloadThreshold) {
              abortLockedModelOverload = true;
            }
          }

          if (details.status === 503 && !hasOutput && !escalateToNextModel && !abortLockedModelOverload) {
            const remainingProjectsInPass =
              projects.length - new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size;
            if (remainingProjectsInPass > 0) {
              const maxAffordable = Math.max(0, modelDeadline - Date.now() - minimumAttemptMs - 250);
              shouldDelay503Ms = Math.min(1_000, 450 + Math.floor(Math.random() * 250), maxAffordable);
            }
          }

          options.onAttempt?.({
            model: targetModel,
            projectId: lease.project.id,
            status: details.status === 504 ? 'timeout' : (details.status || 'error'),
            durationMs: attemptDurationMs,
            pass: pass + 1,
            attemptInPass,
            thinkingLevel: thinkingLevelLabel,
            streaming: true,
            ...(ttftMs !== undefined ? { ttftMs } : {}),
            chunkCount,
            responseChars: fullText.length,
            timeoutBudgetMs: calculatedTimeoutMs,
            remainingTotalMs: remainingAfter,
            errorCategory: errCategory,
            errorName: errInfo.errorName,
            errorMessage: errInfo.errorMessage,
            ...(shouldDelay503Ms >= 150 ? { backoffMs: shouldDelay503Ms } : {}),
            wasFallback: modelIdx > 0,
          });

          digitizationLogger.log(
            'warn',
            'gemini_stream_attempt_error',
            `Lần gọi Gemini dạng stream thất bại (${lease.project.id}): ${errInfo.errorMessage}`,
            {
              requestId: options.requestId,
              task: options.task,
              model: targetModel,
              projectId: lease.project.id,
              pass: pass + 1,
              attempt: attemptInPass,
              thinkingLevel: thinkingLevelLabel,
              calculatedTimeoutMs,
              remainingBudgetMs: remainingAfter,
              status: details.status,
              errorName: errInfo.errorName,
              errorMessage: errInfo.errorMessage,
              errorCategory: errCategory,
              hasOutput,
              chunkCount,
              responseChars: fullText.length,
              durationMs: attemptDurationMs,
            },
            attemptDurationMs,
          );
          if (hasOutput) throw lastError;
          if (!shouldRetry) throw lastError;
          if (escalateToNextModel) break;
          if (abortLockedModelOverload) {
            digitizationLogger.log(
              'warn',
              'gemini_stream_model_overload_abort',
              `Mô hình ${targetModel} liên tiếp báo quá tải (503) trên ${modelWideTransientProjects.size} API key; dừng stream sớm để tránh chờ lâu.`,
              {
                requestId: options.requestId,
                task: options.task,
                model: targetModel,
                affectedProjectIds: Array.from(modelWideTransientProjects),
                remainingTotalMs: Math.max(0, deadline - Date.now()),
              },
            );
            options.onProgress?.(`Mô hình ${targetModel} đang quá tải diện rộng (503); đã dừng thử sớm.`);
            break;
          }
          options.onProgress?.(`${lease.project.id} gặp sự cố; tự động chuyển sang key khả dụng kế tiếp...`);
        } finally {
          if (attemptTimeout) clearTimeout(attemptTimeout);
          options.signal?.removeEventListener('abort', cancelAttempt);
          lease.release({ refundRpm });
        }

        if (shouldDelay503Ms >= 150) {
          await sleep(shouldDelay503Ms, options.signal);
        }
      }

      const skippedKeysInPass = Math.max(
        0,
        projects.length - new Set([...attemptedProjectIds, ...dailyQuotaExhaustedProjectIds]).size,
      );
      if (skippedKeysInPass > 0 && Date.now() >= modelDeadline - minimumAttemptMs) {
        digitizationLogger.log('warn', 'gemini_stream_deadline_reached', `Hết ngân sách thời gian stream ở lượt ${pass + 1}/${maxPoolPasses}; còn ${skippedKeysInPass}/${projects.length} key chưa thử.`, {
          requestId: options.requestId,
          task: options.task,
          model: targetModel,
          pass: pass + 1,
          attemptedKeysCount: attemptedProjectIds.size,
          skippedKeysCount: skippedKeysInPass,
          remainingBudgetMs: Math.max(0, modelDeadline - Date.now()),
        });
      }

      if (
        abortLockedModelOverload ||
        escalateToNextModel ||
        !sawRetryableFailureInPass ||
        pass >= maxPoolPasses - 1 ||
        Date.now() >= modelDeadline - minimumAttemptMs
      ) {
        break;
      }

      const backoffMs = Math.min(
        Math.pow(2, pass + 1) * 1_500,
        10_000,
        Math.max(1_000, modelDeadline - Date.now() - minimumAttemptMs),
      );
      options.onProgress?.(`Tất cả API key đều đang bận; thử lại lượt ${pass + 2}/${maxPoolPasses} sau ${Math.ceil(backoffMs / 1000)}s...`);
      await sleep(backoffMs, options.signal);
    }

    if (dailyQuotaExhaustedProjectIds.size !== projects.length) {
      allModelsExhaustedDailyQuota = false;
    }
  }

  if (projects.length > 0 && allModelsExhaustedDailyQuota) {
    const error = new Error(`All configured Gemini API keys have exhausted daily quota for ${lastAttemptedModel}.`);
    digitizationLogger.log('warn', 'gemini_stream_failed', 'Tất cả key Gemini đều báo hết quota ngày (RPD) từ Gemini API.', {
      requestId: options.requestId,
      task: options.task,
      model: lastAttemptedModel,
      keyCount: projects.length,
      durationMs: Date.now() - requestStartedAt,
      status: 429,
      errorCategory: 'daily_quota',
      errorMessage: error.message,
    });
    throw error;
  }
  const finalError = lastError || new Error('Đã hết thời gian chờ phản hồi từ trợ lý Gemini. Vui lòng thử lại sau.');
  const finalDetails = describeGeminiError(finalError);
  const finalErrInfo = getRawErrorText(finalError);
  digitizationLogger.log(
    options.nonFatal || finalDetails.isTransient || finalDetails.isRateLimit || finalDetails.status === 429
      ? 'warn'
      : 'error',
    'gemini_stream_failed',
    `Luồng Gemini thất bại: ${finalErrInfo.errorMessage}`,
    {
      requestId: options.requestId,
      task: options.task,
      model: lastAttemptedModel,
      keyCount: projects.length,
      durationMs: Date.now() - requestStartedAt,
      status: finalDetails.status,
      errorName: finalErrInfo.errorName,
      errorMessage: finalErrInfo.errorMessage,
      errorCategory: getErrorCategory(finalDetails),
      schedulerSnapshot: scheduler.getDiagnosticsSnapshot(lastAttemptedModel, getModelQuota(lastAttemptedModel)),
    },
  );
  throw finalError;
}

/**
 * Shared medical Google Search grounding step used by BOTH server and standalone APK client.
 * Strips PII from the query, retrieves medical sources via Google Search, filters strictly
 * to approved medical domains, and gracefully returns empty citations on non-abort search failure
 * so assistant answers from the patient profile are never blocked.
 */
export async function researchHealthQuestionWithPool(
  question: string,
  memberName: string,
  options: {
    clientGeminiKeys?: string[];
    requestContext?: GeminiRequestContext;
    requestId?: string;
    signal?: AbortSignal;
    extraMemberNames?: string[];
    history?: HealthAssistantHistoryMessage[];
  } = {},
): Promise<HealthAssistantResearch> {
  const searchQuery = createMedicalSearchQuery(
    question,
    memberName,
    options.extraMemberNames,
    options.history,
  );
  if (!searchQuery) return { summary: null, citations: [] };

  let requestContext = options.requestContext;
  if (!requestContext && options.clientGeminiKeys?.length) {
    requestContext = getOrCreateSharedGeminiRequestContext(options.clientGeminiKeys);
  }
  if (
    requestContext?.searchGroundingCooldownUntil &&
    Date.now() < requestContext.searchGroundingCooldownUntil
  ) {
    return { summary: null, citations: [] };
  }

  let groundingChunks: unknown;
  try {
    const { text } = await executeGeminiWithPool({
      task: 'assistant',
      fallbackModels: [],
      contents: [
        {
          text: `Tìm thông tin y khoa, hướng dẫn lâm sàng, hoạt chất/nhóm thuốc tham khảo, liều tham khảo, lưu ý an toàn và chăm sóc sức khỏe đáng tin cậy về chủ đề sau: ${searchQuery}`,
        },
      ],
      systemInstruction: HEALTH_RESEARCH_SYSTEM_INSTRUCTION,
      generationConfig: { tools: [{ googleSearch: {} }] },
      clientGeminiKeys: options.clientGeminiKeys?.length ? [options.clientGeminiKeys[0]] : undefined,
      requestContext,
      requestId: options.requestId,
      signal: options.signal,
      maxPoolPasses: 1,
      timeoutMs: 8_000,
      attemptTimeoutMs: 7_000,
      skipFailurePenalties: true,
      nonFatal: true,
      onGroundingChunks: (chunks) => {
        groundingChunks = chunks;
      },
    });
    return buildHealthResearchCitations(groundingChunks, text);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const details = describeGeminiError(error);
    const errInfo = getRawErrorText(error);
    if (
      requestContext &&
      (details.isRateLimit || details.isInvalidKey || details.status === 429 || details.status === 403 || details.status === 404)
    ) {
      requestContext.searchGroundingCooldownUntil = Date.now() + 15 * 60_000;
    }
    digitizationLogger.log(
      'warn',
      'assistant-research',
      `Tìm kiếm nguồn y khoa trực tuyến tạm thời không khả dụng (${details.status || 'search'}): ${errInfo.errorMessage}; tiếp tục trả lời từ hồ sơ sức khỏe.`,
      {
        requestId: options.requestId,
        status: details.status,
        errorName: errInfo.errorName,
        errorMessage: errInfo.errorMessage,
      },
    );
    return { summary: null, citations: [] };
  }
}

export async function testGeminiApiKeyDirect(
  apiKey: string,
  timeoutMs = 15_000,
): Promise<{ valid: boolean; workingModel: string; quotaExhausted?: boolean; error?: string }> {
  const cleanKey = apiKey.trim();
  const candidateModels = [...TASK_MODELS.assistant];
  const primaryModel = candidateModels[0];
  const startedAt = Date.now();
  digitizationLogger.log('info', 'gemini_key_test_start', 'Bắt đầu kiểm tra Gemini API key.', {
    task: 'key_test',
    model: primaryModel,
    candidateModels,
  });
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('Kiểm tra API key bị quá thời gian chờ.')), timeoutMs);
  let lastError: unknown;
  let lastModelAttempted = primaryModel;
  let sawQuotaExhausted = false;

  try {
    const ai = createGeminiSdkClient(cleanKey, timeoutMs);
    for (const modelUsed of candidateModels) {
      if (controller.signal.aborted) {
        throw controller.signal.reason instanceof Error
          ? controller.signal.reason
          : new Error('Kiểm tra API key bị quá thời gian chờ.');
      }
      lastModelAttempted = modelUsed;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          await ai.models.generateContent({
            model: modelUsed,
            contents: 'OK',
            config: { maxOutputTokens: 16, abortSignal: controller.signal },
          });
          digitizationLogger.log('info', 'gemini_key_test_complete', 'Gemini API key kiểm tra thành công.', {
            task: 'key_test',
            model: modelUsed,
            attempt: attempt + 1,
            durationMs: Date.now() - startedAt,
          }, Date.now() - startedAt);
          return { valid: true, workingModel: modelUsed };
        } catch (err) {
          lastError = err;
          const details = describeGeminiError(err);
          if (details.isTransient && attempt === 0 && !controller.signal.aborted) {
            await sleep(1_000, controller.signal);
            continue;
          }
          if (details.isInvalidKey || details.status === 400 || controller.signal.aborted) {
            throw err;
          }
          if (details.isRateLimit || details.status === 429) {
            sawQuotaExhausted = true;
            break;
          }
          if (details.status === 404 || /not found for API version|model.{0,40}(not found|unsupported|not available)/i.test(details.message)) {
            break;
          }
          throw err;
        }
      }
    }
    throw lastError || new Error('Không tìm thấy mô hình khả dụng cho API key.');
  } catch (err) {
    const details = describeGeminiError(err);
    const errInfo = getRawErrorText(err);
    digitizationLogger.log(
      details.isTransient || details.isRateLimit || details.status === 429 || sawQuotaExhausted ? 'warn' : 'error',
      'gemini_key_test_failed',
      `Gemini API key kiểm tra thất bại: ${errInfo.errorMessage}`,
      {
        task: 'key_test',
        model: lastModelAttempted,
        status: details.status,
        errorName: errInfo.errorName,
        errorMessage: errInfo.errorMessage,
        errorCategory: getErrorCategory(details),
        durationMs: Date.now() - startedAt,
      },
      Date.now() - startedAt,
    );
    if (sawQuotaExhausted || details.isRateLimit || details.status === 429) {
      return { valid: true, workingModel: primaryModel, quotaExhausted: true };
    }
    return { valid: false, workingModel: lastModelAttempted, error: details.message };
  } finally {
    clearTimeout(timer);
  }
}
