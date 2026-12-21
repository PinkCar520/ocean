'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles, Cloud, Cpu } from 'lucide-react';
import type { ChatTransport } from '@ocean/ui/chat';
import {
  MODEL_SELECTION_STORAGE_KEY,
  resolveInitialModelSelection,
  validateModelSelection,
} from '@ocean/ui/lib/model-selection';

const MODEL_ICONS: Record<string, any> = { Sparkles, Cloud, Cpu, Zap: Sparkles };
function formatModels(models: any[]) {
  return models.map((model: any) => ({
    ...model,
    icon: MODEL_ICONS[model.icon] || Sparkles,
  }));
}

function readStoredModelId(): string | null {
  try {
    return localStorage.getItem(MODEL_SELECTION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function useWorkspaceModels({ initialModels, preferredModelId, token, isServerBootstrapped, client }: {
  initialModels: any[];
  preferredModelId?: string;
  token: string | null;
  isServerBootstrapped: boolean;
  client: ChatTransport['api'];
}) {
  const [models, setModels] = useState<any[]>(() => formatModels(initialModels));
  // A2: auto is the default; only an explicit pick locks a concrete
  // model. A stored v2 choice wins over the settings preference; it is
  // applied after mount so server and first client render agree.
  const [selectedModelId, setSelectedModelIdState] = useState(() =>
    validateModelSelection(
      resolveInitialModelSelection({ preferredModelId }),
      initialModels.map((model: any) => model.id),
    ));
  // The settings preference applies only until the user picks a model
  // themselves (a stored v2 choice already counts as their pick).
  const userPickedRef = useRef(false);
  useEffect(() => {
    const storedModelId = readStoredModelId();
    if (storedModelId) {
      userPickedRef.current = true;
      // One-time sync from localStorage after mount (hydration-safe).
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedModelIdState(
        validateModelSelection(storedModelId, initialModels.map((model: any) => model.id)));
    }
    // Mount only: the stored choice is read once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const setSelectedModelId = useCallback((modelId: string) => {
    userPickedRef.current = true;
    setSelectedModelIdState(modelId);
  }, []);

  useEffect(() => {
    if (!userPickedRef.current && preferredModelId) {
      setSelectedModelIdState(
        validateModelSelection(preferredModelId, models.map((model: any) => model.id)));
    }
    // Only the preference arriving matters; catalog changes validate below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preferredModelId]);

  useEffect(() => {
    if (userPickedRef.current && selectedModelId) {
      try {
        localStorage.setItem(MODEL_SELECTION_STORAGE_KEY, selectedModelId);
      } catch { /* storage unavailable */ }
    }
  }, [selectedModelId]);

  // 动态获取可用模型
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    const fetchModels = async () => {
      try {
        const json = await client.get<any>('/api/chat/models', { signal: controller.signal });
        if (cancelled) return;
        const data = Array.isArray(json) ? json : (json.models || []);

        const formattedModels = formatModels(data);

        setModels(formattedModels);
        // Catalog validation only checks concrete selections; auto
        // stays auto and an invalid concrete pick falls back to auto.
        setSelectedModelIdState(current =>
          validateModelSelection(current, formattedModels.map((model: any) => model.id)));
      } catch (err) {
        if (!cancelled) console.error('Failed to fetch models:', err);
      }
    };
    if (token && !isServerBootstrapped) fetchModels();
    return () => { cancelled = true; controller.abort(); };
  }, [token, isServerBootstrapped, client]);

  return { models, selectedModelId, setSelectedModelId };
}
