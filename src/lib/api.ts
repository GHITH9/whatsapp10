// In-memory creator Bearer token (never persisted to localStorage/sessionStorage)
let memoryAuthToken = '';

export function setAuthToken(token: string) {
  memoryAuthToken = token;
}

export function getAuthToken(): string {
  return memoryAuthToken;
}

export function clearAuthToken() {
  memoryAuthToken = '';
}

export async function ensurePreviewSession(): Promise<void> {
  if (memoryAuthToken) return;
  try {
    const res = await fetch('/api/auth/session', { method: 'POST' });
    if (res.ok) {
      const data = await res.json();
      if (data?.token) memoryAuthToken = data.token;
    }
  } catch {}
}

export async function apiRequest<T = any>(
  url: string,
  init: RequestInit = {}
): Promise<{ ok: boolean; status: number; data: T | null; error?: string }> {
  const method = (init.method || 'GET').toUpperCase();
  if (method !== 'GET' && !url.startsWith('/api/auth/') && !memoryAuthToken) {
    await ensurePreviewSession();
  }
  const headers = new Headers(init.headers || {});
  if (memoryAuthToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryAuthToken}`);
  }
  const res = await fetch(url, { ...init, headers });
  let data: any = null;
  try {
    const text = await res.text();
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  return {
    ok: res.ok,
    status: res.status,
    data,
    error: !res.ok ? data?.error || `فشل الطلب (${res.status})` : undefined,
  };
}

export function sanitizeVideoUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed || trimmed.startsWith('blob:')) return '';
  try {
    const base = typeof window !== 'undefined' ? window.location.origin : 'http://localhost';
    const parsed = new URL(trimmed, base);
    const safePath = parsed.pathname
      .split('/')
      .map((seg) => {
        if (!seg) return seg;
        let decoded = seg;
        try {
          decoded = decodeURIComponent(seg);
        } catch {}
        return encodeURI(decoded);
      })
      .join('/');
    const isRelative = trimmed.startsWith('/');
    return isRelative
      ? `${safePath}${parsed.search}${parsed.hash}`
      : `${parsed.origin}${safePath}${parsed.search}${parsed.hash}`;
  } catch {
    try {
      return encodeURI(decodeURIComponent(trimmed));
    } catch {
      return encodeURI(trimmed);
    }
  }
}

export function normalizeVideoUrls(video: import('../types').VideoItem): import('../types').VideoItem {
  if (typeof window === 'undefined') return video;
  const liveOrigin = window.location.origin;
  const swapLocalhost = (raw: string): string => {
    if (!raw) return raw;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(raw) && !/^https?:\/\/(localhost|127\.0\.0\.1)/i.test(liveOrigin)) {
      return raw.replace(/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i, liveOrigin);
    }
    return raw;
  };
  const embedUrl = swapLocalhost(video.embedUrl) || `${liveOrigin}/e/${video.id}`;
  const portableEmbedUrl = video.portableToken
    ? `${embedUrl}#v=${video.portableToken}`
    : swapLocalhost(video.portableEmbedUrl) || embedUrl;
  const watchUrl = swapLocalhost(video.watchUrl) || `${liveOrigin}/w/${video.id}`;
  const externalUrl = video.externalUrl ? sanitizeVideoUrl(swapLocalhost(video.externalUrl)) : '';
  const hlsManifestUrl = video.hlsManifestUrl ? sanitizeVideoUrl(swapLocalhost(video.hlsManifestUrl)) : '';
  const directStreamUrl = sanitizeVideoUrl(swapLocalhost(video.directStreamUrl));
  const directDownloadUrl = sanitizeVideoUrl(swapLocalhost(video.directDownloadUrl)) || directStreamUrl;
  const embedHtml = `<iframe src="${embedUrl}" width="100%" height="100%" frameborder="0" allowfullscreen></iframe>`;
  const bbCode = swapLocalhost(video.bbCode || '');

  return {
    ...video,
    externalUrl,
    hlsManifestUrl,
    embedUrl,
    portableEmbedUrl,
    watchUrl,
    directStreamUrl,
    directDownloadUrl,
    embedHtml,
    bbCode,
  };
}

