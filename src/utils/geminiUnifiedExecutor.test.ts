import { beforeEach, describe, expect, it, vi } from 'vitest';

const { generateContentMock } = vi.hoisted(() => ({
  generateContentMock: vi.fn(),
}));

vi.mock('@google/genai', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@google/genai')>();
  return {
    ...actual,
    GoogleGenAI: class {
      models = {
        generateContent: generateContentMock,
      };
    },
  };
});

import { createGeminiRequestContext } from './geminiRequestContext';
import { cleanErrorMessage } from './geminiErrorMessages';
import { digitizationLogger } from './digitizationLogger';
import {
  describeGeminiError,
  executeGeminiWithPool,
  getTaskQuota,
  getModelQuota,
  researchHealthQuestionWithPool,
} from './geminiUnifiedExecutor';
import { TASK_MODELS } from './geminiModels';

describe('Gemini unified executor', () => {
  beforeEach(() => {
    generateContentMock.mockReset();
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

  it('uses the same model quota source for task and model reporting', () => {
    expect(getTaskQuota('digitization')).toEqual(getModelQuota(TASK_MODELS.digitization[0]));
    expect(getTaskQuota('analysis')).toEqual(getModelQuota(TASK_MODELS.analysis[0]));
    expect(getTaskQuota('assistant')).toEqual(getModelQuota(TASK_MODELS.assistant[0]));
    expect(getModelQuota('gemini-3.5-flash-lite')).toEqual({ rpm: 15 });
    expect(getModelQuota('models/gemini-3.5-flash-lite')).toEqual({ rpm: 15 });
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

  it('reports RPD exhaustion only after every configured key returns an RPD error', async () => {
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

    expect(generateContentMock).toHaveBeenCalledTimes(2);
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

    // Stops after 1 pass across the 2 keys instead of sleeping and retrying pass 2
    expect(generateContentMock).toHaveBeenCalledTimes(2);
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
      Object.assign(new Error('models/gemini-3.8-flash is not found for API version v1beta'), { status: 404 }),
    );
    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-3.8-flash',
        contents: [{ text: 'Analyze' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/not found/i);

    await expect(
      executeGeminiWithPool({
        task: 'analysis',
        preferredModel: 'gemini-3.8-flash',
        contents: [{ text: 'Analyze again' }],
        requestContext,
        maxPoolPasses: 1,
      }),
    ).rejects.toThrow(/Mô hình gemini-3.8-flash hiện không khả dụng/i);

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

    // Primary model (gemini-4-hydrogen) fails, fallback model (gemini-3.8-flash) succeeds
    generateContentMock
      .mockRejectedValueOnce(transientError)
      .mockResolvedValueOnce({ text: 'Recovered via 3.8 flash fallback.' });

    const requestContext = createGeminiRequestContext([
      'AIzaSy-test-key-012345678901234567890123456789012345',
    ]);

    const result = await executeGeminiWithPool({
      task: 'analysis',
      preferredModel: 'gemini-4-hydrogen',
      fallbackModels: ['gemini-3.8-flash'],
      contents: [{ text: 'Deep analysis' }],
      requestContext,
      maxPoolPasses: 1,
    });

    expect(result.text).toBe('Recovered via 3.8 flash fallback.');
    expect(result.modelUsed).toBe('gemini-3.8-flash');
    expect(generateContentMock).toHaveBeenCalledTimes(2);

    // Verify the clinical analysis task requests the strongest supported reasoning level.
    const firstCallConfig = generateContentMock.mock.calls[0][0].config;
    expect(firstCallConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });
    const fallbackCallConfig = generateContentMock.mock.calls[1][0].config;
    expect(fallbackCallConfig.thinkingConfig).toEqual({ thinkingLevel: 'HIGH' });
  });
});

