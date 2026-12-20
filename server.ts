import express, { NextFunction, Request, Response } from 'express';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { WebSocket, WebSocketServer } from 'ws';
import { randomUUID } from 'node:crypto';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const firebaseConfig = JSON.parse(fs.readFileSync(path.join(__dirname, './firebase-applet-config.json'), 'utf8'));
import {
  clearSharedGeminiRequestContext,
  getOrCreateSharedGeminiRequestContext,
  normalizeGeminiKeysInput,
} from './src/utils/geminiRequestContext.ts';
import { GeminiRequestAdmission } from './src/utils/geminiRequestAdmission.ts';
import {
  describeGeminiError,
  executeGeminiStreamWithPool,
  executeGeminiWithPool,
  GEMINI_TIMEOUTS,
  GeminiToolCallsPendingError,
  getModelQuota,
  getTaskQuota,
  recordLiveProjectFailure,
  researchHealthQuestionWithPool,
  TASK_MODELS,
  testGeminiApiKeyDirect,
} from './src/utils/geminiUnifiedExecutor.ts';
import {
  DEFAULT_SUMMARY_MODEL,
  normalizeAnalysisModelId,
  normalizeModelName,
  normalizeSummaryModelId,
} from './src/utils/geminiModels.ts';
import {
  buildComprehensiveAnalysisPrompt,
  buildRefinePrompt,
  buildSummarizePrompt,
  COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA,
  createHealthAssistantPrompt,
  HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
  HEALTH_CHAT_TOOL_DECLARATIONS,
  normalizeComprehensiveAnalysisPayload,
  SUMMARIZE_RESPONSE_SCHEMA,
  type AssistantDetailLevel,
  type AssistantFamilyMemberPromptContext,
} from './src/utils/healthAiPrompts.ts';
import { runUnifiedHealthDocumentOcr } from './src/utils/healthDocumentOcrRunner.ts';
import {
  FALLBACK_MAX_BATCH_PAGES,
  PdfPageBatchError,
  WHOLE_PDF_MAX_PAGES,
} from './src/utils/pdfPageBatches.ts';
import { cleanExtractedJson } from './src/utils/healthDocumentExtraction.ts';
import { digitizationLogger } from './src/utils/digitizationLogger.ts';
import { aiTraceStore } from './src/utils/aiTraceLogger.ts';
import { redactPublicServerLogs } from './src/utils/publicServerLogs.ts';
import { parseRobustJson } from './src/utils/healthRecordService.ts';
import {
  createMedicalSearchQuery,
  normalizeHealthAssistantHistory,
  type HealthAssistantHistoryMessage,
} from './src/utils/healthAssistantContext.ts';
import {
  buildHealthVoiceSystemInstruction,
  DEFAULT_GEMINI_LIVE_VOICE_NAME,
  GEMINI_LIVE_VOICE_MODEL,
  HEALTH_VOICE_TOOL_DECLARATIONS,
  resolveValidatedLiveVoiceName,
} from './src/utils/healthVoiceAssistant.ts';
import { resolveFirebaseRequestIdentity } from './src/utils/serverGeminiAuth.ts';

const isProd = process.env.NODE_ENV === 'production';

// Live API (BidiGenerateContent) requires v1beta; reuse cached v1beta clients per key at module scope.
const liveAiClientPool = new Map<string, GoogleGenAI>();
function getLiveGeminiClient(apiKey: string): GoogleGenAI {
  const existing = liveAiClientPool.get(apiKey);
  if (existing) return existing;
  const client = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
  liveAiClientPool.set(apiKey, client);
  return client;
}

if (process.env.GEMINI_API_KEY?.trim()) {
  getLiveGeminiClient(process.env.GEMINI_API_KEY.trim());
}

interface PendingLiveVoiceSession {
  uid: string;
  keys: string[];
  memberName: string;
  extraMemberNames: string[];
  history: HealthAssistantHistoryMessage[];
  systemInstruction: string;
  createdAt: number;
}

const pendingLiveVoiceSessions = new Map<string, PendingLiveVoiceSession>();
const LIVE_SESSION_HANDSHAKE_TTL_MS = 60_000;

function pruneExpiredLiveVoiceSessions(now = Date.now()): void {
  for (const [token, entry] of pendingLiveVoiceSessions.entries()) {
    if (now - entry.createdAt > LIVE_SESSION_HANDSHAKE_TTL_MS) {
      pendingLiveVoiceSessions.delete(token);
    }
  }
}

function getPort(): number {
  const portArgIndex = process.argv.indexOf('--port');
  if (portArgIndex !== -1 && process.argv[portArgIndex + 1]) {
    const parsed = parseInt(process.argv[portArgIndex + 1], 10);
    if (!isNaN(parsed) && parsed > 0) return parsed;
  }
  return Number(process.env.PORT) || 3000;
}

const PORT = getPort();
const MAX_DOCUMENT_BYTES = 30 * 1024 * 1024;
const MAX_BASE64_CHARS = Math.ceil(MAX_DOCUMENT_BYTES / 3) * 4;
const geminiRequestAdmission = new GeminiRequestAdmission(6, 12);

async function verifyFirebaseIdToken(idToken: string): Promise<string | null> {
  try {
    const response = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseConfig.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(2_000),
      },
    );
    if (response.status === 400 || response.status === 401 || response.status === 403) return null;
    if (!response.ok) return null;
    const result = await response.json() as {
      users?: Array<{ localId?: string; disabled?: boolean }>;
    };
    const user = result.users?.[0];
    return user?.localId && !user.disabled ? user.localId : null;
  } catch {
    return null;
  }
}

function writeSse(res: Response, data: Record<string, unknown>): void {
  if (!res.destroyed && !res.writableEnded) {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  }
}

