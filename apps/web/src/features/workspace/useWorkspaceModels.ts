'use client';

import { useEffect, useState } from 'react';
import { Sparkles, Cloud, Cpu } from 'lucide-react';
import type { ChatTransport } from '@ocean/ui/chat';

const MODEL_ICONS: Record<string, any> = { Sparkles, Cloud, Cpu, Zap: Sparkles };
function formatModels(models: any[]) {
  return models.map((model: any) => ({
    ...model,
    icon: MODEL_ICONS[model.icon] || Sparkles,
  }));
}

export function useWorkspaceModels({ initialModels, preferredModelId, token, isServerBootstrapped, client }: {
  initialModels: any[];
  preferredModelId?: string;
  token: string | null;
  isServerBootstrapped: boolean;
  client: ChatTransport['api'];
}) {
  const [models, setModels] = useState<any[]>(() => formatModels(initialModels));
  const initialModelId = (() => {
    return initialModels.some((model: any) => model.id === preferredModelId)
      ? preferredModelId
      : initialModels[0]?.id || '';
  })();
  const [selectedModelId, setSelectedModelId] = useState(initialModelId);
  useEffect(() => {
    const savedModelId = localStorage.getItem('ocean_selected_model') || '';
    if (initialModels.some((model: any) => model.id === savedModelId)) {
      setSelectedModelId(savedModelId);
    }
  }, [initialModels]);

  useEffect(() => {
    if (selectedModelId) {
      localStorage.setItem('ocean_selected_model', selectedModelId);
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
        if (formattedModels.length > 0) {
          setSelectedModelId((currentModelId: string) => {
            if (formattedModels.some((model: any) => model.id === currentModelId)) return currentModelId;
                    return formattedModels.some((model: any) => model.id === preferredModelId)
              ? preferredModelId
              : formattedModels[0].id;
          });
        }
      } catch (err) {
        if (!cancelled) console.error('Failed to fetch models:', err);
      }
    };
    if (token && !isServerBootstrapped) fetchModels();
    return () => { cancelled = true; controller.abort(); };
  }, [token, isServerBootstrapped, preferredModelId, client]);

  return { models, selectedModelId, setSelectedModelId };
}
