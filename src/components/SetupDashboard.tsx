import React, { useRef, useState } from 'react';
import {
  Check,
  Clock,
  Film,
  Hash,
  Link2,
  Loader2,
  MessageSquareText,
  Play,
  Plus,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import { createDemoVideoFile, readVideoMetadata } from '../lib/mediaExtractor';
import type {
  AudioSettings,
  CaptionTemplateId,
  ClipLengthOption,
  GenreOption,
  MediaSourceInfo,
  OutputQuality,
  ProcessingConfig,
  VisualShieldSettings,
} from '../types/opus';
import AudioShieldControls from './AudioShieldControls';
import OriginalAudioTrackSelector from './OriginalAudioTrackSelector';

interface SetupDashboardProps {
  mediaSource: MediaSourceInfo | null;
  onSelectMedia: (media: MediaSourceInfo) => void;
  config: ProcessingConfig;
  onChangeConfig: (next: ProcessingConfig) => void;
  audioSettings: AudioSettings;
  onChangeAudio: (next: AudioSettings) => void;
  visualShield: VisualShieldSettings;
  onChangeVisualShield: (next: VisualShieldSettings) => void;
  isProcessing: boolean;
  progressPercent: number;
  progressLabel: string;
  onStartExtraction: (overrideMedia?: MediaSourceInfo) => void;
}

const QUALITY_OPTIONS: Array<{ id: OutputQuality; label: string; sub: string }> = [
  { id: '720p', label: '720p', sub: 'معالجة فائقة السرعة' },
  { id: '1080p', label: '1080p HD', sub: 'الجودة المثالية للشورتس' },
  { id: '4k', label: '4K Ultra HD', sub: 'أعلى دقة وتفاصيل' },
];

const GENRE_OPTIONS: Array<{ id: GenreOption; label: string }> = [
  { id: 'auto', label: 'تلقائي ذكي' },
  { id: 'entertainment', label: 'ترفية وضحك' },
  { id: 'podcast', label: 'بودكاست وحوار' },
  { id: 'educational', label: 'تعليمي وشروحات' },
  { id: 'qa', label: 'أسئلة وأجوبة' },
];

const LENGTH_OPTIONS: Array<{ id: ClipLengthOption; label: string }> = [
  { id: 'auto', label: 'تلقائي (0-3 دقائق)' },
  { id: 'lt30', label: 'أقل من 30 ثانية' },
  { id: '30to60', label: '30-60 ثانية' },
  { id: '60to90', label: '60-90 ثانية' },
  { id: '180to300', label: '3-5 دقائق' },
  { id: '300to600', label: '5-10 دقائق (حد أقصى 10 دقايق)' },
];

const SUGGESTED_TOPIC_TAGS = ['ترفية وضحك', 'بودكاست', 'أسئلة', 'تحفيز ونجاح'];

const CAPTION_TEMPLATES: Array<{
  id: CaptionTemplateId;
  name: string;
  desc: string;
  sampleWords: Array<{ text: string; active?: boolean }>;
  containerClass: string;
  fontClass: string;
  activeClass: string;
}> = [
  {
    id: 'hormozi-bold',
    name: 'قالب هرموزي',
    desc: 'خط عريض مع إبراز الكلمة المنطوقة باللون الليموني',
    sampleWords: [{ text: 'WATCH' }, { text: 'THIS', active: true }, { text: 'NOW' }],
    containerClass: 'bg-black/60 px-2.5 py-1 rounded',
    fontClass: 'font-extrabold tracking-tight text-white drop-shadow-[0_2px_0_#000]',
    activeClass: 'text-[#C8FA32] scale-105',
  },
  {
    id: 'neon-glow',
    name: 'قالب نيون',
    desc: 'توهج نيون ساطع يلفت الانتباه في التمرير السريع',
    sampleWords: [{ text: 'VIRAL' }, { text: 'SECRET', active: true }, { text: 'CLIP' }],
    containerClass: 'bg-[#0E0F12]/90 px-2.5 py-1 rounded',
    fontClass: 'font-extrabold tracking-wide text-slate-100',
    activeClass: 'text-[#C8FA32] drop-shadow-[0_0_10px_rgba(200,250,50,0.85)]',
  },
  {
    id: 'classic-box',
    name: 'قالب كلاسيكي',
    desc: 'خلفية داكنة أنيقة تضمن وضوح النص الإنجليزي دائماً',
    sampleWords: [{ text: 'PURE' }, { text: 'VALUE', active: true }, { text: 'TODAY' }],
    containerClass: 'bg-black/95 px-3 py-1.5 rounded-lg border border-white/15',
    fontClass: 'font-bold tracking-normal text-white',
    activeClass: 'text-[#C8FA32]',
  },
  {
    id: 'impact-white',
    name: 'قالب عريض',
    desc: 'عنوان عريض بحواف سوداء سميكة وتفاعل فوري',
    sampleWords: [{ text: 'NEVER' }, { text: 'QUIT', active: true }, { text: 'FAST' }],
    containerClass: 'bg-zinc-900/75 px-2.5 py-1 rounded',
    fontClass: 'font-black uppercase tracking-tight text-white drop-shadow-[0_2px_2px_#000]',
    activeClass: 'text-[#FACC15]',
  },
];

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function SetupDashboard({
  mediaSource,
  onSelectMedia,
  config,
  onChangeConfig,
  audioSettings,
  onChangeAudio,
  visualShield,
  onChangeVisualShield,
  isProcessing,
  progressPercent,
  progressLabel,
  onStartExtraction,
}: SetupDashboardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [sourceTab, setSourceTab] = useState<'local' | 'youtube'>('local');
  const [youtubeInput, setYoutubeInput] = useState('');
  const [tagInput, setTagInput] = useState('');
  const [loadingSource, setLoadingSource] = useState(false);
  const [sourceError, setSourceError] = useState('');
  const [helperToast, setHelperToast] = useState('');
  const [dragActive, setDragActive] = useState(false);

  const extractYouTubeIdClient = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
      const u = new URL(normalized);
      const host = u.hostname.toLowerCase();
      let candidate: string | null = null;
      if (host === 'youtu.be') {
        candidate = u.pathname.replace(/^\/+/, '').split('/')[0] || null;
      } else if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
        if (u.pathname === '/watch') candidate = u.searchParams.get('v');
        else if (u.pathname.startsWith('/shorts/')) candidate = u.pathname.slice('/shorts/'.length).split('/')[0] || null;
        else if (u.pathname.startsWith('/embed/')) candidate = u.pathname.slice('/embed/'.length).split('/')[0] || null;
        else if (u.pathname.startsWith('/live/')) candidate = u.pathname.slice('/live/'.length).split('/')[0] || null;
      }
      return candidate && /^[a-zA-Z0-9_-]{11}$/.test(candidate) ? candidate : null;
    } catch {
      return null;
    }
  };

  const resolveUrlToMedia = async (rawUrl: string): Promise<MediaSourceInfo | null> => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return null;
    const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const ytId = extractYouTubeIdClient(normalized);
    const hl = config.originalAudioLanguage === 'auto' ? 'en' : config.originalAudioLanguage;

    if (ytId) {
      let title = `YouTube Video (${ytId})`;
      let watchUrl = `https://www.youtube.com/watch?v=${ytId}&hl=${encodeURIComponent(hl)}`;
      let thumbnailUrl = `https://i.ytimg.com/vi/${ytId}/hqdefault.jpg`;
      let durationSec = 900;
      let proxiedStreamUrl: string | undefined = undefined;
      try {
        const controller = new AbortController();
        const tid = window.setTimeout(() => controller.abort(), 9000);
        const resp = await fetch(
          `/api/opus/youtube-oembed?url=${encodeURIComponent(normalized)}&hl=${encodeURIComponent(hl)}`,
          { signal: controller.signal }
        );
        window.clearTimeout(tid);
        if (resp.ok) {
          const data = await resp.json();
          if (data?.title) title = data.title;
          if (data?.watchUrl) watchUrl = data.watchUrl;
          if (data?.thumbnailUrl) thumbnailUrl = data.thumbnailUrl;
          if (typeof data?.durationSec === 'number' && data.durationSec > 5) {
            durationSec = data.durationSec;
          }
          if (typeof data?.proxiedStreamUrl === 'string' && data.proxiedStreamUrl) {
            proxiedStreamUrl = data.proxiedStreamUrl;
          }
        }
      } catch {}

      return {
        type: 'youtube',
        title,
        durationSec,
        width: 1280,
        height: 720,
        youtubeUrl: watchUrl,
        youtubeId: ytId,
        thumbnailUrl,
        proxiedStreamUrl,
      };
    }

    // Direct video URL fallback
    try {
      const parsed = new URL(normalized);
      const pathTitle = parsed.pathname.split('/').pop()?.replace(/\.[^/.]+$/, '') || 'Remote Video';
      return {
        type: 'local',
        title: pathTitle,
        durationSec: 600,
        width: 1280,
        height: 720,
        objectUrl: normalized,
      };
    } catch {
      return null;
    }
  };

  const handleFileSelected = async (file: File): Promise<MediaSourceInfo | null> => {
    setSourceError('');
    setHelperToast('');
    setLoadingSource(true);
    try {
      const objectUrl = URL.createObjectURL(file);
      const meta = await readVideoMetadata(objectUrl);
      const nextMedia: MediaSourceInfo = {
        type: 'local',
        title: file.name.replace(/\.[^/.]+$/, ''),
        durationSec: meta.durationSec,
        width: meta.width,
        height: meta.height,
        objectUrl,
        file,
        thumbnailUrl: meta.thumbnailDataUrl,
      };
      onSelectMedia(nextMedia);
      return nextMedia;
    } catch (err: any) {
      setSourceError(err?.message || 'تعذر قراءة ملف الفيديو المختار.');
      return null;
    } finally {
      setLoadingSource(false);
    }
  };

  const handleLoadSampleVideo = async (): Promise<MediaSourceInfo | null> => {
    setSourceError('');
    setLoadingSource(true);
    try {
      const demoFile = await createDemoVideoFile();
      return await handleFileSelected(demoFile);
    } catch (err: any) {
      setSourceError(err?.message || 'تعذر إنشاء الفيديو التجريبي.');
      setLoadingSource(false);
      return null;
    }
  };

  const handleYouTubeConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setSourceError('');
    setHelperToast('');
    if (!youtubeInput.trim()) {
      setSourceError('يرجى إدخال رابط فيديو يوتيوب أو رابط مباشر.');
      return;
    }
    setLoadingSource(true);
    try {
      const resolved = await resolveUrlToMedia(youtubeInput);
      if (!resolved) {
        setSourceError('الرابط غير صالح، يرجى التحقق من رابط الفيديو.');
        return;
      }
      onSelectMedia(resolved);
    } catch {
      setSourceError('تعذر الاتصال بخدمة جلب بيانات الفيديو.');
    } finally {
      setLoadingSource(false);
    }
  };

  const handleOneClickExtract = async () => {
    if (isProcessing || loadingSource) return;
    setSourceError('');
    setHelperToast('');

    // 1. If a YouTube/video URL is typed or pasted in the field, resolve it immediately
    if (youtubeInput.trim().length > 0 && (sourceTab === 'youtube' || !mediaSource)) {
      setLoadingSource(true);
      const resolved = await resolveUrlToMedia(youtubeInput);
      setLoadingSource(false);
      if (resolved) {
        onSelectMedia(resolved);
        onStartExtraction(resolved);
        return;
      }
    }

    // 2. If mediaSource (uploaded local file, sample video, or fetched YouTube) is already ready
    if (mediaSource) {
      onStartExtraction(mediaSource);
      return;
    }

    // 3. Input is empty -> show helpful Arabic prompt toast and auto-load playable sample video
    setHelperToast('لم يتم اختيار فيديو بعد — تم تحميل فيديو استوديو تجريبي تلقائياً للبدء فوراً!');
    const sampleMedia = await handleLoadSampleVideo();
    if (sampleMedia) {
      onStartExtraction(sampleMedia);
    }
  };

  const addKeywordTag = (rawTag: string) => {
    const clean = rawTag.trim();
    if (!clean) return;
    if (config.keywordsTags.includes(clean)) {
      setTagInput('');
      return;
    }
    const nextTags = [...config.keywordsTags, clean];
    onChangeConfig({
      ...config,
      keywordsTags: nextTags,
      keywordsFilter: nextTags.join(', '),
    });
    setTagInput('');
  };

  const removeKeywordTag = (tagToRemove: string) => {
    const nextTags = config.keywordsTags.filter((t) => t !== tagToRemove);
    onChangeConfig({
      ...config,
      keywordsTags: nextTags,
      keywordsFilter: nextTags.join(', '),
    });
  };

  return (
    <div className="space-y-8">
      {/* Hero Banner */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-[#262932] pb-6">
        <div className="space-y-2">
          <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-white tracking-tight">
            حوّل الفيديوهات الطويلة إلى مقاطع انتشار سريعة بضغطة واحدة
          </h1>
          <p className="text-sm text-zinc-400 max-w-2xl leading-relaxed">
            استخرج مقاطع قصيرة أو طويلة حتى 10 دقائق مع ترجمة إنجليزية متحركة كلمة بكلمة، تضخيم صوت الاستوديو، وحماية حقوق النشر.
          </p>
        </div>
        <button
          type="button"
          onClick={handleLoadSampleVideo}
          disabled={loadingSource || isProcessing}
          className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#16181D] hover:bg-[#262932] border border-[#262932] px-4 py-2.5 text-xs font-bold text-[#C8FA32] transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          {loadingSource ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
          <span>تجربة فيديو استوديو جاهز</span>
        </button>
      </div>

      {/* Main Two-Column Setup Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Right/Primary Column in RTL (7 cols) */}
        <div className="lg:col-span-7 space-y-5">
          {/* 1. Video Source */}
          <section className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-4">
            <div className="flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2">
                <Film className="w-4 h-4 text-[#C8FA32]" />
                <h2 className="text-sm font-bold text-white">مصدر الفيديو</h2>
              </div>
              <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0E0F12] border border-[#262932]">
                <button
                  type="button"
                  onClick={() => setSourceTab('local')}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    sourceTab === 'local'
                      ? 'bg-[#C8FA32] text-[#0E0F12]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  رفع ملف من الجهاز
                </button>
                <button
                  type="button"
                  onClick={() => setSourceTab('youtube')}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    sourceTab === 'youtube'
                      ? 'bg-[#C8FA32] text-[#0E0F12]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  رابط يوتيوب
                </button>
              </div>
            </div>

            {sourceTab === 'local' ? (
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) handleFileSelected(f);
                }}
                onClick={() => fileInputRef.current?.click()}
                className={`rounded-xl border border-dashed p-6 text-center transition-colors cursor-pointer ${
                  dragActive
                    ? 'border-[#C8FA32] bg-[#C8FA32]/10'
                    : 'border-[#262932] bg-[#0E0F12] hover:border-[#C8FA32]/60'
                }`}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFileSelected(f);
                  }}
                />
                <Upload className="w-8 h-8 text-[#C8FA32] mx-auto mb-2.5" />
                <p className="text-sm font-bold text-white">
                  اسحب ملف الفيديو وأفلته هنا أو اضغط لاختيار ملف (.mp4, .mov, .webm)
                </p>
                <p className="mt-1 text-xs text-zinc-400">
                  يتم استخراج الصوت المضغوط وإطار واحد كل 10 ثوانٍ محلياً لمنع أي انقطاع أو تأخير
                </p>
              </div>
            ) : (
              <form onSubmit={handleYouTubeConnect} className="flex flex-col sm:flex-row gap-2.5">
                <div className="relative flex-1">
                  <Link2 className="w-4 h-4 text-zinc-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    dir="ltr"
                    value={youtubeInput}
                    onChange={(e) => {
                      setYoutubeInput(e.target.value);
                      setSourceError('');
                      setHelperToast('');
                    }}
                    placeholder="https://www.youtube.com/watch?v=..."
                    className="w-full rounded-lg bg-[#0E0F12] border border-[#262932] pr-10 pl-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#C8FA32]"
                  />
                </div>
                <button
                  type="submit"
                  disabled={loadingSource}
                  className="rounded-lg bg-[#C8FA32] hover:bg-[#d6ff52] px-4 py-2.5 text-xs font-extrabold text-[#0E0F12] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  {loadingSource ? 'جاري الجلب...' : 'جلب بيانات الفيديو'}
                </button>
              </form>
            )}

            {sourceError && (
              <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">
                {sourceError}
              </p>
            )}

            {mediaSource && (
              <div className="flex items-center gap-3.5 rounded-lg bg-[#0E0F12] border border-[#C8FA32]/40 p-3">
                {mediaSource.thumbnailUrl ? (
                  <img
                    src={mediaSource.thumbnailUrl}
                    alt={mediaSource.title}
                    referrerPolicy="no-referrer"
                    className="w-24 h-14 object-cover rounded-md border border-[#262932] shrink-0"
                  />
                ) : (
                  <div className="w-24 h-14 rounded-md bg-zinc-900 border border-[#262932] flex items-center justify-center shrink-0">
                    <Film className="w-5 h-5 text-zinc-500" />
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Check className="w-3.5 h-3.5 text-[#C8FA32] shrink-0" />
                    <p className="text-xs font-bold text-white truncate">{mediaSource.title}</p>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-zinc-400 tabular-nums">
                    <span>{mediaSource.type === 'local' ? 'ملف محلي جاهز' : 'رابط يوتيوب'}</span>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr">{formatDuration(mediaSource.durationSec)}</span>
                    <span aria-hidden="true">·</span>
                    <span dir="ltr">
                      {mediaSource.width}×{mediaSource.height}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </section>

          {/* 2. Pre-Processing Configuration Panel */}
          <section className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-5">
            {/* Output Quality */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-white">جودة التصدير</label>
              <div className="grid grid-cols-3 gap-2.5">
                {QUALITY_OPTIONS.map((opt) => {
                  const active = config.quality === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => onChangeConfig({ ...config, quality: opt.id })}
                      className={`rounded-lg border px-3 py-2.5 text-right transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#C8FA32]/12 border-[#C8FA32] text-white'
                          : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-zinc-500'
                      }`}
                    >
                      <div dir="ltr" className="text-xs font-bold font-mono text-right flex items-center justify-between">
                        <span>{opt.label}</span>
                        {active && <Check className="w-3.5 h-3.5 text-[#C8FA32]" />}
                      </div>
                      <div className="text-[11px] text-zinc-400 mt-0.5">{opt.sub}</div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Preferred Clip Length (Up to 10 minutes) */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-white flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#C8FA32]" />
                <span>مدة المقطع المفضلة</span>
              </label>
              <div className="flex flex-wrap gap-2">
                {LENGTH_OPTIONS.map((len) => {
                  const active = config.clipLength === len.id;
                  return (
                    <button
                      key={len.id}
                      type="button"
                      onClick={() => onChangeConfig({ ...config, clipLength: len.id })}
                      className={`px-3.5 py-2 rounded-lg text-xs font-bold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#C8FA32] text-[#0E0F12] border-[#C8FA32]'
                          : 'bg-[#0E0F12] text-zinc-300 border-[#262932] hover:border-zinc-500'
                      }`}
                    >
                      {len.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Genre / Mood */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-white">تصنيف المحتوى</label>
              <div className="flex flex-wrap gap-2">
                {GENRE_OPTIONS.map((g) => {
                  const active = config.genre === g.id;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      onClick={() => onChangeConfig({ ...config, genre: g.id })}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                        active
                          ? 'bg-[#C8FA32]/15 text-[#C8FA32] border-[#C8FA32]'
                          : 'bg-[#0E0F12] text-zinc-300 border-[#262932] hover:border-zinc-500'
                      }`}
                    >
                      {g.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Keyword & Topic Filter with + إضافة */}
            <div className="space-y-2.5">
              <label className="block text-xs font-bold text-white flex items-center gap-1.5">
                <Hash className="w-3.5 h-3.5 text-[#C8FA32]" />
                <span>تصفية بالكلمات المفتاحية والمواضيع</span>
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addKeywordTag(tagInput);
                    }
                  }}
                  placeholder="أضف موضوعاً أو كلمة مفتاحية مثل: ترفية وضحك، بودكاست..."
                  className="flex-1 rounded-lg bg-[#0E0F12] border border-[#262932] px-3.5 py-2 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#C8FA32]"
                />
                <button
                  type="button"
                  onClick={() => addKeywordTag(tagInput)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#C8FA32] hover:bg-[#d6ff52] px-4 py-2 text-xs font-extrabold text-[#0E0F12] transition-colors cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>إضافة</span>
                </button>
              </div>

              {/* Quick Suggestions & Active Tags */}
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {SUGGESTED_TOPIC_TAGS.map((suggested) => {
                  const isAdded = config.keywordsTags.includes(suggested);
                  return (
                    <button
                      key={suggested}
                      type="button"
                      onClick={() =>
                        isAdded ? removeKeywordTag(suggested) : addKeywordTag(suggested)
                      }
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
                        isAdded
                          ? 'bg-[#C8FA32]/15 border-[#C8FA32] text-[#C8FA32]'
                          : 'bg-[#0E0F12] border-[#262932] text-zinc-400 hover:text-white'
                      }`}
                    >
                      <span># {suggested}</span>
                      {isAdded && <X className="w-3 h-3" />}
                    </button>
                  );
                })}
                {config.keywordsTags
                  .filter((t) => !SUGGESTED_TOPIC_TAGS.includes(t))
                  .map((customTag) => (
                    <button
                      key={customTag}
                      type="button"
                      onClick={() => removeKeywordTag(customTag)}
                      className="inline-flex items-center gap-1.5 rounded-lg border bg-[#C8FA32]/15 border-[#C8FA32] text-[#C8FA32] px-2.5 py-1 text-xs font-medium cursor-pointer"
                    >
                      <span># {customTag}</span>
                      <X className="w-3 h-3" />
                    </button>
                  ))}
              </div>
            </div>

            {/* Custom AI Prompt */}
            <div className="space-y-2">
              <label className="block text-xs font-bold text-white flex items-center gap-1.5">
                <MessageSquareText className="w-3.5 h-3.5 text-[#C8FA32]" />
                <span>تعليمات مخصصة للذكاء الاصطناعي - اختياري</span>
              </label>
              <textarea
                rows={3}
                value={config.customPrompt}
                onChange={(e) => onChangeConfig({ ...config, customPrompt: e.target.value })}
                placeholder="اكتب ما تبحث عنه في الفيديو... مثلاً: ركز على اللحظات المضحكة، أو الأسئلة المحرجة، أو حديث الضيف عن النجاح"
                className="w-full rounded-lg bg-[#0E0F12] border border-[#262932] px-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#C8FA32] resize-none"
              />
            </div>

            {/* 2x2 Interactive Caption Template Cards */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-white">
                  معاينة واختيار قالب الترجمة التفاعلية
                </label>
                <span className="text-[11px] text-[#C8FA32]">ترجمة إنجليزية حصرية داخل الفيديو</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {CAPTION_TEMPLATES.map((tpl) => {
                  const active = config.captionTemplate === tpl.id;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => onChangeConfig({ ...config, captionTemplate: tpl.id })}
                      className={`relative text-right rounded-xl border p-3.5 transition-colors cursor-pointer ${
                        active
                          ? 'bg-[#0E0F12] border-[#C8FA32]'
                          : 'bg-[#0E0F12] border-[#262932] hover:border-zinc-500'
                      }`}
                    >
                      {active && (
                        <span className="absolute top-2.5 left-2.5 w-5 h-5 rounded-full bg-[#C8FA32] text-[#0E0F12] flex items-center justify-center">
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </span>
                      )}

                      {/* Live English Caption Visual Preview */}
                      <div
                        dir="ltr"
                        className="h-14 rounded-lg bg-gradient-to-br from-[#16181D] via-[#0E0F12] to-black border border-[#262932] flex items-center justify-center mb-2.5 px-2"
                      >
                        <div className={`flex items-center gap-1.5 text-base ${tpl.containerClass} ${tpl.fontClass}`}>
                          {tpl.sampleWords.map((w, idx) => (
                            <span key={idx} className={w.active ? tpl.activeClass : ''}>
                              {w.text}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div className="text-xs font-extrabold text-white">{tpl.name}</div>
                      <p className="mt-1 text-[11px] text-zinc-400 leading-relaxed">{tpl.desc}</p>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>
        </div>

        {/* Left Column in RTL (5 cols): Original Audio Language + Studio Audio Booster + Large Lime CTA */}
        <div className="lg:col-span-5 space-y-5 lg:sticky lg:top-20">
          <section className="rounded-xl bg-[#16181D] border border-[#262932] p-5">
            <OriginalAudioTrackSelector
              value={config.originalAudioLanguage}
              onChange={(lang) => onChangeConfig({ ...config, originalAudioLanguage: lang })}
            />
          </section>

          <section className="rounded-xl bg-[#16181D] border border-[#262932] p-5">
            <AudioShieldControls
              audioSettings={audioSettings}
              onChangeAudio={onChangeAudio}
              visualShield={visualShield}
              onChangeVisualShield={onChangeVisualShield}
              compact={true}
            />
          </section>

          <section className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-3.5">
            {helperToast && (
              <div className="rounded-lg bg-[#C8FA32]/12 border border-[#C8FA32]/40 px-3 py-2 text-xs font-semibold text-[#C8FA32]">
                {helperToast}
              </div>
            )}

            {isProcessing ? (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-white font-semibold flex items-center gap-2">
                    <Loader2 className="w-4 h-4 text-[#C8FA32] animate-spin" />
                    {progressLabel || 'جاري المعالجة...'}
                  </span>
                  <span dir="ltr" className="font-mono tabular-nums text-[#C8FA32] font-bold">
                    {progressPercent}%
                  </span>
                </div>
                <div className="h-2.5 rounded-full bg-[#0E0F12] overflow-hidden border border-[#262932]">
                  <div
                    className="h-full bg-[#C8FA32] transition-all duration-300"
                    style={{ width: `${Math.max(4, progressPercent)}%` }}
                  />
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={loadingSource}
                onClick={handleOneClickExtract}
                className="w-full rounded-xl bg-[#C8FA32] hover:bg-[#d6ff52] disabled:opacity-70 px-5 py-4 text-sm font-extrabold text-[#0E0F12] transition-colors cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-[#C8FA32]/10"
              >
                {loadingSource ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري تجهيز الفيديو...</span>
                  </>
                ) : (
                  <>
                    <Sparkles className="w-4 h-4" />
                    <span>✨ استخراج المقاطع بضغطة واحدة</span>
                  </>
                )}
              </button>
            )}

            <p className="text-[11px] text-zinc-400 text-center leading-relaxed">
              {mediaSource || youtubeInput.trim().length > 0
                ? 'جاهز للمعالجة الفورية واستخراج المقاطع بالترجمة الإنجليزية وتضخيم الصوت.'
                : 'ارفع فيديو أو الصق رابطاً أو اضغط الزر مباشرة لتحميل فيديو الاستوديو التجريبي تلقائياً.'}
            </p>
          </section>
        </div>
      </div>

      {/* Bottom 3 Numbered Feature Cards */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
        <div className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-1.5">
          <h3 className="text-sm font-extrabold text-white">
            01. إعدادات معالجة متكاملة - تحكم كامل قبل القص
          </h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            حدد جودة الإخراج حتى 4K ومدة المقطع حتى 10 دقائق والكلمات المفتاحية وقالب الترجمة قبل بدء التحليل.
          </p>
        </div>

        <div className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-1.5">
          <h3 className="text-sm font-extrabold text-white">
            02. تقييم انتشار تفصيلي - درجات الخطاف والتفاعل
          </h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            ترتيب ذكي للمقاطع حسب قوة البداية (Hook) والتفاعل المتوقع لمساعدتك على نشر أفضل اللقطات أولاً.
          </p>
        </div>

        <div className="rounded-xl bg-[#16181D] border border-[#262932] p-5 space-y-1.5">
          <h3 className="text-sm font-extrabold text-white">
            03. استوديو تعديل احترافي
          </h3>
          <p className="text-xs text-zinc-400 leading-relaxed">
            حرر النص الإنجليزي كلمة بكلمة، بدّل نسب العرض، واضبط تضخيم الصوت وحماية الحقوق قبل تصدير MP4 النهائي.
          </p>
        </div>
      </section>
    </div>
  );
}
