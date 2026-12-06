import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import Plyr from 'plyr';
import 'plyr/dist/plyr.css';
import { AlertTriangle, ExternalLink, Film } from 'lucide-react';
import {
  apiRequest,
  decodePortableTokenClient,
  decodePortableTokenSync,
  normalizeVideoUrls,
  sanitizeVideoUrl,
} from '../lib/api';
import type { VideoItem } from '../types';

interface EmbedPlayerProps {
  videoId: string;
  standalone?: boolean;
  preloadedVideo?: VideoItem | null;
  onVideoLoaded?: (video: VideoItem) => void;
}

const PLYR_SAFE_EVENTS: string[] = [
  'ended',
  'progress',
  'stalled',
  'playing',
  'waiting',
  'canplay',
  'canplaythrough',
  'loadstart',
  'loadeddata',
  'loadedmetadata',
  'timeupdate',
  'volumechange',
  'play',
  'pause',
  'seeking',
  'seeked',
  'emptied',
  'ratechange',
  'cuechange',
  'download',
  'enterfullscreen',
  'exitfullscreen',
  'captionsenabled',
  'captionsdisabled',
  'languagechange',
  'controlshidden',
  'controlsshown',
  'ready',
  'statechange',
  'qualitychange',
];

const ARABIC_PLYR_I18N: Plyr.Options['i18n'] = {
  restart: 'إعادة التشغيل',
  rewind: 'ترجيع {seektime} ث',
  play: 'تشغيل',
  pause: 'إيقاف مؤقت',
  fastForward: 'تقديم {seektime} ث',
  seek: 'تقديم/ترجيع',
  played: 'تم تشغيله',
  buffered: 'محمّل مؤقتاً',
  currentTime: 'الوقت الحالي',
  duration: 'المدة',
  volume: 'مستوى الصوت',
  mute: 'كتم الصوت',
  unmute: 'إلغاء الكتم',
  enableCaptions: 'تفعيل الترجمة',
  disableCaptions: 'إيقاف الترجمة',
  enterFullscreen: 'ملء الشاشة',
  exitFullscreen: 'إنهاء ملء الشاشة',
  frameTitle: 'مشغل {title}',
  captions: 'الترجمة',
  settings: 'الإعدادات',
  pip: 'صورة داخل صورة',
  menuBack: 'الرجوع للقائمة السابقة',
  speed: 'السرعة',
  normal: 'عادي',
  quality: 'الجودة',
  loop: 'تكرار',
  start: 'البداية',
  end: 'النهاية',
  all: 'الكل',
  reset: 'إعادة ضبط',
  disabled: 'معطّل',
  enabled: 'مفعّل',
  qualityLabel: { 0: 'تلقائي' },
};

