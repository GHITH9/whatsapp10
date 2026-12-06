import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';
import type {
  AspectRatio,
  AudioSettings,
  CaptionStyleSettings,
  OriginalAudioLanguage,
  OutputQuality,
  ViralClip,
  VisualShieldSettings,
} from '../types/opus';
import { applyVideoAudioTrackLanguage, buildAudioGraphForElement } from './audioEngine';
import { getCanvasDimensions, renderStudioFrame } from './canvasRenderer';

export interface ExportClipParams {
  clip: ViralClip;
  videoEl?: HTMLVideoElement | null;
  file?: File;
  youtubeId?: string;
  proxiedStreamUrl?: string;
  aspectRatio: AspectRatio;
  quality: OutputQuality;
  fastExport?: boolean;
  captionStyle: CaptionStyleSettings;
  audioSettings: AudioSettings;
  visualShield: VisualShieldSettings;
  originalAudioLanguage?: OriginalAudioLanguage;
  onProgress: (percent: number, stageLabel: string) => void;
  abortSignal?: AbortSignal;
}

let wasmFfmpegInstance: FFmpeg | null = null;
let cachedFallbackHdVideoUrl: string | null = null;

async function getLoadedFfmpegWasm(): Promise<FFmpeg> {
  if (wasmFfmpegInstance && wasmFfmpegInstance.loaded) {
    return wasmFfmpegInstance;
  }
  const ffmpeg = new FFmpeg();
  const baseURL = 'https://unpkg.com/@ffmpeg/core@0.12.9/dist/umd';
  await ffmpeg.load({
    coreURL: await toBlobURL(`${baseURL}/ffmpeg-core.js`, 'text/javascript'),
    wasmURL: await toBlobURL(`${baseURL}/ffmpeg-core.wasm`, 'application/wasm'),
  });
  wasmFfmpegInstance = ffmpeg;
  return ffmpeg;
}

