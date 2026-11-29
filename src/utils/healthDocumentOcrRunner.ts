import { digitizationLogger } from './digitizationLogger';
import { isRequestCancelledError } from './geminiErrorMessages';
import { type GeminiRequestContext } from './geminiRequestContext';
import {
  describeGeminiError,
  executeGeminiWithPool,
  GEMINI_TIMEOUTS,
} from './geminiUnifiedExecutor';
import {
  buildBatchOcrPrompt,
  buildHealthExtractionSystemInstruction,
  buildWholeDocumentOcrPrompt,
  HEALTH_DOCUMENT_EXTRACTION_RESPONSE_SCHEMA,
} from './healthAiPrompts';
import {
  cleanExtractedJson,
  mergeExtractedBatches,
  type ExtractedPageBatch,
} from './healthDocumentExtraction';
import { parseRobustJson, sleep } from './healthRecordService';
import {
  planPdfOcrBatches,
  shouldFallbackToBatchedPdfOcr,
  splitPdfIntoBatches,
  type PdfPageBatch,
} from './pdfPageBatches';

export interface RunUnifiedOcrOptions {
  base64Data: string;
  mimeType: string;
  fileName: string;
  memberName?: string;
  memberBirthDate?: string;
  isAutoDetect?: boolean;
  clientGeminiKeys?: string[];
  requestContext?: GeminiRequestContext;
  requestId?: string;
  signal?: AbortSignal;
  interBatchDelayMs?: number;
  onPlanReady?: (info: { mode: 'whole_file' | 'chunked'; totalPages: number; batchCount: number }) => void;
  onBatchComplete?: (info: {
    completed: number;
    totalBatches: number;
    extracted: Record<string, unknown>;
    modelUsed: string;
    batch: PdfPageBatch;
    totalPages: number;
  }) => void;
  onProgress?: (message: string) => void;
}

function isUsableOcrExtractionRecord(parsed: Record<string, unknown>): boolean {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  const keys = Object.keys(parsed);
  if (keys.length === 0) return false;
  const hasClinicalData =
    (Array.isArray(parsed.metrics) && parsed.metrics.length > 0) ||
    (Array.isArray(parsed.diagnoses) && parsed.diagnoses.length > 0) ||
    (Array.isArray(parsed.medications) && parsed.medications.length > 0) ||
    (Array.isArray(parsed.imagingResults) && parsed.imagingResults.length > 0) ||
    (Array.isArray(parsed.vaccinations) && parsed.vaccinations.length > 0) ||
    (Array.isArray(parsed.recommendations) && parsed.recommendations.length > 0) ||
    (Array.isArray(parsed.pageTexts) && parsed.pageTexts.length > 0) ||
    (Array.isArray(parsed.contentIndexPages) && parsed.contentIndexPages.length > 0);
  const hasDocumentHeader =
    (typeof parsed.title === 'string' && parsed.title.trim().length > 0) ||
    (typeof parsed.date === 'string' && parsed.date.trim().length > 0) ||
    (typeof parsed.type === 'string' && parsed.type.trim().length > 0);
  return hasClinicalData || hasDocumentHeader;
}