function parseJsonSafely(text: string): Record<string, unknown> {
  try {
    const parsed = parseRobustJson(text);
    return cleanExtractedJson(parsed);
  } catch (error) {
    digitizationLogger.log('error', 'server-parser', 'Lỗi parse JSON an toàn');
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function getServerEnvGeminiKeys(): string[] {
  const raw = [process.env.GEMINI_API_KEY, process.env.GEMINI_API_KEYS]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(',');
  return raw ? normalizeGeminiKeysInput([raw]) : [];
}

function resolveServerGeminiKeys(clientGeminiKeys: unknown): string[] {
  const clientKeys = normalizeGeminiKeysInput(clientGeminiKeys);
  const serverEnvKeys = getServerEnvGeminiKeys();
  return Array.from(new Set([...clientKeys, ...serverEnvKeys]));
}

function normalizeServerFamilyContexts(raw: unknown): AssistantFamilyMemberPromptContext[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .flatMap((item): AssistantFamilyMemberPromptContext[] => {
      if (!isRecord(item) || !isRecord(item.member) || typeof item.member.name !== 'string') return [];
      const memberName = item.member.name.trim().slice(0, 120);
      if (!memberName) return [];
      return [{
        memberName,
        role: typeof item.member.role === 'string' ? item.member.role.slice(0, 40) : undefined,
        birthDate: typeof item.member.birthDate === 'string' ? item.member.birthDate.slice(0, 32) : undefined,
        gender: typeof item.member.gender === 'string' ? item.member.gender.slice(0, 20) : undefined,
        profile: isRecord(item.profile) ? item.profile : {},
      }];
    })
    .slice(0, 5);
}

function getGeminiRequestSignal(res: Response): AbortSignal | undefined {
  return res.locals.geminiAbortSignal as AbortSignal | undefined;
}

function getGeminiRequestId(res: Response): string | undefined {
  return res.locals.requestId as string | undefined;
}

function toHttpErrorStatus(status?: number): number {
  return typeof status === 'number' && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : 500;
}

function logServerRouteError(
  endpoint: string,
  res: Response,
  error: unknown,
  status?: number,
  extra?: Record<string, unknown>,
): void {
  const errorName = error instanceof Error ? error.name : 'UnknownError';
  const errorMessage = error instanceof Error ? error.message : String(error ?? 'Unknown error');
  const details = describeGeminiError(error);
  const isTransientUpstream =
    details.isTransient ||
    status === 429 ||
    status === 502 ||
    status === 503 ||
    status === 504;
  digitizationLogger.log(
    isTransientUpstream ? 'warn' : 'error',
    'api_http_error',
    `Server route lỗi tại ${endpoint}: ${errorMessage}`,
    {
      requestId: getGeminiRequestId(res),
      endpoint,
      status,
      errorName,
      errorMessage,
      ...(extra || {}),
    },
    undefined,
    'server',
  );
}

async function startServer() {
  const app = express();
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.header('Origin');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.vary('Origin');
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Accept, X-Requested-With, X-Request-Id');
    res.setHeader('Access-Control-Max-Age', '86400');

    if (req.method === 'OPTIONS') {
      res.sendStatus(204);
      return;
    }
    next();
  });

  app.get('/api/gemini/status', (_req: Request, res: Response) => {
    const hasServerEnvKeys = getServerEnvGeminiKeys().length > 0;
    res.json({
      status: 'ok',
      keySource: hasServerEnvKeys ? 'server-env-and-workspace' : 'workspace-ai-resources',
      hasServerEnvKeys,
      requiresWorkspaceKeys: !hasServerEnvKeys,
      supportedTasks: Object.keys(TASK_MODELS),
      taskModels: TASK_MODELS,
      quotasPerProject: {
        digitization: getTaskQuota('digitization'),
        summary: getTaskQuota('summary'),
        analysis: getTaskQuota('analysis'),
        assistant: getTaskQuota('assistant'),
        refinement: getTaskQuota('refinement'),
      },
      modelQuotas: {
        'gemini-3.5-flash-lite': getModelQuota('gemini-3.5-flash-lite'),
        'gemini-helium': getModelQuota('gemini-helium'),
        'gemini-4-hydrogen': getModelQuota('gemini-4-hydrogen'),
      },
      ocr: {
        strategy: 'whole-pdf-first-with-context-chunk-fallback',
        wholePdfMaxPages: WHOLE_PDF_MAX_PAGES,
        fallbackMaxBatchPages: FALLBACK_MAX_BATCH_PAGES,
        failedKeyCooldownMs: GEMINI_TIMEOUTS.projectCooldownMs,
        primaryModel: TASK_MODELS.digitization[0],
        fallbackModels: TASK_MODELS.digitization.slice(1),
        automaticModelFailover: TASK_MODELS.digitization.length > 1,
      },
      architecture: 'unified-gemini-orchestrator',
    });
  });

  app.use('/api/gemini', async (req: Request, res: Response, next) => {
    req.setTimeout(300_000);
    res.setTimeout(300_000);
    if (req.path === '/status' || req.path === '/digitization-logs') {
      next();
      return;
    }

    const requestStartedAt = Date.now();
    const requestedId = req.header('X-Request-Id') || '';
    const requestId = /^[a-zA-Z0-9._:-]{1,100}$/.test(requestedId) ? requestedId : randomUUID();
    res.setHeader('X-Request-Id', requestId);
    res.locals.requestId = requestId;
    digitizationLogger.log('info', 'api_http_received', 'Backend nhận yêu cầu Gemini.', {
      requestId,
      method: req.method,
      endpoint: req.path,
    }, undefined, 'server');

    const identity = await resolveFirebaseRequestIdentity(
      req.header('Authorization') || '',
      verifyFirebaseIdToken,
    );
    if ('error' in identity) {
      digitizationLogger.log('warn', 'api_http_unauthorized', 'Yêu cầu Gemini bị từ chối do không xác thực được Firebase.', {
        requestId,
        endpoint: req.path,
        reason: identity.error,
      }, Date.now() - requestStartedAt, 'server');
      res.status(401).json({
        error: identity.error === 'missing'
          ? 'Cần đăng nhập để truy cập dịch vụ AI.'
          : 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn. Vui lòng đăng nhập lại.',
      });
      return;
    }
    const uid = identity.uid;

    const admissionAbort = new AbortController();
    const abortQueuedRequest = () => admissionAbort.abort(new Error('Client disconnected.'));
    req.once('aborted', abortQueuedRequest);
    res.once('close', abortQueuedRequest);
    let admissionTimedOut = false;
    const admissionTimer = setTimeout(() => {
      admissionTimedOut = true;
      admissionAbort.abort(new Error('Timed out waiting for a Gemini request slot.'));
    }, 120_000);
    let releaseAdmission: (() => void) | undefined;
    try {
      releaseAdmission = await geminiRequestAdmission.acquire(uid, admissionAbort.signal);
    } catch (error) {
      clearTimeout(admissionTimer);
      req.removeListener('aborted', abortQueuedRequest);
      res.removeListener('close', abortQueuedRequest);
      const queueIsFull = error instanceof Error && error.message.includes('queue is full');
      if (res.destroyed || res.writableEnded || (admissionAbort.signal.aborted && !admissionTimedOut)) return;
      digitizationLogger.log(
        'warn',
        'api_http_rejected',
        'Yêu cầu Gemini bị từ chối tại admission queue.',
        {
          requestId,
          endpoint: req.path,
          status: 429,
          reason: queueIsFull ? 'queue_full' : 'queue_timeout',
          durationMs: Date.now() - requestStartedAt,
        },
        Date.now() - requestStartedAt,
        'server',
      );
      res.setHeader('Retry-After', '10');
      res.status(429).json({
        error: queueIsFull
          ? 'Máy chủ AI đang có nhiều tác vụ. Yêu cầu chưa được xếp hàng; vui lòng thử lại sau ít giây.'
          : 'Đang chờ quá lâu để xử lý yêu cầu AI. Vui lòng thử lại sau.',
      });
      return;
    }
    clearTimeout(admissionTimer);
    req.removeListener('aborted', abortQueuedRequest);
    res.removeListener('close', abortQueuedRequest);
    if (admissionAbort.signal.aborted) {
      releaseAdmission();
      return;
    }
    let admissionReleased = false;
    const releaseOnce = () => {
      if (admissionReleased) return;
      admissionReleased = true;
      releaseAdmission?.();
    };
    const abortActiveRequest = () => {
      if (!res.writableEnded) admissionAbort.abort(new Error('Client disconnected.'));
    };
    digitizationLogger.log('info', 'api_http_admitted', 'Yêu cầu Gemini được nhận vào xử lý.', {
      requestId,
      endpoint: req.path,
      queueWaitMs: Date.now() - requestStartedAt,
    }, Date.now() - requestStartedAt, 'server');
    res.once('finish', () => {
      digitizationLogger.log('info', 'api_http_complete', 'Backend hoàn tất yêu cầu Gemini.', {
        requestId,
        endpoint: req.path,
        status: res.statusCode,
        durationMs: Date.now() - requestStartedAt,
      }, Date.now() - requestStartedAt, 'server');
      releaseOnce();
    });
    res.once('close', () => {
      if (!res.writableEnded) {
        abortActiveRequest();
        digitizationLogger.log('warn', 'api_http_disconnected', 'Client ngắt kết nối khi tác vụ Gemini đang chạy.', {
          requestId,
          endpoint: req.path,
          durationMs: Date.now() - requestStartedAt,
        }, Date.now() - requestStartedAt, 'server');
      }
      releaseOnce();
    });
    res.locals.firebaseUid = uid;
    res.locals.geminiAbortSignal = admissionAbort.signal;
    next();
  });

  app.get('/api/gemini/digitization-logs', (_req: Request, res: Response) => {
    res.json({
      success: true,
      logs: redactPublicServerLogs(digitizationLogger.getLogs()),
      traces: aiTraceStore.getRecentTraces(),
    });
  });

  app.use(express.json({ limit: '44mb' }));

  // 1. Kiểm tra API key qua unified helper
  app.post('/api/gemini/test-key', async (req: Request, res: Response) => {
    const { key } = req.body;
    const cleanKey = typeof key === 'string' ? key.trim() : '';
    if (!cleanKey) {
      res.status(400).json({ error: 'API key không được để trống.' });
      return;
    }
    const result = await testGeminiApiKeyDirect(cleanKey);
    if (result.valid) {
      clearSharedGeminiRequestContext();
      res.json({
        valid: true,
        modelUsed: result.workingModel,
        workingModel: result.workingModel,
        ...(result.quotaExhausted ? { quotaExhausted: true } : {}),
      });
      return;
    }
    logServerRouteError('/api/gemini/test-key', res, new Error(result.error || 'Key không hợp lệ.'), 400);
    res.status(400).json({ error: result.error || 'Key không hợp lệ.' });
  });

  app.post('/api/gemini/reset-scheduler', (_req: Request, res: Response) => {
    clearSharedGeminiRequestContext();
    res.json({ success: true });
  });

  // 1.5. Proxy Endpoint cho generateContent
  app.post('/api/gemini/generate-content', async (req: Request, res: Response) => {
    try {
      const { model, contents, config } = req.body;
      if (typeof model !== 'string' || !model.trim() || contents === undefined) {
        res.status(400).json({ error: 'Thiếu model hoặc nội dung cần gửi tới Gemini.' });
        return;
      }
      const { text, modelUsed } = await executeGeminiWithPool({
        task: 'assistant',
        contents,
        requestId: getGeminiRequestId(res),
        preferredModel: normalizeModelName(model, TASK_MODELS.assistant[0]),
        generationConfig: isRecord(config) ? config : undefined,
        timeoutMs: 60_000,
        signal: getGeminiRequestSignal(res),
        clientGeminiKeys: resolveServerGeminiKeys(req.body.clientGeminiKeys),
      });
      res.json({ success: true, text, modelUsed });
    } catch (err) {
      const details = describeGeminiError(err);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/generate-content', res, err, httpStatus);
      res.status(httpStatus).json({ error: details.message || 'Lỗi khi gọi Gemini API.' });
    }
  });

  // 2. Trích xuất tài liệu (Whole-PDF first OCR + context-preserving chunk fallback)
  app.post('/api/gemini/extract-health-event', async (req: Request, res: Response) => {
    digitizationLogger.log('info', 'request', 'Bắt đầu yêu cầu số hóa tài liệu', { memberId: req.body.member?.id });
    let extractionTimeout: ReturnType<typeof setTimeout> | undefined;
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let modelAbortController: AbortController | undefined;
    try {
      const { base64Data, mimeType, member, isAutoDetect } = req.body;
      if (typeof base64Data !== 'string' || base64Data.length === 0) {
        res.status(400).json({ error: 'Thiếu dữ liệu tệp đính kèm (base64).' });
        return;
      }
      if (
        base64Data.length > MAX_BASE64_CHARS ||
        base64Data.length % 4 !== 0 ||
        !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Data) ||
        Buffer.byteLength(base64Data, 'base64') > MAX_DOCUMENT_BYTES
      ) {
        res.status(413).json({ error: 'Tệp vượt quá giới hạn 30 MB hoặc có dữ liệu mã hóa không hợp lệ.' });
        return;
      }
      if (
        mimeType !== 'application/pdf' &&
        !(typeof mimeType === 'string' && /^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(mimeType))
      ) {
        res.status(415).json({ error: 'Chỉ hỗ trợ tài liệu PDF hoặc ảnh JPEG, PNG, WebP, GIF, HEIC, HEIF.' });
        return;
      }

      const effectiveMime = mimeType || 'application/pdf';
      const fileNameStr = typeof req.body.fileName === 'string' ? req.body.fileName : 'Không rõ tên tệp';
      const requestContext = getOrCreateSharedGeminiRequestContext(resolveServerGeminiKeys(req.body.clientGeminiKeys));

      if (req.body.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        modelAbortController = new AbortController();
        heartbeat = setInterval(() => {
          writeSse(res, {
            type: 'progress',
            message: 'AI đang phân tích toàn bộ tài liệu...',
          });
        }, 8_000);
        res.on('close', () => {
          if (!res.writableEnded) modelAbortController?.abort(new Error('Client disconnected.'));
          if (heartbeat) clearInterval(heartbeat);
        });
        extractionTimeout = setTimeout(
          () => modelAbortController?.abort(new Error('Tài liệu vượt quá thời gian OCR tối đa 10 phút.')),
          GEMINI_TIMEOUTS.ocrTotalMs,
        );

        const result = await runUnifiedHealthDocumentOcr({
          base64Data,
          mimeType: effectiveMime,
          fileName: fileNameStr,
          memberName: member?.name,
          memberBirthDate: member?.birthDate,
          isAutoDetect: Boolean(isAutoDetect),
          requestContext,
          requestId: getGeminiRequestId(res),
          signal: modelAbortController.signal,
          interBatchDelayMs: 2_000,
          onPlanReady: ({ mode, totalPages }) => {
            writeSse(res, {
              type: 'progress',
              progressPercent: 46,
              message: mode === 'whole_file'
                ? `Đang gửi nguyên tệp (${totalPages} trang) để giữ trọn ngữ cảnh...`
                : `Đang xử lý tài liệu lớn (${totalPages} trang)...`,
              totalPages,
            });
          },
          onBatchComplete: ({ completed, totalBatches, extracted, modelUsed, batch, totalPages }) => {
            const pageRange = batch.firstPage === batch.lastPage ? `trang ${batch.firstPage}` : `các trang ${batch.firstPage}-${batch.lastPage}`;
            writeSse(res, {
              type: 'progress',
              progressPercent: Math.min(92, 48 + Math.floor((completed / totalBatches) * 44)),
              message: totalBatches === 1
                ? `AI (${modelUsed}) đang tổng hợp kết quả y tế (${totalPages}/${totalPages} trang)...`
                : `AI (${modelUsed}) đang bóc tách ${pageRange} (Đã xong ${batch.lastPage}/${totalPages} trang)...`,
              currentPage: batch.firstPage,
              processedPages: batch.lastPage,
              totalPages,
              extracted,
              modelUsed,
            });
          },
          onProgress: (msg) => writeSse(res, { type: 'progress', message: msg || 'AI đang xử lý tài liệu...' }),
        });

        writeSse(res, {
          type: 'complete',
          extracted: result.extracted,
          modelUsed: result.modelUsed,
          processedPages: result.processedPages,
          totalPages: result.totalPages,
        });
        if (heartbeat) clearInterval(heartbeat);
        if (extractionTimeout) clearTimeout(extractionTimeout);
        res.end();
        return;
      }

      const result = await runUnifiedHealthDocumentOcr({
        base64Data,
        mimeType: effectiveMime,
        fileName: fileNameStr,
        memberName: member?.name,
        memberBirthDate: member?.birthDate,
        isAutoDetect: Boolean(isAutoDetect),
        requestContext,
        requestId: getGeminiRequestId(res),
        signal: getGeminiRequestSignal(res),
        interBatchDelayMs: 2_000,
      });
      res.json({
        success: true,
        extracted: result.extracted,
        modelUsed: result.modelUsed,
        processedPages: result.processedPages,
        totalPages: result.totalPages,
      });
    } catch (error) {
      if (heartbeat) clearInterval(heartbeat);
      if (extractionTimeout) clearTimeout(extractionTimeout);
      if (error instanceof PdfPageBatchError) {
        logServerRouteError('/api/gemini/extract-health-event', res, error, 400);
        if (res.headersSent) {
          writeSse(res, { type: 'error', error: error.message });
          res.end();
        } else {
          res.status(400).json({ error: error.message });
        }
        return;
      }
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/extract-health-event', res, error, httpStatus);
      if (res.headersSent) {
        writeSse(res, { type: 'error', error: details.message });
        res.end();
      } else {
        res.status(httpStatus).json({ error: details.message });
      }
    }
  });

  // 3. Chuẩn hóa & sắp xếp thông minh
  app.post('/api/gemini/refine-and-organize', async (req: Request, res: Response) => {
    try {
      const { member, events } = req.body;
      if (!Array.isArray(events) || events.length === 0) {
        res.json({
          success: true,
          organizedTimeline: [],
          refinementNotes: ['Chưa có sự kiện y tế nào để hiệu chỉnh.'],
        });
        return;
      }

      const memberName = member?.name || 'Thành viên';
      const { text, modelUsed } = await executeGeminiWithPool({
        task: 'refinement',
        contents: [{ text: buildRefinePrompt(memberName, events) }],
        requestId: getGeminiRequestId(res),
        responseMimeType: 'application/json',
        signal: getGeminiRequestSignal(res),
        clientGeminiKeys: resolveServerGeminiKeys(req.body.clientGeminiKeys),
      });

      const parsed = parseJsonSafely(text) as {
        organizedEvents?: unknown[];
        refinementNotes?: string[];
      };
      res.json({
        success: true,
        organizedTimeline: Array.isArray(parsed.organizedEvents) ? parsed.organizedEvents : events,
        refinementNotes: Array.isArray(parsed.refinementNotes) ? parsed.refinementNotes : ['Đã chuẩn hóa dữ liệu.'],
        modelUsed,
      });
    } catch (error) {
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/refine-and-organize', res, error, httpStatus);
      res.status(httpStatus).json({ error: details.message });
    }
  });

  // 4. Tóm tắt hồ sơ sức khỏe
  app.post('/api/gemini/summarize', async (req: Request, res: Response) => {
    try {
      const { member, profile } = req.body;
      const memberName = member?.name || 'Thành viên';

      const lockedSummaryModel =
        (typeof req.body.model === 'string' && req.body.model.trim()
          ? normalizeSummaryModelId(req.body.model) || normalizeModelName(req.body.model, DEFAULT_SUMMARY_MODEL)
          : undefined) || DEFAULT_SUMMARY_MODEL;

      const { text, modelUsed } = await executeGeminiWithPool({
        task: 'summary',
        contents: [{ text: buildSummarizePrompt(memberName, member, profile) }],
        requestId: getGeminiRequestId(res),
        responseMimeType: 'application/json',
        responseSchema: SUMMARIZE_RESPONSE_SCHEMA,
        preferredModel: lockedSummaryModel,
        fallbackModels: [],
        maxPoolPasses: 2,
        signal: getGeminiRequestSignal(res),
        clientGeminiKeys: resolveServerGeminiKeys(req.body.clientGeminiKeys),
      });

      const parsed = parseJsonSafely(text) as { summary?: string };
      res.json({ success: true, summary: parsed.summary || text, modelUsed });
    } catch (error) {
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/summarize', res, error, httpStatus);
      res.status(httpStatus).json({ error: details.message });
    }
  });

  // 5. Phân tích chuyên sâu 4 lớp y khoa
  app.post('/api/gemini/analyze-comprehensive', async (req: Request, res: Response) => {
    let heartbeat: ReturnType<typeof setInterval> | undefined;
    let analysisTimeout: ReturnType<typeof setTimeout> | undefined;
    let streamController: AbortController | undefined;
    try {
      const { member, profile } = req.body;
      const memberName = member?.name || 'Thành viên';
      digitizationLogger.log('info', 'analysis', 'Bắt đầu phân tích chuyên sâu', {
        requestId: getGeminiRequestId(res),
        memberId: member?.id,
        eventCount: profile?.timeline?.length,
      }, undefined, 'server');

      const requestedModel =
        normalizeAnalysisModelId(req.body.model) || TASK_MODELS.analysis[0];
      const fallbackModels: string[] = [];

      let signal = getGeminiRequestSignal(res);
      if (req.body.stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        streamController = new AbortController();
        const requestSignal = signal;
        if (requestSignal) {
          if (requestSignal.aborted) {
            streamController.abort(requestSignal.reason || new Error('Client disconnected.'));
          } else {
            requestSignal.addEventListener(
              'abort',
              () => streamController?.abort(requestSignal.reason || new Error('Client disconnected.')),
              { once: true },
            );
          }
        }
        signal = streamController.signal;
        writeSse(res, {
          type: 'progress',
          message: `Đang phân tích 4 lớp y khoa bằng ${requestedModel}...`,
        });
        heartbeat = setInterval(() => {
          writeSse(res, {
            type: 'progress',
            message: `AI (${requestedModel}) đang tiếp tục phân tích chuyên sâu...`,
          });
        }, 8_000);
        analysisTimeout = setTimeout(
          () => streamController?.abort(new Error('Yêu cầu phân tích chuyên sâu vượt quá thời gian chờ tối đa.')),
          GEMINI_TIMEOUTS.analysisTotalMs + 5_000,
        );
        res.on('close', () => {
          if (!res.writableEnded) streamController?.abort(new Error('Client disconnected.'));
          if (heartbeat) clearInterval(heartbeat);
          if (analysisTimeout) clearTimeout(analysisTimeout);
        });
      }

      const promptText = buildComprehensiveAnalysisPrompt(memberName, member, profile);
      if (req.body.stream || res.headersSent) {
        writeSse(res, {
          type: 'meta',
          promptCharacterCount: promptText.length,
        });
      }

      const executorOptions = {
        task: 'analysis' as const,
        contents: [{ text: promptText }],
        requestId: getGeminiRequestId(res),
        responseMimeType: 'application/json',
        responseSchema: COMPREHENSIVE_ANALYSIS_RESPONSE_SCHEMA,
        preferredModel: requestedModel,
        fallbackModels,
        maxPoolPasses: 2,
        attemptTimeoutMs: GEMINI_TIMEOUTS.analysisAttemptMs,
        timeoutMs: GEMINI_TIMEOUTS.analysisTotalMs,
        signal,
        clientGeminiKeys: resolveServerGeminiKeys(req.body.clientGeminiKeys),
        onProgress: (message: string) => {
          if (req.body.stream || res.headersSent) {
            writeSse(res, { type: 'progress', message });
          }
        },
        onAttempt: (attempt: unknown) => {
          if (req.body.stream || res.headersSent) {
            writeSse(res, { type: 'attempt', attempt });
          }
        },
        onFirstChunk: (info: { model: string; projectId: string; ttftMs: number; firstChunkLength: number }) => {
          if (req.body.stream || res.headersSent) {
            writeSse(res, { type: 'first_chunk', info });
          }
        },
      };
      const { text, modelUsed } = req.body.stream
        ? await executeGeminiStreamWithPool(executorOptions, () => {})
        : await executeGeminiWithPool(executorOptions);

      const parsed = parseJsonSafely(text);
      const normalized = normalizeComprehensiveAnalysisPayload(parsed, memberName);

      if (heartbeat) clearInterval(heartbeat);
      if (analysisTimeout) clearTimeout(analysisTimeout);

      const finalNormalized = {
        ...normalized,
        result: {
          ...normalized.result,
          modelUsed,
          analyzedAt: new Date().toISOString(),
        },
        aiAnalysis: {
          ...normalized.aiAnalysis,
          modelUsed,
          lastAnalyzedDate: new Date().toISOString().slice(0, 10),
        },
        modelUsed,
        promptCharacterCount: promptText.length,
      };

      if (req.body.stream || res.headersSent) {
        writeSse(res, {
          type: 'complete',
          success: true,
          ...finalNormalized,
        });
        res.end();
        return;
      }

      res.json({
        success: true,
        ...finalNormalized,
      });
    } catch (error) {
      if (heartbeat) clearInterval(heartbeat);
      if (analysisTimeout) clearTimeout(analysisTimeout);
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/analyze-comprehensive', res, error, httpStatus);
      if (res.headersSent) {
        writeSse(res, { type: 'error', error: details.message });
        res.end();
      } else {
        res.status(httpStatus).json({ error: details.message });
      }
    }
  });

  // 6. Trợ lý AI Hỏi đáp sức khỏe (Streaming SSE & Non-streaming qua unified executor)
  app.post('/api/gemini/ask-assistant', async (req: Request, res: Response) => {
    try {
      const { question, member, profile, stream } = req.body;
      if (typeof question !== 'string' || !question.trim()) {
        res.status(400).json({ error: 'Chưa có nội dung câu hỏi.' });
        return;
      }
      const currentQuestion = question.trim();
      if (currentQuestion.length > 2_000) {
        res.status(400).json({ error: 'Câu hỏi quá dài. Vui lòng nhập tối đa 2.000 ký tự.' });
        return;
      }

      const memberName = typeof member?.name === 'string' ? member.name.slice(0, 120) : 'Thành viên';
      const history = normalizeHealthAssistantHistory(req.body.history);
      const familyContexts = normalizeServerFamilyContexts(req.body.familyContexts);
      const availableFamilyMembers = Array.isArray(req.body.availableFamilyMembers)
        ? req.body.availableFamilyMembers
            .filter((item: unknown): item is { memberName: string; role?: string } =>
              isRecord(item) && typeof item.memberName === 'string' && Boolean(item.memberName.trim()),
            )
            .slice(0, 16)
            .map((item: { memberName: string; role?: string }) => ({
              memberName: item.memberName.trim().slice(0, 120),
              ...(typeof item.role === 'string' && item.role.trim() ? { role: item.role.trim().slice(0, 40) } : {}),
            }))
        : [];
      const extraMemberNames = Array.from(
        new Set([
          ...familyContexts.map((ctx) => ctx.memberName),
          ...availableFamilyMembers.map((item) => item.memberName),
        ]),
      );
      const detailLevel: AssistantDetailLevel =
        req.body.detailLevel === 'concise' || req.body.detailLevel === 'detailed'
          ? req.body.detailLevel
          : 'balanced';

      const rawAttachments = Array.isArray(req.body.attachments) ? req.body.attachments : [];
      const validatedAttachments = rawAttachments
        .filter((att: unknown): att is { name?: string; mimeType: string; base64Data: string; size?: number } =>
          isRecord(att) &&
          typeof att.mimeType === 'string' &&
          typeof att.base64Data === 'string' &&
          att.base64Data.length > 0 &&
          att.base64Data.length <= 15_000_000,
        )
        .slice(0, 5);
      const attachmentParts = validatedAttachments.map((att) => ({
        inlineData: {
          mimeType: att.mimeType,
          data: att.base64Data,
        },
      }));
      const attachmentNotice =
        validatedAttachments.length > 0
          ? `\n\n[TỆP ĐÍNH KÈM TỪ NGƯỜI DÙNG]: Người dùng có đính kèm ${validatedAttachments.length} tệp tài liệu/hình ảnh (${validatedAttachments.map((a) => a.name || 'tệp đính kèm').join(', ')}). Hãy phân tích kỹ các tệp đính kèm này kết hợp với hồ sơ y tế để giải đáp câu hỏi của người dùng.`
          : '';

      const enableLookupTool = req.body.enableLookupTool === true;
      const toolContinuation =
        isRecord(req.body.toolContinuation) &&
        Array.isArray(req.body.toolContinuation.contents) &&
        req.body.toolContinuation.contents.length > 0 &&
        req.body.toolContinuation.contents.length <= 16
          ? (req.body.toolContinuation as { contents: unknown[]; allowMoreTools?: boolean })
          : null;
      const assistantTools = enableLookupTool
        ? [{ functionDeclarations: HEALTH_CHAT_TOOL_DECLARATIONS }]
        : undefined;
      const requestContext = getOrCreateSharedGeminiRequestContext(resolveServerGeminiKeys(req.body.clientGeminiKeys));

      if (stream) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders();
        const controller = new AbortController();
        const timeout = setTimeout(
          () => controller.abort(new Error('Câu hỏi vượt quá thời gian chờ tối đa.')),
          GEMINI_TIMEOUTS.analysisTotalMs,
        );
        const heartbeat = setInterval(
          () => writeSse(res, { type: 'progress', message: 'Trợ lý vẫn đang xử lý câu hỏi.' }),
          15_000,
        );
        res.on('close', () => {
          if (!res.writableEnded) controller.abort(new Error('Client disconnected.'));
          clearTimeout(timeout);
          clearInterval(heartbeat);
        });

        try {
          let contentsToSend: unknown;
          if (toolContinuation) {
            contentsToSend = toolContinuation.contents;
          } else {
            const medicalSearchQuery = createMedicalSearchQuery(
              currentQuestion,
              memberName,
              extraMemberNames,
              history,
            );
            if (medicalSearchQuery) {
              writeSse(res, { type: 'progress', message: 'Đang tra cứu nguồn y khoa uy tín...' });
            }
            const research = await researchHealthQuestionWithPool(
              currentQuestion,
              memberName,
              {
                requestContext,
                requestId: getGeminiRequestId(res),
                signal: controller.signal,
                extraMemberNames,
                history,
              },
            );
            const prompt = createHealthAssistantPrompt(
              currentQuestion,
              memberName,
              profile,
              history,
              research,
              familyContexts,
              detailLevel,
              availableFamilyMembers,
            );
            writeSse(res, { type: 'sources', citations: research.citations });
            contentsToSend =
              attachmentParts.length > 0
                ? [{ text: prompt + attachmentNotice }, ...attachmentParts]
                : prompt;
          }

          try {
            await executeGeminiStreamWithPool(
              {
                task: 'assistant',
                contents: contentsToSend,
                systemInstruction: HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
                ...(assistantTools ? { tools: assistantTools } : {}),
                requestContext,
                requestId: getGeminiRequestId(res),
                signal: controller.signal,
              },
              (chunk, modelUsed) => {
                writeSse(res, { text: chunk, modelUsed });
              },
            );
          } catch (streamErr) {
            if (streamErr instanceof GeminiToolCallsPendingError) {
              writeSse(res, {
                type: 'tool_request',
                calls: streamErr.calls,
                modelContent: streamErr.modelContent,
                contentsUsed: streamErr.contentsUsed,
                modelUsed: streamErr.modelUsed,
              });
              res.write('data: [DONE]\n\n');
              res.end();
              return;
            }
            throw streamErr;
          }

          writeSse(res, { type: 'done' });
          res.write('data: [DONE]\n\n');
          res.end();
        } catch (error) {
          const details = describeGeminiError(error);
          logServerRouteError('/api/gemini/ask-assistant', res, error, details.status || 500, { stream: true });
          writeSse(res, { type: 'error', error: details.message });
          res.end();
        } finally {
          clearTimeout(timeout);
          clearInterval(heartbeat);
        }
        return;
      }

      const requestSignal = getGeminiRequestSignal(res);
      let contentsToSend: unknown;
      let researchCitations: Array<{ title: string; url: string }> = [];
      if (toolContinuation) {
        contentsToSend = toolContinuation.contents;
      } else {
        const research = await researchHealthQuestionWithPool(
          currentQuestion,
          memberName,
          {
            requestContext,
            requestId: getGeminiRequestId(res),
            signal: requestSignal,
            extraMemberNames,
            history,
          },
        );
        researchCitations = research.citations;
        const prompt = createHealthAssistantPrompt(
          currentQuestion,
          memberName,
          profile,
          history,
          research,
          familyContexts,
          detailLevel,
          availableFamilyMembers,
        );
        contentsToSend =
          attachmentParts.length > 0
            ? [{ text: prompt + attachmentNotice }, ...attachmentParts]
            : [{ text: prompt }];
      }

      try {
        const { text, modelUsed } = await executeGeminiWithPool({
          task: 'assistant',
          contents: contentsToSend,
          systemInstruction: HEALTH_ASSISTANT_SYSTEM_INSTRUCTION,
          ...(assistantTools ? { tools: assistantTools } : {}),
          requestContext,
          requestId: getGeminiRequestId(res),
          signal: requestSignal,
        });

        res.json({ success: true, answer: text, citations: researchCitations, modelUsed });
      } catch (execError) {
        if (execError instanceof GeminiToolCallsPendingError) {
          res.json({
            success: true,
            needsToolResponse: true,
            calls: execError.calls,
            modelContent: execError.modelContent,
            contentsUsed: execError.contentsUsed,
            citations: researchCitations,
            modelUsed: execError.modelUsed,
          });
          return;
        }
        throw execError;
      }
    } catch (error) {
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/ask-assistant', res, error, httpStatus, { stream: Boolean(req.body?.stream) });
      if (res.headersSent) {
        writeSse(res, {
          type: 'error',
          error: details.message || 'Lỗi khi giao tiếp với trợ lý bác sĩ.',
        });
        res.end();
      } else {
        res.status(httpStatus).json({ error: details.message });
      }
    }
  });

  // 7. Khởi tạo phiên thoại Gemini Live 2 chiều (trả sessionToken ngắn hạn, không lộ API key qua URL)
  app.post('/api/gemini/live/session', async (req: Request, res: Response) => {
    try {
      const keys = resolveServerGeminiKeys(req.body?.clientGeminiKeys);
      if (keys.length === 0) {
        res.status(400).json({
          error: 'Chưa có Gemini API key trong Tài nguyên AI để khởi tạo cuộc gọi thoại.',
        });
        return;
      }

      const memberName =
        typeof req.body?.member?.name === 'string' && req.body.member.name.trim()
          ? req.body.member.name.trim().slice(0, 120)
          : 'Thành viên';
      const history = normalizeHealthAssistantHistory(req.body?.history);
      const familyContexts = normalizeServerFamilyContexts(req.body?.familyContexts);
      const detailLevel: AssistantDetailLevel =
        req.body?.detailLevel === 'concise' || req.body?.detailLevel === 'detailed'
          ? req.body.detailLevel
          : 'balanced';

      const systemInstruction = buildHealthVoiceSystemInstruction({
        memberName,
        profile: isRecord(req.body?.profile) ? req.body.profile : {},
        history,
        familyContexts,
        detailLevel,
      });

      pruneExpiredLiveVoiceSessions();
      if (pendingLiveVoiceSessions.size >= 200) {
        const oldestKey = pendingLiveVoiceSessions.keys().next().value;
        if (oldestKey) pendingLiveVoiceSessions.delete(oldestKey);
      }

      const sessionToken = randomUUID();
      pendingLiveVoiceSessions.set(sessionToken, {
        uid: res.locals.firebaseUid as string,
        keys,
        memberName,
        extraMemberNames: familyContexts.map((ctx) => ctx.memberName),
        history,
        systemInstruction,
        createdAt: Date.now(),
      });

      res.json({
        success: true,
        sessionToken,
        model: GEMINI_LIVE_VOICE_MODEL,
      });
    } catch (error) {
      const details = describeGeminiError(error);
      const httpStatus = toHttpErrorStatus(details.status);
      logServerRouteError('/api/gemini/live/session', res, error, httpStatus);
      res.status(httpStatus).json({ error: details.message });
    }
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof error === 'object' && error !== null && 'status' in error && typeof error.status === 'number'
        ? error.status
        : 500;
    if (status === 413) {
      res.status(413).json({ error: 'Yêu cầu vượt giới hạn kích thước. Tệp PDF tối đa 30 MB.' });
      return;
    }
    if (status === 400) {
      res.status(400).json({ error: 'Dữ liệu yêu cầu không phải JSON hợp lệ.' });
      return;
    }
    console.error('[HTTP] Unhandled server error.');
    res.status(500).json({ error: 'Máy chủ chưa thể xử lý yêu cầu.' });
  });

  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get(/^\/.*$/, (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Health Server] Running on http://0.0.0.0:${PORT} (mode: ${isProd ? 'production' : 'development'})`);
  });
  server.keepAliveTimeout = 300_000;
  server.headersTimeout = 305_000;
  server.requestTimeout = 300_000;

  const liveWss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  const sendWsJson = (ws: WebSocket, payload: Record<string, unknown>) => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  };

  server.on('upgrade', (request, socket, head) => {
    let pathname = '';
    let sessionToken = '';
    try {
      const parsedUrl = new URL(request.url || '/', 'http://localhost');
      pathname = parsedUrl.pathname;
      sessionToken = parsedUrl.searchParams.get('session') || '';
    } catch {
      return;
    }
    if (pathname !== '/api/gemini/live') {
      return;
    }

    pruneExpiredLiveVoiceSessions();
    const pendingSession = sessionToken ? pendingLiveVoiceSessions.get(sessionToken) : undefined;
    if (sessionToken) pendingLiveVoiceSessions.delete(sessionToken);

    if (!pendingSession || Date.now() - pendingSession.createdAt > LIVE_SESSION_HANDSHAKE_TTL_MS) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    liveWss.handleUpgrade(request, socket, head, (clientWs) => {
      void handleLiveVoiceWebSocket(clientWs, pendingSession);
    });
  });

  async function handleLiveVoiceWebSocket(
    clientWs: WebSocket,
    sessionConfig: PendingLiveVoiceSession,
  ): Promise<void> {
    const admissionAbort = new AbortController();
    let releaseAdmission: (() => void) | undefined;
    let liveSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
    let cleanedUp = false;
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    const pendingClientToolTimers = new Map<string, ReturnType<typeof setTimeout>>();

    const cleanup = () => {
      if (cleanedUp) return;
      cleanedUp = true;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      for (const timer of pendingClientToolTimers.values()) {
        clearTimeout(timer);
      }
      pendingClientToolTimers.clear();
      try {
        liveSession?.close();
      } catch {
        // Ignore close race
      }
      liveSession = null;
      releaseAdmission?.();
      releaseAdmission = undefined;
    };

    clientWs.once('close', () => {
      admissionAbort.abort(new Error('Client closed live WebSocket.'));
      cleanup();
    });
    clientWs.once('error', () => {
      admissionAbort.abort(new Error('Client live WebSocket error.'));
      cleanup();
    });

    try {
      releaseAdmission = await geminiRequestAdmission.acquire(sessionConfig.uid, admissionAbort.signal);
    } catch {
      sendWsJson(clientWs, {
        type: 'error',
        message: 'Máy chủ AI đang bận, vui lòng thử lại sau ít giây.',
      });
      clientWs.close(1013, 'Admission busy');
      cleanup();
      return;
    }

    if (clientWs.readyState !== WebSocket.OPEN) {
      cleanup();
      return;
    }

    const requestContext = getOrCreateSharedGeminiRequestContext(sessionConfig.keys);
    const { available, coolingDown, unavailableReason } = requestContext.scheduler.getPrioritizedProjects(
      GEMINI_LIVE_VOICE_MODEL,
    );
    const candidateProjects = available.length > 0 ? available : coolingDown.slice(0, 1);
    let lastConnectError: unknown = unavailableReason ? new Error(unavailableReason) : undefined;
    const handshakeDeadlineAt = Date.now() + 22_000;
    let resolvedVoiceName: string = DEFAULT_GEMINI_LIVE_VOICE_NAME;
    if (candidateProjects.length > 0) {
      resolvedVoiceName = await resolveValidatedLiveVoiceName(
        getLiveGeminiClient(candidateProjects[0].apiKey),
        DEFAULT_GEMINI_LIVE_VOICE_NAME,
      );
    }

    const attemptConnectWithVoice = async (
      liveAi: GoogleGenAI,
      voiceName: string,
      attemptTimeoutMs: number,
    ) => new Promise<Awaited<ReturnType<GoogleGenAI['live']['connect']>>>((resolve, reject) => {
      let settled = false;
      let setupCompleted = false;
      let createdSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
      const handshakeTimeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try {
            createdSession?.close();
          } catch {}
          reject(new Error('Kết nối Gemini Live vượt quá thời gian chờ thiết lập.'));
        }
      }, attemptTimeoutMs);

      liveAi.live.connect({
        model: GEMINI_LIVE_VOICE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName },
            },
          },
          tools: [{ functionDeclarations: HEALTH_VOICE_TOOL_DECLARATIONS }],
          systemInstruction: sessionConfig.systemInstruction,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            if (message.setupComplete && !setupCompleted) {
              setupCompleted = true;
              if (!settled && createdSession) {
                settled = true;
                clearTimeout(handshakeTimeout);
                resolve(createdSession);
              }
            }
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  sendWsJson(clientWs, {
                    type: 'input_transcript',
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
                  sendWsJson(clientWs, {
                    type: 'output_transcript',
                    text: content.outputTranscription.text,
                  });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendWsJson(clientWs, {
                      type: 'audio',
                      data: part.inlineData.data,
                    });
                  }
                }
                if (content?.interrupted) {
                  sendWsJson(clientWs, { type: 'interrupted' });
                }
                if (content?.turnComplete) {
                  sendWsJson(clientWs, { type: 'turn_complete' });
                }
                if (content?.interactionStatus) {
                  sendWsJson(clientWs, {
                    type: 'interaction_status',
                    status: String(content.interactionStatus),
                  });
                }

                for (const call of message.toolCall?.functionCalls ?? []) {
                  if (!call.id || !call.name) continue;
                  if (call.name === 'lookupMedicalSources') {
                    const rawArgs = isRecord(call.args) ? call.args : {};
                    const query = typeof rawArgs.query === 'string' ? rawArgs.query.trim() : '';
                    void (async () => {
                      try {
                        const research = query
                          ? await researchHealthQuestionWithPool(query, sessionConfig.memberName, {
                              requestContext,
                              extraMemberNames: sessionConfig.extraMemberNames,
                              history: sessionConfig.history,
                            })
                          : { summary: null, citations: [] };
                        if (research.citations.length > 0) {
                          sendWsJson(clientWs, { type: 'sources', citations: research.citations });
                        }
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: {
                                summary:
                                  research.summary ||
                                  'Không tìm thấy nguồn trực tuyến phù hợp; hãy trả lời bằng kiến thức y khoa chuẩn mực và dữ liệu hồ sơ.',
                                citations: research.citations,
                              },
                            },
                          ],
                        });
                      } catch {
                        liveSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: {
                                summary:
                                  'Tra cứu trực tuyến tạm thời không khả dụng; tiếp tục trả lời từ kiến thức y khoa nền tảng và hồ sơ.',
                                citations: [],
                              },
                            },
                          ],
                        });
                      }
                    })();
                  } else if (call.name === 'lookupFamilyHealthDetails') {
                    const callId = call.id;
                    const callName = call.name;
                    const timeout = setTimeout(() => {
                      pendingClientToolTimers.delete(callId);
                      liveSession?.sendToolResponse({
                        functionResponses: [
                          {
                            id: callId,
                            name: callName,
                            response: { found: false, reason: 'Hết thời gian truy xuất hồ sơ trên thiết bị.' },
                          },
                        ],
                      });
                    }, 45_000);
                    pendingClientToolTimers.set(callId, timeout);
                    sendWsJson(clientWs, {
                      type: 'tool_request',
                      id: callId,
                      name: callName,
                      args: isRecord(call.args) ? call.args : {},
                    });
                  }
                }
              },
              onerror: (event) => {
                const details = describeGeminiError(event);
                if (!settled) {
                  settled = true;
                  clearTimeout(handshakeTimeout);
                  reject(new Error(details.message || 'Lỗi kết nối Gemini Live.'));
                  return;
                }
                const isUpstreamCapacity =
                  details.isRateLimit || details.isTransient || details.status === 429 || details.status === 503 || details.status === 504;
                digitizationLogger.log(
                  isUpstreamCapacity ? 'info' : 'warn',
                  'gemini_live_ws_error',
                  `Gemini Live session notice: ${details.message}`,
                  { status: details.status },
                  undefined,
                  'server',
                );
                sendWsJson(clientWs, { type: 'error', message: details.message });
              },
              onclose: (event) => {
                if (!settled) {
                  settled = true;
                  clearTimeout(handshakeTimeout);
                  const reason = typeof event?.reason === 'string' && event.reason.trim()
                    ? event.reason.trim()
                    : `Gemini Live đóng kết nối (${event?.code || 1006})`;
                  reject(new Error(reason));
                  return;
                }
                if (clientWs.readyState === WebSocket.OPEN) {
                  clientWs.close(1000, 'Gemini Live closed');
                }
                cleanup();
              },
            },
          })
            .then((session) => {
              createdSession = session;
              if (setupCompleted && !settled) {
                settled = true;
                clearTimeout(handshakeTimeout);
                resolve(session);
              }
            })
            .catch((err) => {
              if (!settled) {
                settled = true;
                clearTimeout(handshakeTimeout);
                reject(err);
              }
            });
    });

    for (const project of candidateProjects) {
      if (clientWs.readyState !== WebSocket.OPEN) {
        cleanup();
        return;
      }
      const remainingBudgetMs = handshakeDeadlineAt - Date.now();
      if (remainingBudgetMs <= 500) break;
      const attemptTimeoutMs = Math.min(5_500, remainingBudgetMs);
      const liveAi = getLiveGeminiClient(project.apiKey);
      try {
        liveSession = await attemptConnectWithVoice(liveAi, resolvedVoiceName, attemptTimeoutMs);
        break;
      } catch (err) {
        const errMessage = err instanceof Error ? err.message : String(err ?? '');
        if (
          resolvedVoiceName !== 'Charon' &&
          /(?:voice|prebuiltVoiceConfig|speechConfig|INVALID_ARGUMENT)/i.test(errMessage)
        ) {
          const fallbackRemainingMs = handshakeDeadlineAt - Date.now();
          if (fallbackRemainingMs > 500) {
            try {
              resolvedVoiceName = 'Charon';
              liveSession = await attemptConnectWithVoice(
                liveAi,
                resolvedVoiceName,
                Math.min(5_500, fallbackRemainingMs),
              );
              break;
            } catch (fallbackErr) {
              lastConnectError = fallbackErr;
              const details = recordLiveProjectFailure(requestContext.scheduler, project.id, fallbackErr);
              digitizationLogger.log(
                'info',
                'gemini_live_connect_attempt',
                `Thử kết nối Gemini Live với ${project.id} chưa thành công (${details.status || 'live'}): ${details.message}`,
                { projectId: project.id, status: details.status },
                undefined,
                'server',
              );
              continue;
            }
          }
        }
        lastConnectError = err;
        const details = recordLiveProjectFailure(requestContext.scheduler, project.id, err);
        digitizationLogger.log(
          'info',
          'gemini_live_connect_attempt',
          `Thử kết nối Gemini Live với ${project.id} chưa thành công (${details.status || 'live'}): ${details.message}`,
          { projectId: project.id, status: details.status },
          undefined,
          'server',
        );
      }
    }

    if (!liveSession) {
      const details = describeGeminiError(lastConnectError);
      const isUpstreamCapacity =
        details.isRateLimit || details.isTransient || details.status === 429 || details.status === 503 || details.status === 504;
      digitizationLogger.log(
        isUpstreamCapacity ? 'info' : 'warn',
        'gemini_live_connect_failed',
        `Không thể thiết lập Gemini Live (${details.status || 'live'}): ${details.message}`,
        { status: details.status, attemptedKeys: candidateProjects.length },
        undefined,
        'server',
      );
      sendWsJson(clientWs, {
        type: 'error',
        message:
          details.message ||
          'Không thể thiết lập cuộc gọi thoại Gemini Live với các API key hiện tại.',
      });
      clientWs.close(1011, 'Gemini Live connect failed');
      cleanup();
      return;
    }

    sendWsJson(clientWs, {
      type: 'ready',
      model: GEMINI_LIVE_VOICE_MODEL,
      voiceName: resolvedVoiceName,
      transport: 'proxy',
    });

    let awaitingPong = false;
    clientWs.on('pong', () => {
      awaitingPong = false;
    });
    heartbeatTimer = setInterval(() => {
      if (clientWs.readyState !== WebSocket.OPEN) return;
      if (awaitingPong) {
        try {
          clientWs.terminate();
        } catch {}
        cleanup();
        return;
      }
      awaitingPong = true;
      try {
        clientWs.ping();
      } catch {}
    }, 20_000);

    clientWs.on('message', (rawData) => {
      if (!liveSession) return;
      let msg: unknown;
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }
      if (!isRecord(msg) || typeof msg.type !== 'string') return;

      if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0 && msg.data.length <= 512_000) {
        liveSession.sendRealtimeInput({
          audio: { data: msg.data, mimeType: 'audio/pcm;rate=16000' },
        });
      } else if (msg.type === 'audio_stream_end') {
        liveSession.sendRealtimeInput({ audioStreamEnd: true });
      } else if (
        msg.type === 'context_update' &&
        typeof msg.systemInstruction === 'string' &&
        msg.systemInstruction.trim().length > 0 &&
        msg.systemInstruction.length <= 80_000
      ) {
        liveSession.sendContextUpdate({ systemInstruction: msg.systemInstruction });
      } else if (
        msg.type === 'recovery_text' &&
        typeof msg.text === 'string' &&
        msg.text.trim().length > 0 &&
        msg.text.length <= 16_000
      ) {
        liveSession.sendRealtimeInput({ text: msg.text });
      } else if (
        msg.type === 'tool_result' &&
        typeof msg.id === 'string' &&
        typeof msg.name === 'string' &&
        isRecord(msg.response)
      ) {
        const timer = pendingClientToolTimers.get(msg.id);
        if (timer) {
          clearTimeout(timer);
          pendingClientToolTimers.delete(msg.id);
        }
        liveSession.sendToolResponse({
          functionResponses: [
            {
              id: msg.id,
              name: msg.name,
              response: msg.response,
            },
          ],
        });
      }
    });
  }
}

startServer().catch((err) => {
  console.error('[Fatal Server Startup Error]:', err);
  process.exit(1);
});
