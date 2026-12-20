import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generateContentMock, generateContentStreamMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn(),
  generateContentStreamMock: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = {
        generateContent: generateContentMock,
        generateContentStream: generateContentStreamMock,
      };
    },
  };
});

import { createGeminiRequestContext } from './geminiRequestContext';
import { cleanErrorMessage } from './geminiErrorMessages';
import { digitizationLogger } from './digitizationLogger';
import {
  describeGeminiError,
  executeGeminiStreamWithPool,
  executeGeminiWithPool,
  GEMINI_TIMEOUTS,
  GeminiToolCallsPendingError,
  getTaskQuota,
  getModelQuota,
  researchHealthQuestionWithPool,
  testGeminiApiKeyDirect,
} from './geminiUnifiedExecutor';
import { TASK_MODELS } from './geminiModels';

describe('Gemini unified executor', () => {
  beforeEach(() => {
    generateContentMock.mockReset();
    generateContentStreamMock.mockReset();
  });

  it('executes a short assistant research request within its configured timeout', async () => {
    generateContentMock.mockResolvedValue({ text: 'Medical source summary.' });

    await expect(executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Search for a medical source.' }],
      requestContext: createGeminiRequestContext(['AIzaSy-test-key-012345678901234567890123456789012345']),
      timeoutMs: 12_000,
      attemptTimeoutMs: 10_000,
      maxPoolPasses: 1,
    })).resolves.toMatchObject({ text: 'Medical source summary.' });

    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('does not switch analysis models when a preferred model fails without fallback models', async () => {
    generateContentMock.mockRejectedValueOnce(Object.assign(
      new Error('You exceeded your current quota, please check your plan and billing details.'),
      { status: 429 },
    ));
    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
    ]);

    await expect(executeGeminiWithPool({
      task: 'analysis',
      preferredModel: 'gemini-helium',
      contents: [{ text: 'Phân tích hồ sơ.' }],
      requestContext,
      maxPoolPasses: 1,
    })).rejects.toThrow('quota');

    expect(generateContentMock).toHaveBeenCalledOnce();
    expect(generateContentMock.mock.calls[0][0].model).toBe('gemini-helium');
  });

  it('uses the same model quota source for task and model reporting', () => {
    expect(getTaskQuota('digitization')).toEqual(getModelQuota(TASK_MODELS.digitization[0]));
    expect(getTaskQuota('summary')).toEqual(getModelQuota(TASK_MODELS.summary[0]));
    expect(getTaskQuota('analysis')).toEqual(getModelQuota(TASK_MODELS.analysis[0]));
    expect(getTaskQuota('assistant')).toEqual(getModelQuota(TASK_MODELS.assistant[0]));
    expect(getModelQuota('gemini-3.5-flash-lite')).toEqual({ rpm: 15 });
    expect(getModelQuota('models/gemini-3.5-flash-lite')).toEqual({ rpm: 15 });
    expect(getModelQuota('gemini-helium')).toEqual({ rpm: 15 });
    expect(getModelQuota('models/gemini-helium')).toEqual({ rpm: 15 });
    expect(getModelQuota('gemini-4-hydrogen')).toEqual({ rpm: 5 });
    expect(getModelQuota('gemini-3.8-flash')).toEqual({ rpm: 5 });
    expect(getModelQuota('gemini-3.6-flash')).toEqual({ rpm: 5 });
    expect(getModelQuota('models/gemini-3.8-flash')).toEqual({ rpm: 5 });
    expect(getModelQuota('gemini-8-flash')).toEqual({ rpm: 5 });
    expect(getModelQuota('gemini-6-flash')).toEqual({ rpm: 5 });
  });

  it('fails over when Gemini confirms RPD exhaustion for one key', async () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    generateContentMock
      .mockRejectedValueOnce(Object.assign(
        new Error('Quota exceeded for requests per day (RPD).'),
        { status: 429 },
      ))
      .mockResolvedValueOnce({ text: 'Succeeded with the next key.' });
    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
      'AIzaSy-another-test-key-01234567890123456789012345678901',
    ]);

    await expect(executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Answer the question.' }],
      requestContext,
      maxPoolPasses: 1,
    })).resolves.toMatchObject({
      text: 'Succeeded with the next key.',
      projectId: 'account-2',
    });

    expect(generateContentMock).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls.some(([level]) => level === 'error')).toBe(false);
    logSpy.mockRestore();
  });

  it('reports RPD exhaustion only after every configured key and fallback model returns an RPD error', async () => {
    generateContentMock.mockRejectedValue(Object.assign(
      new Error('Quota exceeded for requests per day (RPD).'),
      { status: 429 },
    ));
    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
      'AIzaSy-another-test-key-01234567890123456789012345678901',
    ]);

    await expect(executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Answer the question.' }],
      requestContext,
      maxPoolPasses: 1,
    })).rejects.toThrow('All configured Gemini API keys have exhausted daily quota');

    expect(generateContentMock).toHaveBeenCalledTimes(2 * TASK_MODELS.assistant.length);
  });

  it('does not classify a generic 429 or quota-exceeded response as daily exhaustion', () => {
    expect(describeGeminiError(Object.assign(
      new Error('RESOURCE_EXHAUSTED: quota exceeded.'),
      { status: 429 },
    ))).toMatchObject({
      status: 429,
      isRateLimit: true,
      isDailyQuota: false,
      message: expect.stringContaining('giới hạn tần suất'),
    });
    expect(cleanErrorMessage('429 RESOURCE_EXHAUSTED')).toContain('giới hạn tần suất');
    expect(cleanErrorMessage('429 RESOURCE_EXHAUSTED')).not.toContain('Quota Exhausted');
  });

  it('surfaces an RPD quota message only for the all-keys-exhausted result', () => {
    expect(cleanErrorMessage('All configured Gemini API keys have exhausted daily quota.'))
      .toContain('đã hết quota RPD');
  });

  it('reports an internal scheduler wait as backend capacity pressure, not Google quota exhaustion', () => {
    expect(describeGeminiError(
      new Error('Timed out waiting for an available assistant Gemini quota slot.'),
    )).toMatchObject({
      status: 503,
      isRateLimit: false,
      isTransient: true,
      message: expect.stringContaining('chưa cấp được lượt gọi Gemini'),
    });
  });

  it('rotates keys cleanly within a short 12s budget when key 1 fails transiently', async () => {
    vi.useFakeTimers();
    try {
      generateContentMock
        .mockImplementationOnce(async () => {
          vi.advanceTimersByTime(3_000);
          throw new TypeError('Failed to fetch');
        })
        .mockResolvedValueOnce({ text: 'Recovered on second key.' });

      const requestContext = createGeminiRequestContext([
        'AIzaSy-test-key-012345678901234567890123456789012345',
        'AIzaSy-another-test-key-01234567890123456789012345678901',
      ]);

      await expect(executeGeminiWithPool({
        task: 'assistant',
        contents: [{ text: 'Search.' }],
        requestContext,
        timeoutMs: 12_000,
        attemptTimeoutMs: 10_000,
        maxPoolPasses: 1,
      })).resolves.toMatchObject({
        text: 'Recovered on second key.',
        projectId: 'account-2',
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not classify generic plan/billing 429 without RPD details as daily RPD quota exhaustion', async () => {
    const billingError = Object.assign(
      new Error('{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'),
      { status: 429 },
    );
    expect(describeGeminiError(billingError)).toMatchObject({
      status: 429,
      isRateLimit: true,
      isDailyQuota: false,
      isPlanOrBillingQuota: true,
      message: expect.stringContaining('vượt hạn mức sử dụng hoặc gói hiện tại'),
    });
    expect(cleanErrorMessage(billingError.message)).not.toContain('quota ngày (RPD)');

    generateContentMock.mockRejectedValue(billingError);

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
      'AIzaSy-another-test-key-01234567890123456789012345678901',
    ]);

    await expect(executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Answer the question.' }],
      requestContext,
      maxPoolPasses: 2,
    })).rejects.toThrow('You exceeded your current quota');

    // Stops after 1 pass per model across the 2 keys instead of sleeping and retrying pass 2
    expect(generateContentMock).toHaveBeenCalledTimes(2 * TASK_MODELS.assistant.length);
  });

  it('confirms daily RPD exhaustion only when Gemini API QuotaFailure details explicitly report PerDay/RPD', () => {
    const apiRpdDetailsError = Object.assign(
      new Error(JSON.stringify({
        error: {
          code: 429,
          message: 'You exceeded your current quota, please check your plan and billing details.',
          status: 'RESOURCE_EXHAUSTED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
              violations: [
                {
                  quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests',
                  quotaId: 'GenerateRequestsPerDayPerProjectPerModel-FreeTier',
                },
              ],
            },
          ],
        },
      })),
      { status: 429 },
    );
    expect(describeGeminiError(apiRpdDetailsError)).toMatchObject({
      status: 429,
      isRateLimit: true,
      isDailyQuota: true,
      isPlanOrBillingQuota: false,
      message: expect.stringContaining('hết quota ngày (RPD'),
    });
  });

  it('logs optional search grounding quota failures as warnings and cools down repeated search calls', async () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    const billingError = Object.assign(
      new Error('{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'),
      { status: 429 },
    );
    generateContentMock.mockRejectedValue(billingError);

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
      'AIzaSy-another-test-key-01234567890123456789012345678901',
    ]);

    const first = await researchHealthQuestionWithPool('Chế độ ăn giảm mỡ máu nên lưu ý gì?', 'An', { requestContext });
    expect(first).toEqual({ summary: null, citations: [] });
    expect(generateContentMock).toHaveBeenCalledTimes(2);
    expect(logSpy.mock.calls.some(([level]) => level === 'error')).toBe(false);

    const second = await researchHealthQuestionWithPool('Tăng huyết áp nên kiêng gì?', 'An', { requestContext });
    expect(second).toEqual({ summary: null, citations: [] });
    // Second call skips search grounding during cooldown instead of hitting both keys again
    expect(generateContentMock).toHaveBeenCalledTimes(2);
    logSpy.mockRestore();
  });

  it('rotates to next available key for digitization when the first key returns 503 Service Unavailable', async () => {
    generateContentMock
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        expect(model).toBe('gemini-3.5-flash-lite');
        throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
      })
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        expect(model).toBe('gemini-3.5-flash-lite');
        return { text: '{"title":"Kết quả xét nghiệm"}' };
      });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
      'AIzaSy-second-key-01234567890123456789012345678901234',
    ]);

    const result = await executeGeminiWithPool({
      task: 'digitization',
      contents: [{ text: 'Extract OCR' }],
      requestContext,
      maxPoolPasses: 1,
    });

    expect(result.text).toBe('{"title":"Kết quả xét nghiệm"}');
    expect(result.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(result.projectId).toBe('account-2');
    expect(generateContentMock).toHaveBeenCalledTimes(2);
  });

  it('aborts immediately when signal is cancelled during retry backoff', async () => {
    const controller = new AbortController();
    generateContentMock.mockImplementationOnce(async () => {
      // Trigger abort right after first failure
      setTimeout(() => controller.abort(), 10);
      throw Object.assign(new Error('503 Service Unavailable'), { status: 503 });
    });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
    ]);

    await expect(executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Prompt' }],
      requestContext,
      signal: controller.signal,
      maxPoolPasses: 2,
    })).rejects.toThrow();
  });

  it('retries transient ApiError across default 4 pool passes and logs warn when exhausted', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    try {
      const transientApiError = Object.assign(new Error('{"error":{"code":503,"message":"Unavailable","status":"UNAVAILABLE"}}'), {
        name: 'ApiError',
        status: 503,
      });

      generateContentMock
        .mockRejectedValueOnce(transientApiError)
        .mockRejectedValueOnce(transientApiError)
        .mockResolvedValueOnce({ text: 'Recovered on pass 3.' });

      const context1 = createGeminiRequestContext(['AIzaSy-test-key-012345678901234567890123456789012345']);
      const promise1 = executeGeminiWithPool({
        task: 'analysis',
        contents: [{ text: 'Analyze' }],
        requestContext: context1,
      });
      await vi.runAllTimersAsync();
      await expect(promise1).resolves.toMatchObject({ text: 'Recovered on pass 3.' });
      expect(generateContentMock).toHaveBeenCalledTimes(3);

      // Exhaust all 4 default passes transiently -> throws error without console.error (logs warn)
      generateContentMock.mockReset();
      generateContentMock.mockRejectedValue(transientApiError);
      const context2 = createGeminiRequestContext(['AIzaSy-another-key-01234567890123456789012345678901']);
      const promise2 = executeGeminiWithPool({
        task: 'analysis',
        fallbackModels: [],
        contents: [{ text: 'Analyze' }],
        requestContext: context2,
      });
      const assertion = expect(promise2).rejects.toThrow();
      await vi.runAllTimersAsync();
      await assertion;
      expect(generateContentMock).toHaveBeenCalledTimes(4);
      expect(logSpy.mock.calls.some(([level]) => level === 'error')).toBe(false);
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('surfaces model unavailability (404) and RPD exhaustion reasons on subsequent calls instead of reporting missing API keys', async () => {
    const key = 'AIzaSy-test-key-012345678901234567890123456789012345';
    const requestContext = createGeminiRequestContext([key]);

    // 1. Model returns 404 -> first call throws 404, second call within cooldown throws clear 404 model message (not "No available projects remain")
    generateContentMock.mockRejectedValue(
      Object.assign(new Error('models/gemini-helium is not found for API version v1beta'), { status: 404 }),
    );
    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-helium',
        contents: [{ text: 'Analyze' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/not found/i);

    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-helium',
        contents: [{ text: 'Analyze again' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/Mô hình gemini-helium hiện không khả dụng/i);

    // 2. Different model hits RPD -> subsequent call still reports daily RPD exhaustion
    generateContentMock.mockRejectedValue(
      Object.assign(new Error('Quota exceeded for requests per day (RPD).'), { status: 429 }),
    );
    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        contents: [{ text: 'Analyze' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/All configured Gemini API keys have exhausted daily quota/i);

    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        contents: [{ text: 'Analyze again' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/All configured Gemini API keys have exhausted daily quota/i);
  });

  it('classifies PROXY_GENERATION_DISABLED without marking keys invalid and ignores non-HTTP exception codes', () => {
    const proxyErr = describeGeminiError(
      Object.assign(new Error('PROXY_GENERATION_DISABLED: generateContent is not supported'), { status: 403 }),
    );
    expect(proxyErr).toMatchObject({
      status: 403,
      isInvalidKey: false,
      isTransient: false,
    });
    expect(proxyErr.message).toContain('PROXY_GENERATION_DISABLED');

    const abortErr = describeGeminiError(new DOMException('The operation was aborted', 'AbortError'));
    expect(abortErr.status).toBeUndefined();
  });

  it('rotates past a 400 API-key-invalid key to the next available key', async () => {
    generateContentMock
      .mockRejectedValueOnce(
        Object.assign(new Error('API key not valid. Please pass a valid API key.'), { status: 400 }),
      )
      .mockResolvedValueOnce({ text: 'Recovered via valid key.' });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-invalid-key-01234567890123456789012345678901',
      'AIzaSy-valid-key-0123456789012345678901234567890123',
    ]);

    const result = await executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Hello' }],
      requestContext,
      maxPoolPasses: 1,
    });

    expect(result.text).toBe('Recovered via valid key.');
    expect(result.projectId).toBe('account-2');
    expect(generateContentMock).toHaveBeenCalledTimes(2);
  });

  it('uses high thinking for analysis when falling back to a supported reasoning model', async () => {
    const transientError = Object.assign(
      new Error('{"error":{"code":503,"message":"Model overloaded","status":"UNAVAILABLE"}}'),
      { name: 'ApiError', status: 503 },
    );

    // Primary model (gemini-4-hydrogen) fails, explicit fallback model (gemini-helium) succeeds
    generateContentMock
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce({ text: 'Recovered via helium fallback.' });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
    ]);

    const result = await executeGeminiWithPool({
      task: 'analysis',
      preferredModel: 'gemini-4-hydrogen',
      fallbackModels: ['gemini-helium'],
      contents: [{ text: 'Deep analysis' }],
      requestContext,
      maxPoolPasses: 1,
    });

    expect(result.text).toBe('Recovered via helium fallback.');
    expect(result.modelUsed).toBe('gemini-helium');
    expect(generateContentMock).toHaveBeenCalledTimes(2);

    // Verify gemini-4-hydrogen uses HIGH thinking on first attempt and gemini-helium omits unsupported thinkingConfig.
    const firstCallConfig = generateContentMock.mock.calls[0][0].config;
    expect(firstCallConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });
    const fallbackCallConfig = generateContentMock.mock.calls[1][0].config;
    expect(fallbackCallConfig.thinkingConfig).toBeUndefined();
  });

  it('keeps digitization strictly on gemini-3.5-flash-lite across all 6 keys without failing over to other models on 429 plan/billing quota', async () => {
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    const billingError = Object.assign(
      new Error(JSON.stringify({
        error: {
          code: 429,
          message: 'You exceeded your current quota, please check your plan and billing details.',
          status: 'RESOURCE_EXHAUSTED',
          details: [
            {
              '@type': 'type.googleapis.com/google.rpc.Help',
              links: [{ description: 'Learn more', url: 'https://aistudio.google.com/docs/rate-limits' }],
            },
          ],
        },
      })),
      { name: 'ApiError', status: 429 },
    );

    const calledModels: string[] = [];
    generateContentMock.mockImplementation(async ({ model }: { model: string }) => {
      calledModels.push(model);
      throw billingError;
    });

    const sixKeys = Array.from({ length: 6 }, (_, i) => `AIzaSy-six-key-${i + 1}-012345678901234567890123456789`);
    const requestContext = createGeminiRequestContext(sixKeys);

    await expect(
      executeGeminiWithPool({
        task: 'digitization',
        contents: [{ text: 'OCR document' }],
        requestContext,
      }),
    ).rejects.toThrow('You exceeded your current quota');

    // Tries each of the 6 keys once on gemini-3.5-flash-lite only, never switches to another model or burns passes 2-4
    expect(generateContentMock).toHaveBeenCalledTimes(6);
    expect(calledModels.every((model) => model === 'gemini-3.5-flash-lite')).toBe(true);
    expect(
      logSpy.mock.calls.some(
        ([, event, , data]) =>
          event === 'gemini_attempt_error' && (data as { errorCategory?: string })?.errorCategory === 'plan_or_billing_quota',
      ),
    ).toBe(true);
    expect(logSpy.mock.calls.some(([level]) => level === 'error')).toBe(false);
    logSpy.mockRestore();
  });

  it('rotates keys on gemini-3.5-flash-lite in executeGeminiStreamWithPool and supports explicit fallbackModels on analysis', async () => {
    const billingError = Object.assign(
      new Error('{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'),
      { status: 429 },
    );
    const streamModels: string[] = [];
    generateContentStreamMock
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        streamModels.push(model);
        throw billingError;
      })
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        streamModels.push(model);
        return {
          async *[Symbol.asyncIterator]() {
            yield { text: 'Trả lời từ key thứ hai.' };
          },
        };
      });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-stream-key-1-0123456789012345678901234567890',
      'AIzaSy-stream-key-2-0123456789012345678901234567890',
    ]);
    const chunks: string[] = [];
    const result = await executeGeminiStreamWithPool(
      {
        task: 'assistant',
        contents: [{ text: 'Hỏi sức khỏe' }],
        requestContext,
      },
      (chunk) => chunks.push(chunk),
    );

    expect(result.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(result.projectId).toBe('account-2');
    expect(result.text).toBe('Trả lời từ key thứ hai.');
    expect(chunks.join('')).toBe('Trả lời từ key thứ hai.');
    expect(streamModels).toEqual(['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite']);

    // Explicit fallbackModels still works for analysis streaming
    generateContentStreamMock.mockReset();
    generateContentStreamMock
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        expect(model).toBe('gemini-4-hydrogen');
        throw billingError;
      })
      .mockImplementationOnce(async ({ model }: { model: string }) => {
        expect(model).toBe('gemini-helium');
        return {
          async *[Symbol.asyncIterator]() {
            yield { text: 'Fallback stream OK.' };
          },
        };
      });
    const analysisContext = createGeminiRequestContext([
      'AIzaSy-stream-key-3-0123456789012345678901234567890',
    ]);
    const analysisResult = await executeGeminiStreamWithPool(
      {
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        fallbackModels: ['gemini-helium'],
        contents: [{ text: 'Phân tích' }],
        requestContext: analysisContext,
      },
      () => {},
    );
    expect(analysisResult.modelUsed).toBe('gemini-helium');
  });

  it('preserves Vietnamese server-translated 429 plan/billing and RPD messages in cleanErrorMessage', () => {
    const serverPlanBillingMsg =
      'Gemini API báo vượt hạn mức sử dụng hoặc gói hiện tại (429 RESOURCE_EXHAUSTED). Vui lòng kiểm tra plan/billing trên Google AI Studio hoặc thử lại sau.';
    expect(cleanErrorMessage(serverPlanBillingMsg)).toBe(serverPlanBillingMsg);
    expect(describeGeminiError(new Error(serverPlanBillingMsg))).toMatchObject({
      status: 429,
      isPlanOrBillingQuota: true,
      isDailyQuota: false,
    });

    const serverRpdMsg =
      'Gemini API báo API key đã hết quota ngày (RPD / 429 RESOURCE_EXHAUSTED). Vui lòng thử lại sau khi reset quota hoặc dùng key khác.';
    expect(cleanErrorMessage(serverRpdMsg)).toBe(serverRpdMsg);
  });

  it('tests only gemini-3.5-flash-lite in testGeminiApiKeyDirect and marks quotaExhausted on 429', async () => {
    const billingError = Object.assign(
      new Error('{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}'),
      { status: 429 },
    );
    generateContentMock.mockRejectedValueOnce(billingError);

    const res = await testGeminiApiKeyDirect('AIzaSy-test-key-012345678901234567890123456789012345');
    expect(res).toEqual({
      valid: true,
      workingModel: 'gemini-3.5-flash-lite',
      quotaExhausted: true,
    });
    expect(generateContentMock).toHaveBeenCalledTimes(1);
    expect(generateContentMock.mock.calls[0][0].model).toBe('gemini-3.5-flash-lite');
  });

  it('converts internal attempt AbortError ("signal is aborted without reason") into TimeoutError and falls back to next key/model', async () => {
    const progressMessages: string[] = [];
    generateContentMock
      .mockImplementationOnce(async () => {
        const abortErr = new Error('signal is aborted without reason');
        abortErr.name = 'AbortError';
        throw abortErr;
      })
      .mockResolvedValueOnce({ text: 'Recovered via gemini-helium after timeout.' });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-timeout-key-0123456789012345678901234567890',
    ]);

    const res = await executeGeminiWithPool({
      task: 'analysis',
      preferredModel: 'gemini-4-hydrogen',
      fallbackModels: ['gemini-helium'],
      contents: [{ text: 'Analyze 4 layers' }],
      requestContext,
      maxPoolPasses: 1,
      attemptTimeoutMs: 28_000,
      timeoutMs: 95_000,
      onProgress: (msg) => progressMessages.push(msg),
    });

    expect(res.text).toBe('Recovered via gemini-helium after timeout.');
    expect(res.modelUsed).toBe('gemini-helium');
    expect(generateContentMock).toHaveBeenCalledTimes(2);
    expect(progressMessages.some((m) => m.includes('gemini-helium'))).toBe(true);
  });

  it('backs off briefly before trying the next key on 503 UNAVAILABLE and succeeds on key 2', async () => {
    vi.useFakeTimers();
    try {
      const err503 = Object.assign(
        new Error('{"error":{"code":503,"message":"UNAVAILABLE","status":"UNAVAILABLE"}}'),
        { status: 503 },
      );
      generateContentMock
        .mockRejectedValueOnce(err503)
        .mockResolvedValueOnce({ text: 'Key 2 succeeded after 503 backoff.' });

      const requestContext = createGeminiRequestContext([
        'AIzaSy-503-key-1-01234567890123456789012345678901',
        'AIzaSy-503-key-2-01234567890123456789012345678902',
      ]);

      const promise = executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        fallbackModels: ['gemini-helium'],
        contents: [{ text: 'Analyze' }],
        requestContext,
        maxPoolPasses: 1,
        attemptTimeoutMs: 28_000,
        timeoutMs: 95_000,
      });

      await vi.runAllTimersAsync();
      const result = await promise;
      expect(result.text).toBe('Key 2 succeeded after 503 backoff.');
      expect(result.projectId).toBe('account-2');
      expect(generateContentMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('executes multi-turn function calls via onToolCall and preserves candidate content/thoughtSignature', async () => {
    const modelContentWithSignature = {
      role: 'model',
      parts: [
        {
          functionCall: {
            id: 'fc-1',
            name: 'lookupFamilyHealthDetails',
            args: { topic: 'men_gan' },
          },
          thoughtSignature: 'sig-abc-123',
        },
      ],
    };

    generateContentMock
      .mockResolvedValueOnce({
        text: '',
        functionCalls: [{ id: 'fc-1', name: 'lookupFamilyHealthDetails', args: { topic: 'men_gan' } }],
        candidates: [{ content: modelContentWithSignature }],
      })
      .mockResolvedValueOnce({ text: 'Men gan AST/ALT đều trong ngưỡng an toàn.' });

    const onToolCall = vi.fn().mockResolvedValue([
      {
        id: 'fc-1',
        name: 'lookupFamilyHealthDetails',
        response: { found: true, matchedTopicCount: 1 },
      },
    ]);

    const requestContext = createGeminiRequestContext([
      'AIzaSy-tool-key-1-01234567890123456789012345678901',
    ]);

    const res = await executeGeminiWithPool({
      task: 'assistant',
      contents: [{ text: 'Men gan của tôi thế nào?' }],
      tools: [{ functionDeclarations: [{ name: 'lookupFamilyHealthDetails', description: 'Lookup' }] }],
      onToolCall,
      requestContext,
      maxPoolPasses: 1,
    });

    expect(res.text).toBe('Men gan AST/ALT đều trong ngưỡng an toàn.');
    expect(onToolCall).toHaveBeenCalledOnce();
    expect(generateContentMock).toHaveBeenCalledTimes(2);
    const secondCallContents = generateContentMock.mock.calls[1][0].contents;
    expect(secondCallContents[1]).toEqual(modelContentWithSignature);
    expect(secondCallContents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: 'fc-1',
            name: 'lookupFamilyHealthDetails',
            response: { found: true, matchedTopicCount: 1 },
          },
        },
      ],
    });
  });

  it('throws GeminiToolCallsPendingError immediately when tools emit functionCalls without onToolCall', async () => {
    generateContentMock.mockResolvedValueOnce({
      text: '',
      functionCalls: [{ id: 'fc-pending', name: 'lookupFamilyHealthDetails', args: { topic: 'huyết áp' } }],
      candidates: [
        {
          content: {
            role: 'model',
            parts: [{ functionCall: { id: 'fc-pending', name: 'lookupFamilyHealthDetails', args: { topic: 'huyết áp' } } }],
          },
        },
      ],
    });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-pending-tool-key-01234567890123456789012345',
    ]);

    await expect(
      executeGeminiWithPool({
        task: 'assistant',
        contents: [{ text: 'Huyết áp thế nào?' }],
        tools: [{ functionDeclarations: [{ name: 'lookupFamilyHealthDetails', description: 'Lookup' }] }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toBeInstanceOf(GeminiToolCallsPendingError);
    expect(generateContentMock).toHaveBeenCalledOnce();
  });

  it('handles mid-stream functionCalls in executeGeminiStreamWithPool and streams follow-up answer', async () => {
    generateContentStreamMock
      .mockImplementationOnce(async () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            functionCalls: [{ id: 'fc-stream-1', name: 'lookupFamilyHealthDetails', args: { topic: 'chu kỳ' } }],
            candidates: [
              {
                content: {
                  role: 'model',
                  parts: [{ functionCall: { id: 'fc-stream-1', name: 'lookupFamilyHealthDetails', args: { topic: 'chu kỳ' } } }],
                },
              },
            ],
          };
        },
      }))
      .mockImplementationOnce(async () => ({
        async *[Symbol.asyncIterator]() {
          yield { text: 'Kỳ kinh gần nhất bắt đầu ngày 03/12.' };
        },
      }));

    const onToolCall = vi.fn().mockResolvedValue([
      {
        id: 'fc-stream-1',
        name: 'lookupFamilyHealthDetails',
        response: { found: true, lastPeriodStart: '2026-12-03' },
      },
    ]);

    const chunks: string[] = [];
    const requestContext = createGeminiRequestContext([
      'AIzaSy-stream-tool-key-01234567890123456789012345',
    ]);

    const res = await executeGeminiStreamWithPool(
      {
        task: 'assistant',
        contents: [{ text: 'Chu kỳ gần nhất?' }],
        tools: [{ functionDeclarations: [{ name: 'lookupFamilyHealthDetails', description: 'Lookup' }] }],
        onToolCall,
        requestContext,
        maxPoolPasses: 1,
      },
      (chunk) => chunks.push(chunk),
    );

    expect(onToolCall).toHaveBeenCalledOnce();
    expect(generateContentStreamMock).toHaveBeenCalledTimes(2);
    expect(chunks.join('')).toBe('Kỳ kinh gần nhất bắt đầu ngày 03/12.');
    expect(res.text).toBe('Kỳ kinh gần nhất bắt đầu ngày 03/12.');
  });

  it('escalates early from primary model across 6 keys when 2 distinct keys hit 503/504 and records onAttempt telemetry', async () => {
    vi.useFakeTimers();
    try {
      const err503 = Object.assign(
        new Error('{"error":{"code":503,"message":"UNAVAILABLE: high demand","status":"UNAVAILABLE"}}'),
        { status: 503 },
      );
      const err504 = Object.assign(new Error('Lần gọi gemini-4-hydrogen vượt quá thời gian chờ.'), {
        name: 'TimeoutError',
        status: 504,
      });

      const calledModels: string[] = [];
      generateContentMock
        .mockImplementationOnce(async ({ model }: { model: string }) => {
          calledModels.push(model);
          throw err503;
        })
        .mockImplementationOnce(async ({ model }: { model: string }) => {
          calledModels.push(model);
          throw err504;
        })
        .mockImplementationOnce(async ({ model }: { model: string }) => {
          calledModels.push(model);
          return { text: 'Phân tích 4 lớp thành công qua mô hình dự phòng.' };
        });

      const sixKeys = Array.from(
        { length: 6 },
        (_, i) => `AIzaSy-escalate-key-${i + 1}-01234567890123456789012345`,
      );
      const requestContext = createGeminiRequestContext(sixKeys);
      const attempts: Array<{ model: string; status: number | string; wasFallback: boolean }> = [];
      const progressMessages: string[] = [];

      const promise = executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        fallbackModels: ['gemini-helium', 'gemini-3.5-flash-lite'],
        contents: [{ text: 'Deep 4-layer analysis' }],
        requestContext,
        maxPoolPasses: 2,
        attemptTimeoutMs: 45_000,
        timeoutMs: 180_000,
        onAttempt: (a) => attempts.push({ model: a.model, status: a.status, wasFallback: a.wasFallback }),
        onProgress: (m) => progressMessages.push(m),
      });

      await vi.runAllTimersAsync();
      const result = await promise;

      expect(result.modelUsed).toBe('gemini-helium');
      expect(result.text).toBe('Phân tích 4 lớp thành công qua mô hình dự phòng.');
      expect(calledModels).toEqual(['gemini-4-hydrogen', 'gemini-4-hydrogen', 'gemini-helium']);
      expect(attempts).toHaveLength(3);
      expect(attempts.map((a) => ({ model: a.model, wasFallback: a.wasFallback }))).toEqual([
        { model: 'gemini-4-hydrogen', wasFallback: false },
        { model: 'gemini-4-hydrogen', wasFallback: false },
        { model: 'gemini-helium', wasFallback: true },
      ]);
      expect(progressMessages.some((m) => m.includes('gemini-helium'))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors explicit generationConfig.thinkingConfig override for analysis tasks', async () => {
    generateContentMock.mockResolvedValueOnce({ text: 'Override OK' });
    const requestContext = createGeminiRequestContext([
      'AIzaSy-override-key-012345678901234567890123456789',
    ]);

    await executeGeminiWithPool({
      task: 'analysis',
      preferredModel: 'gemini-4-hydrogen',
      contents: [{ text: 'Analyze with explicit HIGH override' }],
      generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' as any } },
      requestContext,
      maxPoolPasses: 1,
    });

    const callConfig = generateContentMock.mock.calls[0][0].config;
    expect(callConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });
  });

  it('configures extended deep-analysis timeout budgets and accurate 504 error messaging without false auto-fallback promises', () => {
    expect(GEMINI_TIMEOUTS.analysisAttemptMs).toBe(75_000);
    expect(GEMINI_TIMEOUTS.analysisTotalMs).toBe(270_000);
    const timeoutMsg = cleanErrorMessage('504 DEADLINE_EXCEEDED');
    expect(timeoutMsg).toContain('504 Timeout');
    expect(timeoutMsg).not.toMatch(/tự chuyển/i);
  });

  it('emits onFirstChunk and rich attempt telemetry while letting active streams finish cleanly', async () => {
    generateContentStreamMock.mockImplementationOnce(async () => ({
      async *[Symbol.asyncIterator]() {
        yield { text: '{"healthScore":90,' };
        yield { text: '"overallAssessment":"Tốt"}' };
      },
    }));

    const firstChunkEvents: Array<{ model: string; projectId: string; ttftMs: number; firstChunkLength: number }> = [];
    const attempts: Array<{ thinkingLevel?: string; streaming?: boolean; chunkCount?: number; responseChars?: number; pass?: number }> = [];
    const requestContext = createGeminiRequestContext([
      'AIzaSy-stream-telemetry-key-01234567890123456789',
    ]);

    const res = await executeGeminiStreamWithPool(
      {
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        fallbackModels: [],
        contents: [{ text: 'Deep stream' }],
        requestContext,
        onFirstChunk: (info) => firstChunkEvents.push(info),
        onAttempt: (attempt) => attempts.push(attempt),
      },
      () => {},
    );

    expect(res.text).toBe('{"healthScore":90,"overallAssessment":"Tốt"}');
    expect(firstChunkEvents).toHaveLength(1);
    expect(firstChunkEvents[0]).toMatchObject({
      model: 'gemini-4-hydrogen',
      projectId: 'account-1',
      firstChunkLength: '{"healthScore":90,'.length,
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      thinkingLevel: 'HIGH',
      streaming: true,
      chunkCount: 2,
      responseChars: res.text.length,
      pass: 1,
    });
  });

  it('aborts early after 4 distinct keys hit 503 on a locked model in executeGeminiWithPool', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    try {
      const err503 = Object.assign(
        new Error('{"error":{"code":503,"message":"UNAVAILABLE: high demand","status":"UNAVAILABLE"}}'),
        { status: 503 },
      );
      generateContentMock.mockRejectedValue(err503);

      const eightKeys = Array.from(
        { length: 8 },
        (_, i) => `AIzaSy-locked-503-key-${i + 1}-012345678901234567890123`,
      );
      const requestContext = createGeminiRequestContext(eightKeys);
      const progressMessages: string[] = [];

      const promise = executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-4-hydrogen',
        fallbackModels: [],
        contents: [{ text: 'Analyze locked model' }],
        requestContext,
        maxPoolPasses: 2,
        onProgress: (m) => progressMessages.push(m),
      });

      const assertion = expect(promise).rejects.toThrow();
      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContentMock).toHaveBeenCalledTimes(4);
      expect(
        logSpy.mock.calls.some(([, event]) => event === 'gemini_model_overload_abort'),
      ).toBe(true);
      expect(progressMessages.some((m) => m.includes('503') && m.includes('dừng thử sớm'))).toBe(true);
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('aborts early after 4 distinct keys hit 503 on a locked model in executeGeminiStreamWithPool', async () => {
    vi.useFakeTimers();
    const logSpy = vi.spyOn(digitizationLogger, 'log');
    try {
      const err503 = Object.assign(
        new Error('{"error":{"code":503,"message":"UNAVAILABLE: high demand","status":"UNAVAILABLE"}}'),
        { status: 503 },
      );
      generateContentStreamMock.mockRejectedValue(err503);

      const eightKeys = Array.from(
        { length: 8 },
        (_, i) => `AIzaSy-stream-locked-503-key-${i + 1}-01234567890123456`,
      );
      const requestContext = createGeminiRequestContext(eightKeys);
      const progressMessages: string[] = [];

      const promise = executeGeminiStreamWithPool(
        {
          task: 'analysis',
          preferredModel: 'gemini-4-hydrogen',
          fallbackModels: [],
          contents: [{ text: 'Analyze locked stream' }],
          requestContext,
          maxPoolPasses: 2,
          onProgress: (m) => progressMessages.push(m),
        },
        () => {},
      );

      const assertion = expect(promise).rejects.toThrow();
      await vi.runAllTimersAsync();
      await assertion;

      expect(generateContentStreamMock).toHaveBeenCalledTimes(4);
      expect(
        logSpy.mock.calls.some(([, event]) => event === 'gemini_stream_model_overload_abort'),
      ).toBe(true);
      expect(progressMessages.some((m) => m.includes('503') && m.includes('dừng thử sớm'))).toBe(true);
    } finally {
      logSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});


