import { describe, expect, it } from 'vitest';
import {
  AUTO_MODEL_ID,
  MODEL_SELECTION_STORAGE_KEY,
  isAutoModelId,
  resolveInitialModelSelection,
  validateModelSelection,
  wireModelId,
} from './model-selection';

describe('model-selection (A2 auto default)', () => {
  it('uses a fresh storage key so pinned legacy values are discarded', () => {
    expect(MODEL_SELECTION_STORAGE_KEY).toBe('ocean_selected_model_v2');
  });

  it('sends no modelId on the wire for auto, the concrete id otherwise', () => {
    expect(wireModelId(AUTO_MODEL_ID)).toBeUndefined();
    expect(wireModelId('')).toBeUndefined();
    expect(wireModelId(undefined)).toBeUndefined();
    expect(wireModelId('deepseek-flash')).toBe('deepseek-flash');
    expect(isAutoModelId('auto')).toBe(true);
    expect(isAutoModelId('deepseek-flash')).toBe(false);
    // The send body therefore carries no modelId key at all for auto.
    expect(JSON.parse(JSON.stringify({ modelId: wireModelId('auto') })))
      .not.toHaveProperty('modelId');
    expect(JSON.parse(JSON.stringify({ modelId: wireModelId('deepseek-flash') })))
      .toEqual({ modelId: 'deepseek-flash' });
  });

  it('resolves the initial selection: stored v2, then preference, else auto', () => {
    expect(resolveInitialModelSelection({ storedModelId: 'gpt-6-luna', preferredModelId: 'deepseek-flash' }))
      .toBe('gpt-6-luna');
    expect(resolveInitialModelSelection({ storedModelId: 'auto', preferredModelId: 'deepseek-flash' }))
      .toBe('auto');
    expect(resolveInitialModelSelection({ storedModelId: null, preferredModelId: 'deepseek-flash' }))
      .toBe('deepseek-flash');
    expect(resolveInitialModelSelection({ storedModelId: '', preferredModelId: 'auto' }))
      .toBe('auto');
    expect(resolveInitialModelSelection({})).toBe('auto');
    expect(resolveInitialModelSelection({ storedModelId: null, preferredModelId: undefined }))
      .toBe('auto');
  });

  it('validates only concrete selections against the catalog, falling back to auto', () => {
    const catalog = ['deepseek-flash', 'gpt-6-luna'];
    expect(validateModelSelection('auto', catalog)).toBe('auto');
    expect(validateModelSelection('gpt-6-luna', catalog)).toBe('gpt-6-luna');
    // A concrete selection that left the catalog falls back to auto,
    // never to the first catalog entry.
    expect(validateModelSelection('deepseek-v3', catalog)).toBe('auto');
    // Catalog not loaded yet: keep the selection until it can be checked.
    expect(validateModelSelection('deepseek-v3', [])).toBe('deepseek-v3');
    expect(validateModelSelection('auto', [])).toBe('auto');
  });
});
