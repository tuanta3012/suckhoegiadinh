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
import { extractLabeledFollowUpDates, hasFollowUpMention } from './appointmentDateExtraction';

interface OcrBatchPageTexts {
  firstPage: number;
  lastPage: number;
  pageTexts: string[];
}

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

function normalizeRecoveredFollowUpDate(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const match = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return undefined;
  const [, yearText, monthText, dayText] = match;
  const date = new Date(Date.UTC(Number(yearText), Number(monthText) - 1, Number(dayText)));
  if (
    date.getUTCFullYear() !== Number(yearText) ||
    date.getUTCMonth() !== Number(monthText) - 1 ||
    date.getUTCDate() !== Number(dayText)
  ) return undefined;
  return `${yearText}-${monthText}-${dayText}`;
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
  ): Promise<{
    extracted: Record<string, unknown>;
    modelUsed: string;
    pageTextsByBatch: OcrBatchPageTexts[];
  }> => {
    // When multiple independent API keys/projects are configured and a PDF is split into
    // multiple batches, process chunks concurrently across keys with no artificial sleep.
    if (batches.length > 1 && availableKeyCount > 1) {
      const workerCount = Math.min(availableKeyCount, batches.length, 6);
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
        pageTextsByBatch: finalBatches.map((item) => ({
          firstPage: item.firstPage,
          lastPage: item.lastPage,
          pageTexts: Array.isArray(item.extracted.pageTexts)
            ? item.extracted.pageTexts.filter((page): page is string => typeof page === 'string')
            : [],
        })),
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
      pageTextsByBatch: batchResults.map((item) => ({
        firstPage: item.firstPage,
        lastPage: item.lastPage,
        pageTexts: Array.isArray(item.extracted.pageTexts)
          ? item.extracted.pageTexts.filter((page): page is string => typeof page === 'string')
          : [],
      })),
    };
  };

  const recoverMissingFollowUpDate = async (
    result: { extracted: Record<string, unknown>; modelUsed: string },
    batches: PdfPageBatch[],
    pageTextsByBatch: OcrBatchPageTexts[],
  ): Promise<{ extracted: Record<string, unknown>; modelUsed: string }> => {
    if (normalizeRecoveredFollowUpDate(result.extracted.nextFollowUp)) {
      return result;
    }
    const indexedPageTexts = pageTextsByBatch.flatMap((item) => item.pageTexts);
    const completePageTexts = Array.isArray(result.extracted.contentIndexPages)
      ? result.extracted.contentIndexPages.filter((page): page is string => typeof page === 'string')
      : [];
    const recommendations = Array.isArray(result.extracted.recommendations)
      ? result.extracted.recommendations.filter((item): item is string => typeof item === 'string')
      : [];
    const structuredTexts = [
      result.extracted.advice,
      result.extracted.notes,
      ...recommendations,
    ].filter((text): text is string => typeof text === 'string' && Boolean(text.trim()));
    const allRecognizedTexts = [...indexedPageTexts, ...completePageTexts, ...structuredTexts];
    const explicitDates = new Set(allRecognizedTexts.flatMap((text) => extractLabeledFollowUpDates(text)));
    if (explicitDates.size === 1) {
      const recoveredDate = [...explicitDates][0];
      digitizationLogger.log(
        'info',
        'ocr_follow_up_recovery',
        `Đã khôi phục ngày tái khám ${recoveredDate} từ văn bản OCR của tài liệu.`,
        { fileName: fileNameStr, source: 'page_text' },
      );
      return {
        ...result,
        extracted: { ...result.extracted, nextFollowUp: recoveredDate },
      };
    }

    let candidateBatches = batches.filter((batch) => {
      const batchPageTexts = pageTextsByBatch.find(
        (item) => item.firstPage === batch.firstPage && item.lastPage === batch.lastPage,
      )?.pageTexts;
      const fallbackPageTexts = completePageTexts.slice(batch.firstPage - 1, batch.lastPage);
      return (batchPageTexts?.length ? batchPageTexts : fallbackPageTexts).some(hasFollowUpMention);
    });
    if (candidateBatches.length === 0 && structuredTexts.some(hasFollowUpMention)) {
      candidateBatches = batches;
    }
    if (candidateBatches.length === 0) return result;

    for (const batch of candidateBatches) {
      if (options.signal?.aborted) {
        throw options.signal.reason instanceof Error ? options.signal.reason : new Error('OCR was cancelled.');
      }
      try {
        options.onProgress?.('Đang đối chiếu riêng ngày tái khám ở phần ghi chú của tài liệu...');
        const { text, modelUsed } = await executeGeminiWithPool({
          task: 'digitization',
          contents: [
            { inlineData: { mimeType: effectiveMime, data: batch.base64Data } },
            {
              text: `Chỉ kiểm tra phần có lịch hẹn trong trang ${batch.firstPage}-${batch.lastPage} của tài liệu. Trích xuất ngày tái khám/hẹn khám/tái kiểm tra nếu được ghi rõ. Không dùng ngày phát hành, ngày khám, ngày trả kết quả, ngày sinh hoặc suy đoán. Nếu không có ngày tái khám rõ ràng, trả null. Trả về duy nhất JSON: {"nextFollowUp":"YYYY-MM-DD" hoặc null}.`,
            },
          ],
          systemInstruction,
          responseMimeType: 'application/json',
          timeoutMs: GEMINI_TIMEOUTS.ocrTotalMs,
          signal: options.signal,
          onProgress: options.onProgress,
          clientGeminiKeys: options.clientGeminiKeys,
          requestContext: options.requestContext,
          requestId: options.requestId,
        });
        const recoveredDate = normalizeRecoveredFollowUpDate(
          cleanExtractedJson(parseRobustJson(text)).nextFollowUp,
        );
        if (recoveredDate) {
          digitizationLogger.log(
            'info',
            'ocr_follow_up_recovery',
            `Đã khôi phục ngày tái khám ${recoveredDate} từ phần ghi chú của tài liệu.`,
            { fileName: fileNameStr, firstPage: batch.firstPage, lastPage: batch.lastPage, modelUsed },
          );
          return {
            ...result,
            extracted: { ...result.extracted, nextFollowUp: recoveredDate },
            modelUsed: Array.from(new Set([result.modelUsed, modelUsed])).join(', '),
          };
        }
      } catch (error) {
        if (options.signal?.aborted || isRequestCancelledError(error, options.signal)) {
          throw error;
        }
        digitizationLogger.log(
          'warn',
          'ocr_follow_up_recovery',
          'Không thể đối chiếu riêng ngày tái khám; giữ nguyên kết quả OCR ban đầu.',
          {
            fileName: fileNameStr,
            firstPage: batch.firstPage,
            lastPage: batch.lastPage,
            reason: error instanceof Error ? error.message : String(error),
          },
        );
      }
    }
    digitizationLogger.log(
      'warn',
      'ocr_follow_up_recovery',
      'Văn bản OCR có nhắc đến lịch hẹn nhưng chưa xác định được ngày; cần rà soát lại tài liệu gốc.',
      { fileName: fileNameStr, candidateBatchCount: candidateBatches.length },
    );
    const reviewNote =
      'OCR phát hiện nội dung nhắc lịch tái khám/hẹn khám nhưng chưa trích xuất được ngày; vui lòng đối chiếu tài liệu gốc.';
    const existingNotes = typeof result.extracted.notes === 'string' ? result.extracted.notes.trim() : '';
    return {
      ...result,
      extracted: {
        ...result.extracted,
        notes: existingNotes.includes(reviewNote)
          ? existingNotes
          : [existingNotes, reviewNote].filter(Boolean).join('\n'),
      },
    };
  };

  try {
    const result = await executeBatchList(plan.batches, plan.mode === 'whole_file');
    const recovered = await recoverMissingFollowUpDate(result, plan.batches, result.pageTextsByBatch);
    return {
      ...recovered,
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
    const recovered = await recoverMissingFollowUpDate(result, fallbackBatches, result.pageTextsByBatch);
    return {
      ...recovered,
      totalPages: plan.totalPages,
      processedPages: plan.totalPages,
      mode: 'chunked',
    };
  }
}
