import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_MODEL_OPTIONS,
  DEFAULT_ANALYSIS_MODEL,
  DEFAULT_SUMMARY_MODEL,
  SUMMARY_MODEL_OPTIONS,
  formatAnalysisModelShortLabel,
  isSupportedAnalysisModel,
  isSupportedSummaryModel,
  normalizeAnalysisModelId,
  normalizeModelName,
  normalizeSummaryModelId,
  TASK_MODELS,
} from './geminiModels';

describe('geminiModels', () => {
  it('exposes gemini-4-hydrogen, gemini-helium, and gemini-3.5-flash-lite independently for both analysis and summary', () => {
    expect(ANALYSIS_MODEL_OPTIONS.map((option) => option.value)).toEqual([
      'gemini-4-hydrogen',
      'gemini-helium',
      'gemini-3.5-flash-lite',
    ]);
    expect(SUMMARY_MODEL_OPTIONS.map((option) => option.value)).toEqual([
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
    ]);
    expect(DEFAULT_ANALYSIS_MODEL).toBe('gemini-4-hydrogen');
    expect(DEFAULT_SUMMARY_MODEL).toBe('gemini-helium');

    expect(isSupportedAnalysisModel('gemini-4-hydrogen')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-helium')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-3.5-flash-lite')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-3.8-flash')).toBe(false);
    expect(isSupportedAnalysisModel('gemini-3.6-flash')).toBe(false);
    expect(isSupportedAnalysisModel('non-existent-model')).toBe(false);

    expect(isSupportedSummaryModel('gemini-helium')).toBe(true);
    expect(isSupportedSummaryModel('gemini-4-hydrogen')).toBe(true);
    expect(isSupportedSummaryModel('gemini-3.5-flash-lite')).toBe(true);
    expect(isSupportedSummaryModel('gemini-3.8-flash')).toBe(false);
    expect(isSupportedSummaryModel('non-existent-model')).toBe(false);
  });

  it('normalizes independent summary and analysis model IDs cleanly', () => {
    expect(normalizeSummaryModelId('gemini-helium')).toBe('gemini-helium');
    expect(normalizeSummaryModelId('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeSummaryModelId('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeSummaryModelId('gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeSummaryModelId('gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeSummaryModelId('unknown-model')).toBeUndefined();
    expect(normalizeSummaryModelId(undefined)).toBeUndefined();
  });

  it('normalizes legacy analysis model aliases cleanly without breaking SDK model names', () => {
    expect(normalizeAnalysisModelId('models/gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-3.8-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-3.6-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-8-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-6-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('gemini-3.5-flash')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('models/gemini-helium')).toBe('gemini-helium');

    // SDK normalization must preserve gemini-3.5-flash-lite for OCR, chat, refinement, and summary.
    expect(normalizeModelName('gemini-3.5-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeModelName('models/gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeModelName('models/gemini-helium')).toBe('gemini-helium');
  });

  it('normalizes model name with fallback and strips models/ prefix', () => {
    expect(normalizeModelName('models/gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('gemini-3.8-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('gemini-3.6-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('')).toBe(DEFAULT_ANALYSIS_MODEL);
    expect(normalizeModelName(null as any)).toBe(DEFAULT_ANALYSIS_MODEL);
    expect(normalizeModelName('models/custom-experimental-model')).toBe('custom-experimental-model');
  });

  it('formats short labels for UI badges', () => {
    expect(formatAnalysisModelShortLabel('gemini-4-hydrogen')).toBe('4 Hydrogen');
    expect(formatAnalysisModelShortLabel('gemini-helium')).toBe('Helium');
    expect(formatAnalysisModelShortLabel('models/gemini-helium')).toBe('Helium');
    expect(formatAnalysisModelShortLabel('gemini-3.5-flash-lite')).toBe('3.5 Flash Lite');
  });

  it('keeps background tasks on gemini-3.5-flash-lite and separates summary task on gemini-helium', () => {
    expect(TASK_MODELS.digitization).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.assistant).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.refinement).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.summary).toEqual(['gemini-helium']);
    expect(TASK_MODELS.analysis).toEqual(['gemini-4-hydrogen', 'gemini-helium', 'gemini-3.5-flash-lite']);
  });
});
