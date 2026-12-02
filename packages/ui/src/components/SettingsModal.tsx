import React, { useEffect, useRef } from 'react';
import {
  Settings, HelpCircle, LogOut, ChevronRight, Globe, Check, Zap, Sparkles, Crown
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { resolvePreferredLanguage } from '../lib/i18n';
import { api } from '../lib/api-client';
import type { UserPreferences } from './Settings/types';
import { cn } from '../lib/utils';
import { UI_LAYER } from './ui/layers';
import { CHAT_OVERLAY_SURFACE, CHAT_OVERLAY_ROW, OVERLAY_TITLE, OVERLAY_MENU_ROW } from './ui/overlay-styles';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigateSettings?: () => void;
  onUpgradeClick?: () => void;
  onLogout?: () => void;
  onPreferencesUpdate?: (preferences: UserPreferences) => void;
  user?: any;
}

export function SettingsModal({ isOpen, onClose, onNavigateSettings, onUpgradeClick, onLogout, onPreferencesUpdate, user }: SettingsModalProps) {
  const { i18n, t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const handleOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handleOutsidePointer);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handleOutsidePointer);
    };
  }, [isOpen, onClose]);

  const selectedLanguage = user?.preferences?.language === 'auto' ? 'auto' : i18n.language?.split('-')[0];
  const languages = [
    { code: 'auto', label: t('user_center.general.lang_auto') },
    { code: 'zh', label: '简体中文' },
    { code: 'en', label: 'English (US)' },
  ];

  return (
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Popover Card */}
          <motion.div
            ref={menuRef}
            style={{ pointerEvents: isOpen ? 'auto' : 'none' }}
            initial={{ opacity: 0, scale: 0.95, y: 10, originX: 0, originY: 1 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10, pointerEvents: 'none' }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className={cn(UI_LAYER.popover, CHAT_OVERLAY_SURFACE, "fixed left-3 bottom-[72px] w-[260px] p-4 flex flex-col gap-1 border")}
          >
            {/* User Profile Header */}
            <div className="flex items-center gap-3 mb-4">
              <img
                src={user?.avatar || "https://lh3.googleusercontent.com/aida-public/AB6AXuA0oS2KtsdNSGQoheV6v31oxAq-NhwZzQ47xg8__EJhv8OqGKGnZL3wep9OPHmM8x2Ik6mpZYLUp_nlIoldi6DXVNzDnTDsq10ls1jkUj-t_evdmGKwkn_t5xfFRgHK6-mmcStkVS-zdI45IF3rmBL3mH9KmAB8N9AvKqU-Dv45N0-NNrOIrD2ZlsGh9MmfkPMjEPcNRAJQVNa20KRYE9eY-Svv7Taq6vVmmqM9HxckuxqA9UWUSYJjawCeP6JhTrR_2ym5Y9kmaeo"}
                alt="profile"
                className="w-11 h-11 rounded-full border border-border object-cover shrink-0"
              />
              <div className="flex-1 min-w-0 flex flex-col justify-center gap-1.5">
                <h4 className={cn(OVERLAY_TITLE, "truncate")}>{user?.name?.trim() || t('user_center.tabs.account')}</h4>
                <div className="flex items-center gap-2">
                  <span className="inline-flex shrink-0 items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary whitespace-nowrap">
                    {user?.department || t('settings.free_version')}
                  </span>
                  <button
                    onClick={() => { onUpgradeClick?.(); onClose(); }}
                    className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-500 hover:bg-amber-500/20 transition-colors"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span className="text-[10px] font-bold tracking-wide uppercase">{t('settings.upgrade', 'UPGRADE')}</span>
                  </button>
                </div>
              </div>
            </div>

            {/* Nav List */}
            <div className="space-y-0.5">
              {/* Language submenu */}
              <div className="relative group/lang">
                <button className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "w-full flex items-center justify-between text-foreground")}>
                  <div className="flex items-center gap-3">
                    <Globe className="size-4 shrink-0 text-muted-foreground" />
                    <span className="text-sm font-medium">{t('settings.language')}</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>

                {/* Padding keeps the hover area continuous up to the submenu. */}
                <div className="absolute left-full top-0 z-10 pl-2 invisible opacity-0 transition-all duration-200 group-hover/lang:visible group-hover/lang:opacity-100 group-focus-within/lang:visible group-focus-within/lang:opacity-100">
                  <div className={cn(CHAT_OVERLAY_SURFACE, "w-[200px] p-1 border")}>
                    {languages.map((lang) => (
                      <button
                        key={lang.code}
                        onClick={async () => {
                          try {
                            const { preferences } = await api.patch<{ preferences: UserPreferences }>(
                              '/api/user/preferences',
                              { language: lang.code },
                            );
                            onPreferencesUpdate?.(preferences);
                            await i18n.changeLanguage(resolvePreferredLanguage(preferences.language ?? lang.code));
                            onClose();
                          } catch (error) {
                            console.error('Failed to update language preference:', error);
                          }
                        }}
                        className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "w-full flex items-center justify-between cursor-pointer")}
                      >
                        <span className="text-sm font-medium text-foreground">{lang.label}</span>
                        {selectedLanguage === lang.code && <Check className="w-4 h-4 text-primary" />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <button onClick={() => { onNavigateSettings?.(); onClose(); }} className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "w-full flex items-center text-foreground text-left")}>
                <Settings className="size-4 shrink-0 text-muted-foreground" />
                <span className="text-sm font-medium">{t('settings.settings')}</span>
              </button>

              <div className="my-2 border-t border-border/50"></div>

              <button onClick={() => { window.open('https://docs.ocean.com', '_blank'); onClose(); }} className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "w-full flex items-center text-foreground text-left")}>
                <HelpCircle className="size-4 shrink-0 text-muted-foreground" />
                <span className="text-sm font-medium">{t('settings.help')}</span>
                <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
              </button>

              <button
                onClick={() => { onLogout?.(); onClose(); }}
                className={cn(CHAT_OVERLAY_ROW, OVERLAY_MENU_ROW, "w-full flex items-center text-destructive text-left")}
              >
                <LogOut className="size-4 shrink-0 text-destructive" />
                <span className="text-sm font-medium">{t('settings.sign_out')}</span>
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}
