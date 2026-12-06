import React, { useState } from 'react';
import { Check, Copy, Database, Globe, Server } from 'lucide-react';
import type { StorageStatus } from '../types';

interface R2SetupGuideProps {
  storageStatus: StorageStatus | null;
}

const R2_CORS_JSON = `[
  {
    "AllowedOrigins": [
      "https://your-domain.com",
      "http://localhost:3000"
    ],
    "AllowedMethods": ["GET", "HEAD", "PUT", "POST"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag", "Content-Range", "Accept-Ranges", "Content-Length"],
    "MaxAgeSeconds": 86400
  }
]`;

const ENV_SNIPPET = `# Cloudflare R2 S3-Compatible Credentials
S3_ENDPOINT=https://<YOUR_ACCOUNT_ID>.r2.cloudflarestorage.com
S3_REGION=auto
S3_BUCKET=streamvault-videos
S3_ACCESS_KEY_ID=<R2_ACCESS_KEY_ID>
S3_SECRET_ACCESS_KEY=<R2_SECRET_ACCESS_KEY>

# Optional: Custom R2 Public Domain for zero-egress CDN delivery
S3_PUBLIC_URL=https://cdn.your-domain.com

# PostgreSQL Production Database
DATABASE_URL=postgresql://user:pass@host:5432/streamvault

# Optional: Anti-Hotlink & Creator Lock
ADMIN_PASSCODE=your-strong-passcode
ALLOWED_EMBED_DOMAINS=your-site.com,*.partner.io`;

const DEPLOY_COMMANDS = `# 1. Install dependencies & run PostgreSQL schema
npm install
psql "$DATABASE_URL" -f db/postgres-schema.sql

# 2. Build frontend bundle
npm run build

# 3. Start production Node/Express streaming server
PORT=3000 npm run start`;

export default function R2SetupGuide({ storageStatus }: R2SetupGuideProps) {
  const [copiedBlock, setCopiedBlock] = useState('');

  const copyBlock = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedBlock(key);
      setTimeout(() => setCopiedBlock((prev) => (prev === key ? '' : prev)), 2000);
    } catch {}
  };

  return (
    <div className="space-y-8">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 border-b border-white/10 pb-6">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white">دليل ربط Cloudflare R2 والنشر الإنتاجي</h1>
          <p className="mt-1 text-sm text-zinc-400">
            اربط Cloudflare R2 للاستفادة من رسوم نقل بيانات صفرية (Zero Egress) ورفع مباشر غير محدود من المتصفح إلى التخزين السحابي.
          </p>
        </div>
        <div className="text-xs font-mono text-zinc-300">
          المحرك النشط:{' '}
          <span dir="ltr" className="text-sky-400 font-semibold">
            {storageStatus?.s3Configured
              ? `${storageStatus.provider.toUpperCase()} (${storageStatus.bucket})`
              : 'تخزين محلي مجزأ (وضع التطوير)'}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-white">
            <Server className="w-4 h-4 text-sky-400" />
            <h2 className="text-base font-semibold">01. إنشاء حاوية R2 وسياسة CORS</h2>
          </div>
          <ol className="space-y-2.5 text-sm text-zinc-300 list-decimal list-inside">
            <li>من لوحة تحكم Cloudflare افتح R2 Object Storage وأنشئ حاوية جديدة (مثال: <code dir="ltr" className="text-sky-300">streamvault-videos</code>).</li>
            <li>انتقل إلى Manage R2 API Tokens وأنشئ مفتاح API بصلاحيات القراءة والكتابة (Object Read &amp; Write).</li>
            <li>داخل إعدادات الحاوية → CORS Policy الصق ملف JSON التالي للسماح بالرفع المباشر وقراءة ترويسة <code dir="ltr" className="text-sky-300">ETag</code>:</li>
          </ol>

          <div dir="ltr" className="rounded-lg bg-[#090B0F] border border-white/10 overflow-hidden text-left">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 text-xs text-zinc-400">
              <span className="font-mono">r2-cors-policy.json</span>
              <button
                type="button"
                onClick={() => copyBlock('cors', R2_CORS_JSON)}
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                {copiedBlock === 'cors' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedBlock === 'cors' ? 'تم النسخ' : 'نسخ'}</span>
              </button>
            </div>
            <pre className="p-3.5 text-xs font-mono text-zinc-200 overflow-x-auto">{R2_CORS_JSON}</pre>
          </div>
        </section>

        <section className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-4">
          <div className="flex items-center gap-2.5 text-white">
            <Globe className="w-4 h-4 text-sky-400" />
            <h2 className="text-base font-semibold">02. ضبط متغيرات البيئة والنطاق المخصص</h2>
          </div>
          <ol className="space-y-2.5 text-sm text-zinc-300 list-decimal list-inside">
            <li>اربط نطاقاً مخصصاً تحت Public Access في إعدادات الحاوية (مثال: <code dir="ltr" className="text-sky-300">cdn.your-domain.com</code>) لتسريع البث عالمياً عبر شبكة Cloudflare بدون رسوم نقل.</li>
            <li>أضف مفاتيح البيئة التالية في لوحة الأسرار أو ملف البيئة على الخادم:</li>
          </ol>

          <div dir="ltr" className="rounded-lg bg-[#090B0F] border border-white/10 overflow-hidden text-left">
            <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 text-xs text-zinc-400">
              <span className="font-mono">.env</span>
              <button
                type="button"
                onClick={() => copyBlock('env', ENV_SNIPPET)}
                className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer"
              >
                {copiedBlock === 'env' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedBlock === 'env' ? 'تم النسخ' : 'نسخ'}</span>
              </button>
            </div>
            <pre className="p-3.5 text-xs font-mono text-zinc-200 overflow-x-auto">{ENV_SNIPPET}</pre>
          </div>
        </section>
      </div>

      <section className="rounded-xl bg-[#11141B] border border-white/10 p-6 space-y-4">
        <div className="flex items-center gap-2.5 text-white">
          <Database className="w-4 h-4 text-sky-400" />
          <h2 className="text-base font-semibold">03. تهيئة قاعدة بيانات PostgreSQL وتشغيل الإنتاج</h2>
        </div>
        <p className="text-sm text-zinc-300">
          نفّذ ملف الجداول <code dir="ltr" className="text-sky-300 font-mono">db/postgres-schema.sql</code> لإنشاء جداول الفيديوهات وجلسات الرفع وإعدادات الحماية وسجلات المشاهدة، ثم ابنِ التطبيق وشغّل الخادم:
        </p>

        <div dir="ltr" className="rounded-lg bg-[#090B0F] border border-white/10 overflow-hidden text-left">
          <div className="flex items-center justify-between px-3.5 py-2 border-b border-white/10 text-xs text-zinc-400">
            <span className="font-mono">deploy.sh</span>
            <button
              type="button"
              onClick={() => copyBlock('deploy', DEPLOY_COMMANDS)}
              className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300 cursor-pointer"
            >
              {copiedBlock === 'deploy' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedBlock === 'deploy' ? 'تم النسخ' : 'نسخ'}</span>
            </button>
          </div>
          <pre className="p-3.5 text-xs font-mono text-zinc-200 overflow-x-auto">{DEPLOY_COMMANDS}</pre>
        </div>
      </section>
    </div>
  );
}
