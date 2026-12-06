import { execFile, spawn } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import type { IncomingMessage, ServerResponse } from 'http';
import { promisify } from 'util';
import { GoogleGenAI, Type } from '@google/genai';
import { CHUNKS_DIR, ensureStorageDirs, resolveConfinedPath } from './store.ts';

const execFileAsync = promisify(execFile);

const MODEL_FALLBACK_CHAIN = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
] as const;

const MAX_ANALYZE_BODY_BYTES = 18 * 1024 * 1024;
const MAX_REMUX_BYTES = 350 * 1024 * 1024;

function sendJson(res: ServerResponse, statusCode: number, data: unknown) {
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.statusCode = statusCode;
  res.end(JSON.stringify(data));
}

async function parseJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        req.destroy();
        reject(new Error('Payload exceeds limit'));
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf-8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON payload'));
      }
    });
    req.on('error', reject);
  });
}

async function streamBodyToFile(req: IncomingMessage, destPath: string, maxBytes: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let written = 0;
    let settled = false;
    const out = fs.createWriteStream(destPath);

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      out.destroy();
      try {
        if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      } catch {}
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      written += chunk.length;
      if (written > maxBytes) {
        fail(new Error('Export file exceeds 350 MB limit'));
      }
    });

    req.on('aborted', () => fail(new Error('Upload aborted')));
    out.on('error', (err) => fail(err));
    out.on('finish', () => {
      if (settled) return;
      settled = true;
      resolve(written);
    });
    req.pipe(out);
  });
}

export function extractYouTubeVideoId(rawUrl: string): string | null {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  let candidate: string | null = null;
  if (host === 'youtu.be') {
    candidate = parsed.pathname.replace(/^\/+/, '').split('/')[0] || null;
  } else if (
    host === 'youtube.com' ||
    host === 'www.youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host === 'www.youtube-nocookie.com'
  ) {
    if (parsed.pathname === '/watch') {
      candidate = parsed.searchParams.get('v');
    } else if (parsed.pathname.startsWith('/shorts/')) {
      candidate = parsed.pathname.slice('/shorts/'.length).split('/')[0] || null;
    } else if (parsed.pathname.startsWith('/embed/')) {
      candidate = parsed.pathname.slice('/embed/'.length).split('/')[0] || null;
    } else if (parsed.pathname.startsWith('/live/')) {
      candidate = parsed.pathname.slice('/live/'.length).split('/')[0] || null;
    }
  }
  if (!candidate || !/^[a-zA-Z0-9_-]{11}$/.test(candidate)) {
    return null;
  }
  return candidate;
}

interface ResolvedYouTubeStream {
  videoId: string;
  watchUrl: string;
  audioLanguage: string;
  title: string;
  authorName: string;
  thumbnailUrl: string;
  durationSec: number;
  streamUrl: string | null;
  hqVideoUrl: string | null;
  audioTrackUrl: string | null;
  expiresAt: number;
}

const resolvedStreamCache = new Map<string, ResolvedYouTubeStream>();
let cachedInnerTubeKey: string | null = null;

