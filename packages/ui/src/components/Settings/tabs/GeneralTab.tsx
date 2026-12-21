import React, { useState, useEffect, useId } from 'react';
import { ShieldCheck, Sun, Moon, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { SegmentedControl } from "../../ui/segmented-control";
import { useSettings } from '../SettingsContext';
import { Select, SelectTrigger, SelectValue, SelectContent, SelectItem } from '../../ui/select';
import { api } from '../../../lib/api-client';
import { AUTO_MODEL_ID, validateModelSelection } from '../../../lib/model-selection';

export function GeneralTab() {
  const { t, i18n } = useTranslation();
  const modelId = useId();
  const languageId = useId();
  const appearanceId = useId();
  const { userProfile, updatePreferences } = useSettings();
  const languagePreference = userProfile?.preferences?.language;

  // Auto is the default preference; a stored concrete preference that
  // left the catalog displays as auto (matching initial selection).
  const storedPreference = userProfile?.preferences?.defaultModel || AUTO_MODEL_ID;
  const currentTheme = userProfile?.preferences?.theme || 'light';

  const [models, setModels] = useState<any[]>([]);
  const preferredModel = models.length > 0
    ? validateModelSelection(storedPreference, models.map(m => m.id))
    : storedPreference;

  useEffect(() => {
    const fetchModels = async () => {
      try {
        const json = await api.get<any>('/api/chat/models');
        const data = Array.isArray(json) ? json : (json.models || []);
        setModels(data);
      } catch (err) {
        console.error('Failed to fetch models:', err);
      }
    };
    fetchModels();
  }, []);

  return (
    <section className="space-y-8 max-w-3xl">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="bg-primary/10 p-2 rounded-lg text-primary">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <h3 className="text-xl font-medium tracking-tight text-foreground">{t('user_center.general.title')}</h3>
        </div>
      </div>

      <div className="divide-y divide-border/50">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pb-6">
          <div className="min-w-[180px] flex-1 space-y-1">
            <label htmlFor={modelId} className="block text-sm font-medium text-foreground">{t('user_center.general.default_model')}</label>
            <p id={modelId + '-description'} className="text-xs leading-relaxed text-muted-foreground">{t('user_center.general.default_model_desc')}</p>
          </div>
          <div className="ml-auto w-[300px] max-w-full shrink-0">
            <Select value={preferredModel} onValueChange={value => { void updatePreferences({ defaultModel: value }); }}>
              <SelectTrigger id={modelId} aria-describedby={modelId + '-description'}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value={AUTO_MODEL_ID}>
                  {t('chat.model_auto')} · {t('chat.model_auto_desc')}
                </SelectItem>
                {models.length > 0 ? (
                models.map(m => (
                  <SelectItem key={m.id} value={m.id}>{m.name || m.id}</SelectItem>
                ))
              ) : (
                <>
                  <SelectItem value="deepseek-v3">{t('user_center.models.deepseek_v3', 'DeepSeek V3 (Default)')}</SelectItem>
                  <SelectItem value="qwen-turbo">{t('user_center.models.qwen_turbo', 'Qwen Turbo')}</SelectItem>
                  <SelectItem value="gpt-4o-mini">{t('user_center.models.gpt4o_mini', 'GPT-4o Mini')}</SelectItem>
                </>
              )}
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 py-6">
          <div className="min-w-[180px] flex-1 space-y-1">
            <label htmlFor={languageId} className="block text-sm font-medium text-foreground">{t('user_center.general.language')}</label>
            <p id={languageId + '-description'} className="text-xs leading-relaxed text-muted-foreground">{t('user_center.general.language_desc')}</p>
          </div>
          <div className="ml-auto w-[300px] max-w-full shrink-0">
            <Select value={languagePreference === 'auto' ? 'auto' : i18n.language?.split('-')[0] || 'zh'} onValueChange={value => { void updatePreferences({ language: value }); }}>
              <SelectTrigger id={languageId} aria-describedby={languageId + '-description'}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                <SelectItem value="auto">{t('user_center.general.lang_auto')}</SelectItem>
              <SelectItem value="zh">{t('user_center.general.lang_zh')}</SelectItem>
              <SelectItem value="en">{t('user_center.general.lang_en')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-6">
          <div className="min-w-[180px] flex-1 space-y-1">
            <span id={appearanceId} className="block text-sm font-medium text-foreground">{t('user_center.general.appearance')}</span>
            <p id={appearanceId + '-description'} className="text-xs leading-relaxed text-muted-foreground">{t('user_center.general.appearance_desc')}</p>
          </div>
          <div className="ml-auto w-[300px] max-w-full shrink-0">
            <SegmentedControl<"system" | "light" | "dark">
              aria-labelledby={appearanceId}
              aria-describedby={appearanceId + '-description'}
              value={currentTheme}
              options={[
                { value: 'system', label: <><Monitor className="w-4 h-4" /> {t('user_center.general.appearance_system', '跟随系统')}</> },
                { value: 'light', label: <><Sun className="w-4 h-4" /> {t('user_center.general.appearance_light')}</> },
                { value: 'dark', label: <><Moon className="w-4 h-4" /> {t('user_center.general.appearance_dark')}</> },
              ] as const}
              onValueChange={theme => { void updatePreferences({ theme }); }}
            />
          </div>
        </div>
      </div>
    </section>
  );
}