function extractInlineParamsFromLocation(): { token: string; directUrl: string } {
  if (typeof window === 'undefined') return { token: '', directUrl: '' };
  try {
    const hash = window.location.hash || '';
    const searchParams = new URLSearchParams(window.location.search);
    const hashParams = new URLSearchParams(hash.replace(/^#/, ''));

    let token = '';
    if (hash.startsWith('#v=')) {
      token = decodeURIComponent(hash.slice(3).split('&')[0]);
    } else {
      token = hashParams.get('v') || searchParams.get('v') || '';
    }

    const directUrl = hashParams.get('u') || searchParams.get('u') || '';
    return { token, directUrl };
  } catch {
    return { token: '', directUrl: '' };
  }
}

async function diagnoseHttpError(targetUrl: string): Promise<string> {
  if (!targetUrl || targetUrl.startsWith('blob:')) {
    return 'مصدر غير صالح (blob URL غير مدعوم)';
  }
  try {
    const headRes = await fetch(targetUrl, {
      method: 'HEAD',
      mode: 'cors',
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
    });
    if (!headRes.ok) {
      return `HTTP ${headRes.status}${headRes.statusText ? ` ${headRes.statusText}` : ''}`;
    }
    return `HTTP ${headRes.status} (الملف متاح لكن المتصفح رفض الترميز أو الصيغة)`;
  } catch {
    try {
      await fetch(targetUrl, {
        method: 'HEAD',
        mode: 'no-cors',
        credentials: 'omit',
        signal: AbortSignal.timeout(5000),
      });
      return 'الخادم يستجيب لكن المتصفح تعذر عليه تشغيل الملف (تحقق من صيغة MP4/H.264 أو صلاحية الرابط)';
    } catch {
      return 'HTTP 0 / تعذر الوصول إلى الرابط (تحقق من صحة النطاق أو توفر الملف)';
    }
  }
}

function resolveRealPlaybackSource(video: VideoItem): string {
  const candidates = [
    video.hlsManifestUrl,
    video.externalUrl,
    video.directStreamUrl,
    video.signedStreamPath,
  ];
  for (const raw of candidates) {
    const clean = sanitizeVideoUrl(String(raw || ''));
    if (clean && !clean.startsWith('blob:')) {
      return clean;
    }
  }
  return '';
}

export default function EmbedPlayer({
  videoId,
  standalone = true,
  preloadedVideo = null,
  onVideoLoaded,
}: EmbedPlayerProps) {
  // React-isolated host container: Plyr wraps <video> inside its own .plyr container,
  // so keeping all Plyr DOM mutations inside an empty host prevents React 19 removeChild errors.
  const playerHostRef = useRef<HTMLDivElement | null>(null);
  const viewRecordedRef = useRef(false);
  const onVideoLoadedRef = useRef(onVideoLoaded);
  onVideoLoadedRef.current = onVideoLoaded;

  const initialInline = (() => {
    if (preloadedVideo && preloadedVideo.id === videoId) {
      return normalizeVideoUrls(preloadedVideo);
    }
    const { token, directUrl } = extractInlineParamsFromLocation();
    return decodePortableTokenSync(videoId, token, directUrl);
  })();

  const [video, setVideo] = useState<VideoItem | null>(initialInline);
  const [loading, setLoading] = useState(!initialInline);
  const [errorMsg, setErrorMsg] = useState('');
  const [httpErrorDetail, setHttpErrorDetail] = useState('');
  const [attemptedSrc, setAttemptedSrc] = useState('');

  useEffect(() => {
    if (initialInline) {
      onVideoLoadedRef.current?.(initialInline);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoId]);

  useEffect(() => {
    viewRecordedRef.current = false;
    setErrorMsg('');
    setHttpErrorDetail('');

    if (preloadedVideo && preloadedVideo.id === videoId) {
      const normalized = normalizeVideoUrls(preloadedVideo);
      setVideo(normalized);
      onVideoLoadedRef.current?.(normalized);
      setLoading(false);
      return;
    }

    const { token, directUrl } = extractInlineParamsFromLocation();
    const syncDecoded = decodePortableTokenSync(videoId, token, directUrl);
    if (syncDecoded) {
      setVideo(syncDecoded);
      onVideoLoadedRef.current?.(syncDecoded);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    const apiPath = token
      ? `/api/videos/${encodeURIComponent(videoId)}?v=${encodeURIComponent(token)}`
      : `/api/videos/${encodeURIComponent(videoId)}`;

    apiRequest<{ video?: VideoItem }>(apiPath)
      .then(async (res) => {
        if (cancelled) return;
        if (res.ok && res.data?.video) {
          const normalized = normalizeVideoUrls(res.data.video);
          setVideo(normalized);
          onVideoLoadedRef.current?.(normalized);
          return;
        }
        if (token) {
          const fallbackVideo = await decodePortableTokenClient(token);
          if (!cancelled && fallbackVideo) {
            setVideo(fallbackVideo);
            onVideoLoadedRef.current?.(fallbackVideo);
            return;
          }
        }
        if (!cancelled) {
          setErrorMsg('الفيديو غير متوفر أو لم يتم العثور عليه في قاعدة البيانات (HTTP 404).');
          setVideo(null);
        }
      })
      .catch(async () => {
        if (token) {
          const fallbackVideo = await decodePortableTokenClient(token);
          if (!cancelled && fallbackVideo) {
            setVideo(fallbackVideo);
            onVideoLoadedRef.current?.(fallbackVideo);
            return;
          }
        }
        if (!cancelled) setErrorMsg('تعذر الاتصال بالخادم (HTTP 503).');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [videoId, preloadedVideo]);

  const reportMediaFailure = useCallback(async (sourceUrl: string, mediaErr?: MediaError | null) => {
    const httpStatus = await diagnoseHttpError(sourceUrl);
    const mediaCodeLabel = mediaErr
      ? `MediaError Code ${mediaErr.code}${mediaErr.message ? `: ${mediaErr.message}` : ''}`
      : '';
    setHttpErrorDetail([httpStatus, mediaCodeLabel].filter(Boolean).join(' · '));
    setErrorMsg('تعذر تشغيل الفيديو من المصدر المباشر.');
  }, []);

  const streamSource = video ? resolveRealPlaybackSource(video) : '';
  const activeVideoId = video?.id || '';
  const activePosterUrl = video?.thumbnailUrl || '';
  const activeIsHls = Boolean(video?.hlsManifestUrl) || /\.m3u8(\?.*)?$/i.test(streamSource);

  useEffect(() => {
    const host = playerHostRef.current;
    if (!host || !activeVideoId) return;

    if (!streamSource) {
      setAttemptedSrc('');
      setErrorMsg('رابط الفيديو غير موجود أو يستخدم صيغة غير مدعومة.');
      return;
    }

    const sanitizedSource = sanitizeVideoUrl(streamSource);
    let disposed = false;
    let plyrInstance: Plyr | null = null;
    let hlsInstance: Hls | null = null;

    setErrorMsg('');
    setHttpErrorDetail('');
    setAttemptedSrc(sanitizedSource);
    host.replaceChildren();

    const stopErrorBubble = (ev: Event) => {
      ev.stopPropagation();
    };
    host.addEventListener('error', stopErrorBubble);

    const el = document.createElement('video');
    // Intentionally NO crossOrigin="anonymous" so Cloudflare R2 & external MP4 links play immediately without CORS preflight blocks
    el.preload = 'metadata';
    el.playsInline = true;
    el.controls = true;
    el.className = 'w-full h-full object-contain';
    if (activePosterUrl) {
      el.poster = activePosterUrl;
    }

    const handleVideoError = (ev: Event) => {
      ev.stopPropagation();
      if (disposed) return;
      reportMediaFailure(sanitizedSource, el.error);
    };
    el.addEventListener('error', handleVideoError);
    host.appendChild(el);

    const recordViewOnce = () => {
      if (viewRecordedRef.current) return;
      viewRecordedRef.current = true;
      fetch(`/api/videos/${encodeURIComponent(activeVideoId)}/view`, { method: 'POST' }).catch(() => {});
    };

    const defaultPlyrOptions = {
      controls: [
        'play-large',
        'play',
        'progress',
        'current-time',
        'duration',
        'mute',
        'volume',
        'settings',
        'pip',
        'airplay',
        'fullscreen',
      ],
      settings: ['quality', 'speed', 'loop'],
      speed: { selected: 1, options: [0.5, 0.75, 1, 1.25, 1.5, 2] },
      seekTime: 10,
      keyboard: { focused: true, global: standalone },
      tooltips: { controls: true, seek: true },
      iconUrl: '/plyr.svg',
      events: PLYR_SAFE_EVENTS,
      i18n: ARABIC_PLYR_I18N,
    } as Plyr.Options;

    if (activeIsHls && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsInstance = hls;
      hls.loadSource(sanitizedSource);

      hls.on(Hls.Events.MANIFEST_PARSED, (_event, data) => {
        if (disposed) return;
        const availableQualities = [
          0,
          ...Array.from(new Set(data.levels.map((l) => l.height).filter(Boolean))).sort((a, b) => b - a),
        ];

        const player = new Plyr(el, {
          ...defaultPlyrOptions,
          quality: {
            default: 0,
            options: availableQualities,
            forced: true,
            onChange: (newQuality: number) => {
              if (!hlsInstance) return;
              if (newQuality === 0) {
                hlsInstance.currentLevel = -1;
              } else {
                const idx = hlsInstance.levels.findIndex((lvl) => lvl.height === newQuality);
                if (idx >= 0) hlsInstance.currentLevel = idx;
              }
            },
          },
        });

        player.on('play', recordViewOnce);
        plyrInstance = player;
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (disposed) return;
        if (data.fatal) {
          const code = data.response?.code;
          setHttpErrorDetail(
            code ? `HTTP ${code} (${data.details})` : `HLS Error: ${data.details}`
          );
          setErrorMsg('حدث خطأ أثناء تحميل بث HLS التكيفي.');
          try {
            hls.destroy();
          } catch {}
          if (hlsInstance === hls) hlsInstance = null;
        }
      });

      hls.attachMedia(el);
    } else {
      el.src = sanitizedSource;

      const player = new Plyr(el, {
        ...defaultPlyrOptions,
        settings: ['speed', 'loop'],
      });
      player.on('play', recordViewOnce);
      plyrInstance = player;
    }

    return () => {
      disposed = true;
      host.removeEventListener('error', stopErrorBubble);
      el.removeEventListener('error', handleVideoError);
      try {
        el.pause();
      } catch {}
      try {
        if (hlsInstance) hlsInstance.destroy();
      } catch {}
      try {
        if (plyrInstance) plyrInstance.destroy();
      } catch {}
      el.removeAttribute('src');
      host.replaceChildren();
    };
  }, [activeVideoId, streamSource, activePosterUrl, activeIsHls, standalone, reportMediaFailure]);

  const containerClass = standalone
    ? 'fixed inset-0 w-screen h-screen bg-black flex items-center justify-center overflow-hidden'
    : 'relative w-full aspect-video bg-black rounded-lg overflow-hidden border border-white/10';

  return (
    <div dir="ltr" className={containerClass}>
      <div ref={playerHostRef} className="w-full h-full" />

      {loading && (
        <div className="absolute inset-0 z-10 bg-black flex items-center justify-center">
          <div className="flex flex-col items-center gap-3 text-zinc-400">
            <div className="w-8 h-8 rounded-full border-2 border-sky-500 border-t-transparent animate-spin" />
            <span className="text-sm font-medium">جاري تحميل المشغل...</span>
          </div>
        </div>
      )}

      {!loading && (errorMsg || !video) && (
        <div className="absolute inset-0 z-20 bg-black/95 flex items-center justify-center p-4 overflow-y-auto">
          <div className="max-w-xl w-full px-4 text-center space-y-3">
            <div className="mx-auto w-11 h-11 rounded-lg bg-zinc-900 border border-white/10 flex items-center justify-center text-amber-400">
              {errorMsg ? <AlertTriangle className="w-5 h-5" /> : <Film className="w-5 h-5" />}
            </div>
            <p className="text-sm font-semibold text-zinc-100">{errorMsg || 'الفيديو غير موجود'}</p>
            {httpErrorDetail && (
              <p dir="ltr" className="text-xs font-mono text-red-400 bg-red-500/10 border border-red-500/30 rounded-md px-3 py-1.5">
                {httpErrorDetail}
              </p>
            )}
            {attemptedSrc && (
              <div className="space-y-2 pt-1">
                <p className="text-[11px] text-zinc-400">رابط المصدر المحمّل (<span dir="ltr">src</span>):</p>
                <div
                  dir="ltr"
                  className="text-[11px] font-mono text-zinc-200 bg-zinc-900/90 border border-white/10 rounded-md px-3 py-2 break-all text-left select-all"
                >
                  {attemptedSrc}
                </div>
                <a
                  href={attemptedSrc}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 px-3.5 py-2 text-xs font-semibold text-slate-950 transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>اختبار الرابط المباشر في نافذة جديدة</span>
                </a>
              </div>
            )}
            <p dir="ltr" className="text-xs text-zinc-500 font-mono tabular-nums">ID: {videoId}</p>
          </div>
        </div>
      )}
    </div>
  );
}
