import React, { useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Brain, ChevronRight, CircleUserRound, CreditCard,
  MonitorSmartphone, PlugZap, ServerCog, Shield, Sparkles, X, Search,
  ShieldCheck, RefreshCw
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/utils';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { CHAT_OVERLAY_HIGHLIGHT, OVERLAY_MENU_ROW } from '../ui/overlay-styles';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { SettingsProvider, useSettings } from './SettingsContext';
import type { SettingsDialogProps } from './types';
import { GeneralTab } from './tabs/GeneralTab';
import { InstructionsTab } from './tabs/InstructionsTab';
import { PermissionsTab } from './tabs/PermissionsTab';
import { MemoryTab } from './tabs/MemoryTab';
import { AccountTab } from './tabs/AccountTab';
import { BillingTab } from './tabs/BillingTab';
import { Skeleton } from '../ui/skeleton';
import { ProvidersTab } from './tabs/ProvidersTab';
import { ConnectorsTab } from './tabs/ConnectorsTab';
import {
  SETTINGS_TAB_KEYWORDS,
  filterSettingsTabs,
} from '../../lib/settings-search';

function SettingsLayout({ onClose, onConversationsCleared, onSignOut, onPermissionModeSaved, localMemorySettings }: Pick<SettingsDialogProps, 'onClose' | 'onConversationsCleared' | 'onSignOut' | 'onPermissionModeSaved' | 'localMemorySettings'>) {
  const { t } = useTranslation();
  const { isLoading, loadError, fetchProfile, userProfile, saveStatus } = useSettings();
  const [activeTab, setActiveTab] = useState('general');
  const [searchQuery, setSearchQuery] = useState('');

  const navigation = [
    { id: 'general', label: t('user_center.tabs.general'), icon: MonitorSmartphone },
    { id: 'account', label: t('user_center.tabs.account'), icon: CircleUserRound },
    { id: 'instructions', label: t('user_center.tabs.instructions', 'Custom Instructions'), icon: Sparkles },
    { id: 'permissions', label: t('user_center.tabs.permissions', 'Permissions'), icon: Shield },
    { id: 'providers', label: t('user_center.tabs.providers', 'Model Providers'), icon: ServerCog },
    { id: 'connectors', label: t('user_center.tabs.connectors', 'Connectors'), icon: PlugZap },
    { id: 'memory', label: t('user_center.tabs.memory', 'Memory'), icon: Brain },
    { id: 'billing', label: t('user_center.tabs.billing'), icon: CreditCard },
  ].map(tab => ({ ...tab, keywords: SETTINGS_TAB_KEYWORDS[tab.id] ?? [] }));
  // Search narrows the rail only; the open page is never interrupted
  // (settings-configuration spec §4). Enter jumps to the first match.
  const visibleNavigation = filterSettingsTabs(navigation, searchQuery);

  return (
    <div className="relative flex h-full min-h-0 w-full overflow-hidden text-foreground">
        {/* Close Button */}
        <Button
          variant="ghost"
          size="icon"
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          type="button"
          aria-label={t('common.close', 'Close')}
          className="absolute top-3 right-3 h-7 w-8 text-muted-foreground z-10 cursor-pointer"
        >
          <X className="size-4" />
        </Button>

        {/* Left Column: Navigation */}
        <div className="w-[280px] bg-muted/30 border-r border-border/50 flex flex-col h-full shrink-0">
          <div className="p-6 pb-2">
            <div className="relative mb-6">
              <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input
                type="text"
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && visibleNavigation.length > 0) {
                    setActiveTab(visibleNavigation[0].id);
                  }
                  if (event.key === 'Escape') setSearchQuery('');
                }}
                placeholder={t('user_center.common.search')}
                aria-label={t('user_center.common.search')}
                className="h-9 pl-9 pr-4 text-sm"
              />
            </div>
            <h3 className="text-xs font-medium text-muted-foreground mb-3 px-2">{t('settings.settings')}</h3>
            <div className="flex flex-col space-y-1">
              {visibleNavigation.length === 0 && (
                <p className="px-2 py-3 text-xs text-muted-foreground">
                  {t('user_center.search_empty', 'No matching settings page')}
                </p>
              )}
              {visibleNavigation.map(tab => (
                <button 
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  aria-current={activeTab === tab.id ? 'page' : undefined}
                  className={cn(
                    OVERLAY_MENU_ROW, "flex items-center justify-between rounded-xl text-left group transition-colors focus-visible:outline-2 focus-visible:outline-primary",
                    activeTab === tab.id 
                      ? cn(CHAT_OVERLAY_HIGHLIGHT, "text-foreground font-medium") 
                      : "font-normal text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                  )}
                >
                  <div className="flex items-center gap-3">
                    <tab.icon className={cn("w-4 h-4", activeTab === tab.id ? "text-foreground" : "text-muted-foreground group-hover:text-foreground")} />
                    {tab.label}
                  </div>
                  <ChevronRight className={cn("w-4 h-4 transition-transform", activeTab === tab.id ? "translate-x-0" : "opacity-0")} />
                </button>
              ))}
            </div>
          </div>
        </div>

        {/* Right Column: Dynamic Content */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden relative p-10 pb-24 scroll-smooth">
          {isLoading ? (
            <div aria-busy="true" className="space-y-7">
              <p className="sr-only" role="status">{t('app_status.loading')}</p>
              <div className="grid gap-3">
                <Skeleton className="h-7 w-48" />
                <Skeleton className="h-4 w-72 max-w-full" />
              </div>
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="grid gap-2">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-10 w-full rounded-lg" />
                </div>
              ))}
            </div>
          ) : loadError && !userProfile ? (
            <div role="alert" className="flex flex-col items-center justify-center gap-3 py-12 text-center">
              <p className="text-sm text-muted-foreground">{t('app_status.unavailable_description')}</p>
              <Button variant="outline" onClick={() => void fetchProfile()}>{t('app_status.retry')}</Button>
            </div>
          ) : (
            <AnimatePresence mode="wait">
              <motion.div
                key={activeTab}
                initial={{ opacity: 0, x: 20 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -20 }}
                transition={{ duration: 0.2 }}
                className="h-full"
              >
                {loadError && (
                  <div role="alert" className="mb-6 flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
                    <span>{t('app_status.unavailable_description')}</span>
                    <button type="button" onClick={() => void fetchProfile()} className="shrink-0 underline">{t('app_status.retry')}</button>
                  </div>
                )}
                {activeTab === 'general' && <GeneralTab />}
                {activeTab === 'account' && <AccountTab onSignOut={onSignOut} />}
                {activeTab === 'instructions' && <InstructionsTab />}
                {activeTab === 'permissions' && <PermissionsTab onPermissionModeSaved={onPermissionModeSaved} />}
                {activeTab === 'providers' && <ProvidersTab />}
                {activeTab === 'connectors' && <ConnectorsTab />}
                {activeTab === 'memory' && <MemoryTab localMemorySettings={localMemorySettings} />}
                {activeTab === 'billing' && <BillingTab onConversationsCleared={onConversationsCleared} />}
              </motion.div>
            </AnimatePresence>
          )}

          <AnimatePresence>
            {saveStatus !== 'idle' && (
              <motion.div
                initial={{ opacity: 0, y: -20 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -20 }}
                className="absolute top-6 right-20 z-10 flex min-h-8 items-center gap-2 rounded-xl border border-border bg-card px-3 py-1.5 text-[13px] font-medium text-foreground shadow-ocean-toast"
              >
                {saveStatus === 'saving' ? (
                  <RefreshCw className="size-4 shrink-0 animate-spin text-muted-foreground" />
                ) : saveStatus === 'error' ? (
                  <X className="size-4 shrink-0 text-destructive" />
                ) : (
                  <ShieldCheck className="size-4 shrink-0 text-status-success" />
                )}
                {saveStatus === 'saving' ? t('user_center.general.applying', 'Saving...') : saveStatus === 'error' ? t('user_center.general.error', 'Error') : t('user_center.general.saved', 'Saved')}
              </motion.div>
            )}
          </AnimatePresence>
        </div>
    </div>
  );
}

export function SettingsDialog({ isOpen, onClose, token, onProfileUpdate, onConversationsCleared, onSignOut, onPermissionModeSaved, localMemorySettings }: SettingsDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={isOpen} onOpenChange={open => { if (!open) onClose(); }}>
      <DialogContent
        aria-describedby={undefined}
        showCloseButton={false}
        className="flex h-[720px] w-[1000px] max-w-[95vw] max-h-[95vh] p-0 gap-0 overflow-hidden"
      >
        <DialogTitle className="sr-only">{t('settings.settings')}</DialogTitle>
        <SettingsProvider token={token} onProfileUpdate={onProfileUpdate}>
          <SettingsLayout onSignOut={onSignOut} onClose={onClose} onConversationsCleared={onConversationsCleared} onPermissionModeSaved={onPermissionModeSaved} localMemorySettings={localMemorySettings} />
        </SettingsProvider>
      </DialogContent>
    </Dialog>
  );
}