async function fetchYouTubeOEmbed(videoId: string, audioLang = 'en') {
  const hl = audioLang && audioLang !== 'auto' ? audioLang : 'en';
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}&hl=${encodeURIComponent(hl)}`;
  const oembedEndpoint = `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`;
  const resp = await fetch(oembedEndpoint, {
    method: 'GET',
    signal: AbortSignal.timeout(4000),
  });
  if (!resp.ok) {
    throw new Error(`YouTube metadata unavailable (${resp.status})`);
  }
  const data = (await resp.json()) as {
    title?: string;
    author_name?: string;
    thumbnail_url?: string;
  };
  return {
    videoId,
    watchUrl,
    audioLanguage: hl,
    title: String(data.title || `YouTube Video (${videoId})`).trim(),
    authorName: String(data.author_name || 'Creator').trim(),
    thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

function isAllowedStreamHost(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    if (
      h === 'localhost' ||
      h === '127.0.0.1' ||
      h === '::1' ||
      h.startsWith('10.') ||
      h.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(h)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function resolveYouTubeDurationAndStream(
  videoId: string,
  audioLang = 'en'
): Promise<ResolvedYouTubeStream> {
  const hl = audioLang && audioLang !== 'auto' ? audioLang : 'en';
  const cacheKey = `${videoId}:${hl}`;
  const cached = resolvedStreamCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let title = `YouTube Video (${videoId})`;
  let authorName = 'YouTube Creator';
  const watchUrl = `https://www.youtube.com/watch?v=${videoId}&hl=${encodeURIComponent(hl)}`;
  const thumbnailUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  let durationSec = 0;
  let streamUrl: string | null = null;
  let hqVideoUrl: string | null = null;
  let audioTrackUrl: string | null = null;

  const oembedPromise = fetchYouTubeOEmbed(videoId, hl)
    .then((m) => {
      title = m.title;
      authorName = m.authorName;
    })
    .catch(() => {});

  const innerTubePromise = (async () => {
    try {
      let apiKey = cachedInnerTubeKey;
      if (!apiKey) {
        const watchResp = await fetch(watchUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
            'Accept-Language': `${hl},en;q=0.9`,
          },
          signal: AbortSignal.timeout(4500),
        });
        if (!watchResp.ok) return;
        const html = await watchResp.text();

        const durMatch =
          html.match(/"lengthSeconds":"(\d+)"/) ||
          html.match(/"approxDurationMs":"(\d+)"/);
        if (durMatch) {
          const val = Number(durMatch[1]);
          if (durMatch[0].includes('approxDurationMs')) {
            if (val > 5000) durationSec = Math.round(val / 1000);
          } else if (val > 5) {
            durationSec = val;
          }
        }

        const keyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
        if (!keyMatch) return;
        apiKey = keyMatch[1];
        cachedInnerTubeKey = apiKey;
      }

      const tryInnerTubeClient = async (clientPayload: Record<string, unknown>) => {
        if (!apiKey) return;
        try {
          const playerResp = await fetch(
            `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                context: { client: clientPayload },
                videoId,
              }),
              signal: AbortSignal.timeout(4000),
            }
          );
          if (!playerResp.ok) {
            if (playerResp.status === 400 || playerResp.status === 403) {
              cachedInnerTubeKey = null;
            }
            return;
          }

          const playerJson = (await playerResp.json()) as {
            videoDetails?: { title?: string; author?: string; lengthSeconds?: string };
            streamingData?: {
              formats?: Array<{
                itag?: number;
                url?: string;
                mimeType?: string;
                height?: number;
              }>;
              adaptiveFormats?: Array<{
                itag?: number;
                url?: string;
                mimeType?: string;
                height?: number;
                bitrate?: number;
                audioTrack?: { id?: string; displayName?: string; audioIsDefault?: boolean };
              }>;
            };
          };

          if (playerJson.videoDetails?.title) title = playerJson.videoDetails.title;
          if (playerJson.videoDetails?.author) authorName = playerJson.videoDetails.author;
          const apiDur = Number(playerJson.videoDetails?.lengthSeconds || 0);
          if (apiDur > 5) durationSec = apiDur;

          const formats = playerJson.streamingData?.formats || [];
          const progMp4 = formats
            .filter(
              (f) =>
                typeof f.url === 'string' &&
                String(f.mimeType || '').includes('video/mp4') &&
                isAllowedStreamHost(f.url)
            )
            .sort((a, b) => (b.height || 0) - (a.height || 0));

          if (!streamUrl && progMp4[0]?.url) {
            streamUrl = progMp4[0].url;
          }

          const adaptive = playerJson.streamingData?.adaptiveFormats || [];
          const videoMp4s = adaptive
            .filter(
              (f) =>
                typeof f.url === 'string' &&
                String(f.mimeType || '').startsWith('video/mp4') &&
                (f.height || 0) <= 1080 &&
                isAllowedStreamHost(f.url)
            )
            .sort((a, b) => (b.height || 0) - (a.height || 0));

          if (!hqVideoUrl && videoMp4s[0]?.url) {
            hqVideoUrl = videoMp4s[0].url;
          }

          const audioMp4s = adaptive.filter(
            (f) =>
              typeof f.url === 'string' &&
              String(f.mimeType || '').startsWith('audio/mp4') &&
              isAllowedStreamHost(f.url)
          );

          if (!audioTrackUrl && audioMp4s.length > 0) {
            const targetLang = hl.toLowerCase();
            const langMatched = audioMp4s.find((f) => {
              const id = String(f.audioTrack?.id || '').toLowerCase();
              const disp = String(f.audioTrack?.displayName || '').toLowerCase();
              return (
                id.startsWith(`${targetLang}.`) ||
                id.startsWith(`${targetLang}-`) ||
                id === targetLang ||
                (targetLang === 'ar' && (disp.includes('arabic') || disp.includes('عرب'))) ||
                (targetLang === 'es' && (disp.includes('spanish') || disp.includes('español'))) ||
                (targetLang === 'fr' && (disp.includes('french') || disp.includes('français'))) ||
                (targetLang === 'en' && disp.includes('english'))
              );
            });
            const bestAudio =
              langMatched ||
              audioMp4s.find((f) => f.audioTrack?.audioIsDefault) ||
              audioMp4s.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0];
            if (bestAudio?.url) {
              audioTrackUrl = bestAudio.url;
            }
          }
        } catch {}
      };

      await tryInnerTubeClient({
        clientName: 'ANDROID_VR',
        clientVersion: '1.56.21',
        deviceMake: 'Oculus',
        deviceModel: 'Quest 3',
        osName: 'Android',
        osVersion: '12L',
        hl,
      });

      if (!streamUrl && !hqVideoUrl) {
        await tryInnerTubeClient({
          clientName: 'IOS',
          clientVersion: '19.29.1',
          deviceMake: 'Apple',
          deviceModel: 'iPhone16,2',
          osName: 'iPhone',
          osVersion: '17.5.1.21F90',
          hl,
        });
      }

      if (!streamUrl && !hqVideoUrl) {
        const externalLookups = [
          async () => {
            const r = await fetch('https://api.cobalt.tools/', {
              method: 'POST',
              headers: {
                Accept: 'application/json',
                'Content-Type': 'application/json',
              },
              body: JSON.stringify({
                url: `https://www.youtube.com/watch?v=${videoId}`,
                videoQuality: '720',
                filenameStyle: 'basic',
              }),
              signal: AbortSignal.timeout(3500),
            });
            if (!r.ok) return null;
            const d = (await r.json()) as { url?: string };
            return d?.url && isAllowedStreamHost(d.url) ? d.url : null;
          },
          async () => {
            const r = await fetch(`https://pipedapi.kavin.rocks/streams/${encodeURIComponent(videoId)}`, {
              signal: AbortSignal.timeout(3500),
            });
            if (!r.ok) return null;
            const d = (await r.json()) as {
              videoStreams?: Array<{ url?: string; mimeType?: string; videoOnly?: boolean }>;
            };
            const muxed = (d.videoStreams || []).find(
              (s) => !s.videoOnly && s.url && String(s.mimeType || '').includes('mp4') && isAllowedStreamHost(s.url)
            );
            return muxed?.url || null;
          },
          async () => {
            const r = await fetch(`https://inv.nadeko.net/api/v1/videos/${encodeURIComponent(videoId)}`, {
              signal: AbortSignal.timeout(3500),
            });
            if (!r.ok) return null;
            const d = (await r.json()) as {
              formatStreams?: Array<{ url?: string; type?: string }>;
            };
            const fmt = (d.formatStreams || []).find(
              (s) => s.url && String(s.type || '').includes('mp4') && isAllowedStreamHost(s.url)
            );
            return fmt?.url || null;
          },
        ];
        const settled = await Promise.allSettled(externalLookups.map((fn) => fn()));
        for (const item of settled) {
          if (item.status === 'fulfilled' && item.value) {
            streamUrl = item.value;
            break;
          }
        }
      }
    } catch {}
  })();

  await Promise.allSettled([oembedPromise, innerTubePromise]);

  const resolved: ResolvedYouTubeStream = {
    videoId,
    watchUrl,
    audioLanguage: hl,
    title,
    authorName,
    thumbnailUrl,
    durationSec: durationSec > 5 ? durationSec : 900,
    streamUrl,
    hqVideoUrl,
    audioTrackUrl,
    expiresAt: Date.now() + 10 * 60 * 1000,
  };
  resolvedStreamCache.set(cacheKey, resolved);
  return resolved;
}

