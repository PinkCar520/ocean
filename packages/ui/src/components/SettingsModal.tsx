import React, { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  Settings, HelpCircle, LogOut, ChevronRight, Globe, Check, Zap, Sparkles, Crown, BookOpen, FileText, Bug, ExternalLink
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { resolvePreferredLanguage } from '../lib/i18n';
import { api } from '../lib/api-client';
import type { UserPreferences } from './Settings/types';
import { cn } from '../lib/utils';
import { UI_LAYER } from './ui/layers';
import { CHAT_OVERLAY_SURFACE, SUBMENU_GAP } from './ui/overlay-styles';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onMenuEnter?: () => void;
  onMenuLeave?: () => void;
  onNavigateSettings?: () => void;
  onUpgradeClick?: () => void;
  organizationSelector?: React.ReactNode;
  onLogout?: () => void;
  onPreferencesUpdate?: (preferences: UserPreferences) => void;
  user?: any;
}

export function SettingsModal({ isOpen, onClose, onMenuEnter, onMenuLeave, onNavigateSettings, onUpgradeClick, organizationSelector, onLogout, onPreferencesUpdate, user }: SettingsModalProps) {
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

  const repository = 'https://github.com/PinkCar520/ocean';
  const helpLinks = [
    { key: 'help-center', label: t('settings.help_center', 'Help center'), href: `${repository}#readme`, icon: BookOpen, separator: false },
    { key: 'release-notes', label: t('settings.release_notes', 'Release notes'), href: `${repository}/releases`, icon: FileText, separator: false },
    { key: 'report-bug', label: t('settings.report_bug', 'Report a bug'), href: `${repository}/issues/new`, icon: Bug, separator: true },
  ];

  // Anchor to the viewport, outside host layout stacking contexts.
  // Keep the whole hover tree in one portal so submenu traversal stays continuous.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <AnimatePresence>
      {isOpen && (
        <>
          {/* Popover Card */}
          <motion.div
            ref={menuRef}
            onPointerEnter={event => { if (event.pointerType === 'mouse') onMenuEnter?.(); }}
            onPointerLeave={event => { if (event.pointerType === 'mouse') onMenuLeave?.(); }}
            style={{ pointerEvents: isOpen ? 'auto' : 'none' }}
            initial={{ opacity: 0, scale: 0.95, y: 10, originX: 0, originY: 1 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 10, pointerEvents: 'none' }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            data-account-menu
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
                <h4 className="text-base font-bold text-foreground truncate leading-none">{user?.name?.trim() || t('user_center.tabs.account')}</h4>
                <div className="flex items-center gap-2">
                  <span className="inline-flex shrink-0 items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-primary/10 text-primary whitespace-nowrap">
                    {user?.department || t('settings.free_version')}
                  </span>
                  <button
                    onClick={() => { onUpgradeClick?.(); onClose(); }}
                    className="shrink-0 flex items-center gap-1 px-2 py-0.5 rounded-full bg-status-warning-tint/10 text-status-warning hover:bg-status-warning-tint/20 transition-colors"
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
                <button className="w-full flex items-center justify-between px-2 py-3 text-foreground/80 dark:text-foreground/90 hover:bg-muted rounded-xl transition-colors">
                  <div className="flex items-center gap-3">
                    <Globe className="size-4 text-muted-foreground" />
                    <span className="text-sm font-medium">{t('settings.language')}</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-muted-foreground" />
                </button>

                {/* Padding keeps the hover area continuous up to the submenu. */}
                <div style={{ paddingLeft: `calc(1rem + 1px + ${SUBMENU_GAP}px)` }} className="absolute left-full top-0 z-10 invisible opacity-0 transition-all duration-200 group-hover/lang:visible group-hover/lang:opacity-100 group-focus-within/lang:visible group-focus-within/lang:opacity-100">
                  <div data-account-submenu className={cn(CHAT_OVERLAY_SURFACE, "w-[200px] p-1.5 border")}>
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
                        className="w-full flex items-center justify-between px-3 py-2.5 cursor-pointer rounded-xl hover:bg-muted transition-colors"
                      >
                        <span className="text-sm font-medium text-foreground/80 dark:text-foreground/90">{lang.label}</span>
                        {selectedLanguage === lang.code && <Check className="w-4 h-4 text-primary" />}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {organizationSelector}
              <button onClick={() => { onNavigateSettings?.(); onClose(); }} className="w-full flex items-center gap-3 px-2 py-3 text-foreground/80 dark:text-foreground/90 hover:bg-muted rounded-xl transition-colors text-left">
                <Settings className="size-4 text-muted-foreground" />
                <span className="text-sm font-medium">{t('settings.settings')}</span>
              </button>

              <div className="my-2 border-t border-border/50"></div>

              {/* Help submenu: use the same surface and hover bridge as Language. */}
              <div className="relative group/help">
                <button
                  type="button"
                  onClick={event => event.currentTarget.focus()}
                  className="w-full flex items-center gap-3 px-2 py-3 text-foreground/80 dark:text-foreground/90 hover:bg-muted group-hover/help:bg-muted group-focus-within/help:bg-muted rounded-xl transition-colors text-left"
                >
                  <HelpCircle className="size-4 text-muted-foreground" />
                  <span className="text-sm font-medium">{t('settings.help')}</span>
                  <ChevronRight className="w-4 h-4 text-muted-foreground ml-auto" />
                </button>

                <div style={{ paddingLeft: `calc(1rem + 1px + ${SUBMENU_GAP}px)` }} className="absolute left-full bottom-0 z-10 invisible opacity-0 transition-all duration-200 group-hover/help:visible group-hover/help:opacity-100 group-focus-within/help:visible group-focus-within/help:opacity-100">
                  <div data-account-submenu className={cn(CHAT_OVERLAY_SURFACE, "w-[240px] p-1.5 border")}>
                    {helpLinks.map(({ key, label, href, icon: Icon, separator }) => (
                      <React.Fragment key={key}>
                        {separator && <div className="mx-2 my-1 border-t border-border/50" />}
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={onClose}
                          className="w-full flex items-center gap-2.5 px-3 py-2.5 cursor-pointer rounded-xl hover:bg-muted focus-visible:bg-muted focus-visible:outline-none transition-colors text-left text-sm font-medium text-foreground/80 dark:text-foreground/90"
                        >
                          <Icon className="size-4 shrink-0 text-muted-foreground" />
                          <span className="flex-1">{label}</span>
                          <ExternalLink className="size-3.5 shrink-0 text-muted-foreground" />
                        </a>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              </div>

              <button
                onClick={() => { onLogout?.(); onClose(); }}
                className="w-full flex items-center gap-3 px-2 py-3 text-status-danger hover:text-destructive-foreground hover:bg-destructive rounded-xl transition-colors text-left group"
              >
                <LogOut className="size-4 text-status-danger group-hover:text-destructive-foreground" />
                <span className="text-sm font-medium">{t('settings.sign_out')}</span>
              </button>
            </div>
          </motion.div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}
