import React, { useState, useEffect, useId } from 'react';
import { ShieldCheck, Sun, Moon, Monitor } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from "../../../lib/utils";
import { useSettings } from '../SettingsContext';
import { api } from '../../../lib/api-client';

export function GeneralTab() {
  const { t, i18n } = useTranslation();
  const modelId = useId();
  const languageId = useId();
  const appearanceId = useId();
  const { userProfile, updatePreferences } = useSettings();
  const languagePreference = userProfile?.preferences?.language;

  const preferredModel = userProfile?.preferences?.defaultModel || 'deepseek-v3';
  const currentTheme = userProfile?.preferences?.theme || 'light';
  const themeIndex = ['system', 'light', 'dark'].indexOf(currentTheme);

  const [models, setModels] = useState<any[]>([]);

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
            <select
              id={modelId}
              aria-describedby={modelId + '-description'}
              value={preferredModel}
              onChange={(e) => updatePreferences({ defaultModel: e.target.value })}
              className="h-10 w-full bg-muted border border-transparent focus:bg-card focus:border-border/50 rounded-xl px-3 text-sm font-medium text-foreground outline-none transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-ring"
            >
              {models.length > 0 ? (
                models.map(m => (
                  <option key={m.id} value={m.id}>{m.name || m.id}</option>
                ))
              ) : (
                <>
                  <option value="deepseek-v3">{t('user_center.models.deepseek_v3', 'DeepSeek V3 (Default)')}</option>
                  <option value="qwen-turbo">{t('user_center.models.qwen_turbo', 'Qwen Turbo')}</option>
                  <option value="gpt-4o-mini">{t('user_center.models.gpt4o_mini', 'GPT-4o Mini')}</option>
                </>
              )}
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 py-6">
          <div className="min-w-[180px] flex-1 space-y-1">
            <label htmlFor={languageId} className="block text-sm font-medium text-foreground">{t('user_center.general.language')}</label>
            <p id={languageId + '-description'} className="text-xs leading-relaxed text-muted-foreground">{t('user_center.general.language_desc')}</p>
          </div>
          <div className="ml-auto w-[300px] max-w-full shrink-0">
            <select
              id={languageId}
              aria-describedby={languageId + '-description'}
              value={languagePreference === 'auto' ? 'auto' : i18n.language?.split('-')[0] || 'zh'}
              onChange={(e) => updatePreferences({ language: e.target.value })}
              className="h-10 w-full bg-muted border border-transparent focus:bg-card focus:border-border/50 rounded-xl px-3 text-sm font-medium text-foreground outline-none transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-ring"
            >
              <option value="auto">{t('user_center.general.lang_auto')}</option>
              <option value="zh">{t('user_center.general.lang_zh')}</option>
              <option value="en">{t('user_center.general.lang_en')}</option>
            </select>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3 pt-6">
          <div className="min-w-[180px] flex-1 space-y-1">
            <span id={appearanceId} className="block text-sm font-medium text-foreground">{t('user_center.general.appearance')}</span>
            <p id={appearanceId + '-description'} className="text-xs leading-relaxed text-muted-foreground">{t('user_center.general.appearance_desc')}</p>
          </div>
          <div className="ml-auto w-[300px] max-w-full shrink-0">
            <div role="group" aria-labelledby={appearanceId} aria-describedby={appearanceId + '-description'} className="flex h-10 items-stretch p-1 bg-muted rounded-2xl border border-border/50">
              <div className="relative grid w-full grid-cols-3 gap-1">
                {themeIndex >= 0 && (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 rounded-xl bg-card shadow-sm transition-transform duration-300 ease-out motion-reduce:transition-none"
                    style={{ width: 'calc((100% - 0.5rem) / 3)', transform: `translateX(calc(${themeIndex * 100}% + ${themeIndex * 0.25}rem))` }}
                  />
                )}
                <button 
                  type="button"
                  aria-pressed={currentTheme === 'system'}
                  onClick={() => updatePreferences({ theme: 'system' })}
                  className={cn(
                    "relative z-10 flex min-w-0 items-center justify-center gap-1.5 px-1.5 py-1 rounded-xl transition-colors duration-200 font-medium text-sm focus-visible:outline-2 focus-visible:outline-primary",
                    currentTheme === 'system' ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Monitor className="w-4 h-4" /> {t('user_center.general.appearance_system', '跟随系统')}
                </button>
                <button 
                  type="button"
                  aria-pressed={currentTheme === 'light'}
                  onClick={() => updatePreferences({ theme: 'light' })}
                  className={cn(
                    "relative z-10 flex min-w-0 items-center justify-center gap-1.5 px-1.5 py-1 rounded-xl transition-colors duration-200 font-medium text-sm focus-visible:outline-2 focus-visible:outline-primary",
                    currentTheme === 'light' ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Sun className="w-4 h-4" /> {t('user_center.general.appearance_light')}
                </button>
                <button 
                  type="button"
                  aria-pressed={currentTheme === 'dark'}
                  onClick={() => updatePreferences({ theme: 'dark' })}
                  className={cn(
                    "relative z-10 flex min-w-0 items-center justify-center gap-1.5 px-1.5 py-1 rounded-xl transition-colors duration-200 font-medium text-sm focus-visible:outline-2 focus-visible:outline-primary",
                    currentTheme === 'dark' ? "text-foreground" : "text-muted-foreground hover:text-foreground"
                  )}
                >
                  <Moon className="w-4 h-4" /> {t('user_center.general.appearance_dark')}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
