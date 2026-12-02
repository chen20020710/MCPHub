import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ShieldCheck, ShieldOff, Copy, CheckCircle2 } from 'lucide-react';
import QRCode from 'qrcode';
import { apiGet, apiPost } from '@/utils/fetchInterceptor';

interface ApiResp<T> {
  success: boolean;
  data?: T;
  message?: string;
}

const cardStyle: React.CSSProperties = {
  border: '1px solid var(--hub-line-2)',
  borderRadius: 12,
  background: 'var(--hub-surface)',
};

const MfaPage: React.FC = () => {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [qrCodeDataUrl, setQrCodeDataUrl] = useState('');
  const [code, setCode] = useState('');
  const [backupCodes, setBackupCodes] = useState<string[] | null>(null);
  const [disablePassword, setDisablePassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStatus = async () => {
    try {
      const res = await apiGet<ApiResp<{ enabled: boolean }>>('/auth/mfa/status');
      setEnabled(res?.data?.enabled === true);
    } catch {
      setEnabled(false);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadStatus();
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!setup?.otpauthUrl) {
      setQrCodeDataUrl('');
      return;
    }
    QRCode.toDataURL(setup.otpauthUrl, {
      width: 200,
      margin: 1,
      color: { dark: '#111827', light: '#ffffff' },
    })
      .then((url) => {
        if (!cancelled) setQrCodeDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrCodeDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [setup?.otpauthUrl]);

  const startSetup = async () => {
    setError(null);
    setNotice(null);
    setBusy(true);
    try {
      const res = await apiPost<ApiResp<{ secret: string; otpauthUrl: string }>>('/auth/mfa/setup', {});
      if (!res?.success || !res.data) throw new Error(res?.message || 'Failed to start MFA setup');
      setSetup(res.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to start MFA setup');
    } finally {
      setBusy(false);
    }
  };

  const confirmEnable = async () => {
    if (!code.trim()) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiPost<ApiResp<{ backupCodes: string[] }>>('/auth/mfa/enable', {
        code: code.trim(),
      });
      if (!res?.success || !res.data) throw new Error(res?.message || 'Invalid verification code');
      setBackupCodes(res.data.backupCodes);
      setEnabled(true);
      setSetup(null);
      setCode('');
      setNotice(t('mfa.enabled'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid verification code');
    } finally {
      setBusy(false);
    }
  };

  const disableMfa = async () => {
    setError(null);
    setBusy(true);
    try {
      const res = await apiPost<ApiResp<null>>('/auth/mfa/disable', { password: disablePassword });
      if (!res?.success) throw new Error(res?.message || 'Failed to disable MFA');
      setEnabled(false);
      setDisablePassword('');
      setBackupCodes(null);
      setNotice(t('mfa.disabled'));
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to disable MFA');
    } finally {
      setBusy(false);
    }
  };

  const copy = (value: string) => {
    navigator.clipboard.writeText(value);
    setNotice(t('mfa.copied'));
    setTimeout(() => setNotice(null), 2000);
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-lg font-semibold" style={{ color: 'var(--hub-ink)' }}>
          {t('mfa.title')}
        </h1>
        <p className="mt-1 text-sm" style={{ color: 'var(--hub-ink-2)' }}>
          {t('mfa.description')}
        </p>
      </div>

      <div className="p-5" style={cardStyle}>
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-medium" style={{ color: 'var(--hub-ink)' }}>
            <ShieldCheck className="h-4 w-4" />
            TOTP
          </div>
          <span
            className="rounded-full px-2 py-0.5 text-xs"
            style={{
              background: enabled ? 'rgba(34,197,94,0.12)' : 'var(--hub-surface-hover)',
              color: enabled ? 'var(--hub-ok)' : 'var(--hub-ink-2)',
            }}
          >
            {enabled ? t('mfa.enabled') : t('mfa.disabled')}
          </span>
        </div>

        {loading ? null : backupCodes ? (
          <div className="mt-4 space-y-3">
            <p className="flex items-center gap-1.5 text-sm" style={{ color: 'var(--hub-ok)' }}>
              <CheckCircle2 className="h-4 w-4" />
              {t('mfa.backupTitle')}
            </p>
            <div className="grid grid-cols-2 gap-2 rounded-lg p-3" style={{ background: 'var(--hub-bg)' }}>
              {backupCodes.map((item) => (
                <code key={item} className="hub-mono text-xs" style={{ color: 'var(--hub-ink)' }}>
                  {item}
                </code>
              ))}
            </div>
            <p className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
              {t('mfa.backupHint')}
            </p>
            <button className="hub-btn" onClick={() => copy(backupCodes.join('\n'))}>
              <Copy className="h-3.5 w-3.5" /> {t('mfa.copied')}
            </button>
          </div>
        ) : enabled ? (
          <div className="mt-4 space-y-3">
            <div className="flex items-center gap-2 text-sm" style={{ color: 'var(--hub-ink-2)' }}>
              <ShieldOff className="h-4 w-4" />
              {t('mfa.disableTitle')}
            </div>
            <p className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
              {t('mfa.disableHint')}
            </p>
            <div className="flex gap-2">
              <input
                type="password"
                className="hub-input flex-1"
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
                placeholder="Password"
              />
              <button className="hub-btn" onClick={disableMfa} disabled={busy || !disablePassword}>
                {t('mfa.disable')}
              </button>
            </div>
          </div>
        ) : setup ? (
          <div className="mt-4 space-y-3">
            <p className="text-sm" style={{ color: 'var(--hub-ink-2)' }}>
              {t('mfa.scanHint')}
            </p>
            {qrCodeDataUrl && (
              <div className="flex justify-center">
                <img
                  src={qrCodeDataUrl}
                  alt="TOTP QR Code"
                  className="h-[200px] w-[200px] rounded-lg"
                  style={{ border: '1px solid var(--hub-line-2)', background: '#fff', padding: 6 }}
                />
              </div>
            )}
            <div className="flex items-center gap-2">
              <span className="text-xs" style={{ color: 'var(--hub-ink-2)' }}>
                {t('mfa.secret')}
              </span>
              <code
                className="hub-mono flex-1 truncate rounded-md px-2 py-1.5 text-xs"
                style={{ background: 'var(--hub-bg)', color: 'var(--hub-ink)' }}
              >
                {setup.secret}
              </code>
              <button className="hub-icon-btn" onClick={() => copy(setup.secret)} title={t('mfa.secret')}>
                <Copy className="h-4 w-4" />
              </button>
            </div>
            <input
              className="hub-input w-full text-center hub-mono"
              style={{ letterSpacing: '0.3em' }}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder={t('mfa.codePlaceholder')}
              autoFocus
            />
            <div className="flex gap-2">
              <button className="hub-btn flex-1" onClick={() => setSetup(null)} disabled={busy}>
                {t('mfa.cancel')}
              </button>
              <button className="hub-btn hub-btn-primary flex-1" onClick={confirmEnable} disabled={busy || !code}>
                {t('mfa.confirm')}
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-4 space-y-3">
            <button className="hub-btn hub-btn-primary" onClick={startSetup} disabled={busy}>
              <ShieldCheck className="h-4 w-4" /> {t('mfa.start')}
            </button>
          </div>
        )}

        {error && (
          <p className="mt-3 text-sm" style={{ color: 'var(--hub-danger)' }}>
            {error}
          </p>
        )}
        {notice && !error && (
          <p className="mt-3 text-sm" style={{ color: 'var(--hub-ok)' }}>
            {notice}
          </p>
        )}
      </div>
    </div>
  );
};

export default MfaPage;
