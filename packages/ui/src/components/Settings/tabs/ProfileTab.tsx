import React, { useState, useEffect, useId } from 'react';
import { Edit2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useSettings } from '../SettingsContext';
import { Input } from '../../ui/input';

export function ProfileTab() {
  const { t } = useTranslation();
  const { userProfile, updateProfile } = useSettings();
  const [editedName, setEditedName] = useState('');
  const [editedEmail, setEditedEmail] = useState('');
  const [emailError, setEmailError] = useState('');

  const nameId = useId();
  const emailId = useId();
  const savedName = userProfile?.name || '';
  const savedEmail = userProfile?.email || '';

  useEffect(() => setEditedName(savedName), [savedName]);
  useEffect(() => setEditedEmail(savedEmail), [savedEmail]);

  const handleAvatarUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onloadend = () => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        const MAX_SIZE = 256;
        let width = img.width;
        let height = img.height;

        if (width > height) {
          if (width > MAX_SIZE) {
            height *= MAX_SIZE / width;
            width = MAX_SIZE;
          }
        } else {
          if (height > MAX_SIZE) {
            width *= MAX_SIZE / height;
            height = MAX_SIZE;
          }
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        
        ctx.drawImage(img, 0, 0, width, height);
        const base64String = canvas.toDataURL('image/jpeg', 0.8);
        updateProfile({ avatar: base64String });
      };
      img.src = reader.result as string;
    };
    reader.readAsDataURL(file);
  };

  const handleEmailBlur = () => {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(editedEmail)) {
      setEmailError(t('user_center.identity.email_invalid', 'Invalid email format'));
      return;
    }
    setEmailError('');
    if (editedEmail !== userProfile?.email) void updateProfile({ email: editedEmail });
  };

  return (
    <section className="space-y-8 max-w-3xl">
      <div className="flex items-center gap-6">
        <div className="relative size-16 shrink-0">
          {userProfile?.avatar ? (
            <img alt={t('user_center.identity.edit_avatar')} className="w-full h-full rounded-full object-cover" src={userProfile.avatar} />
          ) : (
            <div className="w-full h-full rounded-full bg-primary/10 text-primary flex items-center justify-center text-2xl font-medium">
              {userProfile?.name?.charAt(0)?.toUpperCase() || 'U'}
            </div>
          )}
          <label
            title={t('user_center.identity.edit_avatar')}
            className="absolute inset-0 flex cursor-pointer items-center justify-center rounded-full bg-black/45 text-white opacity-0 transition-opacity hover:opacity-100 focus-within:opacity-100 focus-within:ring-2 focus-within:ring-primary [@media(hover:none)]:opacity-100"
          >
            <Edit2 aria-hidden="true" className="h-5 w-5" />
            <input type="file" aria-label={t('user_center.identity.edit_avatar')} accept="image/*" className="sr-only" onChange={handleAvatarUpload} />
          </label>
        </div>
        <div>
          <h4 className="text-lg font-medium text-foreground">{userProfile?.name}</h4>
          <p className="text-xs font-normal text-muted-foreground mt-1">{userProfile?.department || t('user_center.identity.department')}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="space-y-2">
          <label htmlFor={nameId} className="text-sm font-medium text-foreground">{t('user_center.identity.name')}</label>
          <Input
            id={nameId}
            value={editedName}
            onChange={(e) => setEditedName(e.target.value)}
            onBlur={() => {
              const name = editedName.trim();
              if (name && name !== userProfile?.name) void updateProfile({ name });
            }}
            className="h-10 rounded-xl text-sm"
            placeholder={t('user_center.identity.name_placeholder')}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor={emailId} className="text-sm font-medium text-foreground">{t('user_center.identity.email')}</label>
          <Input
            id={emailId}
            type="email"
            value={editedEmail}
            onChange={(e) => {
               setEditedEmail(e.target.value);
               if (emailError) setEmailError('');
            }}
            onBlur={handleEmailBlur}
            aria-invalid={Boolean(emailError)}
            className={`h-10 rounded-xl text-sm ${emailError ? 'border-destructive focus-visible:ring-destructive' : ''}`}
            placeholder={t('user_center.identity.email_placeholder')}
          />
          {emailError && <p className="text-xs text-destructive">{emailError}</p>}
        </div>
      </div>
    </section>
  );
}