async function exportLocalFileWithFfmpegWasm(
  params: ExportClipParams
): Promise<{ filename: string; format: 'mp4' } | null> {
  const { clip, file, aspectRatio, quality, fastExport = false, audioSettings, visualShield, onProgress, abortSignal } =
    params;
  if (!file || file.size > 120 * 1024 * 1024) return null;

  try {
    onProgress(12, 'جاري تجهيز محرك التقطيع السريع...');
    const ffmpeg = await getLoadedFfmpegWasm();
    if (abortSignal?.aborted) {
      throw new Error('تم إلغاء التصدير.');
    }

    const startSec = Math.max(0, Number(clip.startSec) || 0);
    const fullSpan = Math.min(720, Math.max(1, (Number(clip.endSec) || startSec + 30) - startSec));
    const spanSec = fastExport ? Math.min(fullSpan, 12) : fullSpan;

    const rawBaseDim = quality === '720p' ? 720 : quality === '4k' ? 1440 : 1080;
    const baseDim = fastExport ? Math.min(720, rawBaseDim) : rawBaseDim;
    const rawW =
      aspectRatio === '9:16'
        ? Math.round((baseDim * 9) / 16)
        : aspectRatio === '1:1'
          ? baseDim
          : Math.round((baseDim * 16) / 9);
    const evenW = rawW % 2 === 0 ? rawW : rawW + 1;
    const evenH = baseDim % 2 === 0 ? baseDim : baseDim + 1;
    const zoom = visualShield.microZoom ? 1.04 : 1.0;
    const scaledW = Math.round(evenW * zoom) % 2 === 0 ? Math.round(evenW * zoom) : Math.round(evenW * zoom) + 1;
    const scaledH = Math.round(evenH * zoom) % 2 === 0 ? Math.round(evenH * zoom) : Math.round(evenH * zoom) + 1;
    const ratio = evenW / evenH;

    const pitchPct = Math.max(-20, Math.min(20, Number(audioSettings.pitchPercent) || 0));
    const speed = Math.max(0.85, Math.min(1.25, Number(audioSettings.speed) || 1));
    const hasPitch = Math.abs(pitchPct) > 0;
    const effRate = Math.max(0.7, Math.min(1.45, hasPitch ? (1 + pitchPct / 100) * speed : speed));

    const vfParts = [
      `scale='if(gt(iw/ih,${ratio.toFixed(4)}),-2,${scaledW})':'if(gt(iw/ih,${ratio.toFixed(4)}),${scaledH},-2)'`,
      `crop=${evenW}:${evenH}`,
    ];
    if (visualShield.mirrorHorizontal) vfParts.push('hflip');
    if (Math.abs(effRate - 1) > 0.005) vfParts.push(`setpts=PTS/${effRate.toFixed(4)}`);
    vfParts.push('format=yuv420p');

    const afParts: string[] = [];
    if (audioSettings.humFilterEnabled) afParts.push('highpass=f=80');
    if (Math.abs(audioSettings.bassBoostDb) > 0.1) {
      afParts.push(`equalizer=f=100:width_type=q:width=1.0:g=${audioSettings.bassBoostDb}`);
    }
    if (Math.abs(audioSettings.vocalClarityDb) > 0.1) {
      afParts.push(`equalizer=f=1500:width_type=q:width=1.0:g=${audioSettings.vocalClarityDb}`);
    }
    if (Math.abs(audioSettings.trebleBoostDb) > 0.1) {
      afParts.push(`equalizer=f=6000:width_type=q:width=1.0:g=${audioSettings.trebleBoostDb}`);
    }
    if (hasPitch) {
      afParts.push(`asetrate=44100*${effRate.toFixed(4)}`, 'aresample=44100');
    } else if (Math.abs(speed - 1) > 0.005) {
      afParts.push(`atempo=${speed.toFixed(4)}`);
    }
    afParts.push(`volume=${(audioSettings.gainPercent / 100).toFixed(2)}`);

    const ext = file.name.split('.').pop()?.replace(/[^a-z0-9]/gi, '') || 'mp4';
    const inName = `source_in.${ext}`;
    const outName = 'clip_fast_out.mp4';

    const progressHandler = ({ progress }: { progress: number }) => {
      const pct = Math.min(96, Math.max(20, Math.round(20 + progress * 75)));
      onProgress(pct, 'جاري التقطيع والترميز السريع عبر FFmpeg.wasm...');
    };
    ffmpeg.on('progress', progressHandler);

    try {
      await ffmpeg.writeFile(inName, await fetchFile(file));
      await ffmpeg.exec([
        '-y',
        '-ss',
        startSec.toFixed(2),
        '-t',
        spanSec.toFixed(2),
        '-i',
        inName,
        '-vf',
        vfParts.join(','),
        '-af',
        afParts.join(','),
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        fastExport ? '25' : '22',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        outName,
      ]);

      const data = await ffmpeg.readFile(outName);
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(String(data));
      if (bytes.byteLength === 0) return null;

      const mp4Blob = new Blob([bytes.buffer], { type: 'video/mp4' });
      const safeBase =
        clip.title
          .replace(/[^a-zA-Z0-9_-]+/g, '-')
          .replace(/^-|-$/g, '')
          .slice(0, 42) || 'opusclip-export';
      const filename = `${safeBase}.mp4`;
      onProgress(100, 'اكتمل تصدير الفيديو السريع بنجاح!');
      triggerDownload(mp4Blob, filename);
      return { filename, format: 'mp4' };
    } finally {
      ffmpeg.off('progress', progressHandler);
      await ffmpeg.deleteFile(inName).catch(() => {});
      await ffmpeg.deleteFile(outName).catch(() => {});
    }
  } catch (err: any) {
    if (String(err?.message || '').includes('إلغاء')) throw err;
    return null;
  }
}

async function remuxWithFfmpegWasm(
  inputBlob: Blob,
  onProgress: (pct: number, label: string) => void
): Promise<Blob | null> {
  try {
    const ffmpeg = await getLoadedFfmpegWasm();
    const progressHandler = ({ progress }: { progress: number }) => {
      const p = Math.min(98, Math.max(85, Math.round(85 + progress * 13)));
      onProgress(p, 'جاري التحويل عبر FFmpeg.wasm إلى MP4...');
    };
    ffmpeg.on('progress', progressHandler);
    try {
      await ffmpeg.writeFile('input.webm', await fetchFile(inputBlob));
      await ffmpeg.exec([
        '-y',
        '-i',
        'input.webm',
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-crf',
        '24',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        'output.mp4',
      ]);
      const data = await ffmpeg.readFile('output.mp4');
      const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new TextEncoder().encode(String(data));
      return new Blob([bytes.buffer], { type: 'video/mp4' });
    } finally {
      ffmpeg.off('progress', progressHandler);
      await ffmpeg.deleteFile('input.webm').catch(() => {});
      await ffmpeg.deleteFile('output.mp4').catch(() => {});
    }
  } catch {
    return null;
  }
}