export function sanitizeCleanFilenamePreview(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  const ext = idx >= 0 ? fileName.slice(idx).toLowerCase() : '.mp4';
  const base = idx >= 0 ? fileName.slice(0, idx) : fileName;
  const clean = base.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  const safeExt = /\.(mp4|webm|mkv|mov|m4v)$/i.test(ext) ? ext : '.mp4';
  return `${(clean || 'video').slice(0, 48)}${safeExt}`;
}

export function generateShortIdClient(length = 6): string {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  let out = '';
  const arr = new Uint8Array(length);
  crypto.getRandomValues(arr);
  for (let i = 0; i < length; i++) {
    out += chars[arr[i] % chars.length];
  }
  return out;
}

export function encodePortableTokenClient(payload: {
  i: string;
  t: string;
  u: string;
  m?: string;
}): string {
  const json = JSON.stringify({ v: 1, ...payload });
  const bytes = new TextEncoder().encode(json);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  const b64 = btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
  return `j_${b64}`;
}

function buildSyntheticVideoFromPayload(
  parsed: {
    i: string;
    t?: string;
    u: string;
    m?: string;
    th?: string;
    r?: string;
    d?: number;
    s?: number;
  },
  token: string
): import('../types').VideoItem | null {
  try {
    const safeRaw = sanitizeVideoUrl(parsed.u);
    const u = new URL(safeRaw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const isHls = /\.m3u8(\?.*)?$/i.test(u.toString());
    const liveOrigin = typeof window !== 'undefined' ? window.location.origin : '';
    const embedUrl = `${liveOrigin}/e/${parsed.i}`;
    const portableEmbedUrl = token ? `${embedUrl}#v=${token}` : embedUrl;
    const safeUrlStr = sanitizeVideoUrl(u.toString());
    return {
      id: parsed.i,
      title: parsed.t || 'فيديو',
      originalFilename: u.pathname.split('/').pop() || 'video.mp4',
      storageKey: safeUrlStr,
      storageProvider: 'external',
      mimeType: parsed.m || (isHls ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
      fileSize: parsed.s || 0,
      durationSeconds: parsed.d || 0,
      resolution: parsed.r || '1080p',
      thumbnailUrl: parsed.th || '',
      hlsManifestUrl: isHls ? safeUrlStr : '',
      externalUrl: isHls ? '' : safeUrlStr,
      views: 0,
      bandwidthBytes: 0,
      status: 'ready',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      watchUrl: `${liveOrigin}/w/${parsed.i}`,
      embedUrl,
      portableEmbedUrl,
      portableToken: token,
      directStreamUrl: safeUrlStr,
      directDownloadUrl: safeUrlStr,
      signedStreamPath: '',
      embedHtml: `<iframe src="${portableEmbedUrl}" width="100%" height="100%" frameborder="0" allowfullscreen></iframe>`,
      bbCode: `[URL=${portableEmbedUrl}]${parsed.t || 'Video'}[/URL]`,
      tokenExpiresAt: Date.now() + 3600 * 1000,
    };
  } catch {
    return null;
  }
}

export function decodePortableTokenSync(
  videoId: string,
  token: string,
  directUrlParam?: string
): import('../types').VideoItem | null {
  if (directUrlParam) {
    return buildSyntheticVideoFromPayload(
      { i: videoId, u: directUrlParam, t: 'فيديو مباشر' },
      token
    );
  }
  const clean = String(token || '').trim();
  if (!clean.startsWith('j_')) return null;
  try {
    const b64 = clean.slice(2).replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const bin = atob(b64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const json = new TextDecoder().decode(bytes);
    const parsed = JSON.parse(json);
    if (!parsed || parsed.v !== 1 || !parsed.u) return null;
    return buildSyntheticVideoFromPayload(parsed, clean);
  } catch {
    return null;
  }
}

export async function decodePortableTokenClient(
  token: string
): Promise<import('../types').VideoItem | null> {
  const clean = String(token || '').trim();
  if (!clean) return null;

  const syncDecoded = decodePortableTokenSync('video', clean);
  if (syncDecoded) return syncDecoded;

  // 1. Try server-side decode endpoint for legacy zlib tokens
  try {
    const res = await fetch('/api/videos/decode', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: clean }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.video) return normalizeVideoUrls(data.video);
    }
  } catch {}

  // 2. Pure browser fallback via DecompressionStream('deflate-raw')
  try {
    if (typeof DecompressionStream === 'undefined') return null;
    const base64 = clean.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const bin = atob(base64 + pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const ds = new DecompressionStream('deflate-raw');
    const stream = new Blob([bytes]).stream().pipeThrough(ds);
    const text = await new Response(stream).text();
    const parsed = JSON.parse(text);
    if (!parsed || parsed.v !== 1 || !parsed.u) return null;
    return buildSyntheticVideoFromPayload(parsed, clean);
  } catch {
    return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const idx = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** idx).toFixed(idx >= 2 ? 1 : 0)} ${units[idx]}`;
}

export function formatSpeed(bytesPerSec: number): string {
  if (!bytesPerSec || bytesPerSec <= 0) return '0 MB/s';
  if (bytesPerSec < 1024 * 1024) {
    return `${(bytesPerSec / 1024).toFixed(0)} KB/s`;
  }
  return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
}

export function formatDuration(seconds: number): string {
  if (!seconds || seconds <= 0) return '0:00';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '--';
  if (seconds < 60) return `${Math.ceil(seconds)} ث`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `${mins} د ${secs} ث`;
}

export function formatRelativeTime(isoDate: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(isoDate).getTime()) / 1000));
  if (diffSec < 60) return 'الآن';
  if (diffSec < 3600) return `منذ ${Math.floor(diffSec / 60)} د`;
  if (diffSec < 86400) return `منذ ${Math.floor(diffSec / 3600)} س`;
  return `منذ ${Math.floor(diffSec / 86400)} ي`;
}

function resolutionFromHeight(height: number): string {
  if (height >= 2160) return '4K UHD';
  if (height >= 1440) return '1440p';
  if (height >= 1080) return '1080p';
  if (height >= 720) return '720p';
  if (height > 0) return `${height}p`;
  return '1080p';
}

function captureCanvasThumbnail(
  video: HTMLVideoElement
): Promise<{ blob: Blob | null; dataUrl: string }> {
  return new Promise((resolve) => {
    try {
      const canvas = document.createElement('canvas');
      const targetW = 640;
      const aspect =
        video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : 16 / 9;
      canvas.width = targetW;
      canvas.height = Math.round(targetW / aspect);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ blob: null, dataUrl: '' });
        return;
      }
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
      canvas.toBlob(
        (blob) => resolve({ blob, dataUrl }),
        'image/jpeg',
        0.82
      );
    } catch {
      resolve({ blob: null, dataUrl: '' });
    }
  });
}

export async function extractRemoteVideoMeta(videoUrl: string): Promise<{
  durationSeconds: number;
  resolution: string;
  fileSize: number;
  thumbnailDataUrl: string;
}> {
  const cleanUrl = sanitizeVideoUrl(videoUrl);
  const isHls = /\.m3u8(\?.*)?$/i.test(cleanUrl);

  const probePromise = apiRequest<{ fileSize?: number }>('/api/videos/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ videoUrl: cleanUrl }),
  })
    .then((r) => (r.ok && r.data?.fileSize ? r.data.fileSize : 0))
    .catch(() => 0);

  const mediaPromise = (async (): Promise<{
    durationSeconds: number;
    resolution: string;
    thumbnailDataUrl: string;
  }> => {
    if (isHls) {
      try {
        const HlsMod = (await import('hls.js')).default;
        if (HlsMod.isSupported()) {
          return await new Promise<{
            durationSeconds: number;
            resolution: string;
            thumbnailDataUrl: string;
          }>((resolve) => {
            const video = document.createElement('video');
            video.muted = true;
            video.playsInline = true;
            video.crossOrigin = 'anonymous';
            const hls = new HlsMod({ enableWorker: true });
            let settled = false;
            const finish = (res: { durationSeconds: number; resolution: string; thumbnailDataUrl: string }) => {
              if (settled) return;
              settled = true;
              video.onseeked = null;
              try {
                hls.destroy();
              } catch {}
              video.removeAttribute('src');
              video.remove();
              resolve(res);
            };
            const timer = setTimeout(() => {
              finish({ durationSeconds: 0, resolution: '1080p', thumbnailDataUrl: '' });
            }, 7000);

            hls.on(HlsMod.Events.MANIFEST_PARSED, (_e, data) => {
              const maxH = Math.max(0, ...data.levels.map((l) => l.height || 0));
              const resLabel = maxH > 0 ? resolutionFromHeight(maxH) : 'HLS ABR';
              hls.on(HlsMod.Events.LEVEL_LOADED, (_e2, lvl) => {
                const dur = Math.round(lvl.details?.totalduration || 0);
                video.currentTime = dur > 2 ? 1 : 0.1;
                video.onseeked = async () => {
                  clearTimeout(timer);
                  const shot = await captureCanvasThumbnail(video);
                  finish({ durationSeconds: dur, resolution: resLabel, thumbnailDataUrl: shot.dataUrl });
                };
                setTimeout(() => {
                  clearTimeout(timer);
                  finish({ durationSeconds: dur, resolution: resLabel, thumbnailDataUrl: '' });
                }, 2000);
              });
            });
            hls.on(HlsMod.Events.ERROR, (_e, d) => {
              if (d.fatal) {
                clearTimeout(timer);
                finish({ durationSeconds: 0, resolution: 'HLS ABR', thumbnailDataUrl: '' });
              }
            });
            hls.loadSource(cleanUrl);
            hls.attachMedia(video);
          });
        }
      } catch {}
    }

    const runDirectProbe = (withCors: boolean) =>
      new Promise<{
        ok: boolean;
        durationSeconds: number;
        resolution: string;
        thumbnailDataUrl: string;
      }>((resProbe) => {
        const video = document.createElement('video');
        video.preload = 'metadata';
        video.muted = true;
        video.playsInline = true;
        if (withCors) video.crossOrigin = 'anonymous';

        let done = false;
        const finish = (out: {
          ok: boolean;
          durationSeconds: number;
          resolution: string;
          thumbnailDataUrl: string;
        }) => {
          if (done) return;
          done = true;
          video.onloadedmetadata = null;
          video.onseeked = null;
          video.onerror = null;
          video.removeAttribute('src');
          video.remove();
          resProbe(out);
        };

        const timer = setTimeout(() => {
          finish({ ok: false, durationSeconds: 0, resolution: '1080p', thumbnailDataUrl: '' });
        }, 5500);

        video.onloadedmetadata = () => {
          const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
          const resolution = resolutionFromHeight(video.videoHeight || 0);
          if (!withCors) {
            clearTimeout(timer);
            finish({ ok: true, durationSeconds: duration, resolution, thumbnailDataUrl: '' });
            return;
          }
          video.currentTime = duration > 2 ? Math.min(duration * 0.08, 2) : 0.2;
          video.onseeked = async () => {
            clearTimeout(timer);
            const shot = await captureCanvasThumbnail(video);
            finish({
              ok: true,
              durationSeconds: duration,
              resolution,
              thumbnailDataUrl: shot.dataUrl,
            });
          };
        };

        video.onerror = () => {
          clearTimeout(timer);
          finish({ ok: false, durationSeconds: 0, resolution: '1080p', thumbnailDataUrl: '' });
        };

        video.src = cleanUrl;
      });

    // Try with CORS first for canvas thumbnail capture; fall back without CORS for duration & resolution
    const corsAttempt = await runDirectProbe(true);
    if (corsAttempt.ok) {
      return {
        durationSeconds: corsAttempt.durationSeconds,
        resolution: corsAttempt.resolution,
        thumbnailDataUrl: corsAttempt.thumbnailDataUrl,
      };
    }
    const noCorsAttempt = await runDirectProbe(false);
    return {
      durationSeconds: noCorsAttempt.durationSeconds,
      resolution: noCorsAttempt.resolution,
      thumbnailDataUrl: '',
    };
  })();

  const [fileSize, media] = await Promise.all([probePromise, mediaPromise]);
  return {
    durationSeconds: media.durationSeconds,
    resolution: media.resolution,
    fileSize,
    thumbnailDataUrl: media.thumbnailDataUrl,
  };
}

export function extractVideoMetaAndThumbnail(
  file: File
): Promise<{ durationSeconds: number; resolution: string; thumbnailBlob: Blob | null; previewDataUrl: string }> {
  return new Promise((resolve) => {
    const objectUrl = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    video.muted = true;
    video.playsInline = true;

    let finished = false;
    const finish = (result: {
      durationSeconds: number;
      resolution: string;
      thumbnailBlob: Blob | null;
      previewDataUrl: string;
    }) => {
      if (finished) return;
      finished = true;
      URL.revokeObjectURL(objectUrl);
      video.onloadedmetadata = null;
      video.onseeked = null;
      video.onerror = null;
      video.removeAttribute('src');
      video.remove();
      resolve(result);
    };

    const timeout = setTimeout(() => {
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      const resolution = resolutionFromHeight(video.videoHeight || 0);
      finish({ durationSeconds: duration, resolution, thumbnailBlob: null, previewDataUrl: '' });
    }, 6500);

    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? Math.round(video.duration) : 0;
      const resolution = resolutionFromHeight(video.videoHeight || 0);
      const seekTarget = duration > 2 ? Math.min(duration * 0.1, 2) : 0.2;
      video.currentTime = seekTarget;

      video.onseeked = async () => {
        clearTimeout(timeout);
        const shot = await captureCanvasThumbnail(video);
        finish({
          durationSeconds: duration,
          resolution,
          thumbnailBlob: shot.blob,
          previewDataUrl: shot.dataUrl,
        });
      };
    };

    video.onerror = () => {
      clearTimeout(timeout);
      finish({ durationSeconds: 0, resolution: '1080p', thumbnailBlob: null, previewDataUrl: '' });
    };

    video.src = objectUrl;
  });
}

function parseUploadErrorMessage(status: number, bodyText: string, isExternalS3: boolean): string {
  let detail = '';
  try {
    const parsed = JSON.parse(bodyText);
    if (parsed?.error) detail = parsed.error;
  } catch {
    const xmlMsg = bodyText.match(/<Message>([^<]+)<\/Message>/i);
    const xmlCode = bodyText.match(/<Code>([^<]+)<\/Code>/i);
    if (xmlCode || xmlMsg) {
      detail = [xmlCode?.[1], xmlMsg?.[1]].filter(Boolean).join(': ');
    }
  }

  if (status === 401) {
    return isExternalS3
      ? `رفض التخزين السحابي (401): تحقق من صحة مفاتيح R2 API وتوقيت الخادم.${detail ? ` (${detail})` : ''}`
      : `خطأ مصادقة الخادم (401): يرجى تحديث الصفحة أو إدخال رمز الدخول.${detail ? ` (${detail})` : ''}`;
  }
  if (status === 403) {
    return isExternalS3
      ? `صلاحيات R2/S3 مرفوضة (403): تأكد من صلاحية Object Read & Write ومفاتيح R2 في الإعدادات.${detail ? ` (${detail})` : ''}`
      : `تم رفض الطلب (403).${detail ? ` (${detail})` : ''}`;
  }
  return `فشل رفع الجزء برمز الحالة ${status}${detail ? `: ${detail}` : ''}`;
}

export async function uploadBinaryWithProgress(
  url: string,
  method: 'PUT' | 'POST',
  body: Blob,
  headers: Record<string, string>,
  onProgress: (loadedBytes: number) => void,
  signal?: AbortSignal,
  options?: { includeAuth?: boolean }
): Promise<{ status: number; etag: string; responseText: string }> {
  const includeAuth = Boolean(options?.includeAuth);
  if (includeAuth && !memoryAuthToken) {
    await ensurePreviewSession();
  }

  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open(method, url, true);
    for (const [key, val] of Object.entries(headers)) {
      xhr.setRequestHeader(key, val);
    }
    if (includeAuth && memoryAuthToken && !headers.Authorization) {
      xhr.setRequestHeader('Authorization', `Bearer ${memoryAuthToken}`);
    }

    const abortHandler = () => {
      xhr.abort();
      reject(new Error('Upload cancelled'));
    };
    if (signal) {
      if (signal.aborted) {
        reject(new Error('Upload cancelled'));
        return;
      }
      signal.addEventListener('abort', abortHandler, { once: true });
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onProgress(evt.loaded);
      }
    };

    xhr.onload = () => {
      signal?.removeEventListener('abort', abortHandler);
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = (xhr.getResponseHeader('ETag') || xhr.getResponseHeader('etag') || '').replace(/"/g, '');
        resolve({ status: xhr.status, etag, responseText: xhr.responseText });
      } else {
        reject(new Error(parseUploadErrorMessage(xhr.status, xhr.responseText || '', !includeAuth)));
      }
    };

    xhr.onerror = () => {
      signal?.removeEventListener('abort', abortHandler);
      const msg = !includeAuth
        ? 'تعذر الاتصال بحاوية Cloudflare R2 (تحقق من إعدادات CORS في R2 والسماح بطريقة PUT وترويسة ETag).'
        : 'خطأ في الشبكة أثناء رفع جزء من الفيديو.';
      reject(new Error(msg));
    };

    xhr.send(body);
  });
}
