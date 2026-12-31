import type { ReasoningEffort } from '@ocean/contracts';
import { buildModelCatalog, resolveConfiguredModel, type ModelProviderId } from '@ocean/core';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createChatModel,
  createChatProviderOptions,
  effectiveChatModelConfigs,
} from '../ai/model.factory';

export interface AvailableModel {
  id: string;
  name: string;
  provider: string;
  icon: string;
  color: string;
}

/**
 * ModelRegistry —— Agent Runtime 的模型实例与清单管理。
 * 从原 SkillOrchestrator 拆分（Phase: Agent Runtime 拆分，第 1/6 模块）。
 * - getModel：按 modelId 解析聊天模型实例（委托 ai/model.factory，支持多 provider）。
 * - getAvailableModels：从环境变量枚举当前网关配置的全部模型清单。
 */
@Injectable()
export class ModelRegistry {
  constructor(private readonly configService: ConfigService) {}

  getModel(modelId?: string) {
    return createChatModel(this.configService, modelId);
  }

  getProviderOptions(modelId?: string, reasoningEffort?: ReasoningEffort) {
    return createChatProviderOptions(this.configService, modelId, reasoningEffort);
  }

  /** 获取当前网关配置的模型列表（provider 元数据 + 显示信息）。 */
  getAvailableModels(): AvailableModel[] {
    const providers: { env: string; provider: ModelProviderId; icon: string; color: string }[] = [
      {
        env: 'DEEPSEEK_MODEL',
        provider: 'deepseek',
        icon: 'Sparkles',
        color: 'text-blue-500',
      },
      {
        env: 'ANTHROPIC_MODEL',
        provider: 'anthropic',
        icon: 'Brain',
        color: 'text-purple-500',
      },
      {
        env: 'GEMINI_MODEL',
        provider: 'gemini',
        icon: 'Globe',
        color: 'text-orange-500',
      },
      {
        env: 'DASHSCOPE_MODEL',
        provider: 'dashscope',
        icon: 'Cloud',
        color: 'text-indigo-500',
      },
      {
        env: 'OPENAI_MODEL',
        provider: 'openai',
        icon: 'Zap',
        color: 'text-green-500',
      },
      {
        env: 'LOCAL_MODEL',
        provider: 'local',
        icon: 'Terminal',
        color: 'text-gray-500',
      },
    ];

    // Effective configs include UI-managed provider overrides, so a
    // provider configured in Settings appears in the catalog without
    // an environment change (settings-configuration spec §1).
    const effective = effectiveChatModelConfigs(this.configService);
    const catalog = buildModelCatalog(Object.fromEntries(providers.map(({ provider }) =>
      [provider, { model: effective[provider].model }])));
    const seen = new Set<string>();
    return catalog.flatMap(entry => {
      // Do not advertise IDs that dispatch to a different provider or model.
      if (seen.has(entry.id)) return [];
      let selected;
      try { selected = resolveConfiguredModel(catalog, 'deepseek', entry.id, { providerAliases: true }); }
      catch { return []; }
      if (selected.provider !== entry.provider || selected.id !== entry.id) return [];
      const meta = providers.find(provider => provider.provider === entry.provider)!;
      seen.add(entry.id);
      return [{ id: entry.id, name: entry.id, provider: entry.provider, icon: meta.icon, color: meta.color }];
    });
  }
}
