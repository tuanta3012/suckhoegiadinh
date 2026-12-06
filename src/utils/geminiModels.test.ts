import { describe, expect, it } from 'vitest';
import {
  ANALYSIS_MODEL_OPTIONS,
  DEFAULT_ANALYSIS_MODEL,
  formatAnalysisModelShortLabel,
  isSupportedAnalysisModel,
  normalizeAnalysisModelId,
  normalizeModelName,
  TASK_MODELS,
} from './geminiModels';

describe('geminiModels', () => {
  it('identifies supported analysis models', () => {
    expect(isSupportedAnalysisModel('gemini-4-hydrogen')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-3.8-flash')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-3.6-flash')).toBe(true);
    expect(isSupportedAnalysisModel('gemini-3.5-flash-lite')).toBe(true);
    expect(isSupportedAnalysisModel('non-existent-model')).toBe(false);
  });

  it('normalizes legacy and modern aliases cleanly', () => {
    expect(normalizeAnalysisModelId('models/gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('flash')).toBe('gemini-4-hydrogen');
    expect(normalizeAnalysisModelId('gemini-8-flash')).toBe('gemini-3.8-flash');
    expect(normalizeAnalysisModelId('gemini-6-flash')).toBe('gemini-3.6-flash');
    expect(normalizeAnalysisModelId('gemini-3.5-flash')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeModelName('models/gemini-3.1-flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('flash-lite')).toBe('gemini-3.5-flash-lite');
    expect(normalizeAnalysisModelId('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
  });

  it('normalizes model name with fallback and strips models/ prefix', () => {
    expect(normalizeModelName('models/gemini-flash-latest')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('models/gemini-4-hydrogen')).toBe('gemini-4-hydrogen');
    expect(normalizeModelName('')).toBe(DEFAULT_ANALYSIS_MODEL);
    expect(normalizeModelName(null as any)).toBe(DEFAULT_ANALYSIS_MODEL);
    expect(normalizeModelName('models/custom-experimental-model')).toBe('custom-experimental-model');
  });

  it('formats short labels for UI badges', () => {
    expect(formatAnalysisModelShortLabel('gemini-4-hydrogen')).toBe('4 Hydrogen');
    expect(formatAnalysisModelShortLabel('models/gemini-3.8-flash')).toBe('3.8 Flash');
    expect(formatAnalysisModelShortLabel('gemini-3.6-flash')).toBe('3.6 Flash');
    expect(formatAnalysisModelShortLabel('gemini-3.5-flash-lite')).toBe('3.5 Flash Lite');
  });

  it('uses only gemini-3.5-flash-lite for digitization, assistant, and refinement tasks', () => {
    expect(TASK_MODELS.digitization).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.assistant).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.refinement).toEqual(['gemini-3.5-flash-lite']);
    expect(TASK_MODELS.analysis.length).toBeGreaterThan(1);
    expect(TASK_MODELS.analysis[0]).toBe('gemini-4-hydrogen');
  });
});
