export const GEMINI_CHAT_MODEL = 'gemini-3.5-flash-lite' as const;
export const GEMINI_HELIUM_MODEL = 'gemini-helium' as const;

export const TASK_MODELS = {
  digitization: ['gemini-3.5-flash-lite'],
  summary: [GEMINI_HELIUM_MODEL],
  analysis: ['gemini-4-hydrogen', GEMINI_HELIUM_MODEL, 'gemini-3.5-flash-lite'],
  assistant: [GEMINI_CHAT_MODEL],
  refinement: ['gemini-3.5-flash-lite'],
} as const;

export const ANALYSIS_MODEL_OPTIONS = [
  { value: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen (Mặc định)' },
  { value: 'gemini-helium', label: 'gemini-helium' },
  { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
] as const;

export const SUMMARY_MODEL_OPTIONS = [
  { value: 'gemini-helium', label: 'gemini-helium (Mặc định)' },
  { value: 'gemini-4-hydrogen', label: 'gemini-4-hydrogen' },
  { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite' },
] as const;

export type AnalysisModelId = (typeof ANALYSIS_MODEL_OPTIONS)[number]['value'];
export type SummaryModelId = (typeof SUMMARY_MODEL_OPTIONS)[number]['value'];

export const DEFAULT_ANALYSIS_MODEL: AnalysisModelId = 'gemini-4-hydrogen';
export const DEFAULT_SUMMARY_MODEL: SummaryModelId = 'gemini-helium';

const LEGACY_SELECTABLE_MODEL_ALIASES: Record<string, AnalysisModelId> = {
  'gemini-3.8-flash': 'gemini-4-hydrogen',
  'gemini-3.6-flash': 'gemini-4-hydrogen',
  'gemini-8-flash': 'gemini-4-hydrogen',
  'gemini-6-flash': 'gemini-4-hydrogen',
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

const LEGACY_SDK_MODEL_ALIASES: Record<string, string> = {
  'gemini-3.8-flash': 'gemini-4-hydrogen',
  'gemini-3.6-flash': 'gemini-4-hydrogen',
  'gemini-8-flash': 'gemini-4-hydrogen',
  'gemini-6-flash': 'gemini-4-hydrogen',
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

export function isSupportedSummaryModel(value: unknown): value is SummaryModelId {
  return (
    typeof value === 'string' &&
    SUMMARY_MODEL_OPTIONS.some((option) => option.value === value)
  );
}

export function normalizeAnalysisModelId(value: unknown): AnalysisModelId | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return undefined;
  if (isSupportedAnalysisModel(normalized)) return normalized;
  return LEGACY_SELECTABLE_MODEL_ALIASES[normalized];
}

export function normalizeSummaryModelId(value: unknown): SummaryModelId | undefined {
  if (typeof value !== 'string') return undefined;
  const normalized = value.trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return undefined;
  if (isSupportedSummaryModel(normalized)) return normalized;
  return LEGACY_SELECTABLE_MODEL_ALIASES[normalized];
}

export function normalizeModelName(model: unknown, defaultModel: string = DEFAULT_ANALYSIS_MODEL): string {
  if (typeof model !== 'string') return defaultModel;
  const trimmed = model.trim();
  if (!trimmed) return defaultModel;
  const stripped = trimmed.replace(/^models\//i, '');
  const lower = stripped.toLowerCase();
  if (isSupportedAnalysisModel(lower)) return lower;
  return LEGACY_SDK_MODEL_ALIASES[lower] || stripped;
}

const MODEL_SHORT_LABELS: Record<string, string> = {
  'gemini-4-hydrogen': '4 Hydrogen',
  'gemini-helium': 'Helium',
  'gemini-3.5-flash-lite': '3.5 Flash Lite',
};

export function formatAnalysisModelShortLabel(model?: string | null): string {
  if (typeof model !== 'string') return '';
  const normalized = normalizeModelName(model, '').trim().replace(/^models\//i, '').toLowerCase();
  if (!normalized) return '';
  if (MODEL_SHORT_LABELS[normalized]) {
    return MODEL_SHORT_LABELS[normalized];
  }
  const withoutGemini = normalized.replace(/^gemini-/, '');
  return withoutGemini
    .split('-')
    .filter(Boolean)
    .map((part) => (/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ');
}
