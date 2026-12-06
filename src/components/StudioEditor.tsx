import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Download,
  FlipHorizontal2,
  Loader2,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Type as TypeIcon,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  applyVideoAudioTrackLanguage,
  buildAudioGraphForElement,
  type StudioAudioGraph,
} from '../lib/audioEngine';
import { CAPTION_TEMPLATE_DEFAULTS, rebuildSegmentWords } from '../lib/smartSplitFallback';
import { exportClipToMp4 } from '../lib/videoExporter';
import type {
  AspectRatio,
  AudioSettings,
  CaptionFontFamily,
  CaptionStyleSettings,
  CaptionTemplateId,
  MediaSourceInfo,
  OriginalAudioLanguage,
  OutputQuality,
  TranscriptSegment,
  ViralClip,
  VisualShieldSettings,
} from '../types/opus';
import AudioShieldControls from './AudioShieldControls';
import EnglishCaptionOverlay from './EnglishCaptionOverlay';
import OriginalAudioTrackSelector from './OriginalAudioTrackSelector';

interface StudioEditorProps {
  clip: ViralClip;
  allClips: ViralClip[];
  autoPlay?: boolean;
  onSelectClip: (clipId: string) => void;
  onUpdateClip: (updated: ViralClip) => void;
  mediaSource: MediaSourceInfo;
  aspectRatio: AspectRatio;
  onChangeAspectRatio: (ratio: AspectRatio) => void;
  quality: OutputQuality;
  captionStyle: CaptionStyleSettings;
  onChangeCaptionStyle: (next: CaptionStyleSettings) => void;
  audioSettings: AudioSettings;
  onChangeAudio: (next: AudioSettings) => void;
  visualShield: VisualShieldSettings;
  onChangeVisualShield: (next: VisualShieldSettings) => void;
  originalAudioLanguage: OriginalAudioLanguage;
  onChangeAudioLanguage: (lang: OriginalAudioLanguage) => void;
  onBackGallery: () => void;
}

