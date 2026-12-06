import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { IncomingMessage, ServerResponse } from 'http';
import {
  abortMultipartUpload,
  completeMultipartUpload,
  createMultipartUpload,
  createPresignedGetUrl,
  createPresignedPartUrls,
  createPresignedPutUrl,
  deleteS3Object,
  getConfiguredBucketName,
  getS3PublicBaseUrl,
  getStorageProviderName,
  isS3Configured,
  resetS3ClientCache,
} from './s3.ts';
import { decodePortableToken, encodePortableToken } from './portable.ts';
import {
  createSessionToken,
  generateShortId,
  hashPasscode,
  signStreamToken,
  validateReferer,
  verifyPasscode,
  verifySessionToken,
  verifyStreamToken,
} from './signing.ts';
import {
  CHUNKS_DIR,
  THUMBNAILS_DIR,
  VIDEOS_DIR,
  clearR2Config,
  deleteVideoRecordAsync,
  ensureStorageDirs,
  getAuthConfig,
  getR2Config,
  getSecurityConfig,
  getVideoByIdAsync,
  listVideosAsync,
  resolveConfinedPath,
  resolveConfinedSubdir,
  saveAuthConfig,
  saveR2Config,
  saveSecurityConfig,
  upsertVideoAsync,
  type VideoRecord,
} from './store.ts';
import { handleOpusApiRequest } from './opus.ts';
import { handleDirectorApiRequest } from './director.ts';

const MAX_LOCAL_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB local disk cap
const MAX_S3_UPLOAD_BYTES = 50 * 1024 * 1024 * 1024; // 50 GB S3/R2 multipart cap
const ALLOWED_VIDEO_EXTS = ['.mp4', '.webm', '.mkv', '.mov', '.m4v'];

function getSafeVideoExt(fileName: string): string {
  const ext = path.extname(fileName || '').toLowerCase();
  return ALLOWED_VIDEO_EXTS.includes(ext) ? ext : '.mp4';
}

function getMimeFromExt(ext: string): string {
  switch (ext.toLowerCase()) {
    case '.webm':
      return 'video/webm';
    case '.mkv':
      return 'video/x-matroska';
    case '.mov':
      return 'video/quicktime';
    case '.m4v':
    case '.mp4':
    default:
      return 'video/mp4';
  }
}

function sanitizeFilenameBase(fileName: string): string {
  const base = path.basename(fileName || 'video', path.extname(fileName || ''));
  const clean = base.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (clean || 'video').slice(0, 48);
}

function isValidS3StorageKey(storageKey: string, expectedShortId?: string): boolean {
  if (!/^videos\/[a-zA-Z0-9_-]{4,24}\/[a-zA-Z0-9._-]+$/.test(storageKey)) {
    return false;
  }
  if (storageKey.includes('..')) return false;
  if (expectedShortId && !storageKey.startsWith(`videos/${expectedShortId}/`)) {
    return false;
  }
  return true;
}

function setPublicMediaCors(res: ServerResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range');
  res.setHeader(
    'Access-Control-Expose-Headers',
    'Content-Range, Accept-Ranges, Content-Length, Content-Disposition'
  );
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
}

function setSameOriginCors(req: IncomingMessage, res: ServerResponse) {
  const origin = req.headers.origin;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  if (origin && host) {
    try {
      const originHost = new URL(origin).host;
      if (originHost === host) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
      }
    } catch {}
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PATCH, PUT, DELETE, OPTIONS');
  res.setHeader(
    'Access-Control-Allow-Headers',
    'Content-Type, Authorization, x-upload-id, x-chunk-index, x-video-id'
  );
}

function sendJson(res: ServerResponse, statusCode: number, data: unknown) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = statusCode;
  res.end(JSON.stringify(data));
}

async function parseJsonBody(req: IncomingMessage, maxBytes = 1024 * 1024): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Request body too large'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

async function streamRequestToFile(req: IncomingMessage, destPath: string, maxBytes: number): Promise<number> {
  const tmpPath = `${destPath}.${crypto.randomBytes(4).toString('hex')}.part`;
  return new Promise((resolve, reject) => {
    let bytesWritten = 0;
    let settled = false;
    const writeStream = fs.createWriteStream(tmpPath);

    const cleanup = () => {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
    };

    req.on('data', (chunk: Buffer) => {
      bytesWritten += chunk.length;
      if (bytesWritten > maxBytes && !settled) {
        settled = true;
        writeStream.destroy();
        cleanup();
        reject(new Error('Upload payload exceeds limit'));
      }
    });

    req.on('aborted', () => {
      if (settled) return;
      settled = true;
      writeStream.destroy();
      cleanup();
      reject(new Error('Upload aborted'));
    });

    writeStream.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    });

    writeStream.on('finish', () => {
      if (settled) return;
      settled = true;
      try {
        fs.renameSync(tmpPath, destPath);
        resolve(bytesWritten);
      } catch (err) {
        cleanup();
        reject(err);
      }
    });

    req.pipe(writeStream);
  });
}

function appendChunkToStream(chunkPath: string, writeStream: fs.WriteStream): Promise<void> {
  return new Promise((resolve, reject) => {
    const readStream = fs.createReadStream(chunkPath, { highWaterMark: 1024 * 1024 });
    readStream.on('error', reject);
    readStream.on('end', resolve);
    readStream.pipe(writeStream, { end: false });
  });
}

function getBaseUrl(req: IncomingMessage): string {
  const envUrl = (process.env.APP_URL || '').trim().replace(/\/+$/, '');
  const protoHeader = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const forwardedHost = String(req.headers['x-forwarded-host'] || '').split(',')[0].trim();
  const directHost = String(req.headers.host || '').split(',')[0].trim();
  const originHeader = String(req.headers.origin || '').trim();

  if (forwardedHost) {
    const proto = protoHeader || 'https';
    return `${proto}://${forwardedHost}`;
  }
  if (originHeader && /^https?:\/\//i.test(originHeader)) {
    try {
      const parsedOrigin = new URL(originHeader);
      if (parsedOrigin.hostname !== 'localhost' && parsedOrigin.hostname !== '127.0.0.1') {
        return parsedOrigin.origin;
      }
    } catch {}
  }
  if (directHost && !directHost.startsWith('localhost') && !directHost.startsWith('127.0.0.1')) {
    const proto = protoHeader || 'https';
    return `${proto}://${directHost}`;
  }
  if (envUrl) return envUrl;
  if (directHost) {
    const proto = protoHeader || 'http';
    return `${proto}://${directHost}`;
  }
  return 'http://localhost:3000';
}

