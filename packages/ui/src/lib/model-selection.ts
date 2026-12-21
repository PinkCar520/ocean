/**
 * Cloud model selection semantics (A2): "auto" is the default and means
 * the client sends no modelId, so the Gateway resolves the model itself
 * (peak/off-peak routing). Picking a concrete model locks it. This
 * mirrors the CLI (null = auto, explicit selection locks) and Anthropic
 * (Auto by default, explicit choice locks).
 */
export const AUTO_MODEL_ID = 'auto';

/**
 * v2 storage key: the old `ocean_selected_model` value cannot tell an
 * explicit lock apart from an auto default that was pinned to the first
 * catalog entry, so it is discarded and selection restarts at auto
 * (development stage, no legacy compatibility).
 */
export const MODEL_SELECTION_STORAGE_KEY = 'ocean_selected_model_v2';

export function isAutoModelId(modelId: string | null | undefined): boolean {
  return !modelId || modelId === AUTO_MODEL_ID;
}

/** Wire value for a selection: auto (or empty) sends no modelId. */
export function wireModelId(modelId: string | null | undefined): string | undefined {
  return isAutoModelId(modelId) ? undefined : modelId ?? undefined;
}

/**
 * Initial selection before the catalog is validated: a stored v2 choice
 * wins, then the settings preference (concrete or auto), else auto.
 */
export function resolveInitialModelSelection(input: {
  storedModelId?: string | null;
  preferredModelId?: string | null;
}): string {
  if (input.storedModelId) return input.storedModelId;
  if (input.preferredModelId) return input.preferredModelId;
  return AUTO_MODEL_ID;
}

/**
 * Catalog validation applies only to concrete selections: auto always
 * stays auto, and a concrete selection that left the catalog falls back
 * to auto (never to the first entry). An empty catalog validates
 * nothing yet, so the selection is kept until models load.
 */
export function validateModelSelection(
  selectedModelId: string,
  availableModelIds: readonly string[],
): string {
  if (isAutoModelId(selectedModelId)) return AUTO_MODEL_ID;
  if (availableModelIds.length === 0) return selectedModelId;
  return availableModelIds.includes(selectedModelId) ? selectedModelId : AUTO_MODEL_ID;
}
