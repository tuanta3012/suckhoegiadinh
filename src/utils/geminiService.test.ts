import { afterEach, describe, expect, it, vi } from 'vitest';
import { Capacitor } from '@capacitor/core';
import type { FamilyMember, HealthProfile } from '../types';

const { generateContentMock, generateContentStreamMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn(),
  generateContentStreamMock: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      apiKey: string;
      models: {
        generateContent: (args: unknown) => Promise<unknown>;
        generateContentStream: (args: unknown) => Promise<unknown>;
      };
      constructor(opts: { apiKey: string }) {
        this.apiKey = opts.apiKey;
        this.models = {
          generateContent: (args: unknown) => generateContentMock(this.apiKey, args),
          generateContentStream: (args: unknown) => generateContentStreamMock(this.apiKey, args),
        };
      }
    },
  };
});

vi.mock('./digitizationLogger', () => ({
  digitizationLogger: {
    log: vi.fn(),
    startTimer: () => () => 0,
  },
}));

vi.mock('./googleDriveService', () => ({
  getFirebaseIdToken: vi.fn().mockResolvedValue(null),
}));

vi.mock('./geminiSharedResources', () => ({
  getSharedGeminiKeysForRequest: vi.fn().mockResolvedValue([]),
  getPreferredAnalysisModel: vi.fn().mockReturnValue('gemini-4-hydrogen'),
  getPreferredSummaryModel: vi.fn().mockReturnValue('gemini-helium'),
}));

import {
  analyzeComprehensiveHealth,
  askHealthAssistant,
  extractHealthEventWithProgress,
  isOcrCancelledError,
  resetGeminiGatewayCircuitBreaker,
  streamHealthAssistant,
  summarizeHealthProfile,
} from './geminiService';
import { aiTraceStore } from './aiTraceLogger';
import { getSharedGeminiKeysForRequest } from './geminiSharedResources';
import { getFirebaseIdToken } from './googleDriveService';
import { createHealthProfile } from './healthProfile';

const member = { id: 'm1', name: 'Truong Anh Tuan' } as FamilyMember;
const profile: HealthProfile = createHealthProfile(member);
profile.summary.narrative = 'Tóm tắt dữ liệu hồ sơ hiện có.';
profile.summary.narrativeUpdatedAt = new Date().toISOString();
profile.dataUpdatedAt = '2026-01-01T00:00:00.000Z';

