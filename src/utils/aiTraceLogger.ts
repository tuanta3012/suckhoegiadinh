export function sanitizeSensitiveText(value: string): string {
  return value
    .replace(/AIza[0-9A-Za-z_-]{10,}/g, 'AIza***')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, '$1***')
    .replace(/([?&]key=)[^&\s]+/gi, '$1***');
}

export type AiTraceCategory = 'analysis' | 'chat' | 'voice' | 'ocr' | 'system';
export type AiTraceStatus = 'running' | 'success' | 'error' | 'cancelled';

export interface AiTraceMilestone {
  name: string;
  timestamp: string;
  durationMs?: number;
  meta?: Record<string, unknown>;
}

export interface AiTraceAttempt {
  attemptNumber: number;
  model: string;
  projectId?: string;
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

export interface AiTraceVoiceTurn {
  turnId: string;
  userTranscript?: string;
  assistantTranscript?: string;
  latencyMs?: number;
  timestamp: string;
  citations?: Array<{ title: string; url: string }>;
  toolsUsed?: string[];
}

export interface AiTraceRecord {
  traceId: string;
  sessionId?: string;
  category: AiTraceCategory;
  operation: string;
  source: 'client' | 'server' | 'hybrid';
  startedAt: string;
  completedAt?: string;
  durationMs?: number;
  status: AiTraceStatus;
  memberName?: string;
  memberId?: string;

  requestedModel?: string;
  resolvedModel?: string;
  summaryModel?: string;
  fallbackCount: number;
  keysAttemptedCount: number;
  transportMode?: 'gateway_sse' | 'gateway_ws' | 'direct_sdk' | 'gateway_http';

  inputDetails: {
    promptCharacterCount?: number;
    timelineEventCount?: number;
    metricsCount?: number;
    hasCurrentHealthSnapshot?: boolean;
    questionText?: string;
    detailLevel?: string;
    conversationHistoryTurns?: number;
    voiceName?: string;
    audioInputSampleRate?: number;
    fileName?: string;
    fileSize?: number;
    mimeType?: string;
    [key: string]: unknown;
  };

  outputDetails: {
    responseCharacterCount?: number;
    fullText?: string;
    healthScore?: number;
    criticalAlertsCount?: number;
    specialistReferralsCount?: number;
    citationCount?: number;
    citations?: Array<{ title: string; url: string }>;
    voiceTurnsCount?: number;
    totalPages?: number;
    processedPages?: number;
    [key: string]: unknown;
  };

  milestones: AiTraceMilestone[];
  attempts: AiTraceAttempt[];
  voiceTurns?: AiTraceVoiceTurn[];
  error?: {
    name: string;
    message: string;
    status?: number;
  };
}

export interface AiPerformanceSummary {
  totalTraces: number;
  byCategory: Record<AiTraceCategory, number>;
  successRate: number;
  analysis: {
    totalCount: number;
    successCount: number;
    errorCount: number;
    avgDurationMs: number;
    p90DurationMs: number;
    avgPromptChars: number;
    modelUsage: Record<string, number>;
    fallbackTriggeredCount: number;
  };
  chat: {
    totalCount: number;
    successCount: number;
    avgDurationMs: number;
    avgTtftMs: number;
    modelUsage: Record<string, number>;
    totalCitationsCount: number;
  };
  voice: {
    totalSessions: number;
    totalTurns: number;
    avgTurnLatencyMs: number;
    transports: Record<string, number>;
    voiceModels: Record<string, number>;
  };
}

export const AI_TRACES_STORAGE_KEY = 'family_health_ai_structured_traces';
const TRACE_RETENTION_MS = 60 * 60 * 1000; // 1 hour rolling window

function sanitizeDeep<T>(value: T, depth = 0): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return sanitizeSensitiveText(value) as unknown as T;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (depth >= 5) return '[Nested]' as unknown as T;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeep(item, depth + 1)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/^(?:apiKey|apikey|clientGeminiKeys|authorization|token|password|secret)$/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeDeep(v, depth + 1);
      }
    }
    return out as unknown as T;
  }
  return value;
}

