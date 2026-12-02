import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck } from 'lucide-react';
import { apiGet, apiPut } from '@/utils/fetchInterceptor';
import type { LoginSecuritySettings } from '@/types';
import {
  SettingsAlert,
  SettingsCard,
  SettingsRow,
  SettingsSaveBar,
  SettingsStatusBadge,
  SettingsToggleRow,
  settingsInputClass,
} from './SettingsPrimitives';

interface LoginSecuritySectionProps {
  highlightedSection?: string | null;
}

const DEFAULTS: LoginSecuritySettings = {
  captchaEnabled: true,
  maxFailedAttempts: 5,
  banDurationMinutes: 15,
};

const clampInt = (value: string, min: number, max: number, fallback: number): number => {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
};

export const LoginSecuritySection: React.FC<LoginSecuritySectionProps> = ({ highlightedSection }) => {
  const { t } = useTranslation();
  const [form, setForm] = useState<LoginSecuritySettings>(DEFAULTS);
  const [original, setOriginal] = useState<LoginSecuritySettings>(DEFAULTS);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiGet<{ success: boolean; data: LoginSecuritySettings }>('/security/settings');
      if (res.success && res.data) {
        setForm(res.data);
        setOriginal(res.data);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.error'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const dirty = useMemo(
    () =>
      form.captchaEnabled !== original.captchaEnabled ||
      form.maxFailedAttempts !== original.maxFailedAttempts ||
      form.banDurationMinutes !== original.banDurationMinutes,
    [form, original],
  );

  const save = async () => {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const patch = {
        captchaEnabled: form.captchaEnabled,
        maxFailedAttempts: clampInt(String(form.maxFailedAttempts), 1, 1000, DEFAULTS.maxFailedAttempts),
        banDurationMinutes: clampInt(String(form.banDurationMinutes), 1, 10080, DEFAULTS.banDurationMinutes),
      };
      const res = await apiPut<{ success: boolean; data: LoginSecuritySettings; message?: string }>(
        '/security/settings',
        patch,
      );
      if (res.success && res.data) {
        setForm(res.data);
        setOriginal(res.data);
        setSaved(true);
        window.setTimeout(() => setSaved(false), 2500);
      } else {
        setError(res.message || t('common.error'));
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : t('common.error'));
    } finally {
      setSaving(false);
    }
  };

  const discard = () => {
    setForm(original);
    setError(null);
    setSaved(false);
  };

  return (
    <SettingsCard
      id="login-security"
      title={t('loginSecurity.title')}
      description={t('loginSecurity.description')}
      icon={<ShieldCheck size={15} />}
      badge={<SettingsStatusBadge active={form.captchaEnabled} />}
      highlighted={highlightedSection === 'login-security'}
    >
      {error && <SettingsAlert variant="error">{error}</SettingsAlert>}
      {saved && <SettingsAlert variant="success">{t('loginSecurity.saved')}</SettingsAlert>}

      <SettingsToggleRow
        id="login-security-captcha"
        label={t('loginSecurity.captchaEnabled')}
        description={t('loginSecurity.captchaEnabledDesc')}
        checked={form.captchaEnabled}
        disabled={loading || saving}
        onCheckedChange={(checked) => setForm((prev) => ({ ...prev, captchaEnabled: checked }))}
      />

      <SettingsRow
        label={t('loginSecurity.maxFailedAttempts')}
        description={t('loginSecurity.maxFailedAttemptsDesc')}
        htmlFor="login-security-max-attempts"
      >
        <input
          id="login-security-max-attempts"
          type="number"
          min={1}
          max={1000}
          className={settingsInputClass}
          style={{ maxWidth: 160 }}
          disabled={loading || saving}
          value={form.maxFailedAttempts}
          onChange={(e) =>
            setForm((prev) => ({
              ...prev,
              maxFailedAttempts: clampInt(e.target.value, 1, 1000, prev.maxFailedAttempts),
            }))
          }
        />
      </SettingsRow>

      <SettingsRow
        label={t('loginSecurity.banDurationMinutes')}
        description={t('loginSecurity.banDurationMinutesDesc')}
        htmlFor="login-security-ban-minutes"
      >
        <input
          id="login-security-ban-minutes"
          type="number"
          min={1}
          max={10080}
          className={settingsInputClass}
          style={{ maxWidth: 160 }}
          disabled={loading || saving}
          value={form.banDurationMinutes}
          onChange={(e) =>
            setForm((prev) => ({
              ...prev,
              banDurationMinutes: clampInt(e.target.value, 1, 10080, prev.banDurationMinutes),
            }))
          }
        />
      </SettingsRow>

      <SettingsSaveBar
        dirty={dirty}
        saving={saving}
        disabled={loading}
        saveLabel={t('loginSecurity.save')}
        onSave={save}
        onDiscard={discard}
      />
    </SettingsCard>
  );
};

export default LoginSecuritySection;
