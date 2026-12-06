import React, { useMemo, useState } from 'react';
import {
  Check,
  Code2,
  ExternalLink,
  Film,
  LayoutGrid,
  Link2,
  List,
  Pencil,
  Play,
  Search,
  Share2,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest, formatBytes, formatDuration, formatRelativeTime, normalizeVideoUrls } from '../lib/api';
import type { StorageProvider, StorageStatus, VideoItem } from '../types';
import LulustreamShareCard from './LulustreamShareCard';

interface CreatorDashboardProps {
  videos: VideoItem[];
  loading: boolean;
  storageStatus: StorageStatus | null;
  onRefresh: () => void;
  onGoUpload: () => void;
  onOpenWatch: (videoId: string) => void;
}

type SortKey = 'newest' | 'views' | 'size';
type ViewMode = 'grid' | 'table';

function providerLabel(provider: StorageProvider): string {
  switch (provider) {
    case 'r2':
      return 'R2';
    case 'b2':
      return 'B2';
    case 's3':
      return 'S3';
    case 'external':
      return 'رابط R2 مباشر';
    default:
      return 'محلي';
  }
}

export default function CreatorDashboard({
  videos,
  loading,
  storageStatus,
  onRefresh,
  onGoUpload,
  onOpenWatch,
}: CreatorDashboardProps) {
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('newest');
  const [viewMode, setViewMode] = useState<ViewMode>('grid');
  const [copiedId, setCopiedId] = useState('');
  const [editingId, setEditingId] = useState('');
  const [editTitle, setEditTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState('');
  const [busyId, setBusyId] = useState('');
  const [actionError, setActionError] = useState('');
  const [shareVideo, setShareVideo] = useState<VideoItem | null>(null);

  const filteredVideos = useMemo(() => {
    const q = search.trim().toLowerCase();
    const normalizedAll = videos.map(normalizeVideoUrls);
    const list = q
      ? normalizedAll.filter(
          (v) =>
            v.title.toLowerCase().includes(q) ||
            v.id.toLowerCase().includes(q) ||
            v.originalFilename.toLowerCase().includes(q)
        )
      : normalizedAll;

    list.sort((a, b) => {
      if (sortBy === 'views') return (b.views || 0) - (a.views || 0);
      if (sortBy === 'size') return (b.fileSize || 0) - (a.fileSize || 0);
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });
    return list;
  }, [videos, search, sortBy]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId((prev) => (prev === key ? '' : prev)), 1800);
    } catch {}
  };

  const saveRename = async (videoId: string) => {
    const trimmed = editTitle.trim();
    if (!trimmed) return;
    setBusyId(videoId);
    setActionError('');
    try {
      const res = await apiRequest(`/api/videos/${encodeURIComponent(videoId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: trimmed }),
      });
      if (!res.ok) {
        setActionError(res.error || 'تعذر تعديل اسم الفيديو');
      } else {
        setEditingId('');
        onRefresh();
      }
    } finally {
      setBusyId('');
    }
  };

  const deleteVideo = async (videoId: string) => {
    setBusyId(videoId);
    setActionError('');
    try {
      const res = await apiRequest(`/api/videos/${encodeURIComponent(videoId)}`, {
        method: 'DELETE',
      });
      if (!res.ok) {
        setActionError(res.error || 'تعذر حذف الفيديو');
      } else {
        setConfirmDeleteId('');
        onRefresh();
      }
    } finally {
      setBusyId('');
    }
  };

  const totalSize = storageStatus?.stats.totalSizeBytes ?? videos.reduce((s, v) => s + (v.fileSize || 0), 0);
  const totalViews = storageStatus?.stats.totalViews ?? videos.reduce((s, v) => s + (v.views || 0), 0);
  const totalBandwidth =
    storageStatus?.stats.totalBandwidthBytes ?? videos.reduce((s, v) => s + (v.bandwidthBytes || 0), 0);

  return (
    <div className="space-y-8">
      {/* Header & Metrics Strip */}
      <div className="space-y-6 border-b border-white/10 pb-6">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-white">مكتبة الفيديوهات</h1>
            <p className="mt-1 text-sm text-zinc-400">
              إدارة الفيديوهات المستضافة، نسخ روابط المشغل المباشر وكود التضمين، ومتابعة المشاهدات.
            </p>
          </div>
          <button
            type="button"
            onClick={onGoUpload}
            className="inline-flex items-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Link2 className="w-4 h-4" />
            <span>رفع فيديو إلى R2</span>
          </button>
        </div>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-lg bg-[#11141B] border border-white/10 px-4 py-3.5">
            <p className="text-xs text-zinc-400">الفيديوهات المستضافة</p>
            <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">{videos.length}</p>
          </div>
          <div className="rounded-lg bg-[#11141B] border border-white/10 px-4 py-3.5">
            <p className="text-xs text-zinc-400">المساحة المستخدمة</p>
            <p dir="ltr" className="mt-1 text-2xl font-bold text-white font-mono tabular-nums text-right">
              {formatBytes(totalSize)}
            </p>
          </div>
          <div className="rounded-lg bg-[#11141B] border border-white/10 px-4 py-3.5">
            <p className="text-xs text-zinc-400">إجمالي المشاهدات</p>
            <p className="mt-1 text-2xl font-bold text-white font-mono tabular-nums">
              {totalViews.toLocaleString()}
            </p>
          </div>
          <div className="rounded-lg bg-[#11141B] border border-white/10 px-4 py-3.5">
            <p className="text-xs text-zinc-400">محرك التخزين</p>
            <p dir="ltr" className="mt-1 text-lg font-semibold text-sky-400 font-mono truncate text-right">
              {storageStatus?.s3Configured
                ? `${storageStatus.provider.toUpperCase()} · ${storageStatus.bucket}`
                : 'تخزين محلي · روابط R2'}
            </p>
            <p className="text-[11px] text-zinc-500 font-mono tabular-nums mt-0.5">
              المنقول: <span dir="ltr">{formatBytes(totalBandwidth)}</span>
            </p>
          </div>
        </div>
      </div>

      {/* Filter & View Controls */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-zinc-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث بالعنوان أو المعرف المختصر أو اسم الملف..."
            className="w-full rounded-lg bg-[#11141B] border border-white/10 pr-10 pl-4 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-sky-500"
          />
        </div>

        <div className="flex items-center gap-3">
          <select
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortKey)}
            aria-label="ترتيب الفيديوهات"
            className="rounded-lg bg-[#11141B] border border-white/10 px-3 py-2 text-xs font-medium text-zinc-200 focus:outline-none focus:border-sky-500"
          >
            <option value="newest">الأحدث أولاً</option>
            <option value="views">الأكثر مشاهدة</option>
            <option value="size">الأكبر حجماً</option>
          </select>

          <div className="inline-flex items-center rounded-lg bg-[#11141B] border border-white/10 p-1">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="عرض شبكي"
              className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                viewMode === 'grid' ? 'bg-[#181C26] text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <LayoutGrid className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="عرض جدول"
              className={`p-1.5 rounded-md transition-colors cursor-pointer ${
                viewMode === 'table' ? 'bg-[#181C26] text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <List className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      {actionError && (
        <div className="rounded-lg bg-red-500/10 border border-red-500/30 px-4 py-2.5 text-sm text-red-300">
          {actionError}
        </div>
      )}

      {/* Loading State */}
      {loading && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((n) => (
            <div key={n} className="rounded-xl bg-[#11141B] border border-white/10 overflow-hidden animate-pulse">
              <div className="aspect-video bg-zinc-900" />
              <div className="p-4 space-y-3">
                <div className="h-4 bg-zinc-800 rounded w-3/4" />
                <div className="h-3 bg-zinc-800 rounded w-1/2" />
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Empty State */}
      {!loading && filteredVideos.length === 0 && (
        <div className="rounded-xl bg-[#11141B] border border-white/10 px-6 py-16 text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-lg bg-[#181C26] border border-white/10 flex items-center justify-center text-zinc-400">
            <Film className="w-6 h-6" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-white">
              {search ? 'لم يتم العثور على نتائج مطابقة' : 'لا توجد فيديوهات مرفوعة بعد'}
            </h2>
            <p className="text-sm text-zinc-400 max-w-md mx-auto">
              {search
                ? 'جرّب مسح نص البحث أو التحقق من المعرف المختصر.'
                : 'أضف رابط Cloudflare R2 أو أي رابط MP4 / M3U8 مباشر لتوليد مشغل تضمين فوري.'}
            </p>
          </div>
          {!search && (
            <button
              type="button"
              onClick={onGoUpload}
              className="inline-flex items-center gap-2 rounded-lg bg-sky-500 hover:bg-sky-400 px-4 py-2 text-sm font-semibold text-slate-950 transition-colors cursor-pointer"
            >
              <Link2 className="w-4 h-4" />
              <span>إضافة أول رابط فيديو</span>
            </button>
          )}
        </div>
      )}

      {/* Grid View */}
      {!loading && filteredVideos.length > 0 && viewMode === 'grid' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredVideos.map((video) => {
            const isEditing = editingId === video.id;
            const isConfirmDelete = confirmDeleteId === video.id;

            return (
              <article
                key={video.id}
                className="rounded-xl bg-[#11141B] border border-white/10 overflow-hidden flex flex-col"
              >
                {/* Thumbnail */}
                <div className="relative aspect-video bg-black group">
                  {video.thumbnailUrl ? (
                    <img
                      src={video.thumbnailUrl}
                      alt={video.title}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-zinc-900 to-black text-zinc-600">
                      <Film className="w-8 h-8" />
                    </div>
                  )}
                  <div className="absolute inset-0 bg-gradient-to-t from-black/80 via-black/20 to-transparent opacity-80 group-hover:opacity-100 transition-opacity" />

                  <button
                    type="button"
                    onClick={() => onOpenWatch(video.id)}
                    aria-label={`تشغيل ${video.title}`}
                    className="absolute inset-0 flex items-center justify-center cursor-pointer"
                  >
                    <span className="w-11 h-11 rounded-full bg-sky-500/90 hover:bg-sky-400 text-slate-950 flex items-center justify-center transition-transform group-hover:scale-105">
                      <Play className="w-5 h-5 fill-current ml-0.5" />
                    </span>
                  </button>

                  <div dir="ltr" className="absolute bottom-2.5 left-3 right-3 flex items-center justify-between text-[11px] font-mono tabular-nums text-zinc-200 pointer-events-none">
                    <span>{video.id}</span>
                    {video.durationSeconds > 0 && <span>{formatDuration(video.durationSeconds)}</span>}
                  </div>
                </div>

                {/* Body */}
                <div className="p-4 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-1.5">
                    {isEditing ? (
                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={editTitle}
                          onChange={(e) => setEditTitle(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') saveRename(video.id);
                            if (e.key === 'Escape') setEditingId('');
                          }}
                          autoFocus
                          className="flex-1 min-w-0 rounded-md bg-[#090B0F] border border-sky-500 px-2.5 py-1 text-sm text-white focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busyId === video.id}
                          onClick={() => saveRename(video.id)}
                          className="rounded-md bg-sky-500 px-2.5 py-1 text-xs font-semibold text-slate-950 cursor-pointer"
                        >
                          حفظ
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingId('')}
                          className="rounded-md border border-white/10 px-2 py-1 text-xs text-zinc-400 hover:text-white cursor-pointer"
                        >
                          إلغاء
                        </button>
                      </div>
                    ) : (
                      <h3 className="text-sm font-semibold text-white truncate" title={video.title}>
                        {video.title}
                      </h3>
                    )}

                    {/* Clean Unboxed Metadata (Zero Pills) */}
                    <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-400 font-mono tabular-nums">
                      <span>{providerLabel(video.storageProvider)}</span>
                      <span aria-hidden="true">·</span>
                      <span dir="ltr">{video.resolution || 'HD'}</span>
                      {video.fileSize > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span dir="ltr">{formatBytes(video.fileSize)}</span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>{(video.views || 0).toLocaleString()} مشاهدة</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatRelativeTime(video.createdAt)}</span>
                    </div>
                  </div>

                  {/* 1-Click Copy Actions */}
                  <div className="space-y-2.5 pt-3 border-t border-white/10">
                    <div className="grid grid-cols-3 gap-2">
                      <button
                        type="button"
                        onClick={() => copyText(`embed_${video.id}`, video.embedHtml)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#181C26] hover:bg-white/10 border border-white/10 px-2 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {copiedId === `embed_${video.id}` ? (
                          <Check className="w-3 h-3 text-sky-400" />
                        ) : (
                          <Code2 className="w-3 h-3 text-zinc-400" />
                        )}
                        <span>{copiedId === `embed_${video.id}` ? 'تم النسخ' : 'كود التضمين'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => copyText(`player_${video.id}`, video.embedUrl)}
                        className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#181C26] hover:bg-white/10 border border-white/10 px-2 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {copiedId === `player_${video.id}` ? (
                          <Check className="w-3 h-3 text-sky-400" />
                        ) : (
                          <Link2 className="w-3 h-3 text-zinc-400" />
                        )}
                        <span>{copiedId === `player_${video.id}` ? 'تم النسخ' : 'رابط المشغل'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          copyText(`stream_${video.id}`, video.hlsManifestUrl || video.externalUrl || video.directStreamUrl)
                        }
                        className="inline-flex items-center justify-center gap-1.5 rounded-md bg-[#181C26] hover:bg-white/10 border border-white/10 px-2 py-1.5 text-[11px] font-medium text-zinc-200 transition-colors cursor-pointer whitespace-nowrap"
                      >
                        {copiedId === `stream_${video.id}` ? (
                          <Check className="w-3 h-3 text-sky-400" />
                        ) : (
                          <Play className="w-3 h-3 text-zinc-400" />
                        )}
                        <span>{copiedId === `stream_${video.id}` ? 'تم النسخ' : 'رابط البث'}</span>
                      </button>
                    </div>

                    <div className="flex items-center justify-between pt-1">
                      <div className="flex items-center gap-3">
                        <a
                          href={`/e/${video.id}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-sky-400 transition-colors"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                          <span>معاينة <span dir="ltr">/e/{video.id}</span></span>
                        </a>
                        <button
                          type="button"
                          onClick={() => setShareVideo(video)}
                          className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300 cursor-pointer"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                          <span>مشاركة</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(video.id);
                            setEditTitle(video.title);
                            setConfirmDeleteId('');
                          }}
                          aria-label={`تعديل اسم ${video.title}`}
                          className="p-1.5 rounded text-zinc-400 hover:text-white hover:bg-white/5 cursor-pointer"
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>

                        {isConfirmDelete ? (
                          <button
                            type="button"
                            disabled={busyId === video.id}
                            onClick={() => deleteVideo(video.id)}
                            className="rounded bg-red-500/20 border border-red-500/40 px-2 py-1 text-[11px] font-medium text-red-300 hover:bg-red-500/30 cursor-pointer"
                          >
                            تأكيد الحذف
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(video.id)}
                            aria-label={`حذف ${video.title}`}
                            className="p-1.5 rounded text-zinc-400 hover:text-red-400 hover:bg-red-500/10 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Compact Table View */}
      {!loading && filteredVideos.length > 0 && viewMode === 'table' && (
        <div className="rounded-xl bg-[#11141B] border border-white/10 overflow-x-auto">
          <table className="w-full text-right border-collapse">
            <thead>
              <tr className="border-b border-white/10 text-xs font-medium text-zinc-400">
                <th className="py-3 px-4">الفيديو</th>
                <th className="py-3 px-4">المصدر</th>
                <th className="py-3 px-4">المعرف</th>
                <th className="py-3 px-4 text-left">الحجم</th>
                <th className="py-3 px-4 text-left">المشاهدات</th>
                <th className="py-3 px-4">نسخ الروابط</th>
                <th className="py-3 px-4 text-left">إجراءات</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10 text-sm">
              {filteredVideos.map((video) => (
                <tr key={video.id} className="hover:bg-white/[0.02] transition-colors">
                  <td className="py-3 px-4">
                    <button
                      type="button"
                      onClick={() => onOpenWatch(video.id)}
                      className="font-medium text-white hover:text-sky-400 transition-colors text-right cursor-pointer truncate max-w-[240px] block"
                    >
                      {video.title}
                    </button>
                  </td>
                  <td className="py-3 px-4 text-xs text-zinc-400">{providerLabel(video.storageProvider)}</td>
                  <td dir="ltr" className="py-3 px-4 font-mono text-xs text-zinc-400 text-right">{video.id}</td>
                  <td dir="ltr" className="py-3 px-4 text-left font-mono tabular-nums text-xs text-zinc-300">
                    {video.fileSize > 0 ? formatBytes(video.fileSize) : '—'}
                  </td>
                  <td className="py-3 px-4 text-left font-mono tabular-nums text-xs text-zinc-300">
                    {(video.views || 0).toLocaleString()}
                  </td>
                  <td className="py-3 px-4">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => copyText(`t_embed_${video.id}`, video.embedHtml)}
                        className="rounded border border-white/10 bg-[#181C26] px-2 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
                      >
                        {copiedId === `t_embed_${video.id}` ? 'تم النسخ' : 'كود التضمين'}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText(`t_player_${video.id}`, video.embedUrl)}
                        className="rounded border border-white/10 bg-[#181C26] px-2 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
                      >
                        {copiedId === `t_player_${video.id}` ? 'تم النسخ' : 'رابط المشغل'}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          copyText(`t_stream_${video.id}`, video.hlsManifestUrl || video.externalUrl || video.directStreamUrl)
                        }
                        className="rounded border border-white/10 bg-[#181C26] px-2 py-1 text-xs text-zinc-300 hover:text-white cursor-pointer"
                      >
                        {copiedId === `t_stream_${video.id}` ? 'تم النسخ' : 'البث'}
                      </button>
                    </div>
                  </td>
                  <td className="py-3 px-4 text-left">
                    <div className="inline-flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setShareVideo(video)}
                        className="text-xs text-sky-400 hover:text-sky-300 cursor-pointer"
                      >
                        الأكواد
                      </button>
                      <a
                        href={`/e/${video.id}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-zinc-400 hover:text-sky-400"
                      >
                        فتح المشغل
                      </a>
                      <button
                        type="button"
                        onClick={() => deleteVideo(video.id)}
                        className="text-xs text-zinc-400 hover:text-red-400 cursor-pointer"
                      >
                        حذف
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Lulustream Share Modal */}
      {shareVideo && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setShareVideo(null)}
        >
          <div
            className="w-full max-w-3xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setShareVideo(null)}
              aria-label="إغلاق نافذة المشاركة"
              className="absolute -top-10 left-0 inline-flex items-center gap-1.5 text-xs text-zinc-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>إغلاق</span>
            </button>
            <LulustreamShareCard
              video={shareVideo}
              onOpenWatch={(id) => {
                setShareVideo(null);
                onOpenWatch(id);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
}