export async function runUnifiedHealthDocumentOcr(
  options: RunUnifiedOcrOptions,
): Promise<{
  extracted: Record<string, unknown>;
  modelUsed: string;
  totalPages: number;
  processedPages: number;
  mode: 'whole_file' | 'chunked';
}> {
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error ? options.signal.reason : new Error('OCR was cancelled.');
  }
  const effectiveMime = options.mimeType || 'application/pdf';
  const memberName = options.memberName?.trim() || 'Thành viên gia đình';
  const memberBirth = options.memberBirthDate ? `sinh ngày ${options.memberBirthDate}` : '';
  const fileNameStr = options.fileName || 'Không rõ tên tệp';
  const fileYearMatch = fileNameStr.match(/\b(19|20)\d{2}\b/);
  const preferredYear = fileYearMatch ? fileYearMatch[0] : undefined;

  const systemInstruction = buildHealthExtractionSystemInstruction(
    memberName,
    memberBirth,
    fileNameStr,
    options.isAutoDetect ?? false,
  );

  const plan = effectiveMime === 'application/pdf'
    ? await planPdfOcrBatches(options.base64Data)
    : {
        mode: 'whole_file' as const,
        totalPages: 1,
        batches: [{ firstPage: 1, lastPage: 1, base64Data: options.base64Data }],
      };

  const availableKeyCount =
    options.requestContext?.projects.length ??
    (options.clientGeminiKeys ? options.clientGeminiKeys.length : 1);

  let preferredProjectId: string | undefined;
  options.onPlanReady?.({
    mode: plan.mode,
    totalPages: plan.totalPages,
    batchCount: plan.batches.length,
  });

  const executeOcrPromptWithValidationRetry = async (params: {
    batch: PdfPageBatch;
    promptText: string;
    pinnedProjectId?: string;
    shouldStopRetrying?: (error: unknown) => boolean;
  }): Promise<{
    parsedJson: Record<string, unknown>;
    modelUsed: string;
    projectId: string;
  }> => {
    let useStructuredSchema = Boolean(HEALTH_DOCUMENT_EXTRACTION_RESPONSE_SCHEMA);
    let lastParseError: unknown;

    for (let validationAttempt = 0; validationAttempt < 2; validationAttempt++) {
      const promptWithRepairHint =
        validationAttempt === 0
          ? params.promptText
          : `${params.promptText}\n\nLƯU Ý BỔ SUNG: Phản hồi trước bị lỗi hoặc thiếu cấu trúc JSON hợp lệ. Hãy trả về DUY NHẤT một JSON object hoàn chỉnh, hợp lệ, không cắt ngang.`;

      try {
        const { text, modelUsed, projectId } = await executeGeminiWithPool({
          task: 'digitization',
          contents: [
            { inlineData: { mimeType: effectiveMime, data: params.batch.base64Data } },
            { text: promptWithRepairHint },
          ],
          systemInstruction,
          responseMimeType: 'application/json',
          ...(useStructuredSchema
            ? { responseSchema: HEALTH_DOCUMENT_EXTRACTION_RESPONSE_SCHEMA }
            : {}),
          timeoutMs: GEMINI_TIMEOUTS.ocrTotalMs,
          signal: options.signal,
          onProgress: options.onProgress,
          clientGeminiKeys: options.clientGeminiKeys,
          requestContext: options.requestContext,
          requestId: options.requestId,
          preferredProjectId: params.pinnedProjectId,
          shouldStopRetrying: params.shouldStopRetrying,
        });

        const parsedJson = cleanExtractedJson(parseRobustJson(text));
        if (!isUsableOcrExtractionRecord(parsedJson)) {
          throw new Error('JSON trích xuất thiếu trường nội dung tối thiểu.');
        }
        return { parsedJson, modelUsed, projectId };
      } catch (err) {
        if (options.signal?.aborted || isRequestCancelledError(err, options.signal)) {
          throw err;
        }
        const errDetails = describeGeminiError(err);
        if (useStructuredSchema && errDetails.status === 400 && validationAttempt === 0) {
          useStructuredSchema = false;
          digitizationLogger.log(
            'warn',
            'worker',
            `Schema OCR trả về 400 cho trang ${params.batch.firstPage}-${params.batch.lastPage}; tự động thử lại ở chế độ JSON chuẩn.`,
            { fileName: fileNameStr, firstPage: params.batch.firstPage, lastPage: params.batch.lastPage },
          );
          continue;
        }
        const isJsonOrSchemaValidationError =
          !errDetails.status &&
          !errDetails.isInvalidKey &&
          !errDetails.isRateLimit &&
          !errDetails.isTransient &&
          validationAttempt === 0;
        if (isJsonOrSchemaValidationError) {
          lastParseError = err;
          digitizationLogger.log(
            'warn',
            'worker',
            `JSON trích xuất cho trang ${params.batch.firstPage}-${params.batch.lastPage} chưa hợp lệ; tự động gửi lại 1 lần để đảm bảo đủ dữ liệu.`,
            {
              fileName: fileNameStr,
              firstPage: params.batch.firstPage,
              lastPage: params.batch.lastPage,
              reason: err instanceof Error ? err.message : String(err),
            },
          );
          continue;
        }
        throw err;
      }
    }

    throw lastParseError instanceof Error
      ? lastParseError
      : new Error('Không thể chuẩn hóa dữ liệu JSON từ phản hồi OCR.');
  };

  const executeBatchList = async (
    batches: PdfPageBatch[],
    isWholeDocumentPass: boolean,
  ): Promise<{ extracted: Record<string, unknown>; modelUsed: string }> => {
    // When multiple independent API keys/projects are configured and a PDF is split into
    // multiple batches, process chunks concurrently across keys with no artificial sleep.
    if (batches.length > 1 && availableKeyCount > 1) {
      const workerCount = Math.min(availableKeyCount, batches.length, 4);
      const orderedResults: Array<ExtractedPageBatch | undefined> = new Array(batches.length);
      const modelNameSet = new Set<string>();
      let nextBatchIndex = 0;
      let completedCount = 0;

      const runWorker = async () => {
        while (true) {
          if (options.signal?.aborted) throw new Error('OCR was cancelled.');
          const i = nextBatchIndex++;
          if (i >= batches.length) return;
          const batch = batches[i];
          const promptText = buildBatchOcrPrompt(
            memberName,
            batch.firstPage,
            batch.lastPage,
            plan.totalPages,
          );

          digitizationLogger.log(
            'info',
            'worker',
            `Bắt đầu OCR song song đoạn ${i + 1}/${batches.length} (trang ${batch.firstPage}-${batch.lastPage}/${plan.totalPages}, ${workerCount} luồng / ${availableKeyCount} key)`,
            {
              fileName: fileNameStr,
              totalPages: plan.totalPages,
              mode: 'chunked',
              workerCount,
              availableKeyCount,
            },
          );

          const { parsedJson, modelUsed, projectId } = await executeOcrPromptWithValidationRetry({
            batch,
            promptText,
            pinnedProjectId: undefined,
          });

          modelNameSet.add(modelUsed);
          orderedResults[i] = {
            firstPage: batch.firstPage,
            lastPage: batch.lastPage,
            extracted: parsedJson,
            modelUsed: `${modelUsed} [${projectId}]`,
          };

          completedCount++;
          const readyBatches = orderedResults.filter(
            (item): item is ExtractedPageBatch => Boolean(item),
          );
          const partialMerged = mergeExtractedBatches(readyBatches, preferredYear, fileNameStr);
          options.onBatchComplete?.({
            completed: completedCount,
            totalBatches: batches.length,
            extracted: partialMerged,
            modelUsed: Array.from(modelNameSet).join(', '),
            batch,
            totalPages: plan.totalPages,
          });
        }
      };

      await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
      const finalBatches = orderedResults.filter(
        (item): item is ExtractedPageBatch => Boolean(item),
      );
      return {
        extracted: mergeExtractedBatches(finalBatches, preferredYear, fileNameStr),
        modelUsed: Array.from(modelNameSet).join(', '),
      };
    }

    const batchResults: ExtractedPageBatch[] = [];
    const modelNames: string[] = [];
    const delayMs = options.interBatchDelayMs ?? 1_500;

    for (let i = 0; i < batches.length; i++) {
      if (options.signal?.aborted) throw new Error('OCR was cancelled.');
      if (i > 0 && delayMs > 0) {
        options.onProgress?.('Chờ giây lát trước khi xử lý phần tiếp theo...');
        await sleep(delayMs, options.signal);
      }

      const batch = batches[i];
      const promptText = isWholeDocumentPass && batches.length === 1
        ? buildWholeDocumentOcrPrompt(memberName, plan.totalPages)
        : buildBatchOcrPrompt(memberName, batch.firstPage, batch.lastPage, plan.totalPages);

      digitizationLogger.log(
        'info',
        'worker',
        isWholeDocumentPass && batches.length === 1
          ? `Bắt đầu OCR toàn bộ tài liệu (${plan.totalPages} trang) cho "${fileNameStr}"`
          : `Bắt đầu OCR đoạn ${i + 1}/${batches.length} (trang ${batch.firstPage}-${batch.lastPage}/${plan.totalPages})`,
        { fileName: fileNameStr, totalPages: plan.totalPages, mode: isWholeDocumentPass ? 'whole_file' : 'chunked' },
      );

      const { parsedJson, modelUsed, projectId } = await executeOcrPromptWithValidationRetry({
        batch,
        promptText,
        pinnedProjectId: preferredProjectId,
        shouldStopRetrying:
          isWholeDocumentPass && effectiveMime === 'application/pdf' && plan.totalPages > 1
            ? (error) => shouldFallbackToBatchedPdfOcr(error, plan.totalPages)
            : undefined,
      });
      preferredProjectId = projectId;

      const labeledModel = `${modelUsed} [${projectId}]`;
      modelNames.push(modelUsed);

      batchResults.push({
        firstPage: batch.firstPage,
        lastPage: batch.lastPage,
        extracted: parsedJson,
        modelUsed: labeledModel,
      });

      const partialMerged = mergeExtractedBatches(batchResults, preferredYear, fileNameStr);
      options.onBatchComplete?.({
        completed: i + 1,
        totalBatches: batches.length,
        extracted: partialMerged,
        modelUsed: Array.from(new Set(modelNames)).join(', '),
        batch,
        totalPages: plan.totalPages,
      });
    }

    return {
      extracted: mergeExtractedBatches(batchResults, preferredYear, fileNameStr),
      modelUsed: Array.from(new Set(modelNames)).join(', '),
    };
  };

  try {
    const result = await executeBatchList(plan.batches, plan.mode === 'whole_file');
    return {
      ...result,
      totalPages: plan.totalPages,
      processedPages: plan.totalPages,
      mode: plan.mode,
    };
  } catch (error) {
    if (options.signal?.aborted || isRequestCancelledError(error, options.signal)) {
      throw error;
    }
    const details = describeGeminiError(error);
    const canFallbackChunk =
      effectiveMime === 'application/pdf' &&
      plan.mode === 'whole_file' &&
      plan.totalPages > 1 &&
      !details.isInvalidKey &&
      !details.isRateLimit &&
      (shouldFallbackToBatchedPdfOcr(error, plan.totalPages) || details.status === 503);

    if (!canFallbackChunk) {
      throw error;
    }

    const fallbackBatchPages = Math.min(5, Math.max(4, Math.ceil(plan.totalPages / 2)));
    digitizationLogger.log(
      'warn',
      'worker',
      `OCR toàn file "${fileNameStr}" (${plan.totalPages} trang) gặp giới hạn (${details.message}); tự động chia đoạn ~${fallbackBatchPages} trang để đảm bảo hoàn tất.`,
      { fileName: fileNameStr, totalPages: plan.totalPages, fallbackBatchPages },
    );
    options.onProgress?.(
      `Tài liệu lớn (${plan.totalPages} trang); tự động chia thành các phần ${fallbackBatchPages} trang giữ ngữ cảnh để xử lý tiếp...`,
    );

    const fallbackBatches = await splitPdfIntoBatches(options.base64Data, fallbackBatchPages, 100);
    if (options.signal?.aborted) {
      throw options.signal.reason instanceof Error ? options.signal.reason : new Error('OCR was cancelled.');
    }
    const result = await executeBatchList(fallbackBatches, false);
    return {
      ...result,
      totalPages: plan.totalPages,
      processedPages: plan.totalPages,
      mode: 'chunked',
    };
  }
}
