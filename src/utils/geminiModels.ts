export const TASK_MODELS = {
  digitization: ['gemini-3.5-flash-lite'],
  analysis: ['gemini-4-hydrogen'],
  assistant: ['gemini-3.5-flash-lite'],
  refinement: ['gemini-3.5-flash-lite'],
} as const;

export const ANALYSIS_MODEL_OPTIONS = [
  { value: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Mặc định)' },
  { value: 'gemini-8-flash', label: 'gemini-8-flash' },
  { value: 'gemini-6-flash', label: 'gemini-6-flash' },
  { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
] as const;

export type AnalysisModelId = (typeof ANALYSIS_MODEL_OPTIONS)[number]['value'];

export const DEFAULT_ANALYSIS_MODEL: AnalysisModelId = 'gemini-4-hydrogen';

export function isSupportedAnalysisModel(value: unknown): value is AnalysisModelId {
  return (
    typeof value === 'string' &&
    ANALYSIS_MODEL_OPTIONS.some((option) => option.value === value)
  );
}
