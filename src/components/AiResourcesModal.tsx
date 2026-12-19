import { Check, Eye, KeyRound, LoaderCircle, Save, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  loadSharedAiResources,
  saveSharedAiResources,
} from '../utils/healthDriveService';
import {
  getPreferredAnalysisModel,
  parseGeminiKeyInput,
  resetServerGeminiScheduler,
  setPreferredAnalysisModel,
  setSharedGeminiKeys,
  testGeminiApiKey,
} from '../utils/geminiSharedResources';
import { BackPriority, useBackHandler } from '../utils/backNavigation';
import { digitizationLogger } from '../utils/digitizationLogger';
import {
  ANALYSIS_MODEL_OPTIONS,
  getPairedSummaryModel,
  isSupportedAnalysisModel,
  type AnalysisModelId,
} from '../utils/geminiModels';
import { CustomSelect, type SelectOption } from './CustomSelect';

interface AiResourcesModalProps {
  isOpen: boolean;
  folderId?: string | null;
  isAdmin: boolean;
  onClose: () => void;
}

export function AiResourcesModal({ isOpen, folderId, isAdmin, onClose }: AiResourcesModalProps) {
  const [keys, setKeys] = useState<string[]>([]);
  const [input, setInput] = useState('');
  const [analysisModel, setAnalysisModel] = useState<AnalysisModelId>(getPreferredAnalysisModel);
  const [isLoading, setIsLoading] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const isLocalWorkspace = !folderId || folderId === 'local_offline_workspace';
  const canEdit = isAdmin || isLocalWorkspace;

  useEffect(() => {
    if (!isOpen || !canEdit) return;
    let active = true;
    setIsLoading(true);
    setMessage('');
    setError('');
    void loadSharedAiResources(folderId)
      .then(async ({ keys: loadedKeys, analysisModel: loadedModel }) => {
        if (!active) return;
        setKeys(loadedKeys);
        await setSharedGeminiKeys(loadedKeys);
        if (loadedModel && isSupportedAnalysisModel(loadedModel)) {
          setAnalysisModel(loadedModel);
          setPreferredAnalysisModel(loadedModel);
        } else {
          setAnalysisModel(getPreferredAnalysisModel());
        }
        if (canEdit) setInput(loadedKeys.join('\n'));
      })
      .catch((loadError: unknown) => {
        if (!active) return;
        setError(loadError instanceof Error ? loadError.message : 'Không thể đọc Tài nguyên AI.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [canEdit, folderId, isOpen]);

  useEffect(() => {
    if (!error) return;
    digitizationLogger.log('error', 'ai_resources_error', error);
  }, [error]);

  useBackHandler(
    isOpen,
    () => {
      if (!isTesting) onClose();
      return true;
    },
    BackPriority.TOP_MODAL,
  );

  if (!isOpen || !canEdit) return null;

  async function testAndSave() {
    if (!canEdit) return;
    const parsedKeys = parseGeminiKeyInput(input);
    if (parsedKeys.length === 0) {
      setError('Nhập ít nhất một API key.');
      return;
    }

    setIsTesting(true);
    setError('');
    setMessage('');
    try {
      const failures: string[] = [];
      let quotaExhaustedCount = 0;
      for (let index = 0; index < parsedKeys.length; index += 1) {
        try {
          const testResult = await testGeminiApiKey(parsedKeys[index]);
          if (testResult.quotaExhausted) {
            quotaExhaustedCount += 1;
          }
        } catch (testError) {
          const reason = testError instanceof Error ? testError.message : 'Lỗi không xác định.';
          failures.push(`Key ${index + 1}: ${reason}`);
        }
      }
      if (failures.length > 0) {
        setError(`Kiểm tra thất bại (${failures.length}/${parsedKeys.length}). ${failures.join(' ')}`);
        return;
      }
      await saveSharedAiResources(folderId, parsedKeys, analysisModel);
      void resetServerGeminiScheduler();
      await setSharedGeminiKeys(parsedKeys);
      setKeys(parsedKeys);
      setInput(parsedKeys.join('\n'));
      const quotaWarning = quotaExhaustedCount > 0
        ? ` (Cảnh báo: ${quotaExhaustedCount}/${parsedKeys.length} key đang hết hạn mức 429 trên model gemini-3.5-flash-lite; hãy kiểm tra plan/billing trên Google AI Studio nếu tác vụ AI báo lỗi quota.)`
        : '';
      if (isLocalWorkspace) {
        setMessage(`Đã lưu ${parsedKeys.length} key trên máy.${quotaWarning}`);
      } else {
        setMessage(`Đã lưu ${parsedKeys.length} key lên Drive.${quotaWarning}`);
      }
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Không thể lưu Tài nguyên AI.');
    } finally {
      setIsTesting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="ai-resources-title"
        className="w-full max-w-md rounded-2xl bg-white shadow-2xl"
      >
        <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <KeyRound className="h-5 w-5 text-teal-600" />
            <h2 id="ai-resources-title" className="text-base font-bold text-slate-800">Tài nguyên AI</h2>
          </div>
          <button type="button" onClick={onClose} aria-label="Đóng" className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100">
            <X className="h-5 w-5" />
          </button>
        </header>

        <div className="space-y-4 p-5">
          {isLocalWorkspace ? (
            <p className="text-xs text-slate-500">
              Lưu trên máy; sẽ chia sẻ khi kết nối Drive.
            </p>
          ) : (
            <p className="text-xs text-slate-500">
              Lưu trên Drive, dùng chung cho thành viên.
            </p>
          )}

          {isLoading ? (
            <div className="flex items-center gap-2 py-4 text-sm text-slate-500">
              <LoaderCircle className="h-4 w-4 animate-spin text-teal-600" /> Đang tải...
            </div>
          ) : canEdit ? (
            <>
              <label htmlFor="ai-resource-keys" className="block text-xs font-semibold text-slate-600">
                Gemini API key · cách nhau bằng dấu phẩy hoặc xuống dòng
              </label>
              <textarea
                id="ai-resource-keys"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                rows={5}
                autoComplete="off"
                spellCheck={false}
                placeholder="Dán API key..."
                className="w-full resize-y rounded-xl border border-slate-200 px-3 py-2.5 font-mono text-xs text-slate-800 outline-none focus:border-teal-500 focus:ring-2 focus:ring-teal-100"
              />
              <div className="space-y-1.5 pt-1">
                <label id="analysis-model-label" htmlFor="analysis-model-select" className="block text-xs font-semibold text-slate-600">
                  Model phân tích chuyên sâu
                </label>
                <CustomSelect<AnalysisModelId>
                  id="analysis-model-select"
                  ariaLabelledBy="analysis-model-label"
                  value={analysisModel}
                  disabled={isTesting}
                  size="md"
                  buttonClassName="border-slate-200 rounded-xl font-medium text-slate-800"
                  onChange={(value) => {
                    if (isSupportedAnalysisModel(value)) {
                      setAnalysisModel(value);
                      setPreferredAnalysisModel(value);
                    }
                  }}
                  options={ANALYSIS_MODEL_OPTIONS.map(
                    (option): SelectOption<AnalysisModelId> => ({
                      value: option.value,
                      label: option.label,
                    }),
                  )}
                />
                <p className="text-[11px] text-slate-400">
                  Tóm tắt đầu vào: <span className="font-mono text-slate-600">{getPairedSummaryModel(analysisModel)}</span> · Phân tích 4 lớp: <span className="font-mono text-slate-600">{analysisModel}</span> (khóa cố định, chỉ xoay vòng API key).
                </p>
              </div>
              <button
                type="button"
                disabled={isTesting}
                onClick={() => void testAndSave()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-teal-700 disabled:opacity-50 transition-colors shadow-sm"
              >
                {isTesting ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {isTesting ? 'Đang kiểm tra...' : 'Kiểm tra & lưu'}
              </button>
            </>
          ) : (
            <div className="rounded-xl bg-slate-50 p-3">
              <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-slate-600">
                <Eye className="h-4 w-4" /> Chỉ xem · {keys.length} key
              </div>
              {keys.length > 0 ? (
                <ul className="space-y-1 font-mono text-xs text-slate-500">
                  {keys.map((key, index) => (
                    <li key={`${index}-${key.length}`} className="truncate">
                      Key {index + 1}: {`${key.slice(0, 4)}${'•'.repeat(8)}${key.slice(-4)}`}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-400">Chưa có key.</p>
              )}
            </div>
          )}

          {error && (
            <div role="alert" className="flex items-start justify-between gap-2 text-xs leading-relaxed text-rose-700 bg-rose-50 p-2.5 rounded-xl border border-rose-200">
              <span className="flex-1 min-w-0 break-words">{error}</span>
              <button
                type="button"
                onClick={() => setError('')}
                aria-label="Đóng thông báo lỗi"
                className="h-6 w-6 shrink-0 -mr-0.5 -mt-0.5 rounded-lg inline-flex items-center justify-center text-rose-600 hover:bg-rose-100 active:scale-95 transition-colors"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          )}
          {message && (
            <p role="status" className="flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 p-2.5 rounded-xl border border-emerald-100">
              <Check className="h-4 w-4 shrink-0" /> {message}
            </p>
          )}
        </div>
      </section>
    </div>
  );
}