function getPortableSourceUrl(video: VideoRecord): string {
  if (video.hlsManifestUrl && /^https?:\/\//i.test(video.hlsManifestUrl)) {
    return video.hlsManifestUrl;
  }
  if (video.externalUrl && /^https?:\/\//i.test(video.externalUrl)) {
    return video.externalUrl;
  }
  if (video.storageProvider !== 'local' && video.storageProvider !== 'external') {
    const publicBase = getS3PublicBaseUrl();
    if (publicBase && video.storageKey) {
      return `${publicBase}/${video.storageKey}`;
    }
  }
  return '';
}

function enrichVideoWithLinks(video: VideoRecord, req: IncomingMessage) {
  const baseUrl = getBaseUrl(req);
  const security = getSecurityConfig();
  const expiresAt = Date.now() + security.tokenTtlSeconds * 1000;
  const token = signStreamToken(video.id, expiresAt);
  const signedStreamPath = `/api/stream/${video.id}?token=${encodeURIComponent(token)}&expires=${expiresAt}`;
  const embedUrl = `${baseUrl}/e/${video.id}`;
  const watchUrl = `${baseUrl}/w/${video.id}`;
  const portableSource = getPortableSourceUrl(video);
  const directStreamUrl = portableSource || `${baseUrl}${signedStreamPath}`;
  const directDownloadUrl = portableSource || `${baseUrl}${signedStreamPath}&download=1`;
  const portableToken = portableSource
    ? encodePortableToken({
        v: 1,
        i: video.id,
        t: video.title,
        u: portableSource,
        m: video.mimeType,
        th:
          video.thumbnailUrl && /^https?:\/\//i.test(video.thumbnailUrl)
            ? video.thumbnailUrl
            : undefined,
        r: video.resolution,
        d: video.durationSeconds,
        s: video.fileSize,
      })
    : '';
  const portableEmbedUrl = portableToken ? `${embedUrl}#v=${portableToken}` : embedUrl;
  const embedHtml = `<iframe src="${embedUrl}" width="100%" height="100%" frameborder="0" allowfullscreen></iframe>`;

  const absoluteThumb =
    video.thumbnailUrl && /^https?:\/\//i.test(video.thumbnailUrl)
      ? video.thumbnailUrl
      : video.thumbnailUrl
        ? `${baseUrl}${video.thumbnailUrl}`
        : '';
  const bbCode = absoluteThumb
    ? `[URL=${embedUrl}][IMG]${absoluteThumb}[/IMG]\n${video.title} (${video.resolution || 'HD'})[/URL]`
    : `[URL=${embedUrl}]مشاهدة: ${video.title} (${video.resolution || 'HD'})[/URL]`;

  return {
    ...video,
    watchUrl,
    embedUrl,
    portableEmbedUrl,
    portableToken,
    directStreamUrl,
    directDownloadUrl,
    signedStreamPath,
    embedHtml,
    bbCode,
    tokenExpiresAt: expiresAt,
  };
}

function isCreatorAuthorized(req: IncomingMessage): boolean {
  const auth = getAuthConfig();
  const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
  const hasPasscode = Boolean(envPasscode || (auth.passcodeHash && auth.passcodeSalt));

  // Verify Bearer token when provided
  if (verifySessionToken(req.headers.authorization, auth.tokenSecret)) {
    return true;
  }

  // If a passcode is configured or claimed, require a valid Bearer token
  if (hasPasscode) {
    return false;
  }

  // In unconfigured preview mode, allow same-origin / preview requests
  return true;
}

function validateExternalMediaUrl(rawUrl: string): { valid: boolean; normalized?: string; error?: string } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, error: 'يرجى إدخال رابط الفيديو المباشر' };
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, error: 'الرابط غير صالح، تأكد من أنه يبدأ بـ https://' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, error: 'يُسمح فقط بروابط http:// أو https://' };
  }
  const host = parsed.hostname.toLowerCase();
  const isPrivateOrLoopback =
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host);

  if (isPrivateOrLoopback) {
    return { valid: false, error: 'عناوين الشبكة المحلية غير مسموح بها' };
  }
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
  return { valid: true, normalized: `${parsed.origin}${safePath}${parsed.search}${parsed.hash}` };
}

function resolveLocalVideoFile(storageKey: string): string | null {
  const fileName = path.basename(storageKey);
  const resolved = resolveConfinedPath(VIDEOS_DIR, fileName);
  if (!resolved || !fs.existsSync(resolved)) return null;
  return resolved;
}