function formatClock(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenths = Math.floor((sec % 1) * 10);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${tenths}`;
}

export default function StudioEditor({
  clip,
  allClips,
  autoPlay = true,
  onSelectClip,
  onUpdateClip,
  mediaSource,
  aspectRatio,
  onChangeAspectRatio,
  quality,
  captionStyle,
  onChangeCaptionStyle,
  audioSettings,
  onChangeAudio,
  visualShield,
  onChangeVisualShield,
  originalAudioLanguage,
  onChangeAudioLanguage,
  onBackGallery,
}: StudioEditorProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const audioGraphRef = useRef<StudioAudioGraph | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(clip.startSec);
  const [vuLevel, setVuLevel] = useState(0);
  const [editingSegmentId, setEditingSegmentId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [rightTab, setRightTab] = useState<'captions' | 'audio'>('audio');

  const [isExporting, setIsExporting] = useState(false);
  const [exportProgress, setExportProgress] = useState(0);
  const [exportStatus, setExportStatus] = useState('');
  const [exportNotice, setExportNotice] = useState('');
  const [streamErrored, setStreamErrored] = useState(false);
  const [resolvedProxyUrl, setResolvedProxyUrl] = useState<string | undefined>(
    mediaSource.proxiedStreamUrl
  );

  const playableVideoSrc =
    mediaSource.type === 'local'
      ? mediaSource.objectUrl
      : !streamErrored
        ? resolvedProxyUrl || mediaSource.proxiedStreamUrl
        : undefined;
  const hasPlayableVideo = Boolean(playableVideoSrc);

  useEffect(() => {
    setStreamErrored(false);
    setResolvedProxyUrl(mediaSource.proxiedStreamUrl);
  }, [mediaSource.objectUrl, mediaSource.proxiedStreamUrl, mediaSource.youtubeId]);

  // Hydrate proxied MP4 stream lazily if YouTube video opened without proxiedStreamUrl
  useEffect(() => {
    if (mediaSource.type !== 'youtube' || !mediaSource.youtubeId || resolvedProxyUrl) return;
    let cancelled = false;
    const hl = originalAudioLanguage === 'auto' ? 'en' : originalAudioLanguage;
    const ytWatch = `https://www.youtube.com/watch?v=${mediaSource.youtubeId}`;
    fetch(
      `/api/opus/youtube-oembed?url=${encodeURIComponent(ytWatch)}&hl=${encodeURIComponent(hl)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.proxiedStreamUrl) {
          setResolvedProxyUrl(data.proxiedStreamUrl);
          setStreamErrored(false);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [mediaSource.type, mediaSource.youtubeId, resolvedProxyUrl, originalAudioLanguage]);

  const clipRef = useRef(clip);
  const audioSettingsRef = useRef(audioSettings);
  const originalLangRef = useRef(originalAudioLanguage);
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTime);
  const lastUiSyncRef = useRef(0);

  clipRef.current = clip;
  audioSettingsRef.current = audioSettings;
  originalLangRef.current = originalAudioLanguage;
  isPlayingRef.current = isPlaying;

  // Attach Web Audio API graph once per <video> element and dispose on unmount
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !hasPlayableVideo) return;

    const graph = buildAudioGraphForElement(v);
    audioGraphRef.current = graph;
    graph.applySettings(audioSettingsRef.current, v);
    applyVideoAudioTrackLanguage(v, originalLangRef.current);

    return () => {
      try {
        v.pause();
      } catch {}
      if (audioGraphRef.current) {
        audioGraphRef.current.dispose();
        audioGraphRef.current = null;
      }
    };
  }, [hasPlayableVideo, playableVideoSrc]);

  // Apply Web Audio settings & multi-audio track selection live (resumes AudioContext on every slider change)
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !hasPlayableVideo) return;
    if (!audioGraphRef.current) {
      audioGraphRef.current = buildAudioGraphForElement(v);
    }
    audioGraphRef.current.resume().catch(() => {});
    audioGraphRef.current.applySettings(audioSettings, v);
    applyVideoAudioTrackLanguage(v, originalAudioLanguage);
  }, [audioSettings, originalAudioLanguage, hasPlayableVideo]);

  // Auto-seek to clip.startSec & auto-play smoothly when opening or switching clips
  useEffect(() => {
    currentTimeRef.current = clip.startSec;
    setCurrentTime(clip.startSec);

    if (!hasPlayableVideo) {
      setIsPlaying(autoPlay);
      return;
    }

    const v = videoRef.current;
    if (!v) return;

    let cancelled = false;

    const startClipPlayback = async () => {
      if (cancelled) return;
      try {
        applyVideoAudioTrackLanguage(v, originalLangRef.current);
        if (Math.abs(v.currentTime - clip.startSec) > 0.15) {
          v.currentTime = clip.startSec;
        }
        if (!audioGraphRef.current) {
          audioGraphRef.current = buildAudioGraphForElement(v);
        }
        audioGraphRef.current.applySettings(audioSettingsRef.current, v);

        if (autoPlay) {
          await audioGraphRef.current.resume().catch(() => {});
          await v.play();
          if (!cancelled) setIsPlaying(true);
        } else {
          v.pause();
          if (!cancelled) setIsPlaying(false);
        }
      } catch {
        if (!cancelled) setIsPlaying(false);
      }
    };

    if (v.readyState >= 1) {
      startClipPlayback();
    } else {
      const onReady = () => startClipPlayback();
      v.addEventListener('loadedmetadata', onReady, { once: true });
      return () => {
        cancelled = true;
        v.removeEventListener('loadedmetadata', onReady);
      };
    }

    return () => {
      cancelled = true;
    };
  }, [clip.id, clip.startSec, autoPlay, hasPlayableVideo, playableVideoSrc]);

  // Smooth playhead + VU meter loop (also loops clip seamlessly between startSec & endSec)
  useEffect(() => {
    let rafId = 0;

    const tick = (nowMs: number) => {
      const video = videoRef.current;
      const activeClip = clipRef.current;

      if (hasPlayableVideo && video) {
        let t = video.currentTime;
        if (!video.paused && t >= activeClip.endSec) {
          video.currentTime = activeClip.startSec;
          t = activeClip.startSec;
        }
        currentTimeRef.current = t;
      }

      if (nowMs - lastUiSyncRef.current > 45) {
        lastUiSyncRef.current = nowMs;
        setCurrentTime(currentTimeRef.current);
        if (audioGraphRef.current && isPlayingRef.current) {
          setVuLevel(audioGraphRef.current.getLevel());
        } else if (!isPlayingRef.current) {
          setVuLevel((prev) => (prev > 0.02 ? prev * 0.8 : 0));
        }
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [hasPlayableVideo]);

  // Clock advancement for YouTube iframe fallback mode so caption overlay stays synced
  useEffect(() => {
    if (hasPlayableVideo || !isPlaying) return;
    const interval = window.setInterval(() => {
      const next = currentTimeRef.current + 0.05 * audioSettingsRef.current.speed;
      const activeClip = clipRef.current;
      const wrapped = next >= activeClip.endSec ? activeClip.startSec : next;
      currentTimeRef.current = wrapped;
      setCurrentTime(wrapped);
    }, 50);
    return () => window.clearInterval(interval);
  }, [isPlaying, hasPlayableVideo]);

  const togglePlay = useCallback(async () => {
    if (!hasPlayableVideo) {
      setIsPlaying((p) => !p);
      return;
    }
    const video = videoRef.current;
    if (!video) return;

    if (!audioGraphRef.current) {
      audioGraphRef.current = buildAudioGraphForElement(video);
    }
    await audioGraphRef.current.resume().catch(() => {});
    audioGraphRef.current.applySettings(audioSettingsRef.current, video);
    applyVideoAudioTrackLanguage(video, originalLangRef.current);

    if (video.paused) {
      if (video.currentTime < clipRef.current.startSec || video.currentTime >= clipRef.current.endSec) {
        video.currentTime = clipRef.current.startSec;
        currentTimeRef.current = clipRef.current.startSec;
        setCurrentTime(clipRef.current.startSec);
      }
      await video.play();
      setIsPlaying(true);
    } else {
      video.pause();
      setIsPlaying(false);
    }
  }, [hasPlayableVideo]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const activeClip = clipRef.current;
      const clamped = Math.max(activeClip.startSec, Math.min(activeClip.endSec, targetSec));
      currentTimeRef.current = clamped;
      setCurrentTime(clamped);
      if (videoRef.current && hasPlayableVideo) {
        videoRef.current.currentTime = clamped;
      }
    },
    [hasPlayableVideo]
  );

  // Left Column Transcript Editing Handlers
  const handleStartEditSegment = (seg: TranscriptSegment) => {
    setEditingSegmentId(seg.id);
    setEditingText(seg.text);
  };

  const handleSaveEditSegment = (segId: string) => {
    const nextSegments = clip.segments.map((seg) =>
      seg.id === segId ? rebuildSegmentWords(seg, editingText) : seg
    );
    onUpdateClip({ ...clip, segments: nextSegments });
    setEditingSegmentId(null);
  };

  const handleDeleteSegment = (segId: string) => {
    if (clip.segments.length <= 1) return;
    onUpdateClip({
      ...clip,
      segments: clip.segments.filter((s) => s.id !== segId),
    });
  };

  const handleToggleWordKeyword = (segId: string, wordId: string) => {
    const nextSegments = clip.segments.map((seg) => {
      if (seg.id !== segId) return seg;
      return {
        ...seg,
        words: seg.words.map((w) =>
          w.id === wordId ? { ...w, isKeyword: !w.isKeyword } : w
        ),
      };
    });
    onUpdateClip({ ...clip, segments: nextSegments });
  };

  const handleAddSegment = () => {
    const last = clip.segments[clip.segments.length - 1];
    const startSec = last ? Math.min(clip.endSec - 1, last.endSec) : clip.startSec;
    const endSec = Math.min(clip.endSec, startSec + 3);
    if (endSec <= startSec + 0.3) return;
    const baseSeg: TranscriptSegment = {
      id: `seg_custom_${Date.now()}`,
      startSec: Number(startSec.toFixed(2)),
      endSec: Number(endSec.toFixed(2)),
      text: 'NEW ENGLISH CAPTION',
      emoji: '🔥',
      words: [],
    };
    const rebuilt = rebuildSegmentWords(baseSeg, baseSeg.text);
    onUpdateClip({ ...clip, segments: [...clip.segments, rebuilt] });
  };

  const handleExportVideo = async (useFastExport = false) => {
    setExportNotice('');
    setIsExporting(true);
    setExportProgress(2);
    setExportStatus(useFastExport ? 'جاري بدء التصدير السريع...' : 'جاري تحضير مسار التصدير...');
    setIsPlaying(false);

    const abortController = new AbortController();
    exportAbortRef.current = abortController;

    try {
      const result = await exportClipToMp4({
        clip,
        videoEl: hasPlayableVideo ? videoRef.current : null,
        file: mediaSource.file,
        youtubeId: mediaSource.youtubeId,
        proxiedStreamUrl: resolvedProxyUrl || mediaSource.proxiedStreamUrl,
        aspectRatio,
        quality,
        fastExport: useFastExport,
        captionStyle,
        audioSettings,
        visualShield,
        originalAudioLanguage,
        onProgress: (pct, label) => {
          setExportProgress(pct);
          setExportStatus(label);
        },
        abortSignal: abortController.signal,
      });
      setExportNotice(`تم تصدير وحفظ الملف بنجاح: ${result.filename}`);
    } catch (err: any) {
      if (String(err?.message || '').includes('إلغاء')) {
        setExportNotice('تم إلغاء التصدير.');
      } else {
        setExportNotice(err?.message || 'تعذر إكمال التصدير.');
      }
    } finally {
      setIsExporting(false);
      exportAbortRef.current = null;
    }
  };

  const clipDuration = Math.max(0.5, clip.endSec - clip.startSec);
  const progressPercent = Math.max(
    0,
    Math.min(100, ((currentTime - clip.startSec) / clipDuration) * 100)
  );

  const stageRatioClass = useMemo(() => {
    if (aspectRatio === '9:16') return 'aspect-[9/16] h-[440px] sm:h-[505px] max-w-full';
    if (aspectRatio === '1:1') return 'aspect-square h-[400px] sm:h-[465px] max-w-full';
    return 'aspect-video w-full max-w-[600px]';
  }, [aspectRatio]);

  const ytLang = originalAudioLanguage === 'auto' ? 'en' : originalAudioLanguage;

  return (
    <div className="space-y-4">
      {/* Studio Top Toolbar */}
      <div className="rounded-xl bg-[#16181D] border border-[#262932] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackGallery}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0E0F12] hover:bg-white/10 border border-[#262932] px-3 py-1.5 text-xs font-semibold text-zinc-200 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <ArrowRight className="w-3.5 h-3.5" />
            <span>المقاطع</span>
          </button>

          <select
            value={clip.id}
            onChange={(e) => onSelectClip(e.target.value)}
            dir="ltr"
            className="rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-1.5 text-xs font-semibold text-white max-w-[260px] truncate focus:outline-none focus:border-[#C8FA32]"
          >
            {allClips.map((c, i) => (
              <option key={c.id} value={c.id}>
                #{i + 1} — {c.title}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {!isExporting && (
            <button
              type="button"
              onClick={() => handleExportVideo(true)}
              title="تصدير فوري وسريع في أقل من 5 ثوانٍ"
              className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 bg-[#C8FA32]/15 hover:bg-[#C8FA32]/25 border-[#C8FA32]/60 text-[#C8FA32]"
            >
              <Zap className="w-3.5 h-3.5 shrink-0" />
              <span>تصدير سريع</span>
            </button>
          )}

          {isExporting ? (
            <div className="flex items-center gap-3 rounded-lg bg-[#0E0F12] border border-[#C8FA32]/40 px-3 py-1.5">
              <Loader2 className="w-4 h-4 text-[#C8FA32] animate-spin shrink-0" />
              <div className="text-xs">
                <span className="text-white font-semibold">{exportStatus}</span>
                <span dir="ltr" className="mr-2 font-mono tabular-nums text-[#C8FA32] font-bold">
                  {exportProgress}%
                </span>
              </div>
              <button
                type="button"
                onClick={() => exportAbortRef.current?.abort()}
                className="text-zinc-400 hover:text-red-400 cursor-pointer"
                title="إلغاء التصدير"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => handleExportVideo(false)}
              className="inline-flex items-center gap-2 rounded-lg bg-[#C8FA32] hover:bg-[#d6ff52] px-4 py-2 text-xs font-extrabold text-[#0E0F12] transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>حفظ وتصدير الفيديو</span>
            </button>
          )}
        </div>
      </div>

      {exportNotice && (
        <div className="rounded-xl border px-4 py-2.5 text-xs flex items-center justify-between gap-2 font-semibold bg-[#C8FA32]/10 border-[#C8FA32]/40 text-[#C8FA32]">
          <span>{exportNotice}</span>
          <button
            type="button"
            onClick={() => setExportNotice('')}
            className="hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Full 3-Column Studio Workspace (dir="ltr" ensures Left = Transcript, Center = Preview, Right = Controls) */}
      <div
        dir="ltr"
        className="grid grid-cols-1 lg:grid-cols-[330px_minmax(0,1fr)_355px] gap-4 items-start"
      >
        {/* LEFT COLUMN: Click-to-Edit English Transcript */}
        <aside className="rounded-xl bg-[#16181D] border border-[#262932] p-4 space-y-3 lg:h-[690px] flex flex-col">
          <div dir="rtl" className="flex items-center justify-between gap-2 pb-2.5 border-b border-[#262932]">
            <div>
              <h2 className="text-sm font-bold text-white">النص الإنجليزي (Transcript)</h2>
              <p className="text-[11px] text-zinc-400">اضغط للانتقال أو التعديل الفوري للترجمة</p>
            </div>
            <button
              type="button"
              onClick={handleAddSegment}
              className="inline-flex items-center gap-1 rounded-md bg-white/10 hover:bg-white/15 px-2.5 py-1 text-[11px] font-semibold text-white cursor-pointer whitespace-nowrap shrink-0"
            >
              <Plus className="w-3 h-3" />
              <span>سطر</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto space-y-2.5 pr-1">
            {clip.segments.map((seg) => {
              const isActiveSeg =
                currentTime >= seg.startSec - 0.08 && currentTime <= seg.endSec + 0.08;
              const isEditing = editingSegmentId === seg.id;

              return (
                <div
                  key={seg.id}
                  className={`rounded-lg border p-3 transition-colors ${
                    isActiveSeg
                      ? 'bg-[#C8FA32]/10 border-[#C8FA32]/60'
                      : 'bg-[#0E0F12] border-[#262932] hover:border-white/25'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-2">
                    <button
                      type="button"
                      onClick={() => seekTo(seg.startSec)}
                      className="text-[11px] font-mono tabular-nums text-sky-400 hover:underline cursor-pointer"
                    >
                      {formatClock(seg.startSec)} – {formatClock(seg.endSec)}
                    </button>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const emojis = ['', '🔥', '⚡', '🎯', '🚀', '💡'];
                          const nextEmoji =
                            emojis[(emojis.indexOf(seg.emoji || '') + 1) % emojis.length];
                          onUpdateClip({
                            ...clip,
                            segments: clip.segments.map((s) =>
                              s.id === seg.id ? { ...s, emoji: nextEmoji } : s
                            ),
                          });
                        }}
                        className="text-xs px-1.5 py-0.5 rounded bg-white/5 hover:bg-white/10 cursor-pointer"
                        title="تبديل الإيموجي"
                      >
                        {seg.emoji || '☺'}
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          isEditing ? handleSaveEditSegment(seg.id) : handleStartEditSegment(seg)
                        }
                        className="text-[11px] font-semibold text-zinc-300 hover:text-[#C8FA32] px-1.5 py-0.5 rounded bg-white/5 cursor-pointer"
                      >
                        {isEditing ? 'Save' : 'Edit'}
                      </button>

                      {clip.segments.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDeleteSegment(seg.id)}
                          className="text-zinc-500 hover:text-red-400 p-0.5 cursor-pointer"
                          title="Delete segment"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {isEditing ? (
                    <div className="space-y-2">
                      <textarea
                        rows={2}
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                        className="w-full rounded-md bg-[#16181D] border border-[#C8FA32]/60 px-2.5 py-1.5 text-xs text-white focus:outline-none"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingSegmentId(null)}
                          className="text-[11px] text-zinc-400 hover:text-white cursor-pointer"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSaveEditSegment(seg.id)}
                          className="rounded bg-[#C8FA32] px-2.5 py-1 text-[11px] font-bold text-[#0E0F12] cursor-pointer"
                        >
                          Apply
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5 leading-relaxed">
                      {seg.words.map((w) => {
                        const wordActive =
                          currentTime >= w.startSec - 0.04 && currentTime <= w.endSec + 0.04;
                        return (
                          <button
                            key={w.id}
                            type="button"
                            onClick={() => seekTo(w.startSec)}
                            onDoubleClick={() => handleToggleWordKeyword(seg.id, w.id)}
                            title="Click to jump · Double-click to toggle keyword highlight"
                            className={`text-xs font-medium px-1 rounded transition-colors cursor-pointer ${
                              wordActive
                                ? 'bg-[#C8FA32] text-[#0E0F12] font-bold'
                                : w.isKeyword
                                  ? 'text-emerald-400 underline decoration-emerald-500/40'
                                  : 'text-zinc-200 hover:bg-white/10'
                            }`}
                          >
                            {w.word}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div dir="rtl" className="pt-2 border-t border-[#262932] flex items-center justify-between text-[11px] text-zinc-400">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={captionStyle.highlightKeywords}
                onChange={(e) =>
                  onChangeCaptionStyle({ ...captionStyle, highlightKeywords: e.target.checked })
                }
                className="accent-[#C8FA32]"
              />
              <span>تمييز الكلمات المفتاحية</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={captionStyle.showEmojis}
                onChange={(e) =>
                  onChangeCaptionStyle({ ...captionStyle, showEmojis: e.target.checked })
                }
                className="accent-[#C8FA32]"
              />
              <span>إيموجي تلقائي</span>
            </label>
          </div>
        </aside>

        {/* CENTER COLUMN: Always-Visible Video Player + CSS Mirror/Zoom + Un-flipped English Caption Overlay */}
        <section className="rounded-xl bg-[#16181D] border border-[#262932] p-4 flex flex-col justify-between gap-3 lg:h-[690px]">
          {/* Top Bar: Aspect Ratio + Prominent Horizontal Mirror Toggle + Audio VU */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1 p-1 rounded-lg bg-[#0E0F12] border border-[#262932]">
              {(['9:16', '1:1', '16:9'] as AspectRatio[]).map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => onChangeAspectRatio(ratio)}
                  className={`px-2.5 py-1 rounded-md text-xs font-mono font-bold transition-colors cursor-pointer ${
                    aspectRatio === ratio
                      ? 'bg-[#C8FA32] text-[#0E0F12]'
                      : 'text-zinc-400 hover:text-white'
                  }`}
                >
                  {ratio}
                </button>
              ))}
            </div>

            {/* Prominent Horizontal Video Mirror Button */}
            <button
              type="button"
              dir="rtl"
              onClick={() =>
                onChangeVisualShield({
                  ...visualShield,
                  mirrorHorizontal: !visualShield.mirrorHorizontal,
                })
              }
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                visualShield.mirrorHorizontal
                  ? 'bg-[#C8FA32] text-[#0E0F12] border-[#C8FA32]'
                  : 'bg-[#0E0F12] text-zinc-200 border-[#262932] hover:border-[#C8FA32]/60'
              }`}
            >
              <FlipHorizontal2 className="w-3.5 h-3.5 shrink-0" />
              <span>عكس اتجاه الفيديو أفقياً (Mirror)</span>
            </button>

            {/* Real-time Web Audio VU Level Meter */}
            <div className="flex items-center gap-2 rounded-lg bg-[#0E0F12] border border-[#262932] px-2.5 py-1.5">
              <Volume2 className="w-3.5 h-3.5 text-[#C8FA32] shrink-0" />
              <div className="w-16 h-2 rounded-full bg-zinc-800 overflow-hidden">
                <div
                  className={`h-full transition-all duration-75 ${
                    vuLevel > 0.85
                      ? 'bg-[#C8FA32]'
                      : vuLevel > 0.45
                        ? 'bg-emerald-400'
                        : 'bg-sky-400'
                  }`}
                  style={{ width: `${Math.round(vuLevel * 100)}%` }}
                />
              </div>
              <span className="text-[11px] font-mono tabular-nums text-zinc-200">
                {audioSettings.gainPercent}%
              </span>
            </div>
          </div>

          {/* Center Video Stage (Full visible <video> or YouTube iframe + un-flipped English caption overlay) */}
          <div className="relative flex-1 flex items-center justify-center min-h-0 bg-[#0E0F12] rounded-xl border border-[#262932] p-3 overflow-hidden">
            <div
              className={`${stageRatioClass} relative overflow-hidden rounded-lg bg-black shadow-2xl`}
            >
              {/* Transformed Video Wrapper (Mirror + 104% Micro-Zoom affect ONLY the video picture) */}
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
                    ref={videoRef}
                    src={playableVideoSrc}
                    crossOrigin={playableVideoSrc.startsWith('blob:') ? undefined : 'anonymous'}
                    playsInline
                    preload="auto"
                    muted={false}
                    onClick={togglePlay}
                    onPlay={() => setIsPlaying(true)}
                    onPause={() => setIsPlaying(false)}
                    onEnded={() => setIsPlaying(false)}
                    onError={() => {
                      if (mediaSource.type === 'youtube') {
                        setStreamErrored(true);
                      }
                    }}
                    className="w-full h-full object-cover cursor-pointer"
                  />
                ) : mediaSource.youtubeId ? (
                  <iframe
                    src={`https://www.youtube-nocookie.com/embed/${mediaSource.youtubeId}?enablejsapi=1&autoplay=${isPlaying ? 1 : 0}&hl=${encodeURIComponent(ytLang)}&cc_lang_pref=en&start=${Math.floor(clip.startSec)}&rel=0`}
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

              {/* Bottom Gradient Scrim for 4.5:1 Caption Contrast */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-t from-black/80 via-black/35 to-transparent z-10" />

              {/* Crisp Un-flipped English Animated Captions */}
              <EnglishCaptionOverlay
                clip={clip}
                currentTimeSec={currentTime}
                style={captionStyle}
                aspectRatio={aspectRatio}
              />

              {/* Centered Play Button when paused in Playable Video Mode */}
              {hasPlayableVideo && !isPlaying && (
                <button
                  type="button"
                  onClick={togglePlay}
                  aria-label="تشغيل المعاينة"
                  className="absolute inset-0 m-auto z-30 w-14 h-14 rounded-full bg-[#C8FA32]/95 hover:bg-[#C8FA32] text-[#0E0F12] flex items-center justify-center shadow-2xl transition-transform hover:scale-105 cursor-pointer"
                >
                  <Play className="w-6 h-6 ml-0.5" />
                </button>
              )}
            </div>
          </div>

          {/* Bottom Timeline Scrubber & Transport */}
          <div className="space-y-2.5 bg-[#0E0F12] rounded-xl border border-[#262932] p-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="w-9 h-9 rounded-lg bg-[#C8FA32] hover:bg-[#d6ff52] text-[#0E0F12] flex items-center justify-center transition-colors cursor-pointer shrink-0"
                >
                  {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => seekTo(clip.startSec)}
                  className="w-9 h-9 rounded-lg bg-[#16181D] hover:bg-white/10 border border-[#262932] text-zinc-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
                  title="العودة لبداية المقطع"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="font-mono text-xs tabular-nums text-zinc-200">
                {formatClock(currentTime)} <span className="text-zinc-500">/</span>{' '}
                <span className="text-zinc-400">{formatClock(clip.endSec)}</span>
              </div>
            </div>

            {/* Scrubber Track with Segment Markers */}
            <div className="relative pt-1">
              <input
                type="range"
                min={clip.startSec}
                max={clip.endSec}
                step={0.05}
                value={currentTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="w-full studio-slider"
              />
              <div className="relative h-2 mt-1.5 rounded bg-zinc-900 overflow-hidden">
                <div
                  className="absolute inset-y-0 left-0 bg-[#C8FA32]/25 pointer-events-none"
                  style={{ width: `${progressPercent}%` }}
                />
                {clip.segments.map((seg) => {
                  const leftPct = ((seg.startSec - clip.startSec) / clipDuration) * 100;
                  const widthPct = ((seg.endSec - seg.startSec) / clipDuration) * 100;
                  return (
                    <div
                      key={seg.id}
                      onClick={() => seekTo(seg.startSec)}
                      title={seg.text}
                      className="absolute inset-y-0 border-r border-black/80 bg-sky-400/40 hover:bg-[#C8FA32]/70 cursor-pointer"
                      style={{
                        left: `${Math.max(0, leftPct)}%`,
                        width: `${Math.max(2, widthPct)}%`,
                      }}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* RIGHT COLUMN: Original Audio Track Selector + Studio Audio Booster + Caption Style */}
        <aside className="rounded-xl bg-[#16181D] border border-[#262932] p-4 space-y-4 lg:h-[690px] flex flex-col">
          {/* Inspector Mode Tabs */}
          <div dir="rtl" className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-[#0E0F12] border border-[#262932] shrink-0">
            <button
              type="button"
              onClick={() => setRightTab('audio')}
              className={`py-2 px-3 rounded-md text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                rightTab === 'audio' ? 'bg-[#C8FA32] text-[#0E0F12]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <Volume2 className="w-3.5 h-3.5" />
              <span>الصوت والحقوق</span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab('captions')}
              className={`py-2 px-3 rounded-md text-xs font-bold transition-colors cursor-pointer flex items-center justify-center gap-1.5 ${
                rightTab === 'captions' ? 'bg-[#C8FA32] text-[#0E0F12]' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <TypeIcon className="w-3.5 h-3.5" />
              <span>تنسيق الترجمة الإنجليزية</span>
            </button>
          </div>

          <div className="flex-1 overflow-y-auto pr-1 space-y-5">
            {rightTab === 'audio' ? (
              <>
                <div className="rounded-lg bg-[#0E0F12] border border-[#262932] p-3.5">
                  <OriginalAudioTrackSelector
                    value={originalAudioLanguage}
                    onChange={onChangeAudioLanguage}
                  />
                </div>
                <AudioShieldControls
                  audioSettings={audioSettings}
                  onChangeAudio={onChangeAudio}
                  visualShield={visualShield}
                  onChangeVisualShield={onChangeVisualShield}
                  compact={true}
                  liveVuLevel={vuLevel}
                />
              </>
            ) : (
              <div dir="rtl" className="space-y-4">
                {/* Template Quick Switcher */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-300 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#C8FA32]" />
                    <span>قالب الترجمة السريع</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2" dir="ltr">
                    {(Object.keys(CAPTION_TEMPLATE_DEFAULTS) as CaptionTemplateId[]).map((tid) => (
                      <button
                        key={tid}
                        type="button"
                        onClick={() => onChangeCaptionStyle({ ...CAPTION_TEMPLATE_DEFAULTS[tid] })}
                        className={`px-2.5 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer ${
                          captionStyle.templateId === tid
                            ? 'bg-[#C8FA32]/15 border-[#C8FA32] text-[#C8FA32]'
                            : 'bg-[#0E0F12] border-[#262932] text-zinc-300 hover:border-white/25'
                        }`}
                      >
                        {tid}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Font Family */}
                <div className="space-y-1.5">
                  <label className="text-xs font-semibold text-zinc-300">نوع الخط الإنجليزي (Font Family)</label>
                  <select
                    dir="ltr"
                    value={captionStyle.fontFamily}
                    onChange={(e) =>
                      onChangeCaptionStyle({
                        ...captionStyle,
                        fontFamily: e.target.value as CaptionFontFamily,
                      })
                    }
                    className="w-full rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2 text-xs text-white focus:outline-none focus:border-[#C8FA32]"
                  >
                    <option value="Montserrat">Montserrat (Bold Viral)</option>
                    <option value="Impact">Impact (Classic Meme/Shorts)</option>
                    <option value="Oswald">Oswald (Tall Condensed)</option>
                    <option value="Anton">Anton (Ultra Heavy)</option>
                  </select>
                </div>

                {/* Font Size & Y Position */}
                <div className="space-y-3 rounded-lg bg-[#0E0F12] border border-[#262932] p-3">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">حجم الخط (Size)</span>
                      <span dir="ltr" className="font-mono tabular-nums text-[#C8FA32]">
                        {captionStyle.fontSize}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={36}
                      max={96}
                      value={captionStyle.fontSize}
                      onChange={(e) =>
                        onChangeCaptionStyle({ ...captionStyle, fontSize: Number(e.target.value) })
                      }
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">الارتفاع العمودي (Y Position)</span>
                      <span dir="ltr" className="font-mono tabular-nums text-sky-400">
                        {captionStyle.yOffsetPercent}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={18}
                      max={88}
                      value={captionStyle.yOffsetPercent}
                      onChange={(e) =>
                        onChangeCaptionStyle({
                          ...captionStyle,
                          yOffsetPercent: Number(e.target.value),
                        })
                      }
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">سُمك الحدود (Stroke)</span>
                      <span dir="ltr" className="font-mono tabular-nums text-zinc-200">
                        {captionStyle.strokeWidth}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={16}
                      value={captionStyle.strokeWidth}
                      onChange={(e) =>
                        onChangeCaptionStyle({
                          ...captionStyle,
                          strokeWidth: Number(e.target.value),
                        })
                      }
                      className="w-full studio-slider"
                    />
                  </div>

                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-zinc-300">الظل والتوهج (Shadow Blur)</span>
                      <span dir="ltr" className="font-mono tabular-nums text-zinc-200">
                        {captionStyle.shadowBlur}px
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={30}
                      value={captionStyle.shadowBlur}
                      onChange={(e) =>
                        onChangeCaptionStyle({
                          ...captionStyle,
                          shadowBlur: Number(e.target.value),
                        })
                      }
                      className="w-full studio-slider"
                    />
                  </div>
                </div>

                {/* Colors */}
                <div className="grid grid-cols-2 gap-2.5">
                  <label className="flex items-center justify-between rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2 text-xs text-zinc-300">
                    <span>لون النص</span>
                    <input
                      type="color"
                      value={captionStyle.textColor}
                      onChange={(e) =>
                        onChangeCaptionStyle({ ...captionStyle, textColor: e.target.value })
                      }
                      className="w-6 h-6 rounded bg-transparent cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2 text-xs text-zinc-300">
                    <span>الكلمة النشطة</span>
                    <input
                      type="color"
                      value={captionStyle.highlightColor}
                      onChange={(e) =>
                        onChangeCaptionStyle({ ...captionStyle, highlightColor: e.target.value })
                      }
                      className="w-6 h-6 rounded bg-transparent cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2 text-xs text-zinc-300">
                    <span>لون الكلمات المهمة</span>
                    <input
                      type="color"
                      value={captionStyle.keywordColor}
                      onChange={(e) =>
                        onChangeCaptionStyle({ ...captionStyle, keywordColor: e.target.value })
                      }
                      className="w-6 h-6 rounded bg-transparent cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2 text-xs text-zinc-300">
                    <span>لون الحدود</span>
                    <input
                      type="color"
                      value={captionStyle.strokeColor}
                      onChange={(e) =>
                        onChangeCaptionStyle({ ...captionStyle, strokeColor: e.target.value })
                      }
                      className="w-6 h-6 rounded bg-transparent cursor-pointer"
                    />
                  </label>
                </div>

                <label className="flex items-center justify-between rounded-lg bg-[#0E0F12] border border-[#262932] px-3 py-2.5 text-xs text-zinc-200 cursor-pointer">
                  <span>أحرف كبيرة دائماً (UPPERCASE)</span>
                  <input
                    type="checkbox"
                    checked={captionStyle.uppercase}
                    onChange={(e) =>
                      onChangeCaptionStyle({ ...captionStyle, uppercase: e.target.checked })
                    }
                    className="accent-[#C8FA32]"
                  />
                </label>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
