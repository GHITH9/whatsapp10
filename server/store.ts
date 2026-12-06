import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type { StorageProvider } from './s3.ts';

export interface VideoRecord {
  id: string;
  title: string;
  originalFilename: string;
  storageKey: string;
  storageProvider: StorageProvider;
  mimeType: string;
  fileSize: number;
  durationSeconds: number;
  resolution: string;
  thumbnailUrl: string;
  hlsManifestUrl: string;
  externalUrl?: string;
  views: number;
  bandwidthBytes: number;
  status: 'uploading' | 'ready' | 'failed';
  createdAt: string;
  updatedAt: string;
}

export type HotlinkMode = 'off' | 'referer_or_token' | 'strict_token';

export interface SecurityConfig {
  hotlinkMode: HotlinkMode;
  tokenTtlSeconds: number;
  allowedDomains: string[];
  updatedAt: string;
}

export interface AuthConfig {
  tokenSecret: string;
  passcodeSalt?: string;
  passcodeHash?: string;
}

export interface R2Config {
  accountId: string;
  endpoint: string;
  bucketName: string;
  accessKeyId: string;
  secretAccessKey: string;
  publicUrl: string;
  updatedAt: string;
}

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const CHUNKS_DIR = path.join(UPLOADS_DIR, 'chunks');
export const VIDEOS_DIR = path.join(UPLOADS_DIR, 'videos');
export const THUMBNAILS_DIR = path.join(UPLOADS_DIR, 'thumbnails');

const VIDEOS_DB_FILE = path.join(DATA_DIR, 'streamvault-videos.json');
const SAMPLE_SEEDED_FILE = path.join(DATA_DIR, '.sample-seeded');
const SECURITY_DB_FILE = path.join(DATA_DIR, 'streamvault-security.json');
const AUTH_DB_FILE = path.join(DATA_DIR, 'streamvault-auth.json');
const R2_DB_FILE = path.join(DATA_DIR, 'streamvault-r2.json');

const DEFAULT_SAMPLE_VIDEO: VideoRecord = {
  id: 'bigbuckbun',
  title: 'Big Buck Bunny — فيديو تجريبي مباشر (1080p MP4)',
  originalFilename: 'BigBuckBunny.mp4',
  storageKey: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
  storageProvider: 'external',
  mimeType: 'video/mp4',
  fileSize: 158008374,
  durationSeconds: 596,
  resolution: '1080p',
  thumbnailUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/images/BigBuckBunny.jpg',
  hlsManifestUrl: '',
  externalUrl: 'https://commondatastorage.googleapis.com/gtv-videos-bucket/sample/BigBuckBunny.mp4',
  views: 0,
  bandwidthBytes: 0,
  status: 'ready',
  createdAt: '2026-11-27T00:00:00.000Z',
  updatedAt: '2026-11-27T00:00:00.000Z',
};

