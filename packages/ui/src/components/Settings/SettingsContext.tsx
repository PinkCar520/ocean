import React, { createContext, useContext, useState, useEffect } from 'react';
import { api } from '../../lib/api-client';
import type { UserProfile, SaveStatus, SettingsContextType, UserPreferences } from './types';
import { useTranslation } from 'react-i18next';
import { resolvePreferredLanguage } from '../../lib/i18n';
import { applyPreferredTheme } from '../../lib/appearance-preferences';

const SettingsContext = createContext<SettingsContextType | undefined>(undefined);

export function SettingsProvider({ children, token, onProfileUpdate }: { children: React.ReactNode; token: string | null; onProfileUpdate?: (user: any) => void }) {
  const { i18n } = useTranslation();
  const [userProfile, setUserProfile] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');

  const fetchProfile = async () => {
    if (!token) {
      setIsLoading(false);
      return;
    }
    if (!userProfile) setIsLoading(true);
    setLoadError(false);
    try {
      const data = await api.get<{ success: boolean; profile: UserProfile }>('/api/user/profile');
      if (!data.success) throw new Error('Profile response was unsuccessful');
      setUserProfile(data.profile);
      if (onProfileUpdate) {
        onProfileUpdate(data.profile);
      }
    } catch (err) {
      setLoadError(true);
      console.error('Failed to fetch profile:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (token) {
      void fetchProfile();
    } else {
      setIsLoading(false);
    }
  }, [token]);

  const updatePreferences = async (updates: Partial<UserPreferences>) => {
    setSaveStatus('saving');
    try {
      await api.patch('/api/user/preferences', updates);
      
      if (updates.theme) applyPreferredTheme(updates.theme);
      if (updates.language) {
        await i18n.changeLanguage(resolvePreferredLanguage(updates.language));
      }

      setSaveStatus('success');
      await fetchProfile();
      setTimeout(() => setSaveStatus('idle'), 2000);
    } catch (err: any) {
      setSaveStatus('error');
      console.error('Failed to update preferences:', err.message);
      setTimeout(() => setSaveStatus('idle'), 3000);
    }
  };

  const updateProfile = async (updates: Partial<UserProfile>) => {
    setSaveStatus('saving');
    try {
      await api.patch('/api/user/profile', updates);
      setSaveStatus('success');
      await fetchProfile();
      setTimeout(() => setSaveStatus('idle'), 2000);
    } catch (err: any) {
      setSaveStatus('error');
      console.error('Failed to update profile:', err.message);
      setTimeout(() => setSaveStatus('idle'), 3000);
    }
  };

  const value: SettingsContextType = {
    token,
    userProfile,
    isLoading,
    loadError,
    saveStatus,
    fetchProfile,
    updatePreferences,
    updateProfile,
  };

  return <SettingsContext.Provider value={value}>{children}</SettingsContext.Provider>;
}

export function useSettings() {
  const context = useContext(SettingsContext);
  if (context === undefined) {
    throw new Error('useSettings must be used within a SettingsProvider');
  }
  return context;
}