function sseResponse(events: unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('Gemini service dual-mode routing (backend + direct device fallback)', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    resetGeminiGatewayCircuitBreaker();
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue([]);
    vi.mocked(getFirebaseIdToken).mockResolvedValue(null);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('uses the configured backend and explains HTML responses instead of parsing them as JSON', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com/');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html>', {
      headers: { 'Content-Type': 'text/html' },
      status: 200,
    }));

    await expect(askHealthAssistant('Question', member, profile))
      .rejects.toThrow('trả về HTML thay vì JSON (HTTP 200)');

    expect(vi.mocked(globalThis.fetch).mock.calls[0][0])
      .toBe('https://api.example.com/api/gemini/ask-assistant');
  });

  it('keeps Web/Preview requests on the backend instead of calling browser GoogleGenAI on 404 HTML', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-preview-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html' },
    }));

    await expect(askHealthAssistant('Lần gần nhất tôi khám ở đâu?', member, profile))
      .rejects.toThrow('trả về HTML thay vì JSON (HTTP 404)');

    expect(globalThis.fetch).toHaveBeenCalledOnce();
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('does not use the client executor when a configured backend route returns 404 on Web', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-preview-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html' },
    }));

    await expect(askHealthAssistant('Lần gần nhất tôi khám ở đâu?', member, profile))
      .rejects.toThrow('trả về HTML thay vì JSON (HTTP 404)');

    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('does not fall back to browser streaming when Web/Preview receives 404 HTML', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-preview-stream-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html>', {
      status: 404,
      headers: { 'Content-Type': 'text/html' },
    }));

    await expect(streamHealthAssistant(
      'Lần gần nhất tôi khám ở đâu?',
      member,
      profile,
      () => {},
    )).rejects.toThrow('HTML thay vì JSON (HTTP 404)');

    expect(generateContentStreamMock).not.toHaveBeenCalled();
  });

  it('uses the shared device executor on APK even when a backend URL is configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-device-key']);
    generateContentMock.mockResolvedValue({ text: 'Câu trả lời từ Gemini trên thiết bị.' });
    globalThis.fetch = vi.fn();

    const result = await askHealthAssistant('Lần gần nhất tôi khám ở đâu?', member, profile);

    expect(result.answer).toBe('Câu trả lời từ Gemini trên thiết bị.');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
    expect((generateContentMock.mock.calls[0][1] as { model: string }).model).toBe('gemini-3.5-flash-lite');
  });

  it('does not attempt a backend request before direct APK chat execution', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-device-key']);
    generateContentMock.mockResolvedValue({ text: 'Câu trả lời sau khi chuyển sang Gemini trực tiếp.' });
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await askHealthAssistant('Lần gần nhất tôi khám ở đâu?', member, profile);

    expect(result.answer).toBe('Câu trả lời sau khi chuyển sang Gemini trực tiếp.');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('streams APK assistant responses directly even when a backend URL is configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-stream-device-key']);
    generateContentStreamMock.mockImplementation(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { text: 'Luồng trả lời trực tiếp.' };
      },
    }));
    globalThis.fetch = vi.fn();

    const chunks: string[] = [];
    const result = await streamHealthAssistant(
      'Lần gần nhất tôi khám ở đâu?',
      member,
      profile,
      (chunk) => chunks.push(chunk),
    );

    expect(result.answer).toBe('Luồng trả lời trực tiếp.');
    expect(chunks.join('')).toBe(result.answer);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentStreamMock).toHaveBeenCalledOnce();
    expect((generateContentStreamMock.mock.calls[0][1] as { model: string }).model).toBe('gemini-3.5-flash-lite');
  });

  it('sends matching OCR evidence to the assistant chat request', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-assistant-evidence-key']);
    const documentProfile: HealthProfile = {
      ...profile,
      timeline: [{
        id: 'old-pathology-event',
        sourceFileId: 'private-source-id',
        sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
        type: 'test_result',
        title: 'Kết quả mô bệnh học',
        date: '2024-01-03',
        diagnoses: [],
        medications: [],
        metrics: [],
        extractedData: {
          'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
        },
        recordedAt: '2024-01-03T08:00:00.000Z',
      }],
      sources: [{
        driveFileId: 'private-drive-id',
        fileName: 'ket-qua-mo-benh-hoc.pdf',
        mimeType: 'application/pdf',
        uploadedAt: '2026-12-02T00:00:00.000Z',
        status: 'processed',
        contentIndexPages: [
          'Kết luận mô bệnh học: không thấy nghịch sản hoặc ung thư.',
        ],
        contentIndexComplete: true,
      }],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      { text: 'Tài liệu ghi nhận không thấy ung thư.' },
    ]));

    await streamHealthAssistant(
      'Kết luận mô bệnh học có ung thư không?',
      member,
      documentProfile,
      () => {},
    );

    const requestBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(requestBody.profile.assistantRetrievedEvidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceTitle: 'ket-qua-mo-benh-hoc.pdf',
          excerpt: 'Kết luận mô bệnh học: không thấy nghịch sản hoặc ung thư.',
        }),
      ]),
    );
    expect(requestBody.profile.assistantMatchedEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          title: 'Kết quả mô bệnh học',
          sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
          extractedData: {
            'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
          },
        }),
      ]),
    );
    expect(JSON.stringify(requestBody.profile)).not.toContain('private-drive-id');
    expect(JSON.stringify(requestBody.profile)).toContain('private-source-id');
  });

  it('sends structured menstrual-cycle records in the chat profile context', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    const cycleProfile: HealthProfile = {
      ...profile,
      cycles: [
        {
          id: 'cycle-older',
          startDate: '2026-11-08',
          flowLevel: 'medium',
          updatedAt: '2026-11-08T08:00:00.000Z',
        },
        {
          id: 'cycle-latest',
          startDate: '2026-12-03',
          flowLevel: 'medium',
          updatedAt: '2026-12-03T08:00:00.000Z',
        },
      ],
      cycleSettings: { defaultCycleLength: 25, defaultPeriodLength: 7 },
    };
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      answer: 'Kỳ gần nhất được ghi nhận bắt đầu ngày 3/12/2026.',
      modelUsed: 'gemini-3.5-flash-lite',
    }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }));

    await askHealthAssistant('Kỳ kinh gần nhất bắt đầu khi nào?', member, cycleProfile);

    const requestBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(requestBody.profile.menstrualCycleContext).toMatchObject({
      lastPeriodStart: '2026-12-03',
      recordedCycleCount: 2,
      recentRecordedCycles: [
        { startDate: '2026-11-08', flowLevel: 'medium' },
        { startDate: '2026-12-03', flowLevel: 'medium' },
      ],
    });

    const { createHealthAssistantPrompt } = await import('./healthAiPrompts');
    const serializedPrompt = createHealthAssistantPrompt(
      'Sức khỏe kinh nguyệt thế nào?',
      member.name,
      requestBody.profile,
      [],
      { summary: null, citations: [] },
    );
    const parsedPrompt = JSON.parse(serializedPrompt) as {
      healthProfile: { menstrualCycleContext?: { lastPeriodStart?: string } };
    };
    expect(parsedPrompt.healthProfile.menstrualCycleContext?.lastPeriodStart).toBe('2026-12-03');
  });

  it('streams directly on APK without probing a configured backend', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://ais-pre.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-apk-404-key']);
    generateContentStreamMock.mockImplementation(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { text: 'Trả lời fallback từ APK khi backend 404.' };
      },
    }));
    globalThis.fetch = vi.fn();

    const chunks: string[] = [];
    const result = await streamHealthAssistant(
      'Lần gần nhất tôi khám ở đâu?',
      member,
      profile,
      (chunk) => chunks.push(chunk),
    );

    expect(result.answer).toBe('Trả lời fallback từ APK khi backend 404.');
    expect(chunks.join('')).toBe(result.answer);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentStreamMock).toHaveBeenCalledOnce();
  });

  it('runs OCR directly on APK without probing a configured backend', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://ais-pre.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-apk-ocr-404-key']);
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({
        title: 'Đơn thuốc nội khoa',
        date: '2026-10-12',
        type: 'prescription',
        diagnoses: ['Tăng huyết áp'],
        medications: [],
        metrics: [],
      }),
    });
    globalThis.fetch = vi.fn();

    const file = new File([new Uint8Array([1, 2, 3])], 'don-thuoc.jpg', { type: 'image/jpeg' });
    const result = await extractHealthEventWithProgress(file, member);

    expect(result.extracted.title).toBe('Đơn thuốc nội khoa');
    expect(result.extracted.date).toBe('2026-10-12');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('does not fall back to browser streaming when Web/Preview receives 200 HTML instead of SSE', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-preview-spa-html-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('<!doctype html><div id="root"></div>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    }));

    await expect(streamHealthAssistant(
      'Lần gần nhất tôi khám ở đâu?',
      member,
      profile,
      () => {},
    )).rejects.toThrow('HTML thay vì JSON (HTTP 200)');

    expect(generateContentStreamMock).not.toHaveBeenCalled();
  });

  it('routes Web chat and AI-resource keys through the shared backend', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-workspace-key']);
    vi.mocked(getFirebaseIdToken).mockResolvedValue('firebase-id-token');
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      answer: 'Thông tin tham khảo [1].',
      citations: [{ title: 'WHO', url: 'https://www.who.int/health-topics/example' }],
    }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }));

    const result = await askHealthAssistant(
      'Question',
      member,
      profile,
      [{ role: 'user', text: 'Previous question' }],
    );

    expect(result.answer).toBe('Thông tin tham khảo [1].');
    expect(result.citations).toEqual([
      { title: 'WHO', url: 'https://www.who.int/health-topics/example' },
    ]);
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0])
      .toBe('https://api.example.com/api/gemini/ask-assistant');
    expect(vi.mocked(globalThis.fetch).mock.calls[0][1]?.headers)
      .toMatchObject({ Authorization: 'Bearer firebase-id-token' });
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.clientGeminiKeys).toEqual(['AIzaSy-workspace-key']);
    expect(body.history).toEqual([{ role: 'user', text: 'Previous question' }]);
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('routes Web assistant streaming through the backend and forwards trusted citations', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-stream-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      { type: 'sources', citations: [{ title: 'CDC', url: 'https://www.cdc.gov/diabetes/basics/index.html' }] },
      { text: 'Câu trả lời từ backend.' },
      { type: 'done' },
    ]));

    const chunks: string[] = [];
    const sources: Array<{ title: string; url: string }> = [];
    const result = await streamHealthAssistant(
      'Câu hỏi y tế',
      member,
      profile,
      (chunk) => chunks.push(chunk),
      [],
      (citations) => sources.push(...citations),
    );

    expect(result.answer).toBe('Câu trả lời từ backend.');
    expect(chunks.join('')).toBe(result.answer);
    expect(sources).toEqual([
      { title: 'CDC', url: 'https://www.cdc.gov/diabetes/basics/index.html' },
    ]);
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0])
      .toBe('https://api.example.com/api/gemini/ask-assistant');
    expect(generateContentStreamMock).not.toHaveBeenCalled();
    const sentBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(sentBody.profile.assistantOverview).toMatchObject({
      asOfDate: expect.any(String),
      medicationSchedule: { date: expect.any(String), totalDoses: 0 },
      followUps: { appointments: [] },
      healthMetricCharts: [],
    });
  });

  it('routes Web OCR through the backend with the same workspace keys', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-ocr-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([{
      type: 'complete',
      extracted: {
        title: 'Kết quả khám',
        type: 'test_result',
        contentIndexPages: ['Nội dung trang 1'],
        contentIndexComplete: true,
      },
      modelUsed: 'gemini-3.5-flash-lite',
      totalPages: 1,
      processedPages: 1,
    }]));

    const result = await extractHealthEventWithProgress(
      new File(['image'], 'report.jpg', { type: 'image/jpeg' }),
      member,
    );

    expect(result.extracted.title).toBe('Kết quả khám');
    expect(result.contentIndexComplete).toBe(true);
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0])
      .toBe('https://api.example.com/api/gemini/extract-health-event');
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.clientGeminiKeys).toEqual(['AIzaSy-ocr-key']);
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('runs APK OCR directly even when a backend URL is configured', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-ocr-device-key']);
    generateContentMock.mockResolvedValue({
      text: JSON.stringify({
        title: 'Kết quả khám trực tiếp',
        type: 'test_result',
        pageTexts: ['Nội dung trang 1'],
      }),
    });
    globalThis.fetch = vi.fn();

    const result = await extractHealthEventWithProgress(
      new File(['image'], 'report.jpg', { type: 'image/jpeg' }),
      member,
    );

    expect(result.extracted.title).toBe('Kết quả khám trực tiếp');
    expect(result.contentIndexComplete).toBe(true);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('forwards OCR cancellation to the Web backend request', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-ocr-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([{
      type: 'complete',
      extracted: { title: 'Kết quả khám' },
      modelUsed: 'gemini-3.5-flash-lite',
      totalPages: 1,
      processedPages: 1,
    }]));
    const controller = new AbortController();

    await extractHealthEventWithProgress(
      new File(['image'], 'report.jpg', { type: 'image/jpeg' }),
      member,
      undefined,
      { signal: controller.signal },
    );

    expect(vi.mocked(globalThis.fetch).mock.calls[0][1]?.signal).toBe(controller.signal);
  });

  it('routes Web comprehensive analysis to the backend with the selected model', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-analysis-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      result: {
        healthScore: 88,
        overallAssessment: 'Đánh giá tổng quát.',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      },
      modelUsed: 'gemini-4-hydrogen',
    }), {
      headers: { 'Content-Type': 'application/json' },
      status: 200,
    }));

    const analysis = await analyzeComprehensiveHealth(member, profile);

    expect(analysis.modelUsed).toBe('gemini-4-hydrogen');
    expect(analysis.result.modelUsed).toBe('gemini-4-hydrogen');
    expect(analysis.aiAnalysis.modelUsed).toBe('gemini-4-hydrogen');
    expect(analysis.result.healthScore).toBe(88);
    expect(vi.mocked(globalThis.fetch).mock.calls[0][0])
      .toBe('https://api.example.com/api/gemini/analyze-comprehensive');
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.model).toBe('gemini-4-hydrogen');
    expect(body.clientGeminiKeys).toEqual(['AIzaSy-analysis-key']);
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('refuses comprehensive analysis when the saved narrative fingerprint is stale', async () => {
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;
    const staleProfile = {
      ...profile,
      summary: {
        ...profile.summary,
        narrativeUpdatedAt: '2020-01-01T00:00:00.000Z',
      },
    };

    await expect(analyzeComprehensiveHealth(member, staleProfile))
      .rejects.toThrow('Bản tóm tắt hồ sơ đã cũ hoặc chưa được lưu');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('uses the shared device executor for APK chat without attempting the configured backend', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-device-key']);
    generateContentMock.mockResolvedValue({ text: 'Câu trả lời dự phòng trên APK.' });
    globalThis.fetch = vi.fn();

    const result = await askHealthAssistant('Lần gần nhất tôi khám ở đâu?', member, profile);

    expect(result.answer).toBe('Câu trả lời dự phòng trên APK.');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('compacts bulky profile sources and aiDeepAnalysis while preserving the entire longitudinal timeline for comprehensive analysis', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_APP_MODE', 'web');
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-compact-key']);
    const { prepareDataForDeepDive } = await import('./deepDiveDataPrep');

    const timeline = Array.from({ length: 20 }, (_, idx) => {
      const year = 2021 + Math.floor(idx / 4);
      const month = String((idx % 4) * 3 + 1).padStart(2, '0');
      const date = `${year}-${month}-10`;
      return {
        id: `e${idx + 1}`,
        sourceFileId: `f${idx + 1}`,
        sourceFileName: `doc_${idx + 1}.pdf`,
        type: 'test_result',
        title: `Xét nghiệm mốc ${idx + 1}`,
        date,
        diagnoses: idx === 0 ? ['Tiền tiểu đường (khởi phát 2021)'] : ['Rối loạn lipid'],
        medications: [{ name: `Thuốc ${idx + 1}`, dosage: '10mg' }],
        metrics: [
          { name: 'Cholesterol', standardKey: 'CHOLESTEROL', value: 5.5 + idx * 0.1, unit: 'mmol/L', status: 'high' },
          { name: 'Vitamin D phụ trợ', standardKey: 'VITAMIN_D', value: 42, unit: 'ng/mL', status: 'normal' },
        ],
        ...(idx === 19
          ? {
              imagingResults: [{
                modality: 'Siêu âm ổ bụng',
                findings: 'Thành túi mật có nhiều cấu trúc echo dày, dmax# 5 mm.',
                conclusion: 'Đa polyp túi mật.',
              }],
            }
          : {}),
        recordedAt: `${date}T00:00:00.000Z`,
      };
    });

    const bulkyProfile = {
      schemaVersion: 2,
      member,
      timeline,
      sources: [
        {
          driveFileId: 'f1',
          fileName: 'doc.pdf',
          mimeType: 'application/pdf',
          uploadedAt: '2026-11-10T00:00:00.000Z',
          status: 'processed',
          contentIndexPages: ['Huge raw OCR text '.repeat(1000)],
        },
      ],
      summary: {
        latestDiagnoses: ['Rối loạn lipid'],
        latestMetrics: {},
      },
      aiDeepAnalysis: {
        analyzedAt: '2026-11-10T00:00:00.000Z',
        healthScore: 80,
        overallAssessment: 'Verbose prior analysis',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      },
      createdAt: '2021-01-10T00:00:00.000Z',
      updatedAt: '2026-11-10T00:00:00.000Z',
    } as unknown as HealthProfile;
    bulkyProfile.summary.narrative = 'Tóm tắt dữ liệu hồ sơ đầy đủ.';
    bulkyProfile.summary.narrativeUpdatedAt = new Date().toISOString();
    bulkyProfile.dataUpdatedAt = '2026-01-01T00:00:00.000Z';

    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      result: {
        healthScore: 85,
        overallAssessment: 'OK',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: { criticalAlerts: [], specialistReferrals: [], timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] } },
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await analyzeComprehensiveHealth(member, bulkyProfile);
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.profile.sources).toEqual([]);
    expect(body.profile.aiDeepAnalysis).toBeUndefined();
    expect(body.profile.timeline).toHaveLength(20);
    expect(body.profile.timeline[0].id).toBe('e1');
    expect(body.profile.timeline[19].imagingResults[0]).toMatchObject({
      findings: 'Thành túi mật có nhiều cấu trúc echo dày, dmax# 5 mm.',
      conclusion: 'Đa polyp túi mật.',
    });

    const prepared = prepareDataForDeepDive(member, body.profile);
    expect(prepared.totalEvents).toBe(20);
    expect(prepared.tm).toHaveLength(20);
    expect(prepared.focusWindow.years).toBe(3);
    expect(prepared.focusWindow.historicalBefore3YearsCount).toBeGreaterThan(0);
    expect(prepared.focusWindow.recent3YearsEventCount).toBeGreaterThan(0);
    expect(prepared.tm[0].d).toBe('2021-01-10');
    expect(prepared.tm[0].inFocus3Y).toBe(false);
    expect(prepared.tm[0].diag).toContain('Tiền tiểu đường (khởi phát 2021)');
    expect(prepared.tm[0].meds).toEqual([{ n: 'Thuốc 1', dos: '10mg' }]);
    expect(prepared.tm[0].metrics?.map((m: { key: string }) => m.key)).toEqual(['CHOLESTEROL']);
    expect(prepared.tm[prepared.tm.length - 1].inFocus3Y).toBe(true);
    expect(prepared.tm[prepared.tm.length - 1].metrics?.map((m: { key: string }) => m.key)).toEqual([
      'CHOLESTEROL',
      'VITAMIN_D',
    ]);
    expect(prepared.tm[19].img).toEqual([{
      mod: 'Siêu âm ổ bụng',
      finding: 'Thành túi mật có nhiều cấu trúc echo dày, dmax# 5 mm.',
      conclusion: 'Đa polyp túi mật.',
    }]);
  });

  it('preserves quantitative ultrasound findings for assistant questions', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-assistant-imaging-key']);
    globalThis.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      success: true,
      answer: 'Hồ sơ ghi nhận polyp túi mật dmax 5 mm.',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));

    await askHealthAssistant('Kích thước polyp túi mật là bao nhiêu?', member, {
      ...profile,
      timeline: [{
        id: 'ultrasound-1',
        sourceFileId: 'file-1',
        sourceFileName: 'ultrasound.pdf',
        type: 'imaging',
        title: 'Siêu âm ổ bụng',
        date: '2026-06-08',
        diagnoses: [],
        medications: [],
        metrics: [],
        imagingResults: [{
          modality: 'Siêu âm ổ bụng',
          findings: 'Đa polyp túi mật, dmax# 5 mm.',
          conclusion: 'Đa polyp túi mật.',
        }],
        recordedAt: '2026-06-08T00:00:00.000Z',
      }],
    });

    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.profile.timeline[0].imagingResults[0]).toMatchObject({
      findings: 'Đa polyp túi mật, dmax# 5 mm.',
      conclusion: 'Đa polyp túi mật.',
    });
  });

  it('falls back from APK direct streaming to non-stream execution when stream fails with zero chunks', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-fallback-key']);
    generateContentStreamMock.mockRejectedValue(new TypeError('Failed to fetch'));
    generateContentMock.mockResolvedValue({ text: 'Câu trả lời dự phòng non-stream.' });

    const chunks: string[] = [];
    const result = await streamHealthAssistant(
      'Lần gần nhất khám ở đâu?',
      member,
      profile,
      (chunk) => chunks.push(chunk),
    );

    expect(result.answer).toBe('Câu trả lời dự phòng non-stream.');
    expect(chunks.join('')).toBe('Câu trả lời dự phòng non-stream.');
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('forwards referenced familyContexts including blood pressure vitals to backend and direct fallback', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-family-key']);
    const tuAnh = { id: 'm2', name: 'Vũ Thị Tú Anh' } as FamilyMember;
    const tuAnhProfile = {
      schemaVersion: 2,
      member: tuAnh,
      timeline: [{
        id: 'evt-bp',
        sourceFileId: 'f-bp',
        sourceFileName: 'kham.pdf',
        type: 'comprehensive_exam',
        title: 'Khám sức khỏe',
        date: '2026-06-15',
        physicalExam: { bp_mmHg: '115/75', pulse_bpm: 72 },
        diagnoses: [],
        medications: [],
        metrics: [],
        recordedAt: '2026-06-15T00:00:00.000Z',
      }],
      sources: [],
      summary: { latestDiagnoses: [], latestMetrics: {} },
      createdAt: '2026-06-15T00:00:00.000Z',
      updatedAt: '2026-06-15T00:00:00.000Z',
    } as unknown as HealthProfile;

    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      { text: 'Huyết áp của Vũ Thị Tú Anh ngày 2026-06-15 là 115/75 mmHg.' },
      { type: 'done' },
    ]));

    const chunks: string[] = [];
    const result = await streamHealthAssistant(
      'Huyết áp của Tú Anh là bao nhiêu ',
      member,
      profile,
      (chunk) => chunks.push(chunk),
      [],
      undefined,
      [{ member: tuAnh, profile: tuAnhProfile }],
    );

    expect(result.answer).toContain('115/75');
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.familyContexts).toHaveLength(1);
    expect(body.familyContexts[0].member.name).toBe('Vũ Thị Tú Anh');
    expect(body.familyContexts[0].profile.timeline[0].physicalExam.bp_mmHg).toBe('115/75');

    // Now test direct APK streaming fallback sends referencedFamilyMembers in prompt JSON
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    generateContentStreamMock.mockImplementation(async (_apiKey: string, args: any) => {
      const promptJson = JSON.parse(args.contents[0].text);
      expect(promptJson.referencedFamilyMembers).toHaveLength(1);
      expect(promptJson.referencedFamilyMembers[0].memberName).toBe('Vũ Thị Tú Anh');
      expect(promptJson.referencedFamilyMembers[0].healthProfile.latestPhysicalExam.bp_mmHg).toBe('115/75');
      return {
        async *[Symbol.asyncIterator]() {
          yield { text: 'Huyết áp của Vũ Thị Tú Anh là 115/75 mmHg.' };
        },
      };
    });

    const directResult = await streamHealthAssistant(
      'Huyết áp của Tú Anh là bao nhiêu ',
      member,
      profile,
      () => {},
      [],
      undefined,
      [{ member: tuAnh, profile: tuAnhProfile }],
    );
    expect(directResult.answer).toContain('115/75');
  });

  it('correctly detects cancellation errors via isOcrCancelledError', () => {
    const abortedSignal = AbortSignal.abort();
    expect(isOcrCancelledError(new DOMException('Aborted', 'AbortError'))).toBe(true);
    expect(isOcrCancelledError(new Error('Tác vụ số hóa đã được dừng lại.'))).toBe(true);
    expect(isOcrCancelledError(new Error('OCR was cancelled.'))).toBe(true);
    expect(isOcrCancelledError(new Error('Failed to fetch'), abortedSignal)).toBe(true);
    expect(isOcrCancelledError(new Error('503 Service Unavailable'))).toBe(false);
  });

  it('propagates server SSE error messages instead of swallowing them', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      {
        type: 'error',
        error: 'Máy chủ AI Google hiện đang bận hoặc quá tải (503 Service Unavailable).',
      },
    ]));

    await expect(extractHealthEventWithProgress(
      new File(['data'], 'test.pdf', { type: 'application/pdf' }),
      member,
    )).rejects.toThrow('503 Service Unavailable');
  });

  it('forwards OCR cancellation to the Web backend without a direct fallback', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.stubEnv('VITE_APP_MODE', 'web');
    const controller = new AbortController();
    globalThis.fetch = vi.fn().mockImplementation(async () => {
      controller.abort();
      throw new DOMException('The user aborted a request.', 'AbortError');
    });

    await expect(extractHealthEventWithProgress(
      new File(['data'], 'test.pdf', { type: 'application/pdf' }),
      member,
      undefined,
      { signal: controller.signal },
    )).rejects.toThrow();

    expect(generateContentMock).not.toHaveBeenCalled();
  });

  it('forwards extractedData, bloodType, and older blood-group events beyond the latest 12 events to assistant', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-blood-group-key']);

    const olderBloodEvent = {
      id: 'evt-blood-2024',
      sourceFileId: 'f-blood',
      sourceFileName: 'nhom_mau.pdf',
      type: 'test_result' as const,
      title: 'Kết quả xét nghiệm nhóm máu',
      date: '2024-05-29',
      diagnoses: [],
      medications: [],
      metrics: [],
      extractedData: {
        nhom_mau: 'AB',
        rhesus_factor: 'Dương',
      },
      notes: 'Nhóm máu (ABO + Rhesus) tự động: AB, Rhesus Factor: Dương.',
      recordedAt: '2024-05-29T00:00:00.000Z',
    };
    const newerEvents = Array.from({ length: 14 }, (_, idx) => ({
      id: `evt-new-${idx + 1}`,
      sourceFileId: `f-${idx + 1}`,
      sourceFileName: `doc-${idx + 1}.pdf`,
      type: 'medical_report' as const,
      title: `Khám định kỳ ${idx + 1}`,
      date: `2025-${String((idx % 12) + 1).padStart(2, '0')}-15`,
      diagnoses: [],
      medications: [],
      metrics: [],
      recordedAt: `2025-${String((idx % 12) + 1).padStart(2, '0')}-15T00:00:00.000Z`,
    }));

    let capturedPromptJson: any;
    generateContentStreamMock.mockImplementation(async (_apiKey: string, args: any) => {
      capturedPromptJson = JSON.parse(args.contents[0].text);
      return {
        async *[Symbol.asyncIterator]() {
          yield { text: 'Nhóm máu của bạn là AB, Rh Dương.' };
        },
      };
    });

    const result = await streamHealthAssistant(
      'Nhóm máu của tôi là gì',
      member,
      {
        ...profile,
        timeline: [olderBloodEvent, ...newerEvents],
      },
      () => {},
    );

    expect(result.answer).toContain('AB');
    expect(capturedPromptJson.healthProfile.bloodType).toBe('AB (Rh Dương)');
    expect(capturedPromptJson.healthProfile.latestMetrics.BLOOD_GROUP.value).toBe('AB');
    expect(capturedPromptJson.healthProfile.latestExtractedData.nhom_mau.value).toBe('AB');
    expect(
      capturedPromptJson.healthProfile.assistantMatchedEvents.some(
        (evt: any) => evt.extractedData?.nhom_mau === 'AB',
      ),
    ).toBe(true);
  });

  it('keeps chat profile payload bounded while retaining an older query-matched source event', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-bounded-payload-key']);

    const oldPathologyEvent = {
      id: 'old-pathology',
      sourceFileId: 'old-pathology-source',
      sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
      type: 'test_result' as const,
      title: 'Kết quả mô bệnh học',
      date: '2020-01-03',
      recordedAt: '2020-01-03T08:00:00.000Z',
      diagnoses: [],
      medications: [],
      metrics: [],
      extractedData: {
        'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
      },
    };
    const noisyEvents = Array.from({ length: 60 }, (_, index) => ({
      id: `noisy-${index}`,
      sourceFileId: `noise-source-${index}`,
      sourceFileName: `report-${index}.pdf`,
      type: 'medical_report' as const,
      title: `Khám tổng quát ${index}`,
      date: `2025-${String((index % 12) + 1).padStart(2, '0')}-15`,
      recordedAt: `2025-${String((index % 12) + 1).padStart(2, '0')}-15T00:00:00.000Z`,
      diagnoses: [],
      medications: [],
      metrics: [],
      notes: 'Ghi chú dài '.repeat(400),
      extractedData: { raw: 'Dữ liệu OCR dài '.repeat(500) },
    }));

    let capturedPromptJson: any;
    generateContentStreamMock.mockImplementation(async (_apiKey: string, args: any) => {
      capturedPromptJson = JSON.parse(args.contents[0].text);
      return {
        async *[Symbol.asyncIterator]() {
          yield { text: 'Kết quả ghi nhận u tuyến ống, nghịch sản độ thấp.' };
        },
      };
    });

    await streamHealthAssistant(
      'Kết luận giải phẫu bệnh trong tài liệu mô bệnh học là gì?',
      member,
      {
        ...profile,
        medicalHistory: {
          surgeries: Array.from({ length: 10 }, () => ({
            procedure: 'Thủ thuật '.repeat(60),
            year: '2025',
            hospital: 'Bệnh viện '.repeat(60),
            notes: 'Ghi chú '.repeat(60),
          })),
          chronicConditions: Array.from({ length: 10 }, () => ({
            condition: 'Bệnh mạn tính '.repeat(60),
            diagnosedYear: '2020',
            status: 'monitored',
            details: 'Theo dõi '.repeat(60),
          })),
        },
        timeline: [oldPathologyEvent, ...noisyEvents],
      },
      () => {},
    );

    const serializedProfile = JSON.stringify(capturedPromptJson.healthProfile);
    expect(serializedProfile.length).toBeLessThanOrEqual(30_000);
    expect(capturedPromptJson.healthProfile.assistantMatchedEvents).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sourceFileId: 'old-pathology-source',
          sourceFileName: 'ket-qua-mo-benh-hoc.pdf',
          extractedData: expect.objectContaining({
            'Kết luận giải phẫu bệnh': 'U tuyến ống, nghịch sản độ thấp.',
          }),
        }),
      ]),
    );
  });

  it('forwards detailLevel setting to backend stream request and direct APK prompt context', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    globalThis.fetch = vi.fn().mockResolvedValue(sseResponse([
      { text: 'Tóm tắt ngắn gọn: chỉ số ổn định.' },
      { type: 'done' },
    ]));

    await streamHealthAssistant(
      'Huyết áp thế nào?',
      member,
      profile,
      () => {},
      [],
      undefined,
      [],
      'concise',
    );

    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(body.detailLevel).toBe('concise');

    // Direct APK fallback
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-detail-key']);
    let directPromptJson: any;
    generateContentStreamMock.mockImplementation(async (_apiKey: string, args: any) => {
      directPromptJson = JSON.parse(args.contents[0].text);
      return {
        async *[Symbol.asyncIterator]() {
          yield { text: 'Tóm tắt ngắn gọn.' };
        },
      };
    });

    await streamHealthAssistant(
      'Huyết áp thế nào?',
      member,
      profile,
      () => {},
      [],
      undefined,
      [],
      'detailed',
    );

    expect(directPromptJson.preferredResponseStyle.detailLevel).toBe('detailed');
    expect(directPromptJson.preferredResponseStyle.instruction).toContain('CHI TIẾT');
  });

  it('uses selectable analysis models directly via streaming in APK execution', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_APP_MODE', 'apk');
    vi.stubEnv('VITE_BACKEND_URL', '');
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-model-key-123456789012345678901234567']);
    const validPayloadText = JSON.stringify({
      healthScore: 86,
      overallAssessment: 'Tổng hợp ổn định.',
      crossCorrelations: [],
      velocityTrends: [],
      chronicSurveillance: [],
      roadmap: {
        criticalAlerts: [],
        specialistReferrals: [],
        timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
      },
    });
    generateContentStreamMock.mockImplementation(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { text: validPayloadText.slice(0, 60) };
        yield { text: validPayloadText.slice(60) };
      },
    }));

    const resHelium = await analyzeComprehensiveHealth(member, profile, 'gemini-helium');
    expect(resHelium.modelUsed).toBe('gemini-helium');
    expect(resHelium.result.modelUsed).toBe('gemini-helium');
    expect(resHelium.aiAnalysis.modelUsed).toBe('gemini-helium');
    expect(generateContentStreamMock.mock.calls[0][1].model).toBe('gemini-helium');

    const recentTraces = aiTraceStore.getRecentTraces();
    const latestTrace = recentTraces[recentTraces.length - 1];
    expect(latestTrace).toMatchObject({
      operation: 'analyze-comprehensive',
      requestedModel: 'gemini-helium',
      summaryModel: 'gemini-helium',
      status: 'success',
    });
    expect(latestTrace.milestones.some((m) => m.name === 'first_token')).toBe(true);

    const res36 = await analyzeComprehensiveHealth(member, profile, 'gemini-3.6-flash');
    expect(res36.modelUsed).toBe('gemini-4-hydrogen');
    expect(res36.result.modelUsed).toBe('gemini-4-hydrogen');
    expect(generateContentStreamMock.mock.calls[1][1].model).toBe('gemini-4-hydrogen');

    const resLegacy8 = await analyzeComprehensiveHealth(member, profile, 'gemini-8-flash');
    expect(resLegacy8.modelUsed).toBe('gemini-4-hydrogen');
    expect(generateContentStreamMock.mock.calls[2][1].model).toBe('gemini-4-hydrogen');

    const resLite = await analyzeComprehensiveHealth(member, profile, 'gemini-3.5-flash-lite');
    expect(resLite.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(resLite.result.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(generateContentStreamMock.mock.calls[3][1].model).toBe('gemini-3.5-flash-lite');
  });

  it('forwards progress events, retries transient pre-chunk 503 gateway errors, and strips split technical IDs mid-stream', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    globalThis.fetch = vi.fn()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(
        sseResponse([
          { type: 'progress', message: 'Đang tra cứu nguồn y khoa uy tín...' },
          { text: 'Kết quả [' },
          { text: 'f25b3622-b83c-4290-85d6-6e07917afb53]' },
          { text: ' ổn định.' },
          { type: 'done' },
        ]),
      );

    const chunks: string[] = [];
    const progressMessages: string[] = [];
    const result = await streamHealthAssistant(
      'Vitamin D bao nhiêu là đủ?',
      member,
      profile,
      (chunk) => chunks.push(chunk),
      [],
      undefined,
      [],
      'balanced',
      [],
      { onProgress: (msg) => progressMessages.push(msg) },
    );

    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    expect(progressMessages).toEqual(['Đang tra cứu nguồn y khoa uy tín...']);
    expect(chunks.join('')).toBe('Kết quả ổn định.');
    expect(result.answer).toBe('Kết quả ổn định.');
  });

  it('aborts direct APK streaming cleanly when AbortSignal triggers', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    vi.stubEnv('VITE_APP_MODE', 'apk');
    const controller = new AbortController();
    globalThis.fetch = vi.fn();
    vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue(['AIzaSy-abort-key']);
    generateContentStreamMock.mockImplementation(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });

    await expect(
      streamHealthAssistant(
        'Câu hỏi',
        member,
        profile,
        () => {},
        [],
        undefined,
        [],
        'balanced',
        [],
        { signal: controller.signal },
      ),
    ).rejects.toThrow();

    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(generateContentStreamMock).toHaveBeenCalledOnce();
  });

  it('uses direct APK execution and keeps the configured analysis model fixed without falling back to other models', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
      vi.stubEnv('VITE_APP_MODE', 'apk');
      vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
      vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue([
        'AIzaSy-fixed-key-1-01234567890123456789012345',
        'AIzaSy-fixed-key-2-01234567890123456789012345',
      ]);

      // Analysis remains pinned strictly to the configured model; APK routes directly and rotates keys only.
      globalThis.fetch = vi.fn();
      const err503 = Object.assign(
        new Error('{"error":{"code":503,"message":"UNAVAILABLE","status":"UNAVAILABLE"}}'),
        { status: 503 },
      );
      const validDeepPayload = JSON.stringify({
        healthScore: 84,
        overallAssessment: 'Tổng hợp ổn định với key thứ 2 trên cùng model.',
        crossCorrelations: [],
        velocityTrends: [],
        chronicSurveillance: [],
        roadmap: {
          criticalAlerts: [],
          specialistReferrals: [],
          timeBoundPlan: { next3Months: [], next6Months: [], next12Months: [] },
        },
      });
      generateContentStreamMock
        .mockRejectedValueOnce(err503) // gemini-4-hydrogen key 1 fails
        .mockImplementationOnce(async () => ({
          async *[Symbol.asyncIterator]() {
            yield { text: validDeepPayload };
          },
        })); // gemini-4-hydrogen key 2 succeeds

      const firstPromise = analyzeComprehensiveHealth(member, profile, 'gemini-4-hydrogen');
      await vi.runAllTimersAsync();
      const first = await firstPromise;

      expect(first.modelUsed).toBe('gemini-4-hydrogen');
      expect(first.result.healthScore).toBe(84);
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect(generateContentStreamMock.mock.calls.map(([, args]) => (args as { model: string }).model)).toEqual([
        'gemini-4-hydrogen',
        'gemini-4-hydrogen',
      ]);

      // Even if all passes on the configured model fail, it must NOT switch to any other model.
      generateContentStreamMock.mockReset();
      generateContentStreamMock.mockRejectedValue(err503);
      vi.mocked(getSharedGeminiKeysForRequest).mockResolvedValue([
        'AIzaSy-fixed-only-key-01234567890123456789012345',
      ]);
      const failPromise = analyzeComprehensiveHealth(member, profile, 'gemini-helium');
      const handledRejection = failPromise.catch((err) => err);
      await vi.runAllTimersAsync();
      const caughtError = await handledRejection;
      expect(caughtError).toBeInstanceOf(Error);
      const attemptedModels = generateContentStreamMock.mock.calls.map(([, args]) => (args as { model: string }).model);
      expect(attemptedModels.length).toBeGreaterThan(0);
      expect(attemptedModels.every((m) => m === 'gemini-helium')).toBe(true);

      // Summaries use the independent summaryModel choice (default gemini-helium) and lock without model switching.
      generateContentMock.mockReset();
      generateContentMock.mockResolvedValueOnce({ text: JSON.stringify({ summary: 'Tóm tắt mặc định Helium.' }) });
      const defaultSummaryPromise = summarizeHealthProfile(member, profile);
      await vi.runAllTimersAsync();
      const defaultSummaryText = await defaultSummaryPromise;

      expect(defaultSummaryText).toBe('Tóm tắt mặc định Helium.');
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect((generateContentMock.mock.calls[0][1] as { model: string }).model).toBe('gemini-helium');

      generateContentMock.mockReset();
      generateContentMock.mockResolvedValueOnce({ text: JSON.stringify({ summary: 'Tóm tắt bằng Hydrogen.' }) });
      const hydrogenSummaryPromise = summarizeHealthProfile(member, profile, 'gemini-4-hydrogen');
      await vi.runAllTimersAsync();
      const hydrogenSummaryText = await hydrogenSummaryPromise;

      expect(hydrogenSummaryText).toBe('Tóm tắt bằng Hydrogen.');
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect((generateContentMock.mock.calls[0][1] as { model: string }).model).toBe('gemini-4-hydrogen');

      generateContentMock.mockReset();
      generateContentMock.mockResolvedValueOnce({ text: JSON.stringify({ summary: 'Tóm tắt Lite.' }) });
      const liteSummaryPromise = summarizeHealthProfile(member, profile, 'gemini-3.5-flash-lite');
      await vi.runAllTimersAsync();
      const liteSummaryText = await liteSummaryPromise;

      expect(liteSummaryText).toBe('Tóm tắt Lite.');
      expect(globalThis.fetch).not.toHaveBeenCalled();
      expect((generateContentMock.mock.calls[0][1] as { model: string }).model).toBe('gemini-3.5-flash-lite');
    } finally {
      vi.useRealTimers();
    }
  });

  it('runs pre-flight exhaustive lookup automatically when initial context lacks matched records', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');
    const lookupHandler = vi.fn().mockResolvedValue({
      found: true,
      memberName: member.name,
      matchedTopicCount: 1,
      events: [{ title: 'Khám mắt định kỳ', date: '2025-11-12', diagnoses: ['Cận nhẹ 0.75D'] }],
      searchAudit: { exhaustiveSearchCompleted: true },
    });
    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([{ text: 'Hồ sơ ghi nhận cận nhẹ 0.75D ngày 12/11/2025.' }, { type: 'done' }]),
    );

    const richProfile: HealthProfile = {
      ...profile,
      timeline: [
        {
          id: 'evt-ferritin-1',
          date: '2025-11-12',
          recordedAt: '2025-11-12T08:00:00.000Z',
          type: 'test_result',
          title: 'Xét nghiệm Ferritin định kỳ',
          sourceFileId: 'src-fer',
          sourceFileName: 'ferritin.pdf',
          diagnoses: ['Thiếu sắt nhẹ'],
          medications: [],
          metrics: [],
        },
      ],
    };

    const result = await streamHealthAssistant(
      'Hồ sơ có ghi nhận dị ứng thuốc hay phẫu thuật nào trước đây không?',
      member,
      richProfile,
      () => {},
      [],
      undefined,
      [],
      'balanced',
      [],
      { onLookupFamilyDetails: lookupHandler },
    );

    expect(lookupHandler).toHaveBeenCalledOnce();
    const fetchBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(fetchBody.enableLookupTool).toBe(true);
    expect(fetchBody.profile.detailedHealthLookup).toMatchObject({
      found: true,
      matchedTopicCount: 1,
    });
    expect(result.answer).toContain('0.75D');
  });

  it('handles Web SSE tool_request continuation rounds and post-answer no-data guard cleanly', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');

    // Case 1: Web SSE emits tool_request then client runs lookup and posts continuation
    const matchedProfile: HealthProfile = {
      ...profile,
      timeline: [
        {
          id: 'evt-bp-1',
          date: '2026-10-10',
          recordedAt: '2026-10-10T08:00:00.000Z',
          type: 'test_result',
          title: 'Đo huyết áp',
          sourceFileId: 'src-bp',
          sourceFileName: 'bp.jpg',
          diagnoses: [],
          medications: [],
          metrics: [{ name: 'Huyết áp', value: '125/80', unit: 'mmHg', status: 'normal' }],
        },
      ],
    };

    const toolLookupHandler = vi.fn().mockResolvedValue({
      found: true,
      memberName: member.name,
      matchedTopicCount: 1,
      events: [{ title: 'Đo huyết áp', metrics: [{ name: 'Huyết áp', value: '125/80' }] }],
    });

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(
        sseResponse([
          {
            type: 'tool_request',
            calls: [{ id: 'web-fc-1', name: 'lookupFamilyHealthDetails', args: { topic: 'huyết áp cũ' } }],
            modelContent: { role: 'model', parts: [{ functionCall: { id: 'web-fc-1', name: 'lookupFamilyHealthDetails' } }] },
            contentsUsed: [{ text: 'prompt' }],
          },
        ]),
      )
      .mockResolvedValueOnce(
        sseResponse([{ text: 'Huyết áp ghi nhận ngày 10/10/2026 là 125/80 mmHg.' }, { type: 'done' }]),
      );

    const chunksTool: string[] = [];
    const toolRes = await streamHealthAssistant(
      'Huyết áp gần nhất bao nhiêu?',
      member,
      matchedProfile,
      (chunk) => chunksTool.push(chunk),
      [],
      undefined,
      [],
      'balanced',
      [],
      { onLookupFamilyDetails: toolLookupHandler },
    );

    expect(toolLookupHandler).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    const secondBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1][1]?.body));
    expect(secondBody.toolContinuation.contents).toHaveLength(3);
    expect(toolRes.answer).toBe('Huyết áp ghi nhận ngày 10/10/2026 là 125/80 mmHg.');

    // Case 2: Model claims "chưa có dữ liệu" despite matched profile without invoking tool -> Layer 3 suppresses false negative and recovers
    const guardLookupHandler = vi.fn().mockResolvedValue({
      found: true,
      memberName: member.name,
      matchedTopicCount: 1,
      events: [{ title: 'Đo huyết áp', metrics: [{ name: 'Huyết áp', value: '125/80' }] }],
    });
    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(sseResponse([{ text: 'Hiện tại hồ sơ chưa có dữ liệu huyết áp.' }, { type: 'done' }]))
      .mockResolvedValueOnce(sseResponse([{ text: 'Huyết áp đo ngày 10/10/2026 là 125/80 mmHg.' }, { type: 'done' }]));

    const guardChunks: string[] = [];
    const guardRes = await streamHealthAssistant(
      'Huyết áp gần nhất bao nhiêu?',
      member,
      matchedProfile,
      (chunk) => guardChunks.push(chunk),
      [],
      undefined,
      [],
      'balanced',
      [],
      { onLookupFamilyDetails: guardLookupHandler },
    );

    expect(guardLookupHandler).toHaveBeenCalledOnce();
    expect(globalThis.fetch).toHaveBeenCalledTimes(2);
    // False-negative text was buffered and NOT streamed to UI
    expect(guardChunks.join('')).toBe('Huyết áp đo ngày 10/10/2026 là 125/80 mmHg.');
    expect(guardRes.answer).toBe('Huyết áp đo ngày 10/10/2026 là 125/80 mmHg.');
  });

  it('preserves detailedHealthLookup matched events and evidence when compacted profile is already near 28KB budget', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');

    const bulkyProfile: HealthProfile = {
      ...profile,
      timeline: [
        ...Array.from({ length: 5 }, (_, idx) => ({
          id: `gi-recent-${idx}`,
          date: `2026-12-0${idx + 1}`,
          recordedAt: `2026-12-0${idx + 1}T08:00:00.000Z`,
          type: 'prescription' as const,
          title: `Đơn thuốc dạ dày rất dài số ${idx + 1}`,
          sourceFileId: `s-gi-${idx}`,
          sourceFileName: `gi-${idx}.pdf`,
          diagnoses: [`Viêm dạ dày HP số ${idx + 1}`],
          medications: Array.from({ length: 6 }, (__, mIdx) => ({
            name: `Thuốc tiêu hóa số ${mIdx + 1} `.repeat(3),
            dosage: '40mg uống sáng tối trước ăn 30 phút',
          })),
          metrics: Array.from({ length: 8 }, (__, metricIdx) => ({
            name: `Chỉ số sinh hóa ${metricIdx + 1}`,
            value: 120 + metricIdx,
            unit: 'U/L',
            status: 'warning_high' as const,
          })),
          extractedData: { note: 'Nội soi dạ dày '.repeat(350) },
        })),
        {
          id: 'breast-event-1',
          date: '2024-06-06',
          recordedAt: '2024-06-06T08:00:00.000Z',
          type: 'discharge' as const,
          title: 'Mổ vú',
          sourceFileId: 's-vu-1',
          sourceFileName: 'mo-vu.pdf',
          diagnoses: ['Ung thư vú phải cTisN0M0 (C50)'],
          medications: [],
          metrics: [],
        },
      ],
      sources: [],
      summary: {
        ...profile.summary,
        latestExtractedData: {
          report: {
            key: 'report',
            value: 'Dữ liệu gần nhất '.repeat(350),
            date: '2026-12-01',
          },
        },
      },
    };

    const guardLookupHandler = vi.fn().mockResolvedValue({
      found: true,
      memberName: member.name,
      currentHealthSnapshot: { largeSnapshot: 's'.repeat(3_600) },
      assistantOverview: { largeOverview: 'o'.repeat(8_000) },
      matchedTopicCount: 2,
      events: [
        { date: '2026-09-21', title: 'Tái khám vú', diagnoses: ['Ung thư vú phải pTisN0M0'] },
        { date: '2024-06-06', title: 'Mổ vú', diagnoses: ['Ung thư vú phải cTisN0M0'] },
      ],
      evidence: [
        { sourceTitle: 'mo-vu.pdf', excerpt: 'Ung thư vú phải cTisN0M0 đã phẫu thuật tái tạo.' },
      ],
      searchAudit: { exhaustiveSearchCompleted: true, checkedTimelineEvents: 6 },
    });

    globalThis.fetch = vi
      .fn()
      .mockResolvedValueOnce(sseResponse([{ text: 'Hiện tại hồ sơ chưa có dữ liệu ung thư vú.' }, { type: 'done' }]))
      .mockResolvedValueOnce(sseResponse([{ text: 'Hồ sơ ghi nhận Ung thư vú phải pTisN0M0 đã mổ ngày 06/06/2024.' }, { type: 'done' }]));

    const res = await streamHealthAssistant(
      'ung thư vú',
      member,
      bulkyProfile,
      () => {},
      [],
      undefined,
      [],
      'balanced',
      [],
      { onLookupFamilyDetails: guardLookupHandler },
    );

    expect(guardLookupHandler).toHaveBeenCalledOnce();
    const secondCallBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1][1]?.body));
    expect(JSON.stringify(secondCallBody.profile).length).toBeLessThanOrEqual(28_000);
    expect(secondCallBody.profile.detailedHealthLookup.events).toHaveLength(2);
    expect(secondCallBody.profile.detailedHealthLookup.evidence).toHaveLength(1);
    expect(JSON.stringify(secondCallBody.profile.detailedHealthLookup)).toContain('Ung thư vú phải');
    expect(res.answer).toContain('Ung thư vú phải');
  });

  it('triggers preflight lookup on broad historical comparison queries when timeline exceeds top matched events', async () => {
    vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(false);
    vi.stubEnv('VITE_BACKEND_URL', 'https://api.example.com');

    const longitudinalProfile: HealthProfile = {
      ...profile,
      timeline: Array.from({ length: 8 }, (_, idx) => ({
        id: `visit-${idx + 1}`,
        date: `2025-0${idx + 1}-15`,
        recordedAt: `2025-0${idx + 1}-15T08:00:00.000Z`,
        type: 'medical_report' as const,
        title: `Tái khám định kỳ lần ${idx + 1}`,
        sourceFileId: `src-${idx + 1}`,
        sourceFileName: `kham-${idx + 1}.pdf`,
        diagnoses: ['Theo dõi vú'],
        medications: [],
        metrics: [],
      })),
    };

    const preflightLookupHandler = vi.fn().mockResolvedValue({
      found: true,
      memberName: member.name,
      totalTimelineEvents: 8,
      matchedTopicCount: 5,
      events: [{ date: '2025-08-15', title: 'Tái khám định kỳ lần 8' }],
      timelineCatalog: longitudinalProfile.timeline.map((e) => ({ date: e.date, title: e.title })),
      searchAudit: { exhaustiveSearchCompleted: true, checkedTimelineEvents: 8 },
    });

    globalThis.fetch = vi.fn().mockResolvedValue(
      sseResponse([{ text: 'Tổng hợp toàn bộ 8 lần khám đã được kiểm tra.' }, { type: 'done' }]),
    );

    const result = await streamHealthAssistant(
      'Tổng hợp toàn bộ các lần tái khám qua các năm',
      member,
      longitudinalProfile,
      () => {},
      [],
      undefined,
      [],
      'balanced',
      [],
      { onLookupFamilyDetails: preflightLookupHandler },
    );

    expect(preflightLookupHandler).toHaveBeenCalledOnce();
    const requestBody = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[0][1]?.body));
    expect(requestBody.profile.detailedHealthLookup.timelineCatalog).toHaveLength(8);
    expect(result.answer).toContain('Tổng hợp toàn bộ 8 lần khám');
  });
});