export class AiTraceHandle {
  private record: AiTraceRecord;
  private readonly startTime: number;
  private readonly onUpdate: (record: AiTraceRecord) => void;

  constructor(initial: AiTraceRecord, onUpdate: (record: AiTraceRecord) => void) {
    this.record = initial;
    this.startTime = Date.parse(initial.startedAt) || Date.now();
    this.onUpdate = onUpdate;
  }

  addMilestone(name: string, meta?: Record<string, unknown>): this {
    const now = Date.now();
    this.record.milestones.push({
      name,
      timestamp: new Date(now).toISOString(),
      durationMs: Math.max(0, now - this.startTime),
      ...(meta ? { meta: sanitizeDeep(meta) } : {}),
    });
    this.onUpdate(this.record);
    return this;
  }

  setInputDetails(details: Partial<AiTraceRecord['inputDetails']>): this {
    this.record.inputDetails = {
      ...this.record.inputDetails,
      ...sanitizeDeep(details),
    };
    this.onUpdate(this.record);
    return this;
  }

  recordAttempt(attempt: Omit<AiTraceAttempt, 'attemptNumber'>): this {
    const attemptNumber = this.record.attempts.length + 1;
    this.record.attempts.push({
      attemptNumber,
      ...attempt,
      errorMessage: attempt.errorMessage ? sanitizeSensitiveText(attempt.errorMessage) : undefined,
    });
    this.record.keysAttemptedCount = new Set(
      this.record.attempts.map((a) => a.projectId).filter(Boolean),
    ).size;
    this.record.fallbackCount = this.record.attempts.filter((a) => a.wasFallback).length;
    this.onUpdate(this.record);
    return this;
  }

  recordVoiceTurn(turn: AiTraceVoiceTurn): this {
    if (!this.record.voiceTurns) {
      this.record.voiceTurns = [];
    }
    this.record.voiceTurns.push(sanitizeDeep(turn));
    this.record.outputDetails.voiceTurnsCount = this.record.voiceTurns.length;
    this.onUpdate(this.record);
    return this;
  }

  complete(
    outputDetails?: Partial<AiTraceRecord['outputDetails']>,
    meta?: { resolvedModel?: string; transportMode?: AiTraceRecord['transportMode'] },
  ): AiTraceRecord {
    const now = Date.now();
    this.record.status = 'success';
    this.record.completedAt = new Date(now).toISOString();
    this.record.durationMs = Math.max(0, now - this.startTime);
    if (outputDetails) {
      this.record.outputDetails = {
        ...this.record.outputDetails,
        ...sanitizeDeep(outputDetails),
      };
      if (typeof outputDetails.fullText === 'string') {
        this.record.outputDetails.responseCharacterCount = outputDetails.fullText.length;
      }
    }
    if (meta?.resolvedModel) {
      this.record.resolvedModel = meta.resolvedModel;
    }
    if (meta?.transportMode) {
      this.record.transportMode = meta.transportMode;
    }
    this.onUpdate(this.record);
    return this.record;
  }

  fail(
    error: unknown,
    outputDetails?: Partial<AiTraceRecord['outputDetails']>,
  ): AiTraceRecord {
    const now = Date.now();
    this.record.status = 'error';
    this.record.completedAt = new Date(now).toISOString();
    this.record.durationMs = Math.max(0, now - this.startTime);
    const errObj = error instanceof Error
      ? { name: error.name || 'Error', message: sanitizeSensitiveText(error.message), status: (error as any).status }
      : { name: 'UnknownError', message: sanitizeSensitiveText(String(error || 'Unknown error')) };
    this.record.error = errObj;
    if (outputDetails) {
      this.record.outputDetails = {
        ...this.record.outputDetails,
        ...sanitizeDeep(outputDetails),
      };
    }
    this.onUpdate(this.record);
    return this.record;
  }

  cancel(reason = 'Tác vụ đã bị người dùng hủy.'): AiTraceRecord {
    const now = Date.now();
    this.record.status = 'cancelled';
    this.record.completedAt = new Date(now).toISOString();
    this.record.durationMs = Math.max(0, now - this.startTime);
    this.record.error = {
      name: 'AbortError',
      message: sanitizeSensitiveText(reason),
    };
    this.onUpdate(this.record);
    return this.record;
  }