export function ensureStorageDirs() {
  for (const dir of [DATA_DIR, UPLOADS_DIR, CHUNKS_DIR, VIDEOS_DIR, THUMBNAILS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

export function resolveConfinedPath(baseDir: string, untrustedSegment: string): string | null {
  const safeName = path.basename(String(untrustedSegment || '').trim());
  if (!safeName || safeName === '.' || safeName === '..') return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, safeName);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

export function resolveConfinedSubdir(baseDir: string, untrustedDirName: string): string | null {
  const clean = untrustedDirName.replace(/[^a-zA-Z0-9_-]/g, '');
  if (!clean) return null;
  const resolvedBase = path.resolve(baseDir);
  const resolvedTarget = path.resolve(resolvedBase, clean);
  if (!resolvedTarget.startsWith(resolvedBase + path.sep)) {
    return null;
  }
  return resolvedTarget;
}

function atomicWriteJson(filePath: string, data: unknown, mode?: number) {
  ensureStorageDirs();
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), mode ? { mode } : undefined);
  fs.renameSync(tmpPath, filePath);
}

function readRawVideosFile(): VideoRecord[] {
  try {
    if (!fs.existsSync(VIDEOS_DB_FILE)) return [];
    const parsed = JSON.parse(fs.readFileSync(VIDEOS_DB_FILE, 'utf-8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function listVideos(): VideoRecord[] {
  ensureStorageDirs();
  let videos = readRawVideosFile();
  if (!fs.existsSync(SAMPLE_SEEDED_FILE)) {
    if (!videos.some((v) => v.id === DEFAULT_SAMPLE_VIDEO.id)) {
      videos = [...videos, DEFAULT_SAMPLE_VIDEO];
      atomicWriteJson(VIDEOS_DB_FILE, videos);
    }
    try {
      fs.writeFileSync(SAMPLE_SEEDED_FILE, new Date().toISOString());
    } catch {}
  }
  return videos;
}

export function saveVideos(videos: VideoRecord[]) {
  atomicWriteJson(VIDEOS_DB_FILE, videos);
}

export function getVideoById(id: string): VideoRecord | undefined {
  return listVideos().find((v) => v.id === id);
}

export function upsertVideo(record: VideoRecord): VideoRecord {
  const all = listVideos();
  const idx = all.findIndex((v) => v.id === record.id);
  if (idx >= 0) {
    all[idx] = record;
  } else {
    all.unshift(record);
  }
  saveVideos(all);
  return record;
}

export function deleteVideoRecord(id: string): VideoRecord | null {
  const all = listVideos();
  const target = all.find((v) => v.id === id) || null;
  if (!target) return null;
  saveVideos(all.filter((v) => v.id !== id));
  return target;
}

function getUpstashConfig(): { url: string; token: string } | null {
  const url = (process.env.UPSTASH_REDIS_REST_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.UPSTASH_REDIS_REST_TOKEN || '').trim();
  if (!url || !token) return null;
  return { url, token };
}

async function upstashCmd<T = unknown>(args: unknown[]): Promise<T | null> {
  const cfg = getUpstashConfig();
  if (!cfg) return null;
  try {
    const res = await fetch(cfg.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { result?: T };
    return data?.result ?? null;
  } catch {
    return null;
  }
}

export async function listVideosAsync(): Promise<VideoRecord[]> {
  const local = listVideos();
  const cfg = getUpstashConfig();
  if (!cfg) return local;

  const rawList = await upstashCmd<string[]>(['HVALS', 'streamvault:videos']);
  if (!Array.isArray(rawList) || rawList.length === 0) return local;

  const map = new Map<string, VideoRecord>();
  for (const v of local) map.set(v.id, v);
  for (const raw of rawList) {
    try {
      const parsed = JSON.parse(raw) as VideoRecord;
      if (parsed?.id) map.set(parsed.id, parsed);
    } catch {}
  }
  return Array.from(map.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function getVideoByIdAsync(id: string): Promise<VideoRecord | undefined> {
  const local = getVideoById(id);
  if (local) return local;
  const raw = await upstashCmd<string>(['HGET', 'streamvault:videos', id]);
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as VideoRecord;
    if (parsed?.id) {
      upsertVideo(parsed);
      return parsed;
    }
  } catch {}
  return undefined;
}

export async function upsertVideoAsync(record: VideoRecord): Promise<VideoRecord> {
  upsertVideo(record);
  await upstashCmd(['HSET', 'streamvault:videos', record.id, JSON.stringify(record)]);
  return record;
}

export async function deleteVideoRecordAsync(id: string): Promise<VideoRecord | null> {
  const existing = (await getVideoByIdAsync(id)) || null;
  deleteVideoRecord(id);
  await upstashCmd(['HDEL', 'streamvault:videos', id]);
  return existing;
}

export function getSecurityConfig(): SecurityConfig {
  ensureStorageDirs();
  const envDomains = (process.env.ALLOWED_EMBED_DOMAINS || '')
    .split(',')
    .map((d) => d.trim())
    .filter(Boolean);

  try {
    if (fs.existsSync(SECURITY_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SECURITY_DB_FILE, 'utf-8')) as Partial<SecurityConfig>;
      return {
        hotlinkMode:
          parsed.hotlinkMode === 'off' ||
          parsed.hotlinkMode === 'strict_token' ||
          parsed.hotlinkMode === 'referer_or_token'
            ? parsed.hotlinkMode
            : 'referer_or_token',
        tokenTtlSeconds: Number(parsed.tokenTtlSeconds) > 0 ? Number(parsed.tokenTtlSeconds) : 3600,
        allowedDomains: Array.isArray(parsed.allowedDomains) ? parsed.allowedDomains : envDomains,
        updatedAt: parsed.updatedAt || new Date().toISOString(),
      };
    }
  } catch {}

  const defaults: SecurityConfig = {
    hotlinkMode: 'referer_or_token',
    tokenTtlSeconds: 3600,
    allowedDomains: envDomains,
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(SECURITY_DB_FILE, defaults);
  return defaults;
}

export function saveSecurityConfig(config: SecurityConfig): SecurityConfig {
  const next: SecurityConfig = {
    hotlinkMode: config.hotlinkMode,
    tokenTtlSeconds: Math.max(60, Math.min(86400, Number(config.tokenTtlSeconds) || 3600)),
    allowedDomains: config.allowedDomains
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean)
      .slice(0, 50),
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(SECURITY_DB_FILE, next);
  return next;
}

export function getAuthConfig(): AuthConfig {
  ensureStorageDirs();
  try {
    if (fs.existsSync(AUTH_DB_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(AUTH_DB_FILE, 'utf-8'));
      if (parsed && typeof parsed.tokenSecret === 'string') {
        return parsed;
      }
    }
  } catch {}
  const initial: AuthConfig = {
    tokenSecret: crypto.randomBytes(32).toString('hex'),
  };
  atomicWriteJson(AUTH_DB_FILE, initial, 0o600);
  return initial;
}

export function saveAuthConfig(config: AuthConfig) {
  atomicWriteJson(AUTH_DB_FILE, config, 0o600);
}

function getR2SealKey(): Buffer {
  const material = (process.env.R2_ENCRYPTION_KEY || getAuthConfig().tokenSecret).trim();
  return crypto.createHash('sha256').update(`streamvault-r2:${material}`).digest();
}

function encryptR2Secret(plain: string): string {
  if (!plain) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getR2SealKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${tag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptR2Secret(stored: string): string {
  const val = String(stored || '').trim();
  if (!val) return '';
  if (!val.startsWith('enc:v1:')) return val;
  try {
    const parts = val.slice('enc:v1:'.length).split(':');
    if (parts.length !== 3) return '';
    const iv = Buffer.from(parts[0], 'base64');
    const tag = Buffer.from(parts[1], 'base64');
    const ciphertext = Buffer.from(parts[2], 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getR2SealKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
}

export function getR2Config(): R2Config | null {
  ensureStorageDirs();
  try {
    if (!fs.existsSync(R2_DB_FILE)) return null;
    const parsed = JSON.parse(fs.readFileSync(R2_DB_FILE, 'utf-8')) as Partial<R2Config>;
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      accountId: String(parsed.accountId || '').trim(),
      endpoint: String(parsed.endpoint || '').trim(),
      bucketName: String(parsed.bucketName || '').trim(),
      accessKeyId: String(parsed.accessKeyId || '').trim(),
      secretAccessKey: decryptR2Secret(String(parsed.secretAccessKey || '')),
      publicUrl: String(parsed.publicUrl || '').trim().replace(/\/+$/, ''),
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveR2Config(config: R2Config): R2Config {
  const next: R2Config = {
    accountId: config.accountId.trim(),
    endpoint: config.endpoint.trim().replace(/\/+$/, ''),
    bucketName: config.bucketName.trim(),
    accessKeyId: config.accessKeyId.trim(),
    secretAccessKey: config.secretAccessKey.trim(),
    publicUrl: config.publicUrl.trim().replace(/\/+$/, ''),
    updatedAt: new Date().toISOString(),
  };
  atomicWriteJson(
    R2_DB_FILE,
    {
      ...next,
      secretAccessKey: encryptR2Secret(next.secretAccessKey),
    },
    0o600
  );
  return next;
}

export function clearR2Config() {
  try {
    if (fs.existsSync(R2_DB_FILE)) {
      fs.unlinkSync(R2_DB_FILE);
    }
  } catch {}
}

