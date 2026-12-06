import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Clock, Edit3, Film, Pause, Play, Search, Sparkles } from 'lucide-react';
import {
  applyVideoAudioTrackLanguage,
  buildAudioGraphForElement,
  type StudioAudioGraph,
} from '../lib/audioEngine';
import type {
  AudioSettings,
  MediaSourceInfo,
  OriginalAudioLanguage,
  ViralClip,
  VisualShieldSettings,
} from '../types/opus';

interface ClipsGalleryProps {
  clips: ViralClip[];
  mediaSource: MediaSourceInfo;
  analysisSource: 'gemini' | 'smart-split-fallback';
  modelUsed?: string;
  notice?: string;
  audioSettings: AudioSettings;
  visualShield: VisualShieldSettings;
  originalAudioLanguage: OriginalAudioLanguage;
  onOpenClipEditor: (clipId: string) => void;
  onBackSetup: () => void;
}

function formatTimecode(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function ClipsGallery({
  clips,
  mediaSource,
  analysisSource,
  modelUsed,
  notice,
  audioSettings,
  visualShield,
  originalAudioLanguage,
  onOpenClipEditor,
  onBackSetup,
}: ClipsGalleryProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [playingClipId, setPlayingClipId] = useState<string | null>(null);
  const [streamErrored, setStreamErrored] = useState(false);
  const videoElementsRef = useRef<Record<string, HTMLVideoElement | null>>({});
  const activeGraphRef = useRef<StudioAudioGraph | null>(null);
  const activeVideoRef = useRef<HTMLVideoElement | null>(null);

  const playableVideoSrc =
    mediaSource.type === 'local'
      ? mediaSource.objectUrl
      : !streamErrored
        ? mediaSource.proxiedStreamUrl
        : undefined;
  const hasPlayableVideo = Boolean(playableVideoSrc);

  useEffect(() => {
    setStreamErrored(false);
  }, [mediaSource.objectUrl, mediaSource.proxiedStreamUrl]);

  const filteredClips = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return clips;
    return clips.filter(
      (c) =>
        c.title.toLowerCase().includes(q) ||
        c.hookSummary.toLowerCase().includes(q) ||
        c.keywords.some((k) => k.toLowerCase().includes(q)) ||
        c.segments.some((s) => s.text.toLowerCase().includes(q))
    );
  }, [clips, searchQuery]);

  // Clean up active audio graph on unmount
  useEffect(() => {
    return () => {
      Object.values(videoElementsRef.current).forEach((v) => {
        try {
          v?.pause();
        } catch {}
      });
      if (activeGraphRef.current) {
        activeGraphRef.current.dispose();
        activeGraphRef.current = null;
      }
    };
  }, []);

  // Sync audio boost & multi-audio track selection if playing
  useEffect(() => {
    if (activeVideoRef.current) {
      applyVideoAudioTrackLanguage(activeVideoRef.current, originalAudioLanguage);
      if (activeGraphRef.current) {
        activeGraphRef.current.resume().catch(() => {});
        activeGraphRef.current.applySettings(audioSettings, activeVideoRef.current);
      }
    }
  }, [audioSettings, originalAudioLanguage, playingClipId]);

  const handleToggleCardPlay = async (e: React.MouseEvent, clip: ViralClip) => {
    e.stopPropagation();

    if (!hasPlayableVideo) {
      setPlayingClipId((prev) => (prev === clip.id ? null : clip.id));
      return;
    }

    const targetVideo = videoElementsRef.current[clip.id];
    if (!targetVideo) return;

    // Pause if this clip is currently playing
    if (playingClipId === clip.id && !targetVideo.paused) {
      targetVideo.pause();
      setPlayingClipId(null);
      return;
    }

    // Pause all other cards cleanly
    Object.entries(videoElementsRef.current).forEach(([id, v]) => {
      if (id !== clip.id && v && !v.paused) {
        try {
          v.pause();
        } catch {}
      }
    });

    if (activeVideoRef.current !== targetVideo) {
      if (activeGraphRef.current) {
        activeGraphRef.current.dispose();
        activeGraphRef.current = null;
      }
      activeVideoRef.current = targetVideo;
      activeGraphRef.current = buildAudioGraphForElement(targetVideo);
    }

    applyVideoAudioTrackLanguage(targetVideo, originalAudioLanguage);
    await activeGraphRef.current!.resume().catch(() => {});
    activeGraphRef.current!.applySettings(audioSettings, targetVideo);

    if (targetVideo.currentTime < clip.startSec || targetVideo.currentTime >= clip.endSec) {
      targetVideo.currentTime = clip.startSec;
    }

    try {
      await targetVideo.play();
      setPlayingClipId(clip.id);
    } catch {
      setPlayingClipId(null);
    }
  };

  const ytLang = originalAudioLanguage === 'auto' ? 'en' : originalAudioLanguage;

  return (
    <div className="space-y-6">
      {/* Header Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-[#262932] pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display text-2xl font-extrabold text-white">
              المقاطع المستخرجة الجاهزة للتحرير
            </h1>
            <span className="text-xs text-zinc-400 tabular-nums">{clips.length} مقاطع</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-zinc-400">
            <span>{mediaSource.title}</span>
            <span aria-hidden="true">·</span>
            <span>
              {analysisSource === 'gemini'
                ? `تم التحليل بالذكاء الاصطناعي (${modelUsed || 'Gemini'})`
                : 'التقسيم الذكي التلقائي'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onBackSetup}
            className="inline-flex items-center gap-2 rounded-lg bg-[#16181D] hover:bg-[#262932] border border-[#262932] px-3.5 py-2 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>تعديل الإعدادات</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-[#C8FA32]/10 border border-[#C8FA32]/40 px-4 py-3 text-xs text-[#C8FA32] flex items-center gap-2.5 font-semibold">
          <Sparkles className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Search Bar */}
      <div className="relative max-w-md">
        <Search className="w-4 h-4 text-zinc-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="ابحث في العناوين أو الكلمات الإنجليزية..."
          className="w-full rounded-lg bg-[#16181D] border border-[#262932] pr-10 pl-3.5 py-2.5 text-sm text-white placeholder:text-zinc-500 focus:outline-none focus:border-[#C8FA32]"
        />
      </div>

      {/* Clips Grid */}
      {filteredClips.length === 0 ? (
        <div className="rounded-xl bg-[#16181D] border border-[#262932] p-10 text-center space-y-3">
          <Film className="w-8 h-8 text-zinc-500 mx-auto" />
          <p className="text-sm font-semibold text-white">لا توجد مقاطع مطابقة لبحثك</p>
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            className="rounded-lg bg-[#C8FA32] px-4 py-2 text-xs font-extrabold text-[#0E0F12] cursor-pointer"
          >
            عرض جميع المقاطع
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredClips.map((clip, idx) => {
            const clipDur = Math.max(1, Math.round(clip.endSec - clip.startSec));
            const isCardPlaying = playingClipId === clip.id;

            return (
              <div
                key={clip.id}
                onClick={() => onOpenClipEditor(clip.id)}
                className="rounded-xl bg-[#16181D] border border-[#262932] overflow-hidden flex flex-col justify-between transition-colors hover:border-[#C8FA32]/70 cursor-pointer"
              >
                {/* Top Visible Video Preview Strip */}
                <div className="relative h-52 bg-black border-b border-[#262932] overflow-hidden">
                  <div
                    className="w-full h-full transition-transform duration-150"
                    style={{
                      transform:
                        `${visualShield.mirrorHorizontal ? 'scaleX(-1)' : ''} ${
                          visualShield.microZoom ? 'scale(1.04)' : ''
                        }`.trim() || undefined,
                    }}
                  >
                    {hasPlayableVideo && playableVideoSrc ? (
                      <video
                        ref={(el) => {
                          videoElementsRef.current[clip.id] = el;
                        }}
                        src={playableVideoSrc}
                        crossOrigin={playableVideoSrc.startsWith('blob:') ? undefined : 'anonymous'}
                        playsInline
                        preload="auto"
                        muted={false}
                        onLoadedMetadata={(e) => {
                          const v = e.currentTarget;
                          applyVideoAudioTrackLanguage(v, originalAudioLanguage);
                          if (v.paused && Math.abs(v.currentTime - clip.startSec) > 0.2) {
                            v.currentTime = clip.startSec;
                          }
                        }}
                        onTimeUpdate={(e) => {
                          const v = e.currentTarget;
                          if (!v.paused && v.currentTime >= clip.endSec) {
                            v.currentTime = clip.startSec;
                          }
                        }}
                        onPause={() => {
                          setPlayingClipId((prev) => (prev === clip.id ? null : prev));
                        }}
                        onError={() => {
                          if (mediaSource.type === 'youtube') {
                            setStreamErrored(true);
                          }
                        }}
                        className="w-full h-full object-cover"
                      />
                    ) : isCardPlaying && mediaSource.youtubeId ? (
                      <iframe
                        src={`https://www.youtube-nocookie.com/embed/${mediaSource.youtubeId}?autoplay=1&hl=${encodeURIComponent(ytLang)}&cc_lang_pref=en&start=${Math.floor(clip.startSec)}&rel=0`}
                        title={clip.title}
                        allow="autoplay; encrypted-media; picture-in-picture"
                        allowFullScreen
                        className="w-full h-full border-0"
                      />
                    ) : mediaSource.thumbnailUrl ? (
                      <img
                        src={mediaSource.thumbnailUrl}
                        alt={clip.title}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : null}
                  </div>

                  <div className="absolute inset-0 bg-gradient-to-t from-[#0E0F12]/90 via-transparent to-black/30 pointer-events-none" />

                  {/* Play/Pause Button right on Card */}
                  {!(isCardPlaying && !hasPlayableVideo) && (
                    <button
                      type="button"
                      onClick={(e) => handleToggleCardPlay(e, clip)}
                      aria-label={isCardPlaying ? 'إيقاف المعاينة' : 'تشغيل المقطع'}
                      className={`absolute inset-0 m-auto w-11 h-11 rounded-full bg-[#C8FA32] hover:bg-[#d6ff52] text-[#0E0F12] flex items-center justify-center shadow-xl transition-all hover:scale-105 cursor-pointer z-10 ${
                        isCardPlaying ? 'opacity-80 hover:opacity-100' : 'opacity-100'
                      }`}
                    >
                      {isCardPlaying ? (
                        <Pause className="w-5 h-5" />
                      ) : (
                        <Play className="w-5 h-5 ml-0.5" />
                      )}
                    </button>
                  )}

                  <div className="absolute top-3 left-3 right-3 flex items-center justify-between gap-2 pointer-events-none" dir="ltr">
                    <span className="text-xs font-mono tabular-nums text-zinc-200 bg-black/80 px-2.5 py-1 rounded">
                      #{idx + 1} · {formatTimecode(clip.startSec)} – {formatTimecode(clip.endSec)}
                    </span>
                    <span className="text-xs font-mono tabular-nums font-extrabold text-[#0E0F12] bg-[#C8FA32] px-2.5 py-1 rounded">
                      {clip.viralScore}/100
                    </span>
                  </div>

                  <div className="absolute bottom-3 left-3 right-3 text-center pointer-events-none" dir="ltr">
                    <p className="font-extrabold text-sm text-white uppercase tracking-tight line-clamp-1 drop-shadow-[0_2px_2px_#000]">
                      {clip.segments[0]?.text || clip.title}
                    </p>
                  </div>
                </div>

                {/* Body */}
                <div className="p-4 space-y-3 flex-1 flex flex-col justify-between">
                  <div className="space-y-2.5">
                    <div dir="ltr" className="space-y-1.5">
                      <h3 className="text-sm font-bold text-white line-clamp-2">{clip.title}</h3>
                      <p className="text-xs text-zinc-400 line-clamp-2">{clip.hookSummary}</p>
                    </div>

                    {/* Detailed Viral Breakdown: Hook & Engagement */}
                    <div className="grid grid-cols-2 gap-2 pt-1 text-[11px] tabular-nums">
                      <div className="rounded-lg bg-[#0E0F12] border border-[#262932] px-2.5 py-1.5 flex items-center justify-between">
                        <span className="text-zinc-400">درجة الخطاف</span>
                        <span dir="ltr" className="font-mono font-bold text-[#C8FA32]">
                          {clip.hookScore}%
                        </span>
                      </div>
                      <div className="rounded-lg bg-[#0E0F12] border border-[#262932] px-2.5 py-1.5 flex items-center justify-between">
                        <span className="text-zinc-400">درجة التفاعل</span>
                        <span dir="ltr" className="font-mono font-bold text-white">
                          {clip.engagementScore}%
                        </span>
                      </div>
                    </div>

                    <div dir="ltr" className="flex items-center gap-2 text-[11px] text-zinc-500 tabular-nums">
                      <span className="inline-flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        {clipDur}s
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{clip.segments.length} caption lines</span>
                      {clip.keywords.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{clip.keywords.slice(0, 3).join(', ')}</span>
                        </>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      Object.values(videoElementsRef.current).forEach((v) => {
                        try {
                          v?.pause();
                        } catch {}
                      });
                      onOpenClipEditor(clip.id);
                    }}
                    className="w-full mt-2 rounded-lg bg-[#C8FA32] hover:bg-[#d6ff52] px-4 py-2.5 text-xs font-extrabold text-[#0E0F12] transition-colors cursor-pointer flex items-center justify-center gap-2"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>فتح في المحرر وتصدير الفيديو</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
