import React, { useEffect, useState } from 'react';
import { Check, Cloud, Copy, KeyRound, Save, Trash2, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { R2SettingsStatus } from '../types';

interface R2SettingsModalProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

const R2_CORS_SNIPPET = `[
  {
    "AllowedOrigins": ["*"],
    "AllowedMethods": ["GET", "HEAD", "PUT", "POST"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "Content-Length", "Content-Range", "Accept-Ranges"],
    "MaxAgeSeconds": 3600
  }
]`;

export default function R2SettingsModal({ open, onClose, onSaved }: R2SettingsModalProps) {
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [bucketName, setBucketName] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [publicUrl, setPublicUrl] = useState('');
  const [statusInfo, setStatusInfo] = useState<R2SettingsStatus | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [successMsg, setSuccessMsg] = useState('');
  const [copiedCors, setCopiedCors] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrorMsg('');
    setSuccessMsg('');
    setLoading(true);
    apiRequest<R2SettingsStatus>('/api/settings/r2')
      .then((res) => {
        if (res.ok && res.data) {
          setStatusInfo(res.data);
          setAccountId(res.data.accountId || '');
          setBucketName(res.data.bucketName || '');
          setPublicUrl(res.data.publicUrl || '');
          setAccessKeyId('');
          setSecretAccessKey('');
        }
      })
      .finally(() => setLoading(false));
  }, [open]);

  if (!open) return null;

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setErrorMsg('');
    setSuccessMsg('');

    try {
      const res = await apiRequest<{ saved?: boolean; error?: string }>('/api/settings/r2', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountId: accountId.trim(),
          bucketName: bucketName.trim(),
          accessKeyId: accessKeyId.trim(),
          secretAccessKey: secretAccessKey.trim(),
          publicUrl: publicUrl.trim(),
        }),
      });

      if (!res.ok) {
        setErrorMsg(res.error || 'تعذر حفظ إعدادات Cloudflare R2');
        return;
      }

      setSuccessMsg('تم حفظ مفاتيح Cloudflare R2 وتفعيل الرفع المباشر بنجاح.');
      setAccessKeyId('');
      setSecretAccessKey('');
      onSaved();
      setTimeout(() => {
        onClose();
      }, 900);
    } finally {
      setSaving(false);
    }
  };

  const handleClear = async () => {
    setSaving(true);
    setErrorMsg('');
    try {
      const res = await apiRequest('/api/settings/r2', { method: 'DELETE' });
      if (res.ok) {
        setAccountId('');
        setBucketName('');
        setAccessKeyId('');
        setSecretAccessKey('');
        setPublicUrl('');
        setStatusInfo(null);
        setSuccessMsg('تم مسح إعدادات R2 المحفوظة.');
        onSaved();
      }
    } finally {
      setSaving(false);
    }
  };

  const copyCors = async () => {
    try {
      await navigator.clipboard.writeText(R2_CORS_SNIPPET);
      setCopiedCors(true);
      setTimeout(() => setCopiedCors(false), 1800);
    } catch {}
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-xl bg-[#11141B] border border-white/15 shadow-2xl overflow-hidden my-8"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <Cloud className="w-5 h-5 text-sky-400" />
            <div>
              <h2 className="text-base font-bold text-white">إعدادات ربط Cloudflare R2</h2>
              <p className="text-xs text-zinc-400">
                أدخل مفاتيح R2 الخاصة بك لتفعيل الرفع المجزأ المباشر للملفات الكبيرة (1GB – 10GB+)
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق إعدادات R2"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/5 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <form onSubmit={handleSave} className="p-6 space-y-5">
          {loading ? (
            <div className="py-8 text-center text-sm text-zinc-400">جاري تحميل الإعدادات...</div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#090B0F] border border-white/10 px-4 py-2.5 text-xs">
                <span className="text-zinc-400">حالة الاتصال الحالية:</span>
                <span
                  className={
                    statusInfo?.configured
                      ? 'text-emerald-400 font-semibold'
                      : 'text-amber-400 font-semibold'
                  }
                >
                  {statusInfo?.configured
                    ? `متصل (${statusInfo.bucketName || 'R2'})`
                    : 'غير مُعدّ بعد — أدخل المفاتيح أدناه'}
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="r2-account-id" className="block text-xs font-medium text-zinc-300">
                    Cloudflare Account ID
                  </label>
                  <input
                    id="r2-account-id"
                    type="text"
                    dir="ltr"
                    required
                    value={accountId}
                    onChange={(e) => setAccountId(e.target.value)}
                    placeholder="e.g. 9f3c2a1b4d..."
                    className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="r2-bucket-name" className="block text-xs font-medium text-zinc-300">
                    Bucket Name (اسم الحاوية)
                  </label>
                  <input
                    id="r2-bucket-name"
                    type="text"
                    dir="ltr"
                    required
                    value={bucketName}
                    onChange={(e) => setBucketName(e.target.value)}
                    placeholder="streamvault-videos"
                    className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <label htmlFor="r2-access-key" className="block text-xs font-medium text-zinc-300">
                    Access Key ID{' '}
                    {statusInfo?.maskedAccessKey && (
                      <span dir="ltr" className="text-zinc-500 font-mono">
                        ({statusInfo.maskedAccessKey})
                      </span>
                    )}
                  </label>
                  <input
                    id="r2-access-key"
                    type="text"
                    dir="ltr"
                    required={!statusInfo?.hasAccessKey}
                    value={accessKeyId}
                    onChange={(e) => setAccessKeyId(e.target.value)}
                    placeholder={
                      statusInfo?.hasAccessKey ? 'محفوظ — اتركه فارغاً للإبقاء عليه' : 'R2 Access Key ID'
                    }
                    className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                  />
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="r2-secret-key" className="block text-xs font-medium text-zinc-300">
                    Secret Access Key
                  </label>
                  <input
                    id="r2-secret-key"
                    type="password"
                    dir="ltr"
                    required={!statusInfo?.hasSecretKey}
                    value={secretAccessKey}
                    onChange={(e) => setSecretAccessKey(e.target.value)}
                    placeholder={
                      statusInfo?.hasSecretKey ? 'محفوظ مشفراً — اتركه فارغاً للإبقاء عليه' : 'R2 Secret Access Key'
                    }
                    className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <label htmlFor="r2-public-url" className="block text-xs font-medium text-zinc-300">
                  Public R2.dev URL أو النطاق المخصص (للتشغيل المباشر فائق السرعة)
                </label>
                <input
                  id="r2-public-url"
                  type="url"
                  dir="ltr"
                  value={publicUrl}
                  onChange={(e) => setPublicUrl(e.target.value)}
                  placeholder="https://pub-xxxxxxxxxxxxxxxx.r2.dev"
                  className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500"
                />
                <p className="text-[11px] text-zinc-500">
                  يُستخدم لتوليد روابط البث والتحميل المباشرة بدون استهلاك باندويث الخادم.
                </p>
              </div>

              {/* Quick CORS reminder */}
              <div className="rounded-lg bg-[#090B0F] border border-white/10 p-3.5 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-zinc-300 flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-sky-400" />
                    <span>تأكد من إضافة سياسة CORS في حاوية R2</span>
                  </span>
                  <button
                    type="button"
                    onClick={copyCors}
                    className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    {copiedCors ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCors ? 'تم النسخ' : 'نسخ JSON'}</span>
                  </button>
                </div>
                <pre dir="ltr" className="text-[11px] font-mono text-zinc-400 overflow-x-auto leading-relaxed">
                  {R2_CORS_SNIPPET}
                </pre>
              </div>

              {errorMsg && (
                <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-2.5 text-xs text-red-300">
                  {errorMsg}
                </div>
              )}

              {successMsg && (
                <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-4 py-2.5 text-xs text-emerald-300 flex items-center gap-2">
                  <Check className="w-4 h-4" />
                  <span>{successMsg}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-white/10">
                {statusInfo?.configured && !statusInfo.managedByEnv ? (
                  <button
                    type="button"
                    disabled={saving}
                    onClick={handleClear}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/30 bg-red-500/10 hover:bg-red-500/20 px-3.5 py-2 text-xs font-medium text-red-300 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>مسح المفاتيح</span>
                  </button>
                ) : (
                  <span />
                )}

                <div className="flex items-center gap-2.5">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-lg border border-white/10 bg-[#181C26] hover:bg-white/10 px-4 py-2 text-xs font-medium text-zinc-300 cursor-pointer"
                  >
                    إلغاء
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="inline-flex items-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 disabled:bg-zinc-800 px-5 py-2 text-xs font-bold text-slate-950 cursor-pointer"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{saving ? 'جاري الحفظ...' : 'حفظ إعدادات R2'}</span>
                  </button>
                </div>
              </div>
            </>
          )}
        </form>
      </div>
    </div>
  );
}