function isRetryableStatus(err: any): boolean {
  const status = Number(err?.status || err?.code || 0);
  const msg = String(err?.message || '').toLowerCase();
  return (
    status === 503 ||
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 504 ||
    msg.includes('503') ||
    msg.includes('429') ||
    msg.includes('unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('resource_exhausted') ||
    msg.includes('rate limit') ||
    msg.includes('timeout')
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getClipLengthGuidance(clipLength: string): string {
  switch (clipLength) {
    case 'lt30':
      return 'Target 15 to 28 seconds per clip.';
    case '30to60':
      return 'Target 30 to 58 seconds per clip.';
    case '60to90':
      return 'Target 60 to 88 seconds per clip.';
    case '180to300':
      return 'Target 180 to 300 seconds (3-5 minutes) per clip.';
    case '300to600':
      return 'Target strictly 600 seconds (full 10:00 minutes) per clip, or full video duration if shorter than 600s.';
    default:
      return 'Target 20 to 180 seconds (0-3 minutes) per clip based on natural story arcs.';
  }
}

function sanitizeEnglishText(input: string): string {
  const stripped = String(input || '')
    .replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return stripped;
}

function normalizeClipsResponse(rawClips: any[], durationSec: number, clipLength = 'auto'): any[] {
  const safeDuration = Math.max(5, Number(durationSec) || 60);
  if (!Array.isArray(rawClips)) return [];

  return rawClips
    .map((clip, clipIdx) => {
      let startSec = Math.max(0, Number(clip?.startSec) || 0);
      let endSec = Math.min(safeDuration, Number(clip?.endSec) || startSec + 30);
      if (clipLength === '300to600') {
        const targetSpan = Math.min(600, safeDuration);
        if (startSec + targetSpan > safeDuration) {
          startSec = Math.max(0, safeDuration - targetSpan);
        }
        endSec = Math.min(safeDuration, startSec + targetSpan);
      } else if (endSec <= startSec + 2) {
        startSec = Math.min(Math.max(0, clipIdx * 20), Math.max(0, safeDuration - 10));
        endSec = Math.min(safeDuration, startSec + Math.min(30, safeDuration - startSec));
      }

      const rawTitle = sanitizeEnglishText(clip?.title || '') || `Viral Moment #${clipIdx + 1}`;
      const rawHook =
        sanitizeEnglishText(clip?.hookSummary || '') ||
        'High-retention spoken hook optimized for vertical short-form feeds.';
      const keywords: string[] = Array.isArray(clip?.keywords)
        ? clip.keywords
            .map((k: unknown) => sanitizeEnglishText(String(k || '')))
            .filter(Boolean)
            .slice(0, 6)
        : [];

      const rawSegments = Array.isArray(clip?.segments) ? clip.segments : [];
      const segments = rawSegments
        .map((seg: any, segIdx: number) => {
          const cleanText = sanitizeEnglishText(seg?.text || '');
          if (!cleanText) return null;
          const segStart = Math.max(
            startSec,
            Math.min(endSec - 0.5, Number(seg?.startSec) || startSec + segIdx * 3)
          );
          const segEnd = Math.max(
            segStart + 0.4,
            Math.min(endSec, Number(seg?.endSec) || segStart + 3)
          );

          const wordsList = cleanText.split(/\s+/).filter(Boolean);
          const rawWords = Array.isArray(seg?.words) ? seg.words : [];
          const wordSpan = (segEnd - segStart) / Math.max(1, wordsList.length);

          const words = wordsList.map((w, wIdx) => {
            const matched = rawWords[wIdx];
            const wStart =
              matched && Number.isFinite(Number(matched.startSec))
                ? Math.max(segStart, Math.min(segEnd - 0.08, Number(matched.startSec)))
                : Number((segStart + wIdx * wordSpan).toFixed(2));
            const wEnd =
              matched && Number.isFinite(Number(matched.endSec))
                ? Math.max(wStart + 0.08, Math.min(segEnd, Number(matched.endSec)))
                : Number((segStart + (wIdx + 1) * wordSpan).toFixed(2));

            const lower = w.toLowerCase().replace(/[^a-z0-9]/g, '');
            const isKeyword =
              Boolean(matched?.isKeyword) ||
              keywords.some((kw) => kw.toLowerCase().includes(lower) && lower.length > 2);

            return {
              id: `w_${clipIdx}_${segIdx}_${wIdx}`,
              word: w,
              startSec: wStart,
              endSec: wEnd,
              isKeyword,
            };
          });

          return {
            id: `seg_${clipIdx}_${segIdx}`,
            startSec: Number(segStart.toFixed(2)),
            endSec: Number(segEnd.toFixed(2)),
            text: cleanText,
            emoji: typeof seg?.emoji === 'string' ? seg.emoji.slice(0, 4) : '',
            words,
          };
        })
        .filter(Boolean);

      if (segments.length === 0) return null;

      const viralScore = Math.max(68, Math.min(99, Math.round(Number(clip?.viralScore) || 88)));
      const hookScore = Math.max(65, Math.min(99, Math.round(Number(clip?.hookScore) || viralScore - 2)));
      const engagementScore = Math.max(65, Math.min(99, Math.round(Number(clip?.engagementScore) || viralScore - 3)));

      return {
        id: `clip_${clipIdx + 1}_${crypto.randomBytes(2).toString('hex')}`,
        title: rawTitle,
        hookSummary: rawHook,
        viralScore,
        hookScore,
        engagementScore,
        startSec: Number(startSec.toFixed(2)),
        endSec: Number(endSec.toFixed(2)),
        keywords,
        segments,
      };
    })
    .filter(Boolean);
}

export async function handleOpusApiRequest(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  url: URL
): Promise<boolean> {
  ensureStorageDirs();

  if (pathname === '/api/opus/youtube-oembed' && req.method === 'GET') {
    const rawUrl = url.searchParams.get('url') || '';
    const hl = url.searchParams.get('hl') || 'en';
    const videoId = extractYouTubeVideoId(rawUrl);
    if (!videoId) {
      sendJson(res, 400, { error: 'يرجى إدخال رابط يوتيوب صحيح (youtube.com أو youtu.be)' });
      return true;
    }
    try {
      const info = await resolveYouTubeDurationAndStream(videoId, hl);
      sendJson(res, 200, {
        videoId: info.videoId,
        watchUrl: info.watchUrl,
        audioLanguage: info.audioLanguage,
        title: info.title,
        authorName: info.authorName,
        thumbnailUrl: info.thumbnailUrl,
        durationSec: info.durationSec,
        proxiedStreamUrl: info.streamUrl
          ? `/api/opus/youtube-proxy?videoId=${encodeURIComponent(info.videoId)}&hl=${encodeURIComponent(info.audioLanguage)}`
          : null,
      });
    } catch {
      const safeHl = hl && hl !== 'auto' ? hl : 'en';
      sendJson(res, 200, {
        videoId,
        watchUrl: `https://www.youtube.com/watch?v=${videoId}&hl=${encodeURIComponent(safeHl)}`,
        audioLanguage: safeHl,
        title: `YouTube Video (${videoId})`,
        authorName: 'YouTube Creator',
        thumbnailUrl: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
        durationSec: 900,
        proxiedStreamUrl: null,
      });
    }
    return true;
  }

  if (pathname === '/api/opus/youtube-proxy' && req.method === 'GET') {
    const videoId = url.searchParams.get('videoId') || '';
    const hl = (url.searchParams.get('hl') || 'en').replace(/[^a-z]/gi, '').slice(0, 5) || 'en';
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
      sendJson(res, 400, { error: 'Invalid videoId' });
      return true;
    }

    const info = await resolveYouTubeDurationAndStream(videoId, hl);
    if (!info.streamUrl || !isAllowedStreamHost(info.streamUrl)) {
      sendJson(res, 404, { error: 'Direct MP4 stream unavailable' });
      return true;
    }

    try {
      const forwardHeaders: Record<string, string> = {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
      };
      if (typeof req.headers.range === 'string') {
        forwardHeaders.Range = req.headers.range;
      }

      const upstream = await fetch(info.streamUrl, {
        headers: forwardHeaders,
        signal: AbortSignal.timeout(20000),
      });

      if (!upstream.ok && upstream.status !== 206) {
        sendJson(res, 502, { error: `Upstream returned ${upstream.status}` });
        return true;
      }

      const respHeaders: Record<string, string> = {
        'Content-Type': upstream.headers.get('content-type') || 'video/mp4',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
        'Access-Control-Allow-Origin': '*',
        'Cache-Control': 'no-store',
      };
      const contentLen = upstream.headers.get('content-length');
      if (contentLen) respHeaders['Content-Length'] = contentLen;
      const contentRange = upstream.headers.get('content-range');
      if (contentRange) respHeaders['Content-Range'] = contentRange;

      res.writeHead(upstream.status, respHeaders);
      if (!upstream.body) {
        res.end();
        return true;
      }
      const reader = upstream.body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (res.destroyed) break;
          res.write(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
      res.end();
    } catch {
      if (!res.headersSent) {
        sendJson(res, 502, { error: 'Stream proxy error' });
      }
    }
    return true;
  }

  if (pathname === '/api/opus/analyze' && req.method === 'POST') {
    let body: Record<string, any> = {};
    try {
      body = await parseJsonBody(req, MAX_ANALYZE_BODY_BYTES);
    } catch (err: any) {
      sendJson(res, 200, {
        ok: true,
        source: 'smart-split-fallback',
        notice: err?.message || 'تم التحويل للتقسيم الذكي التلقائي لحجم الملف.',
        clips: [],
      });
      return true;
    }

    const durationSec = Math.max(5, Math.min(14400, Number(body.durationSec) || 60));
    const config = body.config || {};
    const genre = String(config.genre || 'auto');
    const clipLength = String(config.clipLength || 'auto');
    const originalAudioLanguage = String(
      config.originalAudioLanguage || body.originalAudioLanguage || 'en'
    );
    const tagsArr = Array.isArray(config.keywordsTags) ? config.keywordsTags.map(String) : [];
    const keywordsFilter = [String(config.keywordsFilter || ''), ...tagsArr]
      .filter(Boolean)
      .join(', ')
      .slice(0, 240);
    const customPrompt = String(config.customPrompt || '').trim().slice(0, 400);
    const fileName = String(body.fileName || 'video.mp4').slice(0, 120);
    const youtubeUrl = String(body.youtubeUrl || '').trim();
    const youtubeId = youtubeUrl ? extractYouTubeVideoId(youtubeUrl) : null;

    const apiKey = (process.env.GEMINI_API_KEY || '').trim();
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      sendJson(res, 200, {
        ok: true,
        source: 'smart-split-fallback',
        notice: 'تم التقسيم الذكي التلقائي لتجاوز ضغط الخادم',
        clips: [],
      });
      return true;
    }

    let youtubeContext = '';
    if (youtubeId) {
      try {
        const meta = await fetchYouTubeOEmbed(youtubeId, originalAudioLanguage);
        youtubeContext = `YouTube Video Title: "${meta.title}", Channel: "${meta.authorName}", AudioTrackPref: "${meta.audioLanguage}", URL: ${meta.watchUrl}.`;
      } catch {
        youtubeContext = `YouTube Video ID: ${youtubeId}, AudioTrackPref: ${originalAudioLanguage}.`;
      }
    }

    const parts: any[] = [];

    if (typeof body.audioBase64 === 'string' && body.audioBase64.length > 0 && body.audioBase64.length < 10 * 1024 * 1024) {
      parts.push({
        inlineData: {
          mimeType: typeof body.audioMimeType === 'string' ? body.audioMimeType : 'audio/wav',
          data: body.audioBase64,
        },
      });
    }

    const frames = Array.isArray(body.frames) ? body.frames.slice(0, 18) : [];
    for (const f of frames) {
      if (typeof f?.dataUrl === 'string' && f.dataUrl.startsWith('data:image/jpeg;base64,')) {
        const b64 = f.dataUrl.slice('data:image/jpeg;base64,'.length);
        if (b64.length > 0 && b64.length < 350 * 1024) {
          parts.push({
            text: `Sampled frame at ${Number(f.timeSec || 0).toFixed(1)}s:`,
          });
          parts.push({
            inlineData: {
              mimeType: 'image/jpeg',
              data: b64,
            },
          });
        }
      }
    }

    const audioTrackLabels: Record<string, string> = {
      en: 'English (Original)',
      ar: 'Arabic Audio Track',
      es: 'Spanish Audio Track',
      fr: 'French Audio Track',
      auto: 'Auto-detected Original Track',
    };

    const promptText = [
      `Analyze this media source (${youtubeContext || `Local video "${fileName}"`}, total duration ${durationSec.toFixed(1)} seconds) and extract 3 to 5 viral short-form vertical clips.`,
      `Selected Original Video Audio Track Language: ${audioTrackLabels[originalAudioLanguage] || 'English (Original)'} (code: ${originalAudioLanguage}).`,
      `Preferences: Genre="${genre}", ${getClipLengthGuidance(clipLength)}`,
      keywordsFilter ? `Prioritize topics matching keywords/topics: "${keywordsFilter}".` : '',
      customPrompt ? `User custom direction: "${customPrompt}".` : '',
      'CRITICAL LANGUAGE RULE: Output STRICTLY ENGLISH ONLY for every clip title, hookSummary, keywords, segment text, and words (translate spoken dialogue from the selected original audio track into crisp English captions if that track is Arabic/Spanish/French). NEVER include Arabic or non-English subtitles.',
      'Each clip must have accurate timestamps within [0, ' + durationSec.toFixed(1) + '], natural 2-to-5-second transcript segments, word-level timing inside each segment, hookScore (0-99), engagementScore (0-99), and punchy relevant emojis.',
      'If audio contains speech, transcribe/translate it accurately into English with word timings. If audio is instrumental or frames only, write compelling English caption segments synchronized to the visual moments.',
    ]
      .filter(Boolean)
      .join('\n');

    parts.push({ text: promptText });

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });

    const responseSchema = {
      type: Type.OBJECT,
      properties: {
        clips: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              title: { type: Type.STRING },
              hookSummary: { type: Type.STRING },
              viralScore: { type: Type.INTEGER },
              hookScore: { type: Type.INTEGER },
              engagementScore: { type: Type.INTEGER },
              startSec: { type: Type.NUMBER },
              endSec: { type: Type.NUMBER },
              keywords: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
              },
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startSec: { type: Type.NUMBER },
                    endSec: { type: Type.NUMBER },
                    text: { type: Type.STRING },
                    emoji: { type: Type.STRING },
                    words: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          word: { type: Type.STRING },
                          startSec: { type: Type.NUMBER },
                          endSec: { type: Type.NUMBER },
                          isKeyword: { type: Type.BOOLEAN },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };

    let lastErrorMessage = '';
    const deadlineMs = Date.now() + 5000;

    for (const modelName of MODEL_FALLBACK_CHAIN) {
      const remainingMs = deadlineMs - Date.now();
      if (remainingMs < 900) break;

      try {
        const timeoutPromise = new Promise<never>((_resolve, reject) => {
          setTimeout(() => reject(new Error('Analysis timeout')), Math.max(900, remainingMs));
        });

        const result = await Promise.race([
          ai.models.generateContent({
            model: modelName,
            contents: { parts },
            config: {
              systemInstruction:
                'You are an elite viral short-form video editor (OpusClip Studio AI). Return ONLY valid JSON matching the schema. All clip titles, hooks, keywords, segments, and words MUST be 100% English.',
              responseMimeType: 'application/json',
              responseSchema,
            },
          }),
          timeoutPromise,
        ]);

        const rawText = (result.text ?? '{}').trim();
        const parsed = JSON.parse(rawText);
        const normalized = normalizeClipsResponse(parsed?.clips || [], durationSec, clipLength);
        if (normalized.length > 0) {
          sendJson(res, 200, {
            ok: true,
            source: 'gemini',
            modelUsed: modelName,
            clips: normalized,
          });
          return true;
        }
      } catch (err: any) {
        lastErrorMessage = String(err?.message || 'AI model busy');
        if (lastErrorMessage.includes('timeout')) break;
      }
    }

    // Guaranteed non-fatal Smart Split Fallback so 503/429/timeout never stops the user
    sendJson(res, 200, {
      ok: true,
      source: 'smart-split-fallback',
      notice: lastErrorMessage
        ? 'تم التقسيم الذكي التلقائي لتجاوز ضغط الخادم'
        : 'تم التقسيم الذكي التلقائي لتجاوز ضغط الخادم',
      clips: [],
    });
    return true;
  }

  if (pathname === '/api/opus/remux-mp4' && req.method === 'POST') {
    const id = crypto.randomBytes(8).toString('hex');
    const inputPath = resolveConfinedPath(CHUNKS_DIR, `remux_in_${id}.webm`);
    const outputPath = resolveConfinedPath(CHUNKS_DIR, `remux_out_${id}.mp4`);

    if (!inputPath || !outputPath) {
      sendJson(res, 400, { error: 'Invalid remux path' });
      return true;
    }

    try {
      await streamBodyToFile(req, inputPath, MAX_REMUX_BYTES);
      await execFileAsync(
        '/usr/bin/ffmpeg',
        [
          '-y',
          '-i',
          inputPath,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-crf',
          '21',
          '-pix_fmt',
          'yuv420p',
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-movflags',
          '+faststart',
          outputPath,
        ],
        { timeout: 120000 }
      );

      const stat = fs.statSync(outputPath);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Content-Disposition': 'attachment; filename="opusclip-studio-export.mp4"',
        'Cache-Control': 'no-store',
      });
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(outputPath);
        rs.on('error', reject);
        rs.on('end', resolve);
        rs.pipe(res);
      });
    } catch (err: any) {
      if (!res.headersSent) {
        sendJson(res, 500, { error: err?.message || 'MP4 remux failed' });
      }
    } finally {
      try {
        if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath);
      } catch {}
      try {
        if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
      } catch {}
    }
    return true;
  }

  // Chunked local file upload (4MB chunks, safe under 32MB proxy limits)
  if (pathname === '/api/opus/upload-chunk' && req.method === 'POST') {
    const uploadId = url.searchParams.get('uploadId') || '';
    const chunkIndex = Number(url.searchParams.get('chunkIndex') || 0);
    if (!/^[a-f0-9]{16,32}$/.test(uploadId) || !Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 500) {
      sendJson(res, 400, { error: 'Invalid upload parameters' });
      return true;
    }

    const uploadPath = resolveConfinedPath(CHUNKS_DIR, `src_upload_${uploadId}.bin`);
    if (!uploadPath) {
      sendJson(res, 400, { error: 'Invalid upload path' });
      return true;
    }

    try {
      const MAX_CHUNK_BYTES = 10 * 1024 * 1024;
      const buf = await new Promise<Buffer>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let total = 0;
        req.on('data', (c: Buffer) => {
          total += c.length;
          if (total > MAX_CHUNK_BYTES) {
            req.destroy();
            reject(new Error('Chunk too large'));
            return;
          }
          chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', reject);
      });

      if (chunkIndex === 0) {
        fs.writeFileSync(uploadPath, buf);
      } else {
        fs.appendFileSync(uploadPath, buf);
      }
      sendJson(res, 200, { ok: true, uploadId, chunkIndex, bytes: buf.length });
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Chunk upload failed' });
    }
    return true;
  }

  if (pathname === '/api/opus/export-clip' && req.method === 'POST') {
    let body: Record<string, any> = {};
    try {
      body = await parseJsonBody(req, 2 * 1024 * 1024);
    } catch (err: any) {
      sendJson(res, 400, { error: err?.message || 'Invalid export payload' });
      return true;
    }

    const uploadId = typeof body.uploadId === 'string' ? body.uploadId : '';
    const youtubeId = typeof body.youtubeId === 'string' ? body.youtubeId : '';
    const originalAudioLanguage = String(body.originalAudioLanguage || 'en').replace(/[^a-z]/gi, '').slice(0, 5) || 'en';
    const clip = body.clip || {};
    const aspectRatio = String(body.aspectRatio || '9:16');
    const quality = String(body.quality || '1080p');
    const fastExport = body.fastExport !== false;
    const captionStyle = body.captionStyle || {};
    const audioSettings = body.audioSettings || {};
    const visualShield = body.visualShield || {};

    let videoInputPath = '';
    let audioInputUrl = '';
    let fallbackProgStreamUrl = '';
    let cleanupUploadAfter = false;

    if (uploadId) {
      if (!/^[a-f0-9]{16,32}$/.test(uploadId)) {
        sendJson(res, 400, { error: 'Invalid uploadId' });
        return true;
      }
      const resolvedUpload = resolveConfinedPath(CHUNKS_DIR, `src_upload_${uploadId}.bin`);
      if (!resolvedUpload || !fs.existsSync(resolvedUpload)) {
        sendJson(res, 404, { error: 'Uploaded source file not found' });
        return true;
      }
      videoInputPath = resolvedUpload;
      cleanupUploadAfter = true;
    } else if (youtubeId) {
      if (!/^[a-zA-Z0-9_-]{11}$/.test(youtubeId)) {
        sendJson(res, 400, { error: 'Invalid youtubeId' });
        return true;
      }
      const ytInfo = await resolveYouTubeDurationAndStream(youtubeId, originalAudioLanguage);
      if (ytInfo.hqVideoUrl && ytInfo.audioTrackUrl && isAllowedStreamHost(ytInfo.hqVideoUrl) && isAllowedStreamHost(ytInfo.audioTrackUrl)) {
        videoInputPath = ytInfo.hqVideoUrl;
        audioInputUrl = ytInfo.audioTrackUrl;
        if (ytInfo.streamUrl && isAllowedStreamHost(ytInfo.streamUrl)) {
          fallbackProgStreamUrl = ytInfo.streamUrl;
        }
      } else if (ytInfo.streamUrl && isAllowedStreamHost(ytInfo.streamUrl)) {
        videoInputPath = ytInfo.streamUrl;
      } else {
        sendJson(res, 422, {
          error: 'Remote stream unavailable; client fallback active',
        });
        return true;
      }
    } else {
      sendJson(res, 400, { error: 'Missing uploadId or youtubeId' });
      return true;
    }

    const startSec = Math.max(0, Number(clip.startSec) || 0);
    const rawEndSec = Math.max(startSec + 1, Number(clip.endSec) || startSec + 30);
    const fullSpanSec = Math.min(720, Math.max(1, rawEndSec - startSec));
    const clipSpanSec = fastExport ? Math.min(fullSpanSec, 15) : fullSpanSec;

    const jobId = crypto.randomBytes(12).toString('hex');
    const assPath = resolveConfinedPath(CHUNKS_DIR, `export_sub_${jobId}.ass`);
    const outputPath = resolveConfinedPath(CHUNKS_DIR, `export_out_${jobId}.mp4`);
    if (!assPath || !outputPath) {
      sendJson(res, 400, { error: 'Invalid export path' });
      return true;
    }

    const rawBaseDim = quality === '720p' ? 720 : quality === '4k' ? 1440 : 1080;
    const baseDim = fastExport ? Math.min(720, rawBaseDim) : rawBaseDim;
    const outW =
      aspectRatio === '9:16'
        ? Math.round((baseDim * 9) / 16)
        : aspectRatio === '1:1'
          ? baseDim
          : Math.round((baseDim * 16) / 9);
    const outH = baseDim;
    const evenW = outW % 2 === 0 ? outW : outW + 1;
    const evenH = outH % 2 === 0 ? outH : outH + 1;

    const gainPercent = Math.max(50, Math.min(400, Number(audioSettings.gainPercent) || 100));
    const pitchPercent = Math.max(-20, Math.min(20, Number(audioSettings.pitchPercent) || 0));
    const speed = Math.max(0.85, Math.min(1.25, Number(audioSettings.speed) || 1.0));
    const bassBoostDb = Math.max(-12, Math.min(15, Number(audioSettings.bassBoostDb) || 0));
    const vocalClarityDb = Math.max(-12, Math.min(15, Number(audioSettings.vocalClarityDb) || 0));
    const trebleBoostDb = Math.max(-12, Math.min(15, Number(audioSettings.trebleBoostDb) || 0));
    const reverbEnabled = Boolean(audioSettings.reverbEnabled);
    const humFilterEnabled = Boolean(audioSettings.humFilterEnabled);
    const compressorMode = String(audioSettings.compressorMode || 'medium');

    const hasPitch = Math.abs(pitchPercent) > 0;
    const effectiveRate = Math.max(
      0.7,
      Math.min(1.45, hasPitch ? (1 + pitchPercent / 100) * speed : speed)
    );

    const assContent = buildAssSubtitles(
      clip,
      captionStyle,
      evenW,
      evenH,
      aspectRatio,
      startSec,
      effectiveRate
    );
    fs.writeFileSync(assPath, assContent, 'utf-8');

    const safeTitle = String(clip.title || 'opusclip-export')
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 42) || 'opusclip-export';
    const filename = `${safeTitle}.mp4`;

    exportJobs.set(jobId, {
      status: 'running',
      progress: 5,
      outputPath,
      filename,
      createdAt: Date.now(),
    });

    // Launch background FFmpeg process and stream real progress via exportJobs
    (async () => {
      try {
        // Probe audio stream presence and sample rate (fast skip for YouTube AAC 44100Hz streams)
        let hasAudio = Boolean(audioInputUrl) || Boolean(youtubeId);
        let audioSampleRate = 44100;
        if (!youtubeId && !audioInputUrl) {
          try {
            const { stdout } = await execFileAsync(
              '/usr/bin/ffprobe',
              [
                '-v', 'error',
                '-select_streams', 'a:0',
                '-show_entries', 'stream=sample_rate',
                '-of', 'csv=p=0',
                videoInputPath,
              ],
              { timeout: 10000 }
            );
            const trimmed = stdout.trim();
            if (trimmed.length > 0) {
              hasAudio = true;
              const parsedRate = Number(trimmed.split(/\s+/)[0]);
              if (Number.isFinite(parsedRate) && parsedRate >= 8000 && parsedRate <= 192000) {
                audioSampleRate = parsedRate;
              }
            } else {
              hasAudio = false;
            }
          } catch {
            hasAudio = true;
          }
        }

        const makeEven = (n: number) => (n % 2 === 0 ? n : n + 1);
        const escapedAss = assPath.replace(/\\/g, '/').replace(/:/g, '\\:').replace(/'/g, "\\'");
        const zoomFactor = visualShield.microZoom ? 1.04 : 1.0;
        const scaledW = makeEven(Math.round(evenW * zoomFactor));
        const scaledH = makeEven(Math.round(evenH * zoomFactor));
        const targetRatio = evenW / evenH;

        const vfParts: string[] = [
          `scale='if(gt(iw/ih,${targetRatio.toFixed(4)}),-2,${scaledW})':'if(gt(iw/ih,${targetRatio.toFixed(4)}),${scaledH},-2)'`,
          `crop=${evenW}:${evenH}`,
        ];
        if (visualShield.mirrorHorizontal) {
          vfParts.push('hflip');
        }
        if (Math.abs(effectiveRate - 1) > 0.005) {
          vfParts.push(`setpts=PTS/${effectiveRate.toFixed(4)}`);
        }
        vfParts.push(`ass='${escapedAss}'`);
        vfParts.push('format=yuv420p');

        const afParts: string[] = [];
        if (humFilterEnabled) {
          afParts.push('highpass=f=80');
        }
        if (Math.abs(bassBoostDb) > 0.1) {
          afParts.push(`equalizer=f=100:width_type=q:width=1.0:g=${bassBoostDb}`);
        }
        if (Math.abs(vocalClarityDb) > 0.1) {
          afParts.push(`equalizer=f=1500:width_type=q:width=1.0:g=${vocalClarityDb}`);
        }
        if (Math.abs(trebleBoostDb) > 0.1) {
          afParts.push(`equalizer=f=6000:width_type=q:width=1.0:g=${trebleBoostDb}`);
        }
        if (hasPitch) {
          afParts.push(
            `asetrate=${audioSampleRate}*${effectiveRate.toFixed(4)}`,
            `aresample=${audioSampleRate}`
          );
        } else if (Math.abs(speed - 1) > 0.005) {
          afParts.push(`atempo=${speed.toFixed(4)}`);
        }
        if (reverbEnabled) {
          afParts.push('aecho=0.8:0.78:32|58:0.16|0.1');
        }
        afParts.push(`volume=${(gainPercent / 100).toFixed(2)}`);
        if (compressorMode === 'heavy') {
          afParts.push('acompressor=threshold=-24dB:ratio=10:attack=2:release=140');
        } else if (compressorMode === 'medium') {
          afParts.push('acompressor=threshold=-18dB:ratio=8:attack=3:release=160');
        }
        afParts.push('alimiter=limit=0.95');

        const runFfmpegAttempt = async (primaryVideoSrc: string, secondaryAudioSrc: string) => {
          const ffArgs: string[] = ['-y'];
          const pushInput = (src: string) => {
            if (src.startsWith('https://')) {
              ffArgs.push('-reconnect', '1', '-reconnect_streamed', '1', '-reconnect_delay_max', '2');
            }
            ffArgs.push('-ss', startSec.toFixed(2), '-t', clipSpanSec.toFixed(2), '-i', src);
          };

          if (secondaryAudioSrc) {
            pushInput(primaryVideoSrc);
            pushInput(secondaryAudioSrc);
            ffArgs.push('-map', '0:v:0', '-map', '1:a:0');
          } else {
            pushInput(primaryVideoSrc);
          }

          ffArgs.push('-vf', vfParts.join(','));
          if (hasAudio) {
            ffArgs.push('-af', afParts.join(','), '-c:a', 'aac', '-b:a', '192k');
          } else {
            ffArgs.push('-an');
          }

          const crf = fastExport
            ? quality === '4k' ? '22' : quality === '720p' ? '26' : '25'
            : quality === '4k' ? '18' : quality === '720p' ? '22' : '20';
          ffArgs.push(
            '-c:v', 'libx264',
            '-preset', fastExport ? 'ultrafast' : 'veryfast',
            ...(fastExport ? ['-tune', 'zerolatency', '-r', '24'] : []),
            '-threads', '0',
            '-crf', crf,
            '-movflags', '+faststart',
            '-progress', 'pipe:1',
            '-nostats',
            outputPath
          );

          const expectedDurationUs = Math.max(1000000, (clipSpanSec / effectiveRate) * 1_000_000);

          await new Promise<void>((resolve, reject) => {
            const child = spawn('/usr/bin/ffmpeg', ffArgs, { shell: false });
            let stderrTail = '';

            child.stdout.on('data', (chunk: Buffer) => {
              const lines = chunk.toString('utf-8').split(/\r?\n/);
              for (const line of lines) {
                if (line.startsWith('out_time_us=')) {
                  const us = Number(line.slice('out_time_us='.length));
                  if (Number.isFinite(us) && us > 0) {
                    const pct = Math.min(97, Math.max(6, Math.round((us / expectedDurationUs) * 92) + 5));
                    const job = exportJobs.get(jobId);
                    if (job) job.progress = pct;
                  }
                }
              }
            });

            child.stderr.on('data', (chunk: Buffer) => {
              stderrTail = (stderrTail + chunk.toString('utf-8')).slice(-800);
            });

            child.on('error', reject);
            child.on('close', (code) => {
              if (code === 0 && fs.existsSync(outputPath) && fs.statSync(outputPath).size > 0) {
                resolve();
              } else {
                reject(new Error(`FFmpeg exited with code ${code}: ${stderrTail.slice(-240)}`));
              }
            });
          });
        };

        try {
          await runFfmpegAttempt(videoInputPath, audioInputUrl);
        } catch (firstErr) {
          if (audioInputUrl && fallbackProgStreamUrl) {
            try {
              if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath);
            } catch {}
            await runFfmpegAttempt(fallbackProgStreamUrl, '');
          } else {
            throw firstErr;
          }
        }

        const job = exportJobs.get(jobId);
        if (job) {
          job.status = 'done';
          job.progress = 100;
        }
      } catch (err: any) {
        const job = exportJobs.get(jobId);
        if (job) {
          job.status = 'error';
          job.error = err?.message || 'FFmpeg export failed';
        }
      } finally {
        try {
          if (fs.existsSync(assPath)) fs.unlinkSync(assPath);
        } catch {}
        if (cleanupUploadAfter && videoInputPath) {
          try {
            if (fs.existsSync(videoInputPath)) fs.unlinkSync(videoInputPath);
          } catch {}
        }
      }
    })();

    sendJson(res, 200, { ok: true, jobId });
    return true;
  }

  if (pathname === '/api/opus/export-status' && req.method === 'GET') {
    const jobId = url.searchParams.get('jobId') || '';
    const job = exportJobs.get(jobId);
    if (!job) {
      sendJson(res, 404, { error: 'Export job not found' });
      return true;
    }
    sendJson(res, 200, {
      status: job.status,
      progress: job.progress,
      filename: job.filename,
      error: job.error,
    });
    return true;
  }

  if (pathname === '/api/opus/export-download' && req.method === 'GET') {
    const jobId = url.searchParams.get('jobId') || '';
    const job = exportJobs.get(jobId);
    if (!job || job.status !== 'done' || !fs.existsSync(job.outputPath)) {
      sendJson(res, 404, { error: 'Exported file unavailable' });
      return true;
    }

    try {
      const stat = fs.statSync(job.outputPath);
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${job.filename}"`,
        'Cache-Control': 'no-store',
      });
      await new Promise<void>((resolve, reject) => {
        const rs = fs.createReadStream(job.outputPath);
        rs.on('error', reject);
        rs.on('end', resolve);
        rs.pipe(res);
      });
    } finally {
      try {
        if (fs.existsSync(job.outputPath)) fs.unlinkSync(job.outputPath);
      } catch {}
      exportJobs.delete(jobId);
    }
    return true;
  }

  return false;
}