  getTrace(): Readonly<AiTraceRecord> {
    return { ...this.record };
  }
}

export class AiTraceStore {
  private traces: AiTraceRecord[] = [];
  private readonly MAX_TRACES = 2000;

  constructor() {
    this.loadFromStorage();
  }

  private loadFromStorage(): void {
    if (typeof window === 'undefined') return;
    try {
      const raw = localStorage.getItem(AI_TRACES_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          this.traces = this.filterRecent(parsed);
          if (this.traces.length !== parsed.length) {
            this.persist();
          }
        }
      }
    } catch (e) {
      console.warn('[AiTraceStore] Failed to load traces:', e);
    }
  }

  private persist(): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(AI_TRACES_STORAGE_KEY, JSON.stringify(this.traces));
    } catch (e) {
      console.warn('[AiTraceStore] Failed to persist traces:', e);
    }
  }

  private filterRecent(records: AiTraceRecord[], now = Date.now()): AiTraceRecord[] {
    const cutoff = now - TRACE_RETENTION_MS;
    return records.filter((r) => {
      const ts = Date.parse(r.startedAt);
      return Number.isFinite(ts) && ts >= cutoff && ts <= now + 60_000;
    });
  }

  startTrace(params: {
    category: AiTraceCategory;
    operation: string;
    source?: 'client' | 'server' | 'hybrid';
    traceId?: string;
    sessionId?: string;
    memberName?: string;
    memberId?: string;
    requestedModel?: string;
    summaryModel?: string;
    inputDetails?: Partial<AiTraceRecord['inputDetails']>;
  }): AiTraceHandle {
    const now = Date.now();
    this.pruneOld(now);

    const traceId = params.traceId || `trace_${now}_${Math.random().toString(36).slice(2, 9)}`;
    const newRecord: AiTraceRecord = {
      traceId,
      sessionId: params.sessionId,
      category: params.category,
      operation: params.operation,
      source: params.source || (typeof window === 'undefined' ? 'server' : 'client'),
      startedAt: new Date(now).toISOString(),
      status: 'running',
      memberName: params.memberName,
      memberId: params.memberId,
      requestedModel: params.requestedModel,
      ...(params.summaryModel ? { summaryModel: params.summaryModel } : {}),
      fallbackCount: 0,
      keysAttemptedCount: 0,
      inputDetails: sanitizeDeep(params.inputDetails || {}),
      outputDetails: {},
      milestones: [],
      attempts: [],
    };

    this.traces.push(newRecord);
    if (this.traces.length > this.MAX_TRACES) {
      this.traces.shift();
    }
    this.persist();

    return new AiTraceHandle(newRecord, (updated) => {
      const idx = this.traces.findIndex((t) => t.traceId === updated.traceId);
      if (idx !== -1) {
        this.traces[idx] = updated;
      } else {
        this.traces.push(updated);
      }
      this.persist();
    });
  }

  getRecentTraces(now = Date.now()): AiTraceRecord[] {
    this.pruneOld(now);
    return [...this.traces];
  }

  clear(): void {
    this.traces = [];
    this.persist();
  }

  private pruneOld(now = Date.now()): void {
    const filtered = this.filterRecent(this.traces, now);
    if (filtered.length !== this.traces.length) {
      this.traces = filtered;
      this.persist();
    }
  }

  computePerformanceSummary(now = Date.now()): AiPerformanceSummary {
    const traces = this.getRecentTraces(now);
    const byCategory: Record<AiTraceCategory, number> = {
      analysis: 0,
      chat: 0,
      voice: 0,
      ocr: 0,
      system: 0,
    };

    let successfulCount = 0;

    // Analysis stats
    const analysisDurations: number[] = [];
    let analysisPromptsTotal = 0;
    let analysisPromptsCount = 0;
    const analysisModels: Record<string, number> = {};
    let analysisFallbacks = 0;
    let analysisSuccesses = 0;
    let analysisErrors = 0;

    // Chat stats
    const chatDurations: number[] = [];
    const chatTfftList: number[] = [];
    const chatModels: Record<string, number> = {};
    let chatCitationsTotal = 0;
    let chatSuccesses = 0;

    // Voice stats
    let voiceTurnsTotal = 0;
    const voiceTurnLatencies: number[] = [];
    const voiceTransports: Record<string, number> = {};
    const voiceModels: Record<string, number> = {};

    for (const t of traces) {
      byCategory[t.category] = (byCategory[t.category] || 0) + 1;
      if (t.status === 'success') {
        successfulCount++;
      }

      if (t.category === 'analysis') {
        if (t.status === 'success') {
          analysisSuccesses++;
          if (t.durationMs) analysisDurations.push(t.durationMs);
        } else if (t.status === 'error') {
          analysisErrors++;
        }
        if (t.inputDetails.promptCharacterCount) {
          analysisPromptsTotal += t.inputDetails.promptCharacterCount;
          analysisPromptsCount++;
        }
        const model = t.resolvedModel || t.requestedModel;
        if (model) {
          analysisModels[model] = (analysisModels[model] || 0) + 1;
        }
        if (t.fallbackCount > 0) {
          analysisFallbacks++;
        }
      } else if (t.category === 'chat') {
        if (t.status === 'success') {
          chatSuccesses++;
          if (t.durationMs) chatDurations.push(t.durationMs);
        }
        const ttftMs = t.milestones.find((m) => m.name === 'first_token')?.durationMs;
        if (ttftMs) chatTfftList.push(ttftMs);
        const model = t.resolvedModel || t.requestedModel;
        if (model) {
          chatModels[model] = (chatModels[model] || 0) + 1;
        }
        if (t.outputDetails.citationCount) {
          chatCitationsTotal += t.outputDetails.citationCount;
        }
      } else if (t.category === 'voice') {
        if (t.transportMode) {
          voiceTransports[t.transportMode] = (voiceTransports[t.transportMode] || 0) + 1;
        }
        const model = t.resolvedModel || t.requestedModel;
        if (model) {
          voiceModels[model] = (voiceModels[model] || 0) + 1;
        }
        if (t.voiceTurns) {
          voiceTurnsTotal += t.voiceTurns.length;
          for (const turn of t.voiceTurns) {
            if (turn.latencyMs) voiceTurnLatencies.push(turn.latencyMs);
          }
        }
      }
    }

    const calcAvg = (arr: number[]) => (arr.length > 0 ? Math.round(arr.reduce((a, b) => a + b, 0) / arr.length) : 0);
    const calcP90 = (arr: number[]) => {
      if (arr.length === 0) return 0;
      const sorted = [...arr].sort((a, b) => a - b);
      const idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.9));
      return sorted[idx];
    };

    return {
      totalTraces: traces.length,
      byCategory,
      successRate: traces.length > 0 ? Math.round((successfulCount / traces.length) * 100) / 100 : 1,
      analysis: {
        totalCount: byCategory.analysis,
        successCount: analysisSuccesses,
        errorCount: analysisErrors,
        avgDurationMs: calcAvg(analysisDurations),
        p90DurationMs: calcP90(analysisDurations),
        avgPromptChars: analysisPromptsCount > 0 ? Math.round(analysisPromptsTotal / analysisPromptsCount) : 0,
        modelUsage: analysisModels,
        fallbackTriggeredCount: analysisFallbacks,
      },
      chat: {
        totalCount: byCategory.chat,
        successCount: chatSuccesses,
        avgDurationMs: calcAvg(chatDurations),
        avgTtftMs: calcAvg(chatTfftList),
        modelUsage: chatModels,
        totalCitationsCount: chatCitationsTotal,
      },
      voice: {
        totalSessions: byCategory.voice,
        totalTurns: voiceTurnsTotal,
        avgTurnLatencyMs: calcAvg(voiceTurnLatencies),
        transports: voiceTransports,
        voiceModels,
      },
    };
  }
}

export const aiTraceStore = new AiTraceStore();
