import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  executeGeminiWithPool: vi.fn(),
  planPdfOcrBatches: vi.fn(),
  shouldFallbackToBatchedPdfOcr: vi.fn(),
  splitPdfIntoBatches: vi.fn(),
}));

vi.mock('./geminiUnifiedExecutor', () => ({
  describeGeminiError: (error: unknown) => ({
    message: error instanceof Error ? error.message : String(error),
    isInvalidKey: false,
    isRateLimit: false,
    status: (error as { status?: number })?.status,
  }),
  executeGeminiWithPool: mocks.executeGeminiWithPool,
  GEMINI_TIMEOUTS: { ocrTotalMs: 1_000 },
}));

vi.mock('./pdfPageBatches', () => ({
  planPdfOcrBatches: mocks.planPdfOcrBatches,
  shouldFallbackToBatchedPdfOcr: mocks.shouldFallbackToBatchedPdfOcr,
  splitPdfIntoBatches: mocks.splitPdfIntoBatches,
}));

vi.mock('./healthAiPrompts', () => ({
  buildBatchOcrPrompt: (_name: string, first: number, last: number) => `pages:${first}-${last}`,
  buildHealthExtractionSystemInstruction: () => 'instruction',
  buildWholeDocumentOcrPrompt: () => 'whole-document',
  HEALTH_DOCUMENT_EXTRACTION_RESPONSE_SCHEMA: { type: 'OBJECT' },
}));

import { runUnifiedHealthDocumentOcr } from './healthDocumentOcrRunner';

