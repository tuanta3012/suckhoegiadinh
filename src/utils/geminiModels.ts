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

const ANALYSIS_MODEL_SHORT_LABELS: Record<AnalysisModelId, string> = {
  'gemini-4-hydrogen': '4 Hydrogen',
  'gemini-8-flash': '8 Flash',
  'gemini-6-flash': '6 Flash',
  'gemini-3.5-flash-lite': '3.5 Flash Lite',
};

export function formatAnalysisModelShortLabel(model?: string | null): string {
  if (typeof model !== 'string') return '';
  const normalized = model.trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return '';
  if (isSupportedAnalysisModel(normalized)) {
    return ANALYSIS_MODEL_SHORT_LABELS[normalized];
  }
  const withoutGemini = normalized.replace(/^gemini-/, '');
  return withoutGemini
    .split('-')
    .filter(Boolean)
    .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}
