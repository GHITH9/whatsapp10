import React, { useEffect, useState } from 'react';
import { Check, KeyRound, Lock, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { AuthStatus, HotlinkMode, SecuritySettings, VideoItem } from '../types';

interface SecurityPanelProps {
  videos: VideoItem[];
  authStatus: AuthStatus | null;
  onAuthUpdated: () => void;
}

export default function SecurityPanel({ videos, authStatus, onAuthUpdated }: SecurityPanelProps) {
  const [hotlinkMode, setHotlinkMode] = useState<HotlinkMode>('referer_or_token');
  const [tokenTtlSeconds, setTokenTtlSeconds] = useState(3600);
  const [allowedDomains, setAllowedDomains] = useState<string[]>([]);
  const [newDomain, setNewDomain] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const [newPasscode, setNewPasscode] = useState('');
  const [passcodeMsg, setPasscodeMsg] = useState('');

  const [testVideoId, setTestVideoId] = useState('');
  const [probeResult, setProbeResult] = useState<{ signed: string; unsigned: string } | null>(null);

  useEffect(() => {
    apiRequest<{ security: SecuritySettings }>('/api/security')
      .then((res) => {
        if (res.ok && res.data?.security) {
          setHotlinkMode(res.data.security.hotlinkMode);
          setTokenTtlSeconds(res.data.security.tokenTtlSeconds);
          setAllowedDomains(res.data.security.allowedDomains || []);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!testVideoId && videos.length > 0) {
      setTestVideoId(videos[0].id);
    }
  }, [videos, testVideoId]);

  const addDomain = () => {
    const clean = newDomain
      .trim()
      .toLowerCase()
      .replace(/^https?:\/\//, '')
      .split('/')[0];
    if (!clean) return;
    if (!allowedDomains.includes(clean)) {
      setAllowedDomains([...allowedDomains, clean]);
    }
    setNewDomain('');
  };

  const removeDomain = (domain: string) => {
    setAllowedDomains(allowedDomains.filter((d) => d !== domain));
  };

  const saveSecurity = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage('');
    setErrorMsg('');
    try {
      const res = await apiRequest<{ security: SecuritySettings }>('/api/security', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          hotlinkMode,
          tokenTtlSeconds,
          allowedDomains,
        }),
      });
      if (!res.ok) {
        setErrorMsg(res.error || 'فشل حفظ سياسة الحماية');
      } else {
        setSaveMessage('تم حفظ وتفعيل قواعد الحماية من السحب غير المصرح به.');
        setTimeout(() => setSaveMessage(''), 3000);
      }
    } finally {
      setSaving(false);
    }
  };

  const claimPasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasscodeMsg('');
    setErrorMsg('');
    if (newPasscode.trim().length < 6) {
      setErrorMsg('يجب أن يتكون رمز الدخول من 6 أحرف على الأقل.');
      return;
    }
    const res = await apiRequest<{ token?: string }>('/api/auth/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passcode: newPasscode.trim() }),
    });
    if (!res.ok || !res.data?.token) {
      setErrorMsg(res.error || 'تعذر تعيين رمز الدخول');
      return;
    }
    setAuthToken(res.data.token);
    setNewPasscode('');
    setPasscodeMsg('تم تفعيل قفل لوحة التحكم. ستتطلب عمليات الرفع والتعديل رمز الدخول.');
    onAuthUpdated();
  };

  const runHotlinkTest = async () => {
    const target = videos.find((v) => v.id === testVideoId);
    if (!target) return;
    setProbeResult(null);

    try {
      const [signedRes, unsignedRes] = await Promise.all([
        fetch(target.signedStreamPath, { method: 'HEAD' }),
        fetch(`/api/stream/${encodeURIComponent(target.id)}`, {
          method: 'HEAD',
          referrerPolicy: 'no-referrer',
        }),
      ]);

      setProbeResult({
        signed: `${signedRes.status} ${signedRes.ok ? 'مسموح' : 'مرفوض'}`,
        unsigned: `${unsignedRes.status} ${unsignedRes.status === 403 ? 'محظور (403)' : unsignedRes.ok ? 'مفتوح' : 'مرفوض'}`,
      });
    } catch {
      setProbeResult({
        signed: 'خطأ اتصال',
        unsigned: 'خطأ اتصال',
      });
    }
  };

  return (
    <div className="space-y-8">
      <div className="border-b border-white/10 pb-6">
        <h1 className="text-2xl font-bold tracking-tight text-white">حماية الباندويث ومنع السحب المباشر</h1>
        <p className="mt-1 text-sm text-zinc-400">
          تأمين روابط البث عبر تواقيع HMAC-SHA256 الزمنية، قائمة النطاقات المسموح بها، وقفل لوحة المنشئ.
        </p>
      </div>

      {errorMsg && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-3 text-sm text-red-300">
          {errorMsg}
        </div>
      )}

      {saveMessage && (
        <div className="rounded-lg bg-sky-500/10 border border-sky-500/30 px-4 py-3 text-sm text-sky-300 flex items-center gap-2">
          <Check className="w-4 h-4" />
          <span>{saveMessage}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={saveSecurity}
          className="lg:col-span-7 rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-6"
        >
          <div className="space-y-3">
            <label className="block text-sm font-semibold text-white">وضع حماية الروابط (Anti-Hotlink)</label>
            <div className="grid grid-cols-1 gap-2.5">
              {[
                {
                  id: 'referer_or_token' as HotlinkMode,
                  title: 'توقيع رقمي أو نطاق مسموح (Referer)',
                  desc: 'يسمح بالتشغيل عند وجود توقيع HMAC صالح أو عند التضمين داخل نطاق معتمد.',
                },
                {
                  id: 'strict_token' as HotlinkMode,
                  title: 'توقيع رقمي صارم فقط',
                  desc: 'يرفض أي طلب بث لا يحمل توقيع HMAC-SHA256 ساري الصلاحية صادر من الخادم.',
                },
                {
                  id: 'off' as HotlinkMode,
                  title: 'بث مفتوح (بدون حظر)',
                  desc: 'يتيح الوصول لروابط البث المباشرة من أي موقع أو مشغل خارجي بدون توقيع.',
                },
              ].map((opt) => (
                <label
                  key={opt.id}
                  className={`flex items-start gap-3 rounded-lg border p-3.5 cursor-pointer transition-colors ${
                    hotlinkMode === opt.id
                      ? 'border-sky-500 bg-sky-500/10'
                      : 'border-white/10 bg-[#090B0F] hover:border-white/25'
                  }`}
                >
                  <input
                    type="radio"
                    name="hotlinkMode"
                    checked={hotlinkMode === opt.id}
                    onChange={() => setHotlinkMode(opt.id)}
                    className="mt-1 accent-sky-500"
                  />
                  <div>
                    <p className="text-sm font-medium text-white">{opt.title}</p>
                    <p className="text-xs text-zinc-400 mt-0.5">{opt.desc}</p>
                  </div>
                </label>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="ttl-select" className="block text-sm font-semibold text-white">
              مدة صلاحية رابط البث الموقّع
            </label>
            <select
              id="ttl-select"
              value={tokenTtlSeconds}
              onChange={(e) => setTokenTtlSeconds(Number(e.target.value))}
              className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-sm text-white focus:outline-none focus:border-sky-500 font-mono"
            >
              <option value={900}>15 دقيقة (900 ثانية)</option>
              <option value={3600}>ساعة واحدة (3600 ثانية)</option>
              <option value={21600}>6 ساعات (21600 ثانية)</option>
              <option value={86400}>24 ساعة (86400 ثانية)</option>
            </select>
          </div>

          <div className="space-y-3">
            <label className="block text-sm font-semibold text-white">النطاقات المسموح لها بالتضمين (Referer Whitelist)</label>
            <div className="flex items-center gap-2">
              <input
                type="text"
                dir="ltr"
                value={newDomain}
                onChange={(e) => setNewDomain(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addDomain();
                  }
                }}
                placeholder="example.com or *.partner.io"
                className="flex-1 rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-sky-500 font-mono"
              />
              <button
                type="button"
                onClick={addDomain}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#181C26] hover:bg-white/10 border border-white/10 px-3.5 py-2 text-xs font-medium text-white cursor-pointer"
              >
                <Plus className="w-4 h-4" />
                <span>إضافة</span>
              </button>
            </div>

            {allowedDomains.length === 0 ? (
              <p className="text-xs text-zinc-500">
                لم تتم إضافة نطاقات خارجية بعد. التشغيل من نفس النطاق (<span dir="ltr">/e/[id]</span> و <span dir="ltr">/w/[id]</span>) مسموح دائماً.
              </p>
            ) : (
              <ul className="divide-y divide-white/10 rounded-lg border border-white/10 bg-[#090B0F]">
                {allowedDomains.map((dom) => (
                  <li key={dom} className="flex items-center justify-between px-3.5 py-2 text-xs font-mono text-zinc-200">
                    <span dir="ltr">{dom}</span>
                    <button
                      type="button"
                      onClick={() => removeDomain(dom)}
                      aria-label={`حذف ${dom}`}
                      className="text-zinc-500 hover:text-red-400 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 px-4 py-2.5 text-sm font-semibold text-slate-950 transition-colors cursor-pointer"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>{saving ? 'جاري الحفظ...' : 'حفظ سياسة الحماية'}</span>
          </button>
        </form>

        {/* Right Column: Live Tester + Creator Passcode Lock */}
        <div className="lg:col-span-5 space-y-6">
          <div className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-4">
            <h2 className="text-base font-semibold text-white">اختبار التوقيع ومنع السحب المباشر</h2>
            <p className="text-xs text-zinc-400">
              اختبر استجابة الخادم على المسار <span dir="ltr" className="font-mono text-zinc-300">/api/stream/[id]</span> بين طلب موقّع وطلب مباشر بدون توقيع.
            </p>

            {videos.length === 0 ? (
              <p className="text-xs text-zinc-500">ارفع فيديو واحداً على الأقل لإجراء الفحص الحي.</p>
            ) : (
              <div className="space-y-3">
                <select
                  value={testVideoId}
                  onChange={(e) => setTestVideoId(e.target.value)}
                  className="w-full rounded-lg bg-[#090B0F] border border-white/10 px-3 py-2 text-xs text-white font-mono"
                >
                  {videos.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.id} — {v.title}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={runHotlinkTest}
                  className="w-full rounded-lg bg-[#181C26] hover:bg-white/10 border border-white/10 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  تشغيل فحص البث
                </button>

                {probeResult && (
                  <div className="rounded-lg bg-[#090B0F] border border-white/10 p-3.5 space-y-2 text-xs font-mono tabular-nums">
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">طلب بتوقيع صالح:</span>
                      <span className="text-sky-400 font-semibold">{probeResult.signed}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-zinc-400">طلب مباشر بدون توقيع:</span>
                      <span className={probeResult.unsigned.startsWith('403') ? 'text-emerald-400 font-semibold' : 'text-amber-400 font-semibold'}>
                        {probeResult.unsigned}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-4">
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-sky-400" />
              <h2 className="text-base font-semibold text-white">قفل لوحة التحكم</h2>
            </div>

            {authStatus?.isClaimed ? (
              <div className="space-y-2 text-xs text-zinc-400">
                <p className="text-zinc-200 font-medium">
                  الحماية برمز الدخول مفعّلة ({authStatus.managedByEnv ? 'مُدارة عبر متغير ADMIN_PASSCODE' : 'مشفّرة عبر scrypt'}).
                </p>
                <p>
                  جميع عمليات الرفع، إعادة التسمية، الحذف، وتعديل قواعد الحماية تتطلب جلسة مصادقة صالحة.
                </p>
              </div>
            ) : (
              <form onSubmit={claimPasscode} className="space-y-3">
                <p className="text-xs text-zinc-400">
                  عيّن رمز دخول للمنشئ (يُحفظ مشفراً على الخادم بخوارزمية scrypt) لحماية عمليات الرفع والحذف قبل النشر العام.
                </p>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <KeyRound className="w-3.5 h-3.5 text-zinc-500 absolute right-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      value={newPasscode}
                      onChange={(e) => setNewPasscode(e.target.value)}
                      placeholder="6 أحرف على الأقل..."
                      className="w-full rounded-lg bg-[#090B0F] border border-white/10 pr-9 pl-3 py-2 text-xs text-white focus:outline-none focus:border-sky-500"
                    />
                  </div>
                  <button
                    type="submit"
                    className="rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-2 text-xs font-semibold text-slate-950 cursor-pointer whitespace-nowrap"
                  >
                    تفعيل القفل
                  </button>
                </div>
                {passcodeMsg && <p className="text-xs text-sky-400">{passcodeMsg}</p>}
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