describe('runUnifiedHealthDocumentOcr', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('processes batches in order and keeps subsequent batches on the same key', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'chunked',
      totalPages: 4,
      batches: [
        { firstPage: 1, lastPage: 2, base64Data: 'first-batch' },
        { firstPage: 3, lastPage: 4, base64Data: 'second-batch' },
      ],
    });
    let active = 0;
    let maxActive = 0;
    let completed = 0;
    mocks.executeGeminiWithPool.mockImplementation(async (options: { preferredProjectId?: string }) => {
      expect(completed).toBe(mocks.executeGeminiWithPool.mock.calls.length - 1);
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      completed++;
      return {
        text: JSON.stringify({ title: `Batch ${completed}`, contentIndexPages: [`Page ${completed}`] }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      };
    });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'document-data',
      mimeType: 'application/pdf',
      fileName: 'report.pdf',
      interBatchDelayMs: 0,
    });

    expect(maxActive).toBe(1);
    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(2);
    expect(mocks.executeGeminiWithPool.mock.calls[0][0].preferredProjectId).toBeUndefined();
    expect(mocks.executeGeminiWithPool.mock.calls[1][0].preferredProjectId).toBe('account-1');
    expect(result.mode).toBe('chunked');
    expect(result.processedPages).toBe(4);
  });

  it('falls back to chunked batches when whole-document OCR fails with 503 Service Unavailable', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'whole_file',
      totalPages: 6,
      batches: [{ firstPage: 1, lastPage: 6, base64Data: 'whole-file-data' }],
    });
    mocks.shouldFallbackToBatchedPdfOcr.mockReturnValue(false);
    mocks.splitPdfIntoBatches.mockResolvedValue([
      { firstPage: 1, lastPage: 3, base64Data: 'batch-1' },
      { firstPage: 4, lastPage: 6, base64Data: 'batch-2' },
    ]);

    mocks.executeGeminiWithPool
      .mockRejectedValueOnce(Object.assign(new Error('503 Service Unavailable'), { status: 503 }))
      .mockResolvedValueOnce({
        text: JSON.stringify({ title: 'Tập 1', contentIndexPages: ['P1', 'P2', 'P3'] }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ title: 'Tập 2', contentIndexPages: ['P4', 'P5', 'P6'] }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'pdf-data',
      mimeType: 'application/pdf',
      fileName: 'Xet nghiem mau 2026.pdf',
      interBatchDelayMs: 0,
    });

    expect(mocks.splitPdfIntoBatches).toHaveBeenCalledWith('pdf-data', 4, 100);
    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(3);
    expect(result.mode).toBe('chunked');
    expect(result.totalPages).toBe(6);
    expect(result.processedPages).toBe(6);
  });

  it('aborts immediately and does not attempt chunk fallback when cancelled', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'whole_file',
      totalPages: 6,
      batches: [{ firstPage: 1, lastPage: 6, base64Data: 'whole-file-data' }],
    });
    const controller = new AbortController();
    mocks.executeGeminiWithPool.mockImplementationOnce(async () => {
      controller.abort(new DOMException('The user aborted a request.', 'AbortError'));
      throw new DOMException('The user aborted a request.', 'AbortError');
    });

    await expect(runUnifiedHealthDocumentOcr({
      base64Data: 'pdf-data',
      mimeType: 'application/pdf',
      fileName: 'report.pdf',
      signal: controller.signal,
      interBatchDelayMs: 0,
    })).rejects.toThrow();

    expect(mocks.splitPdfIntoBatches).not.toHaveBeenCalled();
    expect(mocks.executeGeminiWithPool).toHaveBeenCalledOnce();
  });

  it('runs batches concurrently across keys without key-pinning when multiple API keys are available', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'chunked',
      totalPages: 4,
      batches: [
        { firstPage: 1, lastPage: 2, base64Data: 'batch-1' },
        { firstPage: 3, lastPage: 4, base64Data: 'batch-2' },
      ],
    });
    let active = 0;
    let maxActive = 0;
    mocks.executeGeminiWithPool.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      return {
        text: JSON.stringify({ title: 'Batch result', contentIndexPages: ['P1'] }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-pool',
      };
    });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'document-data',
      mimeType: 'application/pdf',
      fileName: 'multipage.pdf',
      clientGeminiKeys: ['key-1', 'key-2'],
    });

    expect(maxActive).toBeGreaterThan(1); // Parallel execution occurred
    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(2);
    // Neither batch pinned preferredProjectId to account-1
    expect(mocks.executeGeminiWithPool.mock.calls[0][0].preferredProjectId).toBeUndefined();
    expect(mocks.executeGeminiWithPool.mock.calls[1][0].preferredProjectId).toBeUndefined();
    expect(result.mode).toBe('chunked');
    expect(result.processedPages).toBe(4);
  });

  it('uses up to six configured keys for independent PDF batches', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'chunked',
      totalPages: 12,
      batches: Array.from({ length: 6 }, (_, index) => ({
        firstPage: index * 2 + 1,
        lastPage: index * 2 + 2,
        base64Data: `batch-${index + 1}`,
      })),
    });
    let active = 0;
    let maxActive = 0;
    mocks.executeGeminiWithPool.mockImplementation(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active--;
      return {
        text: JSON.stringify({ title: 'Batch result', contentIndexPages: ['P1'] }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-pool',
      };
    });

    await runUnifiedHealthDocumentOcr({
      base64Data: 'document-data',
      mimeType: 'application/pdf',
      fileName: 'multipage.pdf',
      clientGeminiKeys: Array.from({ length: 6 }, (_, index) => `key-${index + 1}`),
    });

    expect(maxActive).toBe(6);
    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(6);
  });

  it('retries once when OCR returns unparseable or empty JSON and succeeds on retry', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'whole_file',
      totalPages: 1,
      batches: [{ firstPage: 1, lastPage: 1, base64Data: 'page-1-data' }],
    });
    mocks.executeGeminiWithPool
      .mockResolvedValueOnce({
        text: 'not valid json {{{',
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          title: 'Kết quả xét nghiệm',
          tests: [{ category: 'Sinh hóa', name: 'Glucose', value: '5.1', unit: 'mmol/L' }],
          pageTexts: ['Trang 1'],
        }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'img-data',
      mimeType: 'image/jpeg',
      fileName: 'lab.jpg',
      interBatchDelayMs: 0,
    });

    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(2);
    expect(result.extracted.title).toBe('Kết quả xét nghiệm');
    expect(Array.isArray(result.extracted.metrics)).toBe(true);
    expect((result.extracted.metrics as Array<{ standardKey?: string }>)[0]?.standardKey).toBe('GLUCOSE');
  });

  it('recovers an explicit follow-up date from page text without another OCR request', async () => {
    mocks.executeGeminiWithPool.mockResolvedValueOnce({
      text: JSON.stringify({
        title: 'Kết quả khám',
        pageTexts: ['Ghi chú: Hẹn tái khám ngày 20/12/2026.'],
      }),
      modelUsed: 'gemini-3.5-flash-lite',
      projectId: 'account-1',
    });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'image-data',
      mimeType: 'image/jpeg',
      fileName: 'report.jpg',
      interBatchDelayMs: 0,
    });

    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(1);
    expect(result.extracted.nextFollowUp).toBe('2026-12-20');
  });

  it('also checks extracted advice when OCR page text is incomplete', async () => {
    mocks.executeGeminiWithPool.mockResolvedValueOnce({
      text: JSON.stringify({
        title: 'Kết quả khám',
        advice: 'Hẹn tái khám ngày 20/12/2026.',
      }),
      modelUsed: 'gemini-3.5-flash-lite',
      projectId: 'account-1',
    });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'image-data',
      mimeType: 'image/jpeg',
      fileName: 'report.jpg',
      interBatchDelayMs: 0,
    });

    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(1);
    expect(result.extracted.nextFollowUp).toBe('2026-12-20');
  });

  it('flags a follow-up mention for manual review when its date cannot be recovered', async () => {
    mocks.executeGeminiWithPool
      .mockResolvedValueOnce({
        text: JSON.stringify({
          title: 'Kết quả khám',
          pageTexts: ['Ghi chú: Hẹn tái khám tại phòng khám.'],
        }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ nextFollowUp: null }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'image-data',
      mimeType: 'image/jpeg',
      fileName: 'report.jpg',
      interBatchDelayMs: 0,
    });

    expect(result.extracted.nextFollowUp).toBeUndefined();
    expect(result.extracted.notes).toContain('chưa trích xuất được ngày');
  });

  it('checks all appointment-bearing batches even when the complete text index is unavailable', async () => {
    mocks.planPdfOcrBatches.mockResolvedValue({
      mode: 'chunked',
      totalPages: 4,
      batches: [
        { firstPage: 1, lastPage: 1, base64Data: 'batch-1' },
        { firstPage: 2, lastPage: 2, base64Data: 'batch-2' },
        { firstPage: 3, lastPage: 3, base64Data: 'batch-3' },
        { firstPage: 4, lastPage: 4, base64Data: 'batch-4' },
      ],
    });
    for (const pageText of [
      'Hẹn tái khám tại phòng khám.',
      'Hẹn tái khám tại phòng khám.',
      'Hẹn tái khám tại phòng khám.',
      undefined,
    ]) {
      mocks.executeGeminiWithPool.mockResolvedValueOnce({
        text: JSON.stringify({
          title: 'Kết quả khám',
          ...(pageText ? { pageTexts: [pageText] } : {}),
        }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      });
    }
    mocks.executeGeminiWithPool
      .mockResolvedValueOnce({
        text: JSON.stringify({ nextFollowUp: null }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ nextFollowUp: null }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ nextFollowUp: '2026-12-20' }),
        modelUsed: 'gemini-3.5-flash-lite',
        projectId: 'account-1',
      });

    const result = await runUnifiedHealthDocumentOcr({
      base64Data: 'document-data',
      mimeType: 'application/pdf',
      fileName: 'report.pdf',
      interBatchDelayMs: 0,
    });

    expect(mocks.executeGeminiWithPool).toHaveBeenCalledTimes(7);
    expect(result.extracted.contentIndexComplete).toBe(false);
    expect(result.extracted.nextFollowUp).toBe('2026-12-20');
  });
});