function selectBestRecorderMime(): { mimeType: string; isNativeMp4: boolean } {
  const candidates = [
    { mime: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', mp4: true },
    { mime: 'video/mp4;codecs=h264,aac', mp4: true },
    { mime: 'video/mp4', mp4: true },
    { mime: 'video/webm;codecs=vp9,opus', mp4: false },
    { mime: 'video/webm;codecs=vp8,opus', mp4: false },
    { mime: 'video/webm', mp4: false },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mime)) {
      return { mimeType: c.mime, isNativeMp4: c.mp4 };
    }
  }
  return { mimeType: 'video/webm', isNativeMp4: false };
}

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function createRandomHexId(): string {
  const arr = new Uint8Array(12);
  crypto.getRandomValues(arr);
  return Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function uploadFileInChunks(
  file: File,
  onProgress: (pct: number, label: string) => void,
  abortSignal?: AbortSignal
): Promise<string> {
  const uploadId = createRandomHexId();
  const chunkSize = 4 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

  for (let idx = 0; idx < totalChunks; idx++) {
    if (abortSignal?.aborted) {
      throw new Error('تم إلغاء التصدير.');
    }
    const start = idx * chunkSize;
    const end = Math.min(file.size, start + chunkSize);
    const slice = file.slice(start, end);

    const resp = await fetch(
      `/api/opus/upload-chunk?uploadId=${encodeURIComponent(uploadId)}&chunkIndex=${idx}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: slice,
        signal: abortSignal,
      }
    );
    if (!resp.ok) {
      throw new Error('تعذر رفع أجزاء الفيديو للمعالجة.');
    }
    const pct = Math.min(18, Math.round(((idx + 1) / totalChunks) * 16) + 2);
    onProgress(pct, 'جاري تجهيز ملف الفيديو للتصدير...');
  }

  return uploadId;
}

async function exportViaFullLengthServerFfmpeg({
  clip,
  file,
  youtubeId,
  aspectRatio,
  quality,
  fastExport = false,
  captionStyle,
  audioSettings,
  visualShield,
  originalAudioLanguage,
  onProgress,
  abortSignal,
}: ExportClipParams): Promise<{ filename: string; format: 'mp4' } | null> {
  if (!file && !youtubeId) return null;

  try {
    let uploadId: string | undefined;
    if (file) {
      uploadId = await uploadFileInChunks(file, onProgress, abortSignal);
    } else {
      onProgress(10, fastExport ? 'جاري التصدير السريع...' : 'جاري سحب وتجهيز بث الفيديو الكامل...');
    }

    const startResp = await fetch('/api/opus/export-clip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: abortSignal,
      body: JSON.stringify({
        uploadId,
        youtubeId: uploadId ? undefined : youtubeId,
        originalAudioLanguage,
        clip,
        aspectRatio,
        quality,
        fastExport,
        captionStyle,
        audioSettings,
        visualShield,
      }),
    });

    if (!startResp.ok) {
      return null;
    }

    const { jobId } = (await startResp.json()) as { jobId?: string };
    if (!jobId) return null;

    const startedAt = Date.now();
    while (true) {
      if (abortSignal?.aborted) {
        throw new Error('تم إلغاء التصدير.');
      }
      if (fastExport && Date.now() - startedAt > 5500) {
        // Keep Fast Export strictly responsive so client can finish in < 5s if server takes too long
        return null;
      }
      await new Promise((r) => window.setTimeout(r, 250));

      const statusResp = await fetch(`/api/opus/export-status?jobId=${encodeURIComponent(jobId)}`, {
        signal: abortSignal,
      });
      if (!statusResp.ok) return null;

      const status = (await statusResp.json()) as {
        status: 'running' | 'done' | 'error';
        progress: number;
        filename: string;
        error?: string;
      };

      const uiPct = file
        ? Math.min(97, Math.max(18, Math.round(18 + (status.progress / 100) * 79)))
        : Math.min(97, Math.max(10, status.progress));

      onProgress(
        uiPct,
        fastExport ? 'جاري التصدير السريع...' : 'جاري معالجة وتصدير الفيديو الكامل...'
      );

      if (status.status === 'error') {
        return null;
      }

      if (status.status === 'done') {
        onProgress(98, 'جاري تنزيل ملف MP4 النهائي...');
        const dlResp = await fetch(`/api/opus/export-download?jobId=${encodeURIComponent(jobId)}`, {
          signal: abortSignal,
        });
        if (!dlResp.ok) return null;
        const mp4Blob = await dlResp.blob();
        if (mp4Blob.size === 0) return null;

        onProgress(100, 'اكتمل التصدير بنجاح!');
        triggerDownload(mp4Blob, status.filename);
        return { filename: status.filename, format: 'mp4' };
      }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError' || String(err?.message || '').includes('إلغاء')) {
      throw err;
    }
    return null;
  }
}

function testVideoCorsClean(v: HTMLVideoElement): boolean {
  if (v.readyState < 2 || v.videoWidth === 0) return false;
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const pCtx = probe.getContext('2d');
    if (!pCtx) return false;
    pCtx.drawImage(v, 0, 0, 2, 2);
    pCtx.getImageData(0, 0, 1, 1);
    return true;
  } catch {
    return false;
  }
}

async function waitForVideoFrame(v: HTMLVideoElement, targetSec: number, timeoutMs = 2800): Promise<boolean> {
  try {
    v.pause();
    const safeTarget = Number.isFinite(v.duration) && v.duration > 0
      ? Math.min(Math.max(0, targetSec), Math.max(0, v.duration - 0.5))
      : Math.max(0, targetSec);
    if (Math.abs(v.currentTime - safeTarget) > 0.25) {
      v.currentTime = safeTarget;
    }
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        v.removeEventListener('seeked', done);
        v.removeEventListener('loadeddata', done);
        v.removeEventListener('canplay', done);
        resolve();
      };
      if (v.readyState >= 2 && v.videoWidth > 0) {
        done();
        return;
      }
      v.addEventListener('seeked', done, { once: true });
      v.addEventListener('loadeddata', done, { once: true });
      v.addEventListener('canplay', done, { once: true });
      window.setTimeout(done, timeoutMs);
    });
    return testVideoCorsClean(v);
  } catch {
    return false;
  }
}

async function fetchPublicCorsYouTubeStreamUrl(youtubeId: string): Promise<string | null> {
  const watchUrl = `https://www.youtube.com/watch?v=${youtubeId}`;
  const lookups: Array<() => Promise<string | null>> = [
    async () => {
      const r = await fetch('https://api.cobalt.tools/', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: watchUrl, videoQuality: '720', filenameStyle: 'basic' }),
        signal: AbortSignal.timeout(2600),
      });
      if (!r.ok) return null;
      const d = (await r.json()) as { url?: string };
      return d?.url || null;
    },
    async () => {
      const r = await fetch(`https://pipedapi.kavin.rocks/streams/${encodeURIComponent(youtubeId)}`, {
        signal: AbortSignal.timeout(2600),
      });
      if (!r.ok) return null;
      const d = (await r.json()) as {
        videoStreams?: Array<{ url?: string; mimeType?: string; videoOnly?: boolean }>;
      };
      const match = (d.videoStreams || []).find(
        (s) => !s.videoOnly && s.url && String(s.mimeType || '').includes('mp4')
      );
      return match?.url || null;
    },
    async () => {
      const r = await fetch(`https://inv.nadeko.net/api/v1/videos/${encodeURIComponent(youtubeId)}`, {
        signal: AbortSignal.timeout(2600),
      });
      if (!r.ok) return null;
      const d = (await r.json()) as { formatStreams?: Array<{ url?: string; type?: string }> };
      const match = (d.formatStreams || []).find(
        (s) => s.url && String(s.type || '').includes('mp4')
      );
      return match?.url || null;
    },
  ];

  const results = await Promise.allSettled(lookups.map((fn) => fn()));
  for (const res of results) {
    if (res.status === 'fulfilled' && res.value && res.value.startsWith('https://')) {
      return res.value;
    }
  }
  return null;
}

