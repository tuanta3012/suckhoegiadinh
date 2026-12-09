import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiTraceStore, AiTraceStore, AI_TRACES_STORAGE_KEY } from './aiTraceLogger';
import { digitizationLogger } from './digitizationLogger';

describe('aiTraceLogger structured trace system', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
    aiTraceStore.clear();
    digitizationLogger.clearLogs();
    if (typeof localStorage !== 'undefined') {
      localStorage.clear();
    }
  });

  it('records full analysis trace lifecycle with milestones, attempts, and completion', () => {
    const handle = aiTraceStore.startTrace({
      category: 'analysis',
      operation: 'analyze-comprehensive',
      memberName: 'Nguyen Van A',
      memberId: 'mem_1',
      requestedModel: 'gemini-4-hydrogen',
      inputDetails: {
        timelineEventCount: 12,
        metricsCount: 8,
        hasCurrentHealthSnapshot: true,
      },
    });

    handle.addMilestone('compact_profile', { events: 10 });
    handle.recordAttempt({
      model: 'gemini-4-hydrogen',
      projectId: 'proj_key_1',
      status: 'ok',
      durationMs: 8200,
      wasFallback: false,
    });

    const finished = handle.complete(
      {
        healthScore: 85,
        criticalAlertsCount: 1,
        specialistReferralsCount: 2,
        fullText: 'Bản tóm tắt phân tích sức khỏe toàn diện...',
      },
      {
        resolvedModel: 'gemini-4-hydrogen',
        transportMode: 'gateway_http',
      },
    );

    expect(finished.status).toBe('success');
    expect(finished.category).toBe('analysis');
    expect(finished.resolvedModel).toBe('gemini-4-hydrogen');
    expect(finished.milestones).toHaveLength(1);
    expect(finished.milestones[0].name).toBe('compact_profile');
    expect(finished.attempts).toHaveLength(1);
    expect(finished.attempts[0].projectId).toBe('proj_key_1');
    expect(finished.outputDetails.healthScore).toBe(85);
    expect(finished.outputDetails.responseCharacterCount).toBeGreaterThan(0);
    expect(finished.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('records chat trace with first_token milestone, TTFT, and citations', () => {
    const handle = aiTraceStore.startTrace({
      category: 'chat',
      operation: 'streamHealthAssistant',
      memberName: 'Tran Thi B',
      requestedModel: 'gemini-2.5-flash',
      inputDetails: {
        questionText: 'Huyết áp 140/90 mmHg có nguy hiểm không?',
        detailLevel: 'balanced',
      },
    });

    handle.addMilestone('first_token');
    handle.complete(
      {
        fullText: 'Huyết áp 140/90 mmHg thuộc mức tăng huyết áp độ 1...',
        citationCount: 1,
        citations: [{ title: 'Bộ Y tế - Hướng dẫn chẩn đoán THA', url: 'https://kcb.vn/tha' }],
      },
      {
        resolvedModel: 'gemini-2.5-flash',
        transportMode: 'gateway_sse',
      },
    );

    const traces = aiTraceStore.getRecentTraces();
    const chatTrace = traces.find((t) => t.category === 'chat');
    expect(chatTrace).toBeDefined();
    expect(chatTrace?.inputDetails.questionText).toBe('Huyết áp 140/90 mmHg có nguy hiểm không?');
    expect(chatTrace?.outputDetails.citationCount).toBe(1);
    expect(chatTrace?.milestones.some((m) => m.name === 'first_token')).toBe(true);
  });

  it('records voice session with turns and transcripts', () => {
    const handle = aiTraceStore.startTrace({
      category: 'voice',
      operation: 'live-voice-session',
      memberName: 'Le Van C',
      requestedModel: 'gemini-2.5-flash',
      inputDetails: { voiceName: 'Aoede' },
    });

    handle.addMilestone('transport_resolved', { mode: 'gateway_ws' });
    handle.recordVoiceTurn({
      turnId: 'turn_1',
      userTranscript: 'Bác sĩ cho tôi hỏi đơn thuốc uống sau ăn bao lâu?',
      assistantTranscript: 'Bạn nên uống thuốc sau bữa ăn từ 15 đến 30 phút.',
      latencyMs: 460,
      timestamp: new Date().toISOString(),
    });

    handle.complete(
      { voiceTurnsCount: 1 },
      { resolvedModel: 'gemini-2.5-flash', transportMode: 'gateway_ws' },
    );

    const traces = aiTraceStore.getRecentTraces();
    const voiceTrace = traces.find((t) => t.category === 'voice');
    expect(voiceTrace).toBeDefined();
    expect(voiceTrace?.voiceTurns).toHaveLength(1);
    expect(voiceTrace?.voiceTurns?.[0].userTranscript).toContain('đơn thuốc');
    expect(voiceTrace?.voiceTurns?.[0].assistantTranscript).toContain('15 đến 30 phút');
  });

  it('redacts and masks sensitive tokens in trace input and output', () => {
    const handle = aiTraceStore.startTrace({
      category: 'chat',
      operation: 'streamHealthAssistant',
      inputDetails: {
        questionText: 'Check key AIzaSy1234567890abcdef',
        apiKey: 'secret_key_123',
      },
    });

    handle.fail(new Error('Unauthorized Bearer secret_access_token_12345678'));

    const trace = handle.getTrace();
    expect(trace.inputDetails.questionText).toBe('Check key AIza***');
    expect((trace.inputDetails as any).apiKey).toBe('[REDACTED]');
    expect(trace.error?.message).toContain('Bearer ***');
    expect(trace.error?.message).not.toContain('secret_access_token_12345678');
  });

  it('enforces 1-hour rolling retention window', () => {
    vi.useFakeTimers();
    const baseTime = new Date('2025-01-01T12:00:00.000Z').getTime();
    vi.setSystemTime(baseTime);

    const store = new AiTraceStore();
    store.startTrace({
      category: 'chat',
      operation: 'old-chat',
    }).complete();

    expect(store.getRecentTraces(baseTime)).toHaveLength(1);

    // 45 minutes later -> still present
    vi.setSystemTime(baseTime + 45 * 60 * 1000);
    expect(store.getRecentTraces(baseTime + 45 * 60 * 1000)).toHaveLength(1);

    // 61 minutes later -> pruned
    vi.setSystemTime(baseTime + 61 * 60 * 1000);
    expect(store.getRecentTraces(baseTime + 61 * 60 * 1000)).toHaveLength(0);
  });

  it('computes aggregated AI performance summary', () => {
    const store = new AiTraceStore();

    // 2 analysis traces
    const h1 = store.startTrace({ category: 'analysis', operation: 'op1', requestedModel: 'gemini-4-hydrogen' });
    h1.complete({ healthScore: 90 }, { resolvedModel: 'gemini-4-hydrogen' });

    const h2 = store.startTrace({ category: 'analysis', operation: 'op2', requestedModel: 'gemini-4-hydrogen' });
    h2.fail(new Error('Timeout'));

    // 1 chat trace
    const h3 = store.startTrace({ category: 'chat', operation: 'chat1', requestedModel: 'gemini-2.5-flash' });
    h3.addMilestone('first_token');
    h3.complete({ citationCount: 2 }, { resolvedModel: 'gemini-2.5-flash' });

    const summary = store.computePerformanceSummary();
    expect(summary.totalTraces).toBe(3);
    expect(summary.byCategory.analysis).toBe(2);
    expect(summary.byCategory.chat).toBe(1);
    expect(summary.analysis.successCount).toBe(1);
    expect(summary.analysis.errorCount).toBe(1);
    expect(summary.analysis.modelUsage['gemini-4-hydrogen']).toBe(2);
    expect(summary.chat.totalCitationsCount).toBe(2);
  });

  it('includes performanceSummary and aiTraces when exporting log file', async () => {
    aiTraceStore.startTrace({
      category: 'analysis',
      operation: 'analyze-comprehensive',
      memberName: 'Nguyen Van A',
      requestedModel: 'gemini-4-hydrogen',
    }).complete({ healthScore: 88 });

    digitizationLogger.log('info', 'TEST', 'Diagnostic test event');

    let exportedData: any = null;
    const originalCreate = URL.createObjectURL;
    const mockElement = { click: vi.fn(), remove: vi.fn(), href: '', download: '' };
    (globalThis as any).document = {
      createElement: vi.fn(() => mockElement),
      body: { appendChild: vi.fn() },
    };

    URL.createObjectURL = vi.fn((blob: Blob) => {
      void blob.text().then((text) => {
        try {
          exportedData = JSON.parse(text);
        } catch {}
      });
      return 'blob:mock-url';
    });

    const success = await digitizationLogger.exportLogsAsFile(undefined, { testRun: true });
    expect(success).toBe(true);

    // Wait for text promise
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(exportedData).toBeDefined();
    expect(exportedData.performanceSummary).toBeDefined();
    expect(exportedData.performanceSummary.totalTraces).toBeGreaterThanOrEqual(1);
    expect(exportedData.aiTraces).toBeDefined();
    expect(exportedData.aiTraces.length).toBeGreaterThanOrEqual(1);
    expect(exportedData.statistics.totalAiTraces).toBeGreaterThanOrEqual(1);
    expect(exportedData.logs.length).toBeGreaterThanOrEqual(1);

    URL.createObjectURL = originalCreate;
    delete (globalThis as any).document;
  });
});
