export const GEMINI_CHAT_MODEL = 'gemini-3.5-flash-lite' as const;

export const TASK_MODELS = {
  digitization: ['gemini-3.5-flash-lite'],
  analysis: ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'],
  assistant: [GEMINI_CHAT_MODEL],
  refinement: ['gemini-3.5-flash-lite'],
} as const;

export const ANALYSIS_MODEL_OPTIONS = [
  { value: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Mặc định)' },
  { value: 'gemini-3.8-flash', label: 'gemini-3.8-flash' },
  { value: 'gemini-3.6-flash', label: 'gemini-3.6-flash' },
  { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
] as const;

export type AnalysisModelId = (typeof ANALYSIS_MODEL_OPTIONS)[number]['value'];

export const DEFAULT_ANALYSIS_MODEL: AnalysisModelId = 'gemini-4-hydrogen';

const LEGACY_ANALYSIS_MODEL_ALIASES: Record<string, AnalysisModelId> = {
  'gemini-8-flash': 'gemini-3.8-flash',
  'gemini-6-flash': 'gemini-3.6-flash',
  'gemini-flash-latest': 'gemini-4-hydrogen',
  'gemini-flash': 'gemini-4-hydrogen',
  'gemini-4-flash': 'gemini-4-hydrogen',
  'gemini-hydrogen': 'gemini-4-hydrogen',
  'flash': 'gemini-4-hydrogen',
  'gemini-3.5-flash': 'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite': 'gemini-3.5-flash-lite',
  'gemini-flash-lite': 'gemini-3.5-flash-lite',
  'flash-lite': 'gemini-3.5-flash-lite',
};

export function isSupportedAnalysisModel(value: unknown): value is AnalysisModelId {
  return (
    typeof value === 'string' &&
    ANALYSIS_MODEL_OPTIONS.some((option) => option.value === value)
  );
}

export function normalizeAnalysisModelId(value: unknown): AnalysisModelId | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return undefined;
  if (isSupportedAnalysisModel(normalized)) return normalized;
  return LEGACY_ANALYSIS_MODEL_ALIASES[normalized];
}

export function normalizeModelName(model: unknown, defaultModel: string = DEFAULT_ANALYSIS_MODEL): string {
  if (typeof model !== 'string') return defaultModel;
  const trimmed = model.trim();
  if (!trimmed) return defaultModel;
  return normalizeAnalysisModelId(trimmed) || trimmed.replace(/^models\//i, '');
}

const ANALYSIS_MODEL_SHORT_LABELS: Record<AnalysisModelId, string> = {
  'gemini-4-hydrogen': '4 Hydrogen',
  'gemini-3.8-flash': '3.8 Flash',
  'gemini-3.6-flash': '3.6 Flash',
  'gemini-3.5-flash-lite': '3.5 Flash Lite',
};

export function formatAnalysisModelShortLabel(model?: string | null): string {
  if (typeof model !== 'string') return '';
  const resolvedId = normalizeAnalysisModelId(model);
  if (resolvedId && isSupportedAnalysisModel(resolvedId)) {
    return ANALYSIS_MODEL_SHORT_LABELS[resolvedId];
  }
  const normalized = model.trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return '';
  const withoutGemini = normalized.replace(/^gemini-/, '');
  return withoutGemini
    .split('-')
    .filter(Boolean)
    .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}