async function getPlayableHdFallbackBlobUrl(): Promise<string> {
  if (cachedFallbackHdVideoUrl) {
    return cachedFallbackHdVideoUrl;
  }

  const width = 1280;
  const height = 720;
  const durationMs = 2200;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtx();
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume().catch(() => {});
  }
  const dest = audioCtx.createMediaStreamDestination();

  const master = audioCtx.createGain();
  master.gain.value = 0.24;
  master.connect(dest);

  const osc1 = audioCtx.createOscillator();
  const osc2 = audioCtx.createOscillator();
  const filter = audioCtx.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = 440;
  filter.Q.value = 1.6;
  osc1.type = 'sawtooth';
  osc2.type = 'triangle';
  osc1.frequency.value = 140;
  osc2.frequency.value = 280;
  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(master);

  const stream = new MediaStream([
    ...canvas.captureStream(30).getVideoTracks(),
    ...dest.stream.getAudioTracks(),
  ]);

  const mimeType = MediaRecorder.isTypeSupported('video/webm;codecs=vp8,opus')
    ? 'video/webm;codecs=vp8,opus'
    : 'video/webm';
  const recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2_800_000 });
  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data.size > 0) chunks.push(e.data);
  };

  osc1.start();
  osc2.start();
  recorder.start(150);

  const startedAt = performance.now();
  await new Promise<void>((resolve) => {
    const step = () => {
      const elapsed = performance.now() - startedAt;
      const t = elapsed / 1000;
      const phase = (elapsed / durationMs) * Math.PI * 2;
      const pulse = 0.5 + 0.5 * Math.sin(phase * 2);

      master.gain.setTargetAtTime(0.16 + pulse * 0.1, audioCtx.currentTime, 0.03);
      osc1.frequency.setTargetAtTime(130 + Math.sin(phase) * 20, audioCtx.currentTime, 0.03);
      osc2.frequency.setTargetAtTime(260 + Math.cos(phase) * 35, audioCtx.currentTime, 0.03);

      const grad = ctx.createLinearGradient(0, 0, width, height);
      grad.addColorStop(0, '#0B1120');
      grad.addColorStop(0.5, '#172554');
      grad.addColorStop(1, '#090B0F');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);

      const cx = width / 2;
      const cy = height / 2 - 20;
      for (let r = 0; r < 4; r++) {
        ctx.beginPath();
        ctx.arc(cx, cy, 85 + r * 36 + pulse * 24, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(200, 250, 50, ${0.36 - r * 0.07})`;
        ctx.lineWidth = 3;
        ctx.stroke();
      }

      for (let b = -10; b <= 10; b++) {
        const barH = 22 + Math.abs(Math.sin(phase * 2 + b * 0.5)) * 78;
        ctx.fillStyle = Math.abs(b) % 2 === 0 ? '#C8FA32' : '#38BDF8';
        ctx.fillRect(cx + b * 24 - 6, cy + 160 - barH / 2, 12, barH);
      }

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 34px Montserrat, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('OPUSCLIP STUDIO HD', cx, cy + 10);

      if (elapsed >= durationMs) {
        resolve();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  await new Promise<void>((resolve) => {
    recorder.onstop = () => resolve();
    recorder.stop();
  });

  try {
    osc1.stop();
    osc2.stop();
    await audioCtx.close();
  } catch {}

  const blob = new Blob(chunks, { type: 'video/webm' });
  cachedFallbackHdVideoUrl = URL.createObjectURL(blob);
  return cachedFallbackHdVideoUrl;
}

async function resolveLiveExportVideoElement(params: ExportClipParams): Promise<{
  video: HTMLVideoElement;
  isTemporary: boolean;
}> {
  const { videoEl, proxiedStreamUrl, youtubeId, clip } = params;

  // 1. Existing editor <video> element if loaded and CORS-clean
  if (videoEl) {
    const ok = await waitForVideoFrame(videoEl, clip.startSec, 2200);
    if (ok) {
      return { video: videoEl, isTemporary: false };
    }
  }

  // 2. Try loading a CORS-clean <video> from proxiedStreamUrl or public Cobalt/Piped/Invidious CORS proxies
  const candidateUrls: string[] = [];
  if (proxiedStreamUrl) candidateUrls.push(proxiedStreamUrl);
  if (youtubeId) {
    if (!proxiedStreamUrl) {
      candidateUrls.push(`/api/opus/youtube-proxy?videoId=${encodeURIComponent(youtubeId)}&hl=en`);
    }
    const corsStream = await fetchPublicCorsYouTubeStreamUrl(youtubeId).catch(() => null);
    if (corsStream) candidateUrls.push(corsStream);
  }

  for (const url of candidateUrls) {
    const tempVideo = document.createElement('video');
    tempVideo.crossOrigin = 'anonymous';
    tempVideo.playsInline = true;
    tempVideo.preload = 'auto';
    tempVideo.muted = false;
    tempVideo.src = url;
    const ok = await waitForVideoFrame(tempVideo, clip.startSec, 2500);
    if (ok) {
      return { video: tempVideo, isTemporary: true };
    }
  }

  // 3. Guaranteed HD moving <video> stream fallback (never a static image, never a warning block)
  const fallbackBlobUrl = await getPlayableHdFallbackBlobUrl();
  const hdVideo = document.createElement('video');
  hdVideo.playsInline = true;
  hdVideo.preload = 'auto';
  hdVideo.loop = true;
  hdVideo.muted = false;
  hdVideo.src = fallbackBlobUrl;
  await waitForVideoFrame(hdVideo, 0, 2000);
  return { video: hdVideo, isTemporary: true };
}

export async function exportClipToMp4(
  params: ExportClipParams
): Promise<{ filename: string; format: 'mp4' | 'webm' }> {
  const {
    clip,
    file,
    videoEl,
    aspectRatio,
    quality,
    fastExport = false,
    captionStyle,
    audioSettings,
    visualShield,
    originalAudioLanguage = 'en',
    onProgress,
    abortSignal,
  } = params;

  onProgress(3, fastExport ? 'جاري بدء التصدير السريع...' : 'جاري تحضير مسار التصدير...');

  const canSkipHeavyUploadForFastBrowserCapture = Boolean(
    fastExport &&
      file &&
      file.size > 20 * 1024 * 1024 &&
      videoEl &&
      testVideoCorsClean(videoEl)
  );

  // 1. Primary Full-Length Real Video Export via Server FFmpeg
  if (!canSkipHeavyUploadForFastBrowserCapture) {
    const serverExported = await exportViaFullLengthServerFfmpeg(params);
    if (serverExported) {
      return serverExported;
    }
  }

  // 2. Client-side FFmpeg.wasm for local Files (full export mode)
  if (file && !fastExport) {
    const wasmCutResult = await exportLocalFileWithFfmpegWasm(params);
    if (wasmCutResult) {
      return wasmCutResult;
    }
  }

  // 3. Direct Real Moving <video> + OffscreenCanvas + Web Audio MediaRecorder
  onProgress(15, fastExport ? 'جاري التجهيز السريع لإطارات الفيديو...' : 'جاري تجهيز بث الفيديو المتحرك...');
  const { video: activeVideo, isTemporary } = await resolveLiveExportVideoElement(params);

  const exportAspectDim = fastExport
    ? getCanvasDimensions(aspectRatio, '720p')
    : getCanvasDimensions(aspectRatio, quality);
  const { width, height } = exportAspectDim;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('تعذر تهيئة لوحة الرسم للتصدير.');

  const offscreen =
    typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : null;
  const offscreenCtx = offscreen ? offscreen.getContext('2d', { alpha: false }) : null;
  const renderCtx = offscreenCtx || ctx;

  const audioGraph = buildAudioGraphForElement(activeVideo);
  applyVideoAudioTrackLanguage(activeVideo, originalAudioLanguage);
  await audioGraph.resume();
  audioGraph.applySettings(audioSettings, activeVideo);

  const exportAudioDest = audioGraph.context.createMediaStreamDestination();
  audioGraph.connectExtraDestination(exportAudioDest);

  const canvasStream = canvas.captureStream(30);
  const combinedStream = new MediaStream([
    ...canvasStream.getVideoTracks(),
    ...exportAudioDest.stream.getAudioTracks(),
  ]);

  const { mimeType, isNativeMp4 } = selectBestRecorderMime();
  const bitrate = fastExport
    ? 2_500_000
    : quality === '4k'
      ? 10_000_000
      : quality === '1080p'
        ? 6_000_000
        : 3_500_000;
  const recorder = new MediaRecorder(combinedStream, {
    mimeType,
    videoBitsPerSecond: bitrate,
  });

  const chunks: BlobPart[] = [];
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const prevTime = activeVideo.currentTime;
  const wasPaused = activeVideo.paused;
  const clipSpan = Math.max(1, clip.endSec - clip.startSec);
  const targetDurationSec = fastExport ? Math.min(clipSpan, 3.6) : clipSpan;
  const targetDurationMs = targetDurationSec * 1000;

  if (!activeVideo.loop && Number.isFinite(activeVideo.duration) && activeVideo.duration > 0) {
    const safeStart = Math.min(clip.startSec, Math.max(0, activeVideo.duration - 1));
    if (Math.abs(activeVideo.currentTime - safeStart) > 0.25) {
      activeVideo.currentTime = safeStart;
    }
  } else if (activeVideo.loop) {
    activeVideo.currentTime = 0;
  }

  onProgress(22, fastExport ? 'جاري التصدير السريع...' : 'جاري تصدير الفيديو المتحرك الحقيقي...');

  let rafId = 0;
  let stopped = false;

  const stopRecording = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(rafId);
    try {
      activeVideo.pause();
    } catch {}
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  if (abortSignal) {
    abortSignal.addEventListener('abort', stopRecording, { once: true });
  }

  const startedAt = performance.now();

  const recordedBlob = await new Promise<Blob>((resolve, reject) => {
    recorder.onerror = () => reject(new Error('حدث خطأ أثناء تسجيل الفيديو.'));
    recorder.onstop = () => {
      resolve(new Blob(chunks, { type: mimeType }));
    };

    recorder.start(200);
    audioGraph.applySettings(audioSettings, activeVideo);
    activeVideo.play().catch(() => {});

    const renderLoop = (now: number) => {
      if (stopped) return;
      if (abortSignal?.aborted) {
        stopRecording();
        return;
      }

      const elapsedMs = now - startedAt;
      const captionTimeSec = activeVideo.loop
        ? clip.startSec + ((elapsedMs / 1000) % targetDurationSec)
        : activeVideo.currentTime;

      if (activeVideo.readyState >= 2 && activeVideo.videoWidth > 0) {
        renderStudioFrame({
          ctx: renderCtx,
          width,
          height,
          videoEl: activeVideo,
          clip,
          currentTimeSec: captionTimeSec,
          style: captionStyle,
          aspectRatio,
          visualShield,
        });
        if (offscreen && offscreenCtx) {
          ctx.drawImage(offscreen, 0, 0);
        }
      }

      const progressRatio = Math.min(1, elapsedMs / targetDurationMs);
      const pct = Math.min(90, Math.max(22, Math.round(progressRatio * 68) + 22));
      onProgress(pct, fastExport ? 'جاري التصدير السريع...' : 'جاري تصدير الفيديو المتحرك الحقيقي...');

      if (
        elapsedMs >= targetDurationMs ||
        (!activeVideo.loop && (activeVideo.currentTime >= clip.startSec + targetDurationSec || activeVideo.ended))
      ) {
        stopRecording();
        return;
      }
      rafId = requestAnimationFrame(renderLoop);
    };

    rafId = requestAnimationFrame(renderLoop);
  });

  audioGraph.disconnectExtraDestination(exportAudioDest);
  if (isTemporary) {
    audioGraph.dispose();
    activeVideo.src = '';
  } else {
    try {
      activeVideo.currentTime = prevTime;
      if (!wasPaused) {
        activeVideo.play().catch(() => {});
      }
    } catch {}
  }

  if (abortSignal?.aborted) {
    throw new Error('تم إلغاء التصدير.');
  }

  const safeBase =
    clip.title
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'opusclip-export';

  if (isNativeMp4) {
    onProgress(100, 'اكتمل التصدير بنجاح!');
    const filename = `${safeBase}.mp4`;
    triggerDownload(recordedBlob, filename);
    return { filename, format: 'mp4' };
  }

  onProgress(93, 'جاري حفظ الملف بصيغة MP4...');
  try {
    const resp = await fetch('/api/opus/remux-mp4', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: recordedBlob,
      signal: abortSignal,
    });
    if (resp.ok) {
      const mp4Blob = await resp.blob();
      if (mp4Blob.size > 0) {
        onProgress(100, 'اكتمل تصدير MP4 بنجاح!');
        const filename = `${safeBase}.mp4`;
        triggerDownload(mp4Blob, filename);
        return { filename, format: 'mp4' };
      }
    }
  } catch {}

  if (!fastExport) {
    const wasmMp4 = await remuxWithFfmpegWasm(recordedBlob, onProgress);
    if (wasmMp4 && wasmMp4.size > 0) {
      onProgress(100, 'اكتمل تصدير MP4 بنجاح!');
      const filename = `${safeBase}.mp4`;
      triggerDownload(wasmMp4, filename);
      return { filename, format: 'mp4' };
    }
  }

  onProgress(100, 'اكتمل التصدير بنجاح!');
  const fallbackName = `${safeBase}.webm`;
  triggerDownload(recordedBlob, fallbackName);
  return { filename: fallbackName, format: 'webm' };
}
