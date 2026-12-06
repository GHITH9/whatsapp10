import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Film,
  Link2,
  MessageSquareCode,
  Play,
} from 'lucide-react';
import { formatBytes, formatDuration, normalizeVideoUrls } from '../lib/api';
import type { VideoItem } from '../types';

interface LulustreamShareCardProps {
  video: VideoItem;
  onOpenWatch?: (videoId: string) => void;
  compact?: boolean;
}

type ShareTab = 'short' | 'iframe' | 'download' | 'bbcode';

export default function LulustreamShareCard({
  video: rawVideo,
  onOpenWatch,
  compact = false,
}: LulustreamShareCardProps) {
  const video = useMemo(() => normalizeVideoUrls(rawVideo), [rawVideo]);
  const [activeTab, setActiveTab] = useState<ShareTab>('short');
  const [includePortableInShort, setIncludePortableInShort] = useState(false);
  const [toastMessage, setToastMessage] = useState('');

  const activeValue = useMemo(() => {
    switch (activeTab) {
      case 'short':
        return includePortableInShort && video.portableToken
          ? video.portableEmbedUrl
          : video.embedUrl;
      case 'iframe':
        return video.embedHtml;
      case 'download':
        return video.directDownloadUrl || video.directStreamUrl;
      case 'bbcode':
        return video.bbCode;
    }
  }, [activeTab, includePortableInShort, video]);

  const tabMeta: Array<{ id: ShareTab; label: string; icon: React.ReactNode }> = [
    { id: 'short', label: 'رابط المشاهدة القصير', icon: <Link2 className="w-3.5 h-3.5" /> },
    { id: 'iframe', label: 'كود التضمين (Iframe)', icon: <Code2 className="w-3.5 h-3.5" /> },
    { id: 'download', label: 'رابط التحميل المباشر', icon: <Download className="w-3.5 h-3.5" /> },
    { id: 'bbcode', label: 'رابط المنتديات', icon: <MessageSquareCode className="w-3.5 h-3.5" /> },
  ];

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(activeValue);
      const label = tabMeta.find((t) => t.id === activeTab)?.label || 'الرابط';
      setToastMessage(`تم نسخ ${label} بنجاح`);
      setTimeout(() => setToastMessage(''), 2400);
    } catch {}
  };

  return (
    <div className="rounded-xl bg-[#11141B] border border-white/10 p-5 sm:p-6 space-y-5 relative">
      {/* Instant Copy Toast */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-6 left-6 z-50 inline-flex items-center gap-2 rounded-lg bg-sky-500 text-slate-950 px-4 py-2.5 text-xs font-bold shadow-lg"
        >
          <Check className="w-4 h-4" />
          <span>{toastMessage}</span>
        </div>
      )}

      {/* Video Header + Thumbnail Preview */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-4 min-w-0">
          {!compact && (
            <div className="w-32 sm:w-36 aspect-video rounded-lg bg-black border border-white/10 overflow-hidden shrink-0 flex items-center justify-center">
              {video.thumbnailUrl ? (
                <img
                  src={video.thumbnailUrl}
                  alt={video.title}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-zinc-900 to-black text-zinc-500">
                  <Film className="w-6 h-6" />
                </div>
              )}
            </div>
          )}

          <div className="min-w-0 space-y-1.5">
            <p className="text-xs font-semibold text-sky-400">جاهز للمشاهدة والتضمين الخارجي</p>
            <h2 className="text-base sm:text-lg font-bold text-white truncate" title={video.title}>
              {video.title}
            </h2>
            {/* Clean Unboxed Metadata */}
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
              <span dir="ltr">{video.id}</span>
              <span aria-hidden="true">·</span>
              <span dir="ltr" className="text-zinc-200 font-semibold">
                {video.resolution || '1080p'}
              </span>
              {video.durationSeconds > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span dir="ltr">{formatDuration(video.durationSeconds)}</span>
                </>
              )}
              {video.fileSize > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span dir="ltr">{formatBytes(video.fileSize)}</span>
                </>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {onOpenWatch && (
            <button
              type="button"
              onClick={() => onOpenWatch(video.id)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Play className="w-3.5 h-3.5" />
              <span>مشاهدة</span>
            </button>
          )}
          <a
            href={video.embedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#181C26] hover:bg-white/10 border border-white/10 px-3.5 py-2 text-xs font-medium text-zinc-200 transition-colors whitespace-nowrap"
          >
            <ExternalLink className="w-3.5 h-3.5 text-sky-400" />
            <span>فتح المشغل</span>
          </a>
        </div>
      </div>

      {/* Lulustream 4-Tab Share Switcher */}
      <div className="space-y-3 pt-2 border-t border-white/10">
        <div className="flex flex-wrap items-center gap-1.5 bg-[#090B0F] border border-white/10 rounded-lg p-1">
          {tabMeta.map((tab) => {
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`flex-1 min-w-[110px] inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  isActive
                    ? 'bg-sky-500 text-slate-950'
                    : 'text-zinc-400 hover:text-white hover:bg-white/5'
                }`}
              >
                {tab.icon}
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Output Code / Link Box + 1-Click Copy Button */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
          <textarea
            dir="ltr"
            readOnly
            rows={activeTab === 'iframe' || activeTab === 'bbcode' ? 2 : 1}
            value={activeValue}
            onFocus={(e) => e.currentTarget.select()}
            aria-label={tabMeta.find((t) => t.id === activeTab)?.label}
            className="flex-1 w-full rounded-lg bg-[#090B0F] border border-white/10 px-3.5 py-2.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-sky-500 resize-none"
          />
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 px-4 py-2.5 text-xs font-bold text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            {toastMessage ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
            <span>{toastMessage ? 'تم النسخ!' : 'نسخ الرابط'}</span>
          </button>
        </div>

        {activeTab === 'short' && video.portableToken && (
          <label className="inline-flex items-center gap-2 text-xs text-zinc-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includePortableInShort}
              onChange={(e) => setIncludePortableInShort(e.target.checked)}
              className="accent-sky-500 rounded"
            />
            <span>
              تضمين رمز الاسترجاع المحمول (<span dir="ltr" className="font-mono text-zinc-300">#v=...</span>) للعمل حتى عبر المتصفحات والخوادم المنفصلة
            </span>
          </label>
        )}

        {activeTab === 'iframe' && (
          <p className="text-xs text-zinc-500">
            كود التضمين جاهز للنسخ واللصق في أي موقع أفلام خارجي بدون إعلانات أو حظر للإطار (<span dir="ltr" className="font-mono text-zinc-400">frame-ancestors *</span>).
          </p>
        )}
      </div>
    </div>
  );
}