export async function handleApiRequest(req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  ensureStorageDirs();
  const url = new URL(req.url || '/', 'http://localhost');
  const pathname = url.pathname.replace(/\/+$/, '') || '/';

  if (
    pathname.startsWith('/api/upload/') ||
    pathname.startsWith('/api/stream/') ||
    pathname.startsWith('/api/opus/') ||
    pathname.startsWith('/api/director/')
  ) {
    req.setTimeout?.(0);
    res.setTimeout?.(0);
  }

  const isPublicEndpoint =
    pathname === '/api/health' ||
    pathname === '/api/videos/decode' ||
    pathname.startsWith('/api/stream/') ||
    pathname.startsWith('/api/thumbnails/') ||
    (pathname.startsWith('/api/videos/') && (req.method === 'GET' || pathname.endsWith('/view')));

  if (req.method === 'OPTIONS') {
    if (isPublicEndpoint) {
      setPublicMediaCors(res);
    } else {
      setSameOriginCors(req, res);
    }
    res.statusCode = 204;
    res.end();
    return true;
  }

  if (isPublicEndpoint) {
    setPublicMediaCors(res);
  } else {
    setSameOriginCors(req, res);
  }

  if (pathname.startsWith('/api/opus/')) {
    const handledOpus = await handleOpusApiRequest(req, res, pathname, url);
    if (handledOpus) return true;
  }

  if (pathname.startsWith('/api/director/')) {
    const handledDirector = await handleDirectorApiRequest(req, res, pathname);
    if (handledDirector) return true;
  }

  // ---------------------------------------------------------------------------
  // 1. Health & Storage Diagnostics
  // ---------------------------------------------------------------------------
  if (pathname === '/api/health' && req.method === 'GET') {
    sendJson(res, 200, {
      ok: true,
      storageProvider: getStorageProviderName(),
      s3Configured: isS3Configured(),
      timestamp: new Date().toISOString(),
    });
    return true;
  }

  if (pathname === '/api/storage/status' && req.method === 'GET') {
    const videos = await listVideosAsync();
    const totalSize = videos.reduce((acc, v) => acc + (v.fileSize || 0), 0);
    const totalViews = videos.reduce((acc, v) => acc + (v.views || 0), 0);
    const totalBandwidth = videos.reduce((acc, v) => acc + (v.bandwidthBytes || 0), 0);
    sendJson(res, 200, {
      s3Configured: isS3Configured(),
      provider: getStorageProviderName(),
      bucket: isS3Configured() ? getConfiguredBucketName() : 'local-disk',
      publicUrlConfigured: Boolean(getS3PublicBaseUrl()),
      maxUploadBytes: isS3Configured() ? MAX_S3_UPLOAD_BYTES : MAX_LOCAL_UPLOAD_BYTES,
      stats: {
        totalVideos: videos.length,
        totalSizeBytes: totalSize,
        totalViews,
        totalBandwidthBytes: totalBandwidth,
      },
    });
    return true;
  }

  // ---------------------------------------------------------------------------
  // 1b. Cloudflare R2 Settings (UI-Configurable Credentials, Secret Never Returned)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/settings/r2' && req.method === 'GET') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    const saved = getR2Config();
    const envEndpoint = (process.env.S3_ENDPOINT || '').trim();
    const envBucket = (process.env.S3_BUCKET || '').trim();
    const envAccessKey = (process.env.S3_ACCESS_KEY_ID || '').trim();
    const envSecret = (process.env.S3_SECRET_ACCESS_KEY || '').trim();
    const envPublic = (process.env.S3_PUBLIC_URL || '').trim().replace(/\/+$/, '');

    const activeAccountId =
      saved?.accountId ||
      (envEndpoint.match(/^https?:\/\/([a-z0-9-]+)\.r2\.cloudflarestorage\.com/i)?.[1] || '');
    const activeAccessKey = saved?.accessKeyId || envAccessKey;
    const activeSecret = saved?.secretAccessKey || envSecret;
    const maskedAccessKey =
      activeAccessKey.length > 8
        ? `${activeAccessKey.slice(0, 4)}••••${activeAccessKey.slice(-4)}`
        : activeAccessKey
          ? '••••'
          : '';

    sendJson(res, 200, {
      configured: isS3Configured(),
      provider: getStorageProviderName(),
      accountId: activeAccountId,
      endpoint: saved?.endpoint || (activeAccountId ? `https://${activeAccountId}.r2.cloudflarestorage.com` : envEndpoint),
      bucketName: saved?.bucketName || envBucket,
      publicUrl: saved?.publicUrl || envPublic,
      hasAccessKey: Boolean(activeAccessKey),
      hasSecretKey: Boolean(activeSecret),
      maskedAccessKey,
      managedByEnv: Boolean(!saved?.accessKeyId && envAccessKey),
    });
    return true;
  }

  if (pathname === '/api/settings/r2' && req.method === 'PUT') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      const existing = getR2Config();

      const rawAccountOrEndpoint = String(body.accountId || '').trim();
      let accountId = rawAccountOrEndpoint;
      let endpoint = '';

      if (/^https?:\/\//i.test(rawAccountOrEndpoint)) {
        const epCheck = validateExternalMediaUrl(rawAccountOrEndpoint);
        if (!epCheck.valid || !epCheck.normalized) {
          sendJson(res, 400, { error: epCheck.error || 'عنوان S3 Endpoint غير صالح' });
          return true;
        }
        const parsedEp = new URL(epCheck.normalized);
        endpoint = parsedEp.origin;
        accountId = parsedEp.hostname.split('.')[0] || rawAccountOrEndpoint;
      } else {
        accountId = rawAccountOrEndpoint.replace(/[^a-zA-Z0-9_-]/g, '');
        if (!accountId) {
          sendJson(res, 400, { error: 'يرجى إدخال Cloudflare Account ID صالح' });
          return true;
        }
        endpoint = `https://${accountId}.r2.cloudflarestorage.com`;
      }

      const bucketName = String(body.bucketName || '').trim();
      if (!bucketName) {
        sendJson(res, 400, { error: 'يرجى إدخال اسم حاوية R2 (Bucket Name)' });
        return true;
      }

      const accessKeyId = String(body.accessKeyId || existing?.accessKeyId || '').trim();
      const secretAccessKey = String(body.secretAccessKey || existing?.secretAccessKey || '').trim();
      if (!accessKeyId || !secretAccessKey) {
        sendJson(res, 400, { error: 'يرجى إدخال Access Key ID و Secret Access Key' });
        return true;
      }

      const rawPublicUrl = String(body.publicUrl || '').trim().replace(/\/+$/, '');
      let publicUrl = '';
      if (rawPublicUrl) {
        const pubCheck = validateExternalMediaUrl(rawPublicUrl);
        if (!pubCheck.valid || !pubCheck.normalized) {
          sendJson(res, 400, { error: pubCheck.error || 'رابط Public R2.dev غير صالح' });
          return true;
        }
        publicUrl = pubCheck.normalized.replace(/\/+$/, '');
      }

      saveR2Config({
        accountId,
        endpoint,
        bucketName,
        accessKeyId,
        secretAccessKey,
        publicUrl,
        updatedAt: new Date().toISOString(),
      });
      resetS3ClientCache();

      sendJson(res, 200, {
        saved: true,
        configured: isS3Configured(),
        provider: getStorageProviderName(),
        bucket: getConfiguredBucketName(),
        publicUrlConfigured: Boolean(getS3PublicBaseUrl()),
      });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'فشل حفظ إعدادات Cloudflare R2' });
    }
    return true;
  }

  if (pathname === '/api/settings/r2' && req.method === 'DELETE') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    clearR2Config();
    resetS3ClientCache();
    sendJson(res, 200, { cleared: true, configured: isS3Configured() });
    return true;
  }

  // ---------------------------------------------------------------------------
  // 2. Creator Authentication (scrypt passcode + in-memory Bearer token)
  // ---------------------------------------------------------------------------
  if (pathname === '/api/auth/status' && req.method === 'GET') {
    const auth = getAuthConfig();
    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    const isClaimed = Boolean(envPasscode || (auth.passcodeHash && auth.passcodeSalt));
    const authenticated = verifySessionToken(req.headers.authorization, auth.tokenSecret);
    sendJson(res, 200, {
      requiresLogin: isClaimed,
      isClaimed,
      managedByEnv: Boolean(envPasscode),
      authenticated,
    });
    return true;
  }

  if (pathname === '/api/auth/session' && req.method === 'POST') {
    const auth = getAuthConfig();
    const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
    if (envPasscode || (auth.passcodeHash && auth.passcodeSalt)) {
      sendJson(res, 401, { error: 'Passcode required' });
      return true;
    }
    const token = createSessionToken(auth.tokenSecret);
    sendJson(res, 200, { token, openPreviewMode: true });
    return true;
  }

  if (pathname === '/api/auth/claim' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const passcode = String(body.passcode || '').trim();
      if (passcode.length < 6) {
        sendJson(res, 400, { error: 'Passcode must be at least 6 characters' });
        return true;
      }
      const auth = getAuthConfig();
      const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
      if (envPasscode || (auth.passcodeHash && auth.passcodeSalt)) {
        sendJson(res, 409, { error: 'Passcode is already configured' });
        return true;
      }
      const salt = crypto.randomBytes(16).toString('hex');
      auth.passcodeSalt = salt;
      auth.passcodeHash = hashPasscode(passcode, salt);
      saveAuthConfig(auth);
      const token = createSessionToken(auth.tokenSecret);
      sendJson(res, 200, { token, claimed: true });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Invalid request' });
    }
    return true;
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req);
      const passcode = String(body.passcode || '').trim();
      const auth = getAuthConfig();
      const envPasscode = (process.env.ADMIN_PASSCODE || '').trim();
      let valid = false;

      if (envPasscode) {
        const a = Buffer.from(passcode);
        const b = Buffer.from(envPasscode);
        valid = a.length === b.length && crypto.timingSafeEqual(a, b);
      } else if (auth.passcodeHash && auth.passcodeSalt) {
        valid = verifyPasscode(passcode, auth.passcodeSalt, auth.passcodeHash);
      }

      if (!valid) {
        sendJson(res, 401, { error: 'Invalid creator passcode' });
        return true;
      }
      const token = createSessionToken(auth.tokenSecret);
      sendJson(res, 200, { token });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Invalid request' });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // 3. Videos CRUD & Public Metadata
  // ---------------------------------------------------------------------------
  if (pathname === '/api/videos' && req.method === 'GET') {
    const videos = (await listVideosAsync()).map((v) => enrichVideoWithLinks(v, req));
    sendJson(res, 200, { videos });
    return true;
  }

  if (pathname === '/api/videos/probe' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'يرجى تسجيل الدخول كمنشئ أولاً' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      const urlCheck = validateExternalMediaUrl(body.videoUrl);
      if (!urlCheck.valid || !urlCheck.normalized) {
        sendJson(res, 400, { error: urlCheck.error || 'رابط غير صالح' });
        return true;
      }

      let currentUrl = urlCheck.normalized;
      let fileSize = 0;
      let contentType = '';

      for (let hop = 0; hop < 3; hop++) {
        const headRes = await fetch(currentUrl, {
          method: 'HEAD',
          redirect: 'manual',
          signal: AbortSignal.timeout(5000),
        });
        if (headRes.status >= 300 && headRes.status < 400) {
          const location = headRes.headers.get('location');
          if (!location) break;
          const nextUrl = new URL(location, currentUrl).toString();
          const nextCheck = validateExternalMediaUrl(nextUrl);
          if (!nextCheck.valid || !nextCheck.normalized) break;
          currentUrl = nextCheck.normalized;
          continue;
        }
        const cl = Number(headRes.headers.get('content-length') || 0);
        if (Number.isFinite(cl) && cl > 0) fileSize = cl;
        contentType = headRes.headers.get('content-type') || '';
        break;
      }

      sendJson(res, 200, { fileSize, contentType });
    } catch {
      sendJson(res, 200, { fileSize: 0, contentType: '' });
    }
    return true;
  }

  if (pathname === '/api/videos/import' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'يرجى تسجيل الدخول كمنشئ أولاً' });
      return true;
    }
    try {
      const body = await parseJsonBody(req, 3 * 1024 * 1024);
      const urlCheck = validateExternalMediaUrl(body.videoUrl);
      if (!urlCheck.valid || !urlCheck.normalized) {
        sendJson(res, 400, { error: urlCheck.error || 'رابط فيديو غير صالح' });
        return true;
      }

      let shortId = generateShortId(8);
      while (await getVideoByIdAsync(shortId)) {
        shortId = generateShortId(8);
      }

      const rawThumb = String(body.thumbnailUrl || '').trim();
      const rawThumbDataUrl = String(body.thumbnailDataUrl || '').trim();
      let safeThumb = '';
      if (rawThumbDataUrl.startsWith('data:image/jpeg;base64,')) {
        const b64 = rawThumbDataUrl.slice('data:image/jpeg;base64,'.length);
        const buf = Buffer.from(b64, 'base64');
        if (buf.length > 0 && buf.length <= 2 * 1024 * 1024) {
          const fileName = `${shortId}.jpg`;
          const destPath = resolveConfinedPath(THUMBNAILS_DIR, fileName);
          if (destPath) {
            fs.writeFileSync(destPath, buf);
            safeThumb = `/api/thumbnails/${fileName}`;
          }
        }
      } else if (rawThumb) {
        const thumbCheck = validateExternalMediaUrl(rawThumb);
        if (thumbCheck.valid && thumbCheck.normalized) {
          safeThumb = thumbCheck.normalized;
        }
      }

      const videoUrl = urlCheck.normalized;
      const isHls = /\.m3u8(\?.*)?$/i.test(videoUrl);
      const parsedPath = new URL(videoUrl).pathname;
      const filename = path.basename(parsedPath) || (isHls ? 'master.m3u8' : 'video.mp4');
      const ext = getSafeVideoExt(filename);
      const title = String(body.title || filename).trim().slice(0, 200) || 'فيديو مستورد';
      const resolution = String(body.resolution || '1080p').trim().slice(0, 32);
      const now = new Date().toISOString();

      const record: VideoRecord = {
        id: shortId,
        title,
        originalFilename: filename,
        storageKey: videoUrl,
        storageProvider: 'external',
        mimeType: isHls ? 'application/vnd.apple.mpegurl' : getMimeFromExt(ext),
        fileSize: Math.max(0, Number(body.fileSize) || 0),
        durationSeconds: Math.max(0, Math.round(Number(body.durationSeconds) || 0)),
        resolution,
        thumbnailUrl: safeThumb,
        hlsManifestUrl: isHls ? videoUrl : '',
        externalUrl: isHls ? '' : videoUrl,
        views: 0,
        bandwidthBytes: 0,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      };
      await upsertVideoAsync(record);
      sendJson(res, 201, { video: enrichVideoWithLinks(record, req) });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'فشل استيراد الرابط المباشر' });
    }
    return true;
  }

  if (pathname.startsWith('/api/videos/') && pathname.endsWith('/view') && req.method === 'POST') {
    const id = pathname.slice('/api/videos/'.length, -'/view'.length);
    const video = await getVideoByIdAsync(id);
    if (!video) {
      sendJson(res, 404, { error: 'Video not found' });
      return true;
    }
    video.views = (video.views || 0) + 1;
    video.bandwidthBytes = (video.bandwidthBytes || 0) + (video.fileSize || 0);
    video.updatedAt = new Date().toISOString();
    await upsertVideoAsync(video);
    sendJson(res, 200, { views: video.views });
    return true;
  }

  if (pathname === '/api/videos/decode' && req.method === 'POST') {
    try {
      const body = await parseJsonBody(req, 16 * 1024);
      const decoded = decodePortableToken(String(body.token || ''));
      if (!decoded) {
        sendJson(res, 400, { error: 'Invalid portable video token' });
        return true;
      }
      const urlCheck = validateExternalMediaUrl(decoded.u);
      if (!urlCheck.valid || !urlCheck.normalized) {
        sendJson(res, 400, { error: 'Unsafe or invalid media URL' });
        return true;
      }
      const isHls = /\.m3u8(\?.*)?$/i.test(urlCheck.normalized);
      const now = new Date().toISOString();
      const synthetic: VideoRecord = {
        id: decoded.i.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || generateShortId(10),
        title: decoded.t || 'فيديو',
        originalFilename: path.basename(new URL(urlCheck.normalized).pathname) || 'video.mp4',
        storageKey: urlCheck.normalized,
        storageProvider: 'external',
        mimeType: decoded.m || (isHls ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
        fileSize: decoded.s || 0,
        durationSeconds: decoded.d || 0,
        resolution: decoded.r || '1080p',
        thumbnailUrl:
          decoded.th && validateExternalMediaUrl(decoded.th).valid ? decoded.th : '',
        hlsManifestUrl: isHls ? urlCheck.normalized : '',
        externalUrl: isHls ? '' : urlCheck.normalized,
        views: 0,
        bandwidthBytes: 0,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      };
      sendJson(res, 200, { video: enrichVideoWithLinks(synthetic, req) });
    } catch {
      sendJson(res, 400, { error: 'Failed decoding portable video payload' });
    }
    return true;
  }

  if (pathname.startsWith('/api/videos/') && req.method === 'GET') {
    const id = decodeURIComponent(pathname.slice('/api/videos/'.length));
    let video = await getVideoByIdAsync(id);
    if (!video) {
      const portableParam = url.searchParams.get('v');
      if (portableParam) {
        const decoded = decodePortableToken(portableParam);
        if (decoded) {
          const urlCheck = validateExternalMediaUrl(decoded.u);
          if (urlCheck.valid && urlCheck.normalized) {
            const isHls = /\.m3u8(\?.*)?$/i.test(urlCheck.normalized);
            const now = new Date().toISOString();
            video = {
              id: decoded.i || id,
              title: decoded.t || 'فيديو',
              originalFilename: 'video.mp4',
              storageKey: urlCheck.normalized,
              storageProvider: 'external',
              mimeType: decoded.m || (isHls ? 'application/vnd.apple.mpegurl' : 'video/mp4'),
              fileSize: decoded.s || 0,
              durationSeconds: decoded.d || 0,
              resolution: decoded.r || '1080p',
              thumbnailUrl:
                decoded.th && validateExternalMediaUrl(decoded.th).valid ? decoded.th : '',
              hlsManifestUrl: isHls ? urlCheck.normalized : '',
              externalUrl: isHls ? '' : urlCheck.normalized,
              views: 0,
              bandwidthBytes: 0,
              status: 'ready',
              createdAt: now,
              updatedAt: now,
            };
          }
        }
      }
    }
    if (!video) {
      sendJson(res, 404, { error: 'Video not found' });
      return true;
    }
    sendJson(res, 200, { video: enrichVideoWithLinks(video, req) });
    return true;
  }

  if (pathname.startsWith('/api/videos/') && req.method === 'PATCH') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    const id = decodeURIComponent(pathname.slice('/api/videos/'.length));
    const video = await getVideoByIdAsync(id);
    if (!video) {
      sendJson(res, 404, { error: 'Video not found' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      if (typeof body.title === 'string' && body.title.trim()) {
        video.title = body.title.trim().slice(0, 200);
      }
      if (typeof body.hlsManifestUrl === 'string') {
        const trimmed = body.hlsManifestUrl.trim();
        if (!trimmed || /^https?:\/\/.+/i.test(trimmed)) {
          video.hlsManifestUrl = trimmed;
        }
      }
      if (typeof body.resolution === 'string' && body.resolution.trim()) {
        video.resolution = body.resolution.trim().slice(0, 32);
      }
      video.updatedAt = new Date().toISOString();
      await upsertVideoAsync(video);
      sendJson(res, 200, { video: enrichVideoWithLinks(video, req) });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Update failed' });
    }
    return true;
  }

  if (pathname.startsWith('/api/videos/') && req.method === 'DELETE') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    const id = decodeURIComponent(pathname.slice('/api/videos/'.length));
    const removed = await deleteVideoRecordAsync(id);
    if (!removed) {
      sendJson(res, 404, { error: 'Video not found' });
      return true;
    }
    // Delete storage artifact
    if (removed.storageProvider === 'local') {
      const localPath = resolveLocalVideoFile(removed.storageKey);
      if (localPath) {
        try {
          fs.unlinkSync(localPath);
        } catch {}
      }
    } else if (removed.storageProvider !== 'external') {
      try {
        await deleteS3Object(removed.storageKey);
      } catch (err) {
        console.warn('Failed deleting S3 object:', err);
      }
    }
    // Delete thumbnail if local
    if (removed.thumbnailUrl && removed.thumbnailUrl.startsWith('/api/thumbnails/')) {
      const thumbFile = removed.thumbnailUrl.replace('/api/thumbnails/', '');
      const thumbPath = resolveConfinedPath(THUMBNAILS_DIR, thumbFile);
      if (thumbPath && fs.existsSync(thumbPath)) {
        try {
          fs.unlinkSync(thumbPath);
        } catch {}
      }
    }
    sendJson(res, 200, { deleted: true, id });
    return true;
  }

  // ---------------------------------------------------------------------------
  // 4. S3 Presigned & Multipart Chunked Upload API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/upload/presign' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      const fileName = String(body.fileName || 'video.mp4');
      const fileSize = Number(body.fileSize) || 0;
      const ext = getSafeVideoExt(fileName);
      const mimeType = String(body.mimeType || getMimeFromExt(ext));
      const maxAllowed = isS3Configured() ? MAX_S3_UPLOAD_BYTES : MAX_LOCAL_UPLOAD_BYTES;

      if (fileSize <= 0) {
        sendJson(res, 400, { error: 'File size must be greater than 0 bytes' });
        return true;
      }
      if (fileSize > maxAllowed) {
        sendJson(res, 413, { error: `File size exceeds configured limit (${Math.round(maxAllowed / 1024 ** 3)} GB)` });
        return true;
      }

      // Generate collision-free 8-character alphanumeric short ID
      let shortId = generateShortId(8);
      while (await getVideoByIdAsync(shortId)) {
        shortId = generateShortId(8);
      }

      const safeBase = sanitizeFilenameBase(fileName);
      const storageKey = `videos/${shortId}/${safeBase}${ext}`;

      if (isS3Configured()) {
        const provider = getStorageProviderName();
        // Use single-request Presigned PUT up to 64 MB; use true R2/S3 Multipart Upload for large files (64 MB – 50 GB)
        const MULTIPART_THRESHOLD = 64 * 1024 * 1024;
        if (fileSize <= MULTIPART_THRESHOLD) {
          const presignedUrl = await createPresignedPutUrl(storageKey, mimeType, 3600);
          sendJson(res, 200, {
            mode: 's3-single',
            provider,
            shortId,
            storageKey,
            mimeType,
            presignedUrl,
          });
          return true;
        } else {
          // 16 MB parts (automatically scaled if > 150 GB)
          const minPartSize = Math.ceil(fileSize / 9500);
          const partSize = Math.max(16 * 1024 * 1024, minPartSize);
          const totalParts = Math.ceil(fileSize / partSize);
          const s3UploadId = await createMultipartUpload(storageKey, mimeType);
          const initialCount = Math.min(20, totalParts);
          const partNumbers = Array.from({ length: initialCount }, (_, i) => i + 1);
          const parts = await createPresignedPartUrls(storageKey, s3UploadId, partNumbers, 3600);

          sendJson(res, 200, {
            mode: 's3-multipart',
            provider,
            shortId,
            storageKey,
            mimeType,
            uploadId: s3UploadId,
            partSize,
            totalParts,
            parts,
          });
          return true;
        }
      }

      // Local chunked disk fallback (zero S3 config required)
      const chunkSize = 5 * 1024 * 1024; // 5 MB chunks
      const totalParts = Math.max(1, Math.ceil(fileSize / chunkSize));
      const uploadId = `loc_${shortId}_${Date.now()}`;
      const sessionDir = resolveConfinedSubdir(CHUNKS_DIR, uploadId);
      if (!sessionDir) {
        sendJson(res, 400, { error: 'Invalid upload session' });
        return true;
      }
      fs.mkdirSync(sessionDir, { recursive: true });
      fs.writeFileSync(
        path.join(sessionDir, 'meta.json'),
        JSON.stringify(
          {
            uploadId,
            shortId,
            fileName,
            ext,
            mimeType,
            fileSize,
            totalParts,
            chunkSize,
            storageKey: `${shortId}${ext}`,
          },
          null,
          2
        )
      );

      sendJson(res, 200, {
        mode: 'local-chunked',
        provider: 'local',
        shortId,
        storageKey: `${shortId}${ext}`,
        mimeType,
        uploadId,
        partSize: chunkSize,
        totalParts,
      });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Failed to initialize presigned upload' });
    }
    return true;
  }

  if (pathname === '/api/upload/presign-parts' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      const storageKey = String(body.storageKey || '');
      const uploadId = String(body.uploadId || '');
      const partNumbers = Array.isArray(body.partNumbers)
        ? body.partNumbers.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 10000)
        : [];
      if (!storageKey || !isValidS3StorageKey(storageKey) || !uploadId || partNumbers.length === 0) {
        sendJson(res, 400, { error: 'Missing or invalid storageKey, uploadId, or partNumbers' });
        return true;
      }
      const parts = await createPresignedPartUrls(storageKey, uploadId, partNumbers.slice(0, 50), 3600);
      sendJson(res, 200, { parts });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Failed signing multipart URLs' });
    }
    return true;
  }

  if (pathname === '/api/upload/chunk' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const uploadId = String(req.headers['x-upload-id'] || '');
      const chunkIndex = parseInt(String(req.headers['x-chunk-index'] || ''), 10);
      const sessionDir = resolveConfinedSubdir(CHUNKS_DIR, uploadId);
      if (!sessionDir || !fs.existsSync(sessionDir) || isNaN(chunkIndex) || chunkIndex < 0 || chunkIndex > 10000) {
        sendJson(res, 400, { error: 'Invalid upload session or chunk index' });
        return true;
      }
      const chunkPath = resolveConfinedPath(sessionDir, `chunk_${chunkIndex}`);
      if (!chunkPath) {
        sendJson(res, 400, { error: 'Invalid chunk path' });
        return true;
      }
      const bytesReceived = await streamRequestToFile(req, chunkPath, 32 * 1024 * 1024);
      sendJson(res, 200, { success: true, chunkIndex, bytesReceived });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Failed writing chunk' });
    }
    return true;
  }

  if (pathname === '/api/upload/thumbnail' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const videoId = String(req.headers['x-video-id'] || '').replace(/[^a-zA-Z0-9_-]/g, '');
      if (!videoId) {
        sendJson(res, 400, { error: 'Missing x-video-id header' });
        return true;
      }
      const fileName = `${videoId}.jpg`;
      const destPath = resolveConfinedPath(THUMBNAILS_DIR, fileName);
      if (!destPath) {
        sendJson(res, 400, { error: 'Invalid thumbnail path' });
        return true;
      }
      await streamRequestToFile(req, destPath, 5 * 1024 * 1024);
      sendJson(res, 200, { thumbnailUrl: `/api/thumbnails/${fileName}` });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Failed saving thumbnail' });
    }
    return true;
  }

  if (pathname === '/api/upload/complete' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req, 4 * 1024 * 1024);
      const mode = String(body.mode || 'local-chunked');
      const shortId = String(body.shortId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      const title = String(body.title || body.fileName || 'Untitled Video').trim().slice(0, 200);
      const fileName = String(body.fileName || 'video.mp4');
      const fileSize = Number(body.fileSize) || 0;
      const durationSeconds = Math.max(0, Math.round(Number(body.durationSeconds) || 0));
      const resolution = String(body.resolution || '1080p').slice(0, 32);
      const thumbnailUrl = String(body.thumbnailUrl || '').startsWith('/api/thumbnails/')
        ? String(body.thumbnailUrl)
        : '';
      const hlsManifestUrl =
        typeof body.hlsManifestUrl === 'string' && /^https?:\/\/.+/i.test(body.hlsManifestUrl.trim())
          ? body.hlsManifestUrl.trim()
          : '';

      if (!shortId) {
        sendJson(res, 400, { error: 'Missing shortId' });
        return true;
      }

      let finalStorageKey = String(body.storageKey || '');
      let finalFileSize = fileSize;
      const ext = getSafeVideoExt(fileName);
      const mimeType = String(body.mimeType || getMimeFromExt(ext));
      const provider = getStorageProviderName();

      if (mode === 's3-single') {
        if (!isValidS3StorageKey(finalStorageKey, shortId)) {
          sendJson(res, 400, { error: 'Invalid S3/R2 storageKey' });
          return true;
        }
      } else if (mode === 's3-multipart') {
        const uploadId = String(body.uploadId || '');
        const parts = Array.isArray(body.parts) ? body.parts : [];
        if (!finalStorageKey || !isValidS3StorageKey(finalStorageKey, shortId) || !uploadId || parts.length === 0) {
          sendJson(res, 400, { error: 'Missing or invalid multipart completion metadata' });
          return true;
        }
        await completeMultipartUpload(finalStorageKey, uploadId, parts);
      } else if (mode === 'local-chunked') {
        const uploadId = String(body.uploadId || '');
        const sessionDir = resolveConfinedSubdir(CHUNKS_DIR, uploadId);
        if (!sessionDir || !fs.existsSync(sessionDir)) {
          sendJson(res, 404, { error: 'Local upload session not found' });
          return true;
        }
        const metaPath = path.join(sessionDir, 'meta.json');
        const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf-8')) : {};
        const totalParts = Number(body.totalParts || meta.totalParts || 1);
        finalStorageKey = `${shortId}${meta.ext || ext}`;
        const finalPath = resolveConfinedPath(VIDEOS_DIR, finalStorageKey);
        if (!finalPath) {
          sendJson(res, 400, { error: 'Invalid destination path' });
          return true;
        }
        const tempMergingPath = `${finalPath}.merging`;

        for (let i = 0; i < totalParts; i++) {
          const chunkPath = resolveConfinedPath(sessionDir, `chunk_${i}`);
          if (!chunkPath || !fs.existsSync(chunkPath)) {
            sendJson(res, 400, { error: `Missing chunk ${i}` });
            return true;
          }
        }

        const writeStream = fs.createWriteStream(tempMergingPath, { highWaterMark: 1024 * 1024 });
        const writeErrorPromise = new Promise<never>((_, reject) => writeStream.on('error', reject));
        for (let i = 0; i < totalParts; i++) {
          const chunkPath = resolveConfinedPath(sessionDir, `chunk_${i}`)!;
          await Promise.race([appendChunkToStream(chunkPath, writeStream), writeErrorPromise]);
          try {
            fs.unlinkSync(chunkPath);
          } catch {}
        }
        await new Promise<void>((resolve, reject) => {
          writeStream.on('error', reject);
          writeStream.on('finish', resolve);
          writeStream.end();
        });
        fs.renameSync(tempMergingPath, finalPath);
        finalFileSize = fs.statSync(finalPath).size;
        try {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        } catch {}
      }

      const now = new Date().toISOString();
      const record: VideoRecord = {
        id: shortId,
        title,
        originalFilename: path.basename(fileName),
        storageKey: finalStorageKey,
        storageProvider: provider,
        mimeType,
        fileSize: finalFileSize,
        durationSeconds,
        resolution,
        thumbnailUrl,
        hlsManifestUrl,
        views: 0,
        bandwidthBytes: 0,
        status: 'ready',
        createdAt: now,
        updatedAt: now,
      };
      await upsertVideoAsync(record);
      sendJson(res, 201, { video: enrichVideoWithLinks(record, req) });
    } catch (err: any) {
      sendJson(res, 500, { error: err?.message || 'Failed finalizing upload' });
    }
    return true;
  }

  if (pathname === '/api/upload/abort' && req.method === 'POST') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      if (body.mode === 's3-multipart' && body.storageKey && body.uploadId && isValidS3StorageKey(String(body.storageKey))) {
        await abortMultipartUpload(String(body.storageKey), String(body.uploadId));
      } else if (body.uploadId) {
        const sessionDir = resolveConfinedSubdir(CHUNKS_DIR, String(body.uploadId));
        if (sessionDir && fs.existsSync(sessionDir)) {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        }
      }
      sendJson(res, 200, { aborted: true });
    } catch {
      sendJson(res, 200, { aborted: true });
    }
    return true;
  }

  // ---------------------------------------------------------------------------
  // 5. Protected Video Streaming Endpoint (Anti-Hotlink + Range Streaming)
  // ---------------------------------------------------------------------------
  if (pathname.startsWith('/api/stream/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const id = decodeURIComponent(pathname.slice('/api/stream/'.length));
    const video = await getVideoByIdAsync(id);
    if (!video) {
      res.statusCode = 404;
      res.end('Video not found');
      return true;
    }

    const security = getSecurityConfig();
    if (security.hotlinkMode !== 'off') {
      const tokenParam = url.searchParams.get('token');
      const expiresParam = url.searchParams.get('expires');
      const tokenCheck = verifyStreamToken(video.id, tokenParam, expiresParam);
      const forwardedHost = Array.isArray(req.headers['x-forwarded-host'])
        ? req.headers['x-forwarded-host'][0]
        : req.headers['x-forwarded-host'];
      const refererCheck = validateReferer(
        req.headers.referer,
        req.headers.origin,
        forwardedHost || req.headers.host,
        security.allowedDomains
      );

      if (security.hotlinkMode === 'strict_token' && !tokenCheck.valid) {
        sendJson(res, 403, {
          error: 'Hotlink blocked: valid signed stream token required',
          reason: tokenCheck.reason,
        });
        return true;
      }

      if (security.hotlinkMode === 'referer_or_token' && !tokenCheck.valid && !refererCheck.allowed) {
        sendJson(res, 403, {
          error: 'Hotlink blocked: unauthorized referer domain or expired signature',
          refererHost: refererCheck.refererHost || 'none',
        });
        return true;
      }
    }

    const wantsDownload = url.searchParams.get('download') === '1';
    const downloadFileName = `${sanitizeFilenameBase(video.title || video.originalFilename)}${path.extname(video.originalFilename || '.mp4') || '.mp4'}`;

    // If imported external R2/CDN URL, redirect directly so edge CDN handles HTTP Range seeking
    if (video.externalUrl) {
      res.writeHead(302, {
        Location: video.externalUrl,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      });
      res.end();
      return true;
    }

    // If stored on R2/S3, redirect to CDN public URL or short-lived Presigned GetObject URL
    if (video.storageProvider !== 'local' && video.storageProvider !== 'external' && isS3Configured()) {
      const publicBase = getS3PublicBaseUrl();
      const targetUrl = publicBase
        ? `${publicBase}/${video.storageKey}`
        : await createPresignedGetUrl(video.storageKey, 120);
      res.writeHead(302, {
        Location: targetUrl,
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      });
      res.end();
      return true;
    }

    // Local disk HTTP 206 Byte-Range streaming
    const videoFilePath = resolveLocalVideoFile(video.storageKey);
    if (!videoFilePath) {
      res.statusCode = 404;
      res.end('Media file missing on disk');
      return true;
    }

    const stat = fs.statSync(videoFilePath);
    const fileSize = stat.size;
    const mimeType = video.mimeType || getMimeFromExt(path.extname(videoFilePath));
    const range = req.headers.range;
    const dispositionHeaders: Record<string, string> = wantsDownload
      ? { 'Content-Disposition': `attachment; filename="${downloadFileName}"` }
      : {};

    if (range) {
      const cleanRange = range.replace(/bytes=/i, '').split(',')[0].trim();
      const parts = cleanRange.split('-');
      let start: number;
      let end: number;

      if (parts[0] === '') {
        // Suffix byte range: bytes=-500
        const suffixLen = parseInt(parts[1] || '', 10);
        if (isNaN(suffixLen) || suffixLen <= 0) {
          res.statusCode = 416;
          res.setHeader('Content-Range', `bytes */${fileSize}`);
          res.end();
          return true;
        }
        start = Math.max(0, fileSize - suffixLen);
        end = fileSize - 1;
      } else {
        start = parseInt(parts[0], 10);
        end = parts[1] ? Math.min(parseInt(parts[1], 10), fileSize - 1) : fileSize - 1;
      }

      if (isNaN(start) || isNaN(end) || start < 0 || start >= fileSize || end < start) {
        res.statusCode = 416;
        res.setHeader('Content-Range', `bytes */${fileSize}`);
        res.end();
        return true;
      }

      const chunkSize = end - start + 1;
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': mimeType,
        'Cache-Control': 'private, max-age=300',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        ...dispositionHeaders,
      });
      if (req.method === 'HEAD') {
        res.end();
        return true;
      }
      const stream = fs.createReadStream(videoFilePath, { start, end, highWaterMark: 512 * 1024 });
      stream.on('error', () => {
        if (!res.headersSent) res.statusCode = 500;
        res.end();
      });
      res.on('close', () => stream.destroy());
      stream.pipe(res);
      return true;
    }

    res.writeHead(200, {
      'Content-Length': fileSize,
      'Content-Type': mimeType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'private, max-age=300',
      'Access-Control-Allow-Origin': '*',
      'Cross-Origin-Resource-Policy': 'cross-origin',
      ...dispositionHeaders,
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    const stream = fs.createReadStream(videoFilePath, { highWaterMark: 512 * 1024 });
    stream.on('error', () => {
      if (!res.headersSent) res.statusCode = 500;
      res.end();
    });
    res.on('close', () => stream.destroy());
    stream.pipe(res);
    return true;
  }

  // ---------------------------------------------------------------------------
  // 6. Thumbnail Serving
  // ---------------------------------------------------------------------------
  if (pathname.startsWith('/api/thumbnails/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const fileName = pathname.slice('/api/thumbnails/'.length);
    const thumbPath = resolveConfinedPath(THUMBNAILS_DIR, fileName);
    if (!thumbPath || !fs.existsSync(thumbPath)) {
      res.statusCode = 404;
      res.end('Thumbnail not found');
      return true;
    }
    const stat = fs.statSync(thumbPath);
    res.writeHead(200, {
      'Content-Type': 'image/jpeg',
      'Content-Length': stat.size,
      'Cache-Control': 'public, max-age=86400',
    });
    if (req.method === 'HEAD') {
      res.end();
      return true;
    }
    fs.createReadStream(thumbPath).pipe(res);
    return true;
  }

  // ---------------------------------------------------------------------------
  // 7. Anti-Hotlink & Security Settings API
  // ---------------------------------------------------------------------------
  if (pathname === '/api/security' && req.method === 'GET') {
    const config = getSecurityConfig();
    sendJson(res, 200, { security: config });
    return true;
  }

  if (pathname === '/api/security' && req.method === 'PUT') {
    if (!isCreatorAuthorized(req)) {
      sendJson(res, 401, { error: 'Creator authentication required' });
      return true;
    }
    try {
      const body = await parseJsonBody(req);
      const current = getSecurityConfig();
      const next = saveSecurityConfig({
        hotlinkMode:
          body.hotlinkMode === 'off' ||
          body.hotlinkMode === 'strict_token' ||
          body.hotlinkMode === 'referer_or_token'
            ? body.hotlinkMode
            : current.hotlinkMode,
        tokenTtlSeconds: Number(body.tokenTtlSeconds) || current.tokenTtlSeconds,
        allowedDomains: Array.isArray(body.allowedDomains) ? body.allowedDomains : current.allowedDomains,
        updatedAt: new Date().toISOString(),
      });
      sendJson(res, 200, { security: next });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Failed updating security config' });
    }
    return true;
  }

  if (pathname.startsWith('/api/')) {
    sendJson(res, 404, { error: `API endpoint not found: ${pathname}` });
    return true;
  }

  return false;
}