interface ExportJobState {
  status: 'running' | 'done' | 'error';
  progress: number;
  outputPath: string;
  filename: string;
  error?: string;
  createdAt: number;
}

const exportJobs = new Map<string, ExportJobState>();

function cssHexToAssColor(hex: string | undefined, fallback = '#FFFFFF'): string {
  const clean = String(hex || fallback).replace('#', '').trim();
  const six = /^[0-9a-fA-F]{6}$/.test(clean) ? clean : fallback.replace('#', '');
  const r = six.slice(0, 2).toUpperCase();
  const g = six.slice(2, 4).toUpperCase();
  const b = six.slice(4, 6).toUpperCase();
  return `&H00${b}${g}${r}`;
}

function formatAssTime(sec: number): string {
  const safe = Math.max(0, sec);
  const h = Math.floor(safe / 3600);
  const m = Math.floor((safe % 3600) / 60);
  const s = Math.floor(safe % 60);
  const cs = Math.min(99, Math.floor((safe % 1) * 100));
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`;
}

function escapeAssText(text: string): string {
  return text.replace(/\\/g, ' ').replace(/\{/g, '(').replace(/\}/g, ')');
}

function buildAssSubtitles(
  clip: any,
  style: any,
  outW: number,
  outH: number,
  aspectRatio: string,
  clipStartSec: number,
  effectiveRate: number
): string {
  const scaleRef = outW / (aspectRatio === '16:9' ? 1280 : 1080);
  const fontPx = Math.max(24, Math.round((Number(style.fontSize) || 64) * scaleRef));
  const outlinePx = Math.max(2, Math.round((Number(style.strokeWidth) || 8) * scaleRef * 0.65));
  const yPct = Math.max(15, Math.min(88, Number(style.yOffsetPercent) || 74));
  const marginV = Math.max(30, Math.round(((100 - yPct) / 100) * outH));

  const primaryCol = cssHexToAssColor(style.textColor, '#FFFFFF');
  const highlightCol = cssHexToAssColor(style.highlightColor, '#FACC15');
  const keywordCol = cssHexToAssColor(style.keywordColor, '#C8FA32');
  const outlineCol = cssHexToAssColor(style.strokeColor, '#000000');
  const backCol = style.templateId === 'classic-box' ? '&H40000000' : '&H80000000';
  const borderStyle = style.templateId === 'classic-box' ? 3 : 1;

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${outW}`,
    `PlayResY: ${outH}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,Noto Sans,${fontPx},${primaryCol},${highlightCol},${outlineCol},${backCol},-1,0,0,0,100,100,0,0,${borderStyle},${outlinePx},2,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  const dialogues: string[] = [];
  const maxWordsPerChunk = aspectRatio === '9:16' ? 3 : 5;
  const segments = Array.isArray(clip.segments) ? clip.segments : [];
  const uppercase = style.uppercase !== false;
  const highlightKeywords = style.highlightKeywords !== false;

  for (const seg of segments) {
    const words = Array.isArray(seg.words) ? seg.words : [];
    if (words.length === 0) continue;

    for (let i = 0; i < words.length; i += maxWordsPerChunk) {
      const chunk = words.slice(i, i + maxWordsPerChunk);
      for (let activeIdx = 0; activeIdx < chunk.length; activeIdx++) {
        const w = chunk[activeIdx];
        const wStart = Math.max(0, (Number(w.startSec) - clipStartSec) / effectiveRate);
        const wEnd = Math.max(wStart + 0.08, (Number(w.endSec) - clipStartSec) / effectiveRate);

        const lineText = chunk
          .map((item: any, idx: number) => {
            const raw = escapeAssText(
              String(item.word || '').replace(/[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]+/g, '')
            );
            const txt = uppercase ? raw.toUpperCase() : raw;
            if (!txt) return '';
            if (idx === activeIdx) {
              return `{\\c${highlightCol}\\fscx112\\fscy112}${txt}{\\c${primaryCol}\\fscx100\\fscy100}`;
            }
            if (item.isKeyword && highlightKeywords) {
              return `{\\c${keywordCol}}${txt}{\\c${primaryCol}}`;
            }
            return txt;
          })
          .filter(Boolean)
          .join(' ');

        if (lineText) {
          dialogues.push(
            `Dialogue: 0,${formatAssTime(wStart)},${formatAssTime(wEnd)},Default,,0,0,0,,${lineText}`
          );
        }
      }
    }
  }

  return [...header, ...dialogues].join('\n');
}
