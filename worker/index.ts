// Full-Stack Cloudflare Worker API + Static Assets Handler for Cinema Plus

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success: boolean }>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
}

export interface KVNamespaceLike {
  get(key: string, type?: 'text' | 'json'): Promise<any>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface AssetsFetcherLike {
  fetch(input: Request | string, init?: RequestInit): Promise<Response>;
}

export interface Env {
  ASSETS?: AssetsFetcherLike;
  DB?: D1DatabaseLike;
  KV?: KVNamespaceLike;
  DEV_PIN?: string;
  TOKEN_SECRET?: string;
}

export interface CatalogItem {
  id: string;
  title: string;
  type: 'movie' | 'series';
  genre: string;
  year: string;
  quality: string;
  rating: string;
  duration: string;
  synopsis: string;
  poster: string;
  backdrop?: string;
  videoUrl: string;
  fileSize?: number;
  createdAt: string;
}

interface DevAuthStore {
  tokenSecret: string;
  pinHash?: string;
  pinSalt?: string;
}

interface StoredImage {
  mime: string;
  dataBase64: string;
}

type StorageMode = 'd1' | 'kv' | 'memory-fallback';

// Temporary isolate memory fallback when neither DB (D1) nor KV is bound yet
const memoryState: {
  catalog: CatalogItem[];
  auth: DevAuthStore | null;
  images: Map<string, StoredImage>;
} = {
  catalog: [],
  auth: null,
  images: new Map(),
};

let d1Initialized = false;
const D1_SCHEMA_STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS catalog (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'movie',
    genre TEXT NOT NULL DEFAULT 'أكشن',
    year TEXT NOT NULL DEFAULT '2026',
    quality TEXT NOT NULL DEFAULT '4K UHD',
    rating TEXT NOT NULL DEFAULT '9.0',
    duration TEXT NOT NULL DEFAULT 'فيلم كامل',
    synopsis TEXT NOT NULL DEFAULT '',
    poster TEXT NOT NULL DEFAULT '',
    backdrop TEXT NOT NULL DEFAULT '',
    video_url TEXT NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_catalog_created_at ON catalog (created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS dev_auth (
    id TEXT PRIMARY KEY,
    token_secret TEXT NOT NULL,
    pin_hash TEXT,
    pin_salt TEXT,
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS media_images (
    id TEXT PRIMARY KEY,
    mime TEXT NOT NULL,
    data_base64 TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
];

function getStorageMode(env: Env): StorageMode {
  if (env.DB) return 'd1';
  if (env.KV) return 'kv';
  return 'memory-fallback';
}

async function ensureD1Schema(db: D1DatabaseLike): Promise<void> {
  if (d1Initialized) return;
  for (const sql of D1_SCHEMA_STATEMENTS) {
    await db.prepare(sql).run();
  }
  d1Initialized = true;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const out = new Uint8Array(Math.floor(clean.length / 2));
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function randomHex(byteLen: number): string {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return bytesToHex(buf);
}

function timingSafeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  let diff = a.length ^ b.length;
  const maxLen = Math.max(a.length, b.length);
  for (let i = 0; i < maxLen; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function normalizePinDigits(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/\D/g, '');
}

function sanitizeId(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_.-]/g, '');
}

async function hashPinPBKDF2(pin: string, saltHex: string): Promise<string> {
  const enc = new TextEncoder();
  const keyMaterial = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, [
    'deriveBits',
  ]);
  const bits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: hexToBytes(saltHex) as BufferSource,
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  return bytesToHex(new Uint8Array(bits));
}

async function verifyPinMatch(pin: string, saltHex: string, expectedHashHex: string): Promise<boolean> {
  const actualHex = await hashPinPBKDF2(pin, saltHex);
  return timingSafeEqualBytes(hexToBytes(actualHex), hexToBytes(expectedHashHex));
}

async function signHmacSha256(payloadB64: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payloadB64));
  return base64UrlEncode(new Uint8Array(sig));
}

async function createDevToken(secret: string): Promise<string> {
  const payload = JSON.stringify({ iat: Date.now(), exp: Date.now() + 7 * 24 * 60 * 60 * 1000 });
  const payloadB64 = base64UrlEncode(new TextEncoder().encode(payload));
  const sigB64 = await signHmacSha256(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

async function verifyDevToken(authHeader: string | null, secret: string): Promise<boolean> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  const [payloadB64, sigB64] = token.split('.');
  if (!payloadB64 || !sigB64) return false;
  const expectedSigB64 = await signHmacSha256(payloadB64, secret);
  const enc = new TextEncoder();
  if (!timingSafeEqualBytes(enc.encode(sigB64), enc.encode(expectedSigB64))) {
    return false;
  }
  try {
    const decoded = JSON.parse(new TextDecoder().decode(base64UrlDecode(payloadB64)));
    return typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}

async function getDevAuthStore(env: Env): Promise<DevAuthStore> {
  const envSecret = (env.TOKEN_SECRET || '').trim();
  const mode = getStorageMode(env);

  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    const row = await env.DB.prepare(
      'SELECT token_secret, pin_hash, pin_salt FROM dev_auth WHERE id = ?'
    )
      .bind('primary')
      .first<{ token_secret: string; pin_hash: string | null; pin_salt: string | null }>();

    if (row && row.token_secret) {
      return {
        tokenSecret: envSecret || row.token_secret,
        ...(row.pin_hash ? { pinHash: row.pin_hash } : {}),
        ...(row.pin_salt ? { pinSalt: row.pin_salt } : {}),
      };
    }

    const initial: DevAuthStore = { tokenSecret: envSecret || randomHex(32) };
    await env.DB.prepare(
      'INSERT OR REPLACE INTO dev_auth (id, token_secret, pin_hash, pin_salt, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind('primary', initial.tokenSecret, null, null, new Date().toISOString())
      .run();
    return initial;
  }

  if (mode === 'kv' && env.KV) {
    const raw = await env.KV.get('cinemaplus:dev_auth', 'json');
    if (raw && typeof raw.tokenSecret === 'string') {
      return {
        tokenSecret: envSecret || raw.tokenSecret,
        ...(raw.pinHash ? { pinHash: raw.pinHash } : {}),
        ...(raw.pinSalt ? { pinSalt: raw.pinSalt } : {}),
      };
    }
    const initial: DevAuthStore = { tokenSecret: envSecret || randomHex(32) };
    await env.KV.put('cinemaplus:dev_auth', JSON.stringify(initial));
    return initial;
  }

  if (!memoryState.auth) {
    memoryState.auth = { tokenSecret: envSecret || randomHex(32) };
  } else if (envSecret) {
    memoryState.auth.tokenSecret = envSecret;
  }
  return memoryState.auth;
}

async function saveDevAuthStore(env: Env, store: DevAuthStore): Promise<void> {
  const mode = getStorageMode(env);
  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    await env.DB.prepare(
      'INSERT OR REPLACE INTO dev_auth (id, token_secret, pin_hash, pin_salt, updated_at) VALUES (?, ?, ?, ?, ?)'
    )
      .bind(
        'primary',
        store.tokenSecret,
        store.pinHash || null,
        store.pinSalt || null,
        new Date().toISOString()
      )
      .run();
    return;
  }

  if (mode === 'kv' && env.KV) {
    await env.KV.put('cinemaplus:dev_auth', JSON.stringify(store));
    return;
  }

  memoryState.auth = { ...store };
}

async function getCatalog(env: Env): Promise<CatalogItem[]> {
  const mode = getStorageMode(env);
  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    const res = await env.DB.prepare(
      'SELECT id, title, type, genre, year, quality, rating, duration, synopsis, poster, backdrop, video_url, file_size, created_at FROM catalog ORDER BY created_at DESC'
    ).all<{
      id: string;
      title: string;
      type: string;
      genre: string;
      year: string;
      quality: string;
      rating: string;
      duration: string;
      synopsis: string;
      poster: string;
      backdrop: string;
      video_url: string;
      file_size: number;
      created_at: string;
    }>();
    return (res.results || []).map((row) => ({
      id: row.id,
      title: row.title,
      type: row.type === 'series' ? 'series' : 'movie',
      genre: row.genre,
      year: row.year,
      quality: row.quality,
      rating: row.rating,
      duration: row.duration,
      synopsis: row.synopsis,
      poster: row.poster,
      backdrop: row.backdrop,
      videoUrl: row.video_url,
      fileSize: Number(row.file_size) || 0,
      createdAt: row.created_at,
    }));
  }

  if (mode === 'kv' && env.KV) {
    const items = await env.KV.get('cinemaplus:catalog', 'json');
    return Array.isArray(items) ? items : [];
  }

  return [...memoryState.catalog];
}

async function addCatalogItem(env: Env, item: CatalogItem): Promise<void> {
  const mode = getStorageMode(env);
  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    await env.DB.prepare(
      'INSERT OR REPLACE INTO catalog (id, title, type, genre, year, quality, rating, duration, synopsis, poster, backdrop, video_url, file_size, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(
        item.id,
        item.title,
        item.type,
        item.genre,
        item.year,
        item.quality,
        item.rating,
        item.duration,
        item.synopsis,
        item.poster,
        item.backdrop || '',
        item.videoUrl,
        item.fileSize || 0,
        item.createdAt
      )
      .run();
    return;
  }

  if (mode === 'kv' && env.KV) {
    const existing = await getCatalog(env);
    await env.KV.put('cinemaplus:catalog', JSON.stringify([item, ...existing.filter((x) => x.id !== item.id)]));
    return;
  }

  memoryState.catalog = [item, ...memoryState.catalog.filter((x) => x.id !== item.id)];
}

async function removeCatalogItem(env: Env, id: string): Promise<CatalogItem | null> {
  const mode = getStorageMode(env);
  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    const existing = await env.DB.prepare(
      'SELECT id, title, type, genre, year, quality, rating, duration, synopsis, poster, backdrop, video_url, file_size, created_at FROM catalog WHERE id = ?'
    )
      .bind(id)
      .first<any>();
    if (!existing) return null;
    await env.DB.prepare('DELETE FROM catalog WHERE id = ?').bind(id).run();
    if (existing.poster && String(existing.poster).startsWith('/api/image/')) {
      const imgId = sanitizeId(String(existing.poster).replace('/api/image/', ''));
      if (imgId) {
        await env.DB.prepare('DELETE FROM media_images WHERE id = ?').bind(imgId).run();
      }
    }
    return {
      id: existing.id,
      title: existing.title,
      type: existing.type === 'series' ? 'series' : 'movie',
      genre: existing.genre,
      year: existing.year,
      quality: existing.quality,
      rating: existing.rating,
      duration: existing.duration,
      synopsis: existing.synopsis,
      poster: existing.poster,
      backdrop: existing.backdrop,
      videoUrl: existing.video_url,
      fileSize: Number(existing.file_size) || 0,
      createdAt: existing.created_at,
    };
  }

  if (mode === 'kv' && env.KV) {
    const items = await getCatalog(env);
    const target = items.find((i) => i.id === id) || null;
    if (!target) return null;
    await env.KV.put('cinemaplus:catalog', JSON.stringify(items.filter((i) => i.id !== id)));
    if (target.poster && target.poster.startsWith('/api/image/')) {
      const imgId = sanitizeId(target.poster.replace('/api/image/', ''));
      if (imgId) await env.KV.delete(`cinemaplus:image:${imgId}`);
    }
    return target;
  }

  const target = memoryState.catalog.find((i) => i.id === id) || null;
  if (!target) return null;
  memoryState.catalog = memoryState.catalog.filter((i) => i.id !== id);
  if (target.poster && target.poster.startsWith('/api/image/')) {
    const imgId = sanitizeId(target.poster.replace('/api/image/', ''));
    memoryState.images.delete(imgId);
  }
  return target;
}

async function savePosterImage(env: Env, id: string, mime: string, bytes: Uint8Array): Promise<void> {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  const dataBase64 = btoa(bin);
  const mode = getStorageMode(env);

  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    await env.DB.prepare(
      'INSERT OR REPLACE INTO media_images (id, mime, data_base64, created_at) VALUES (?, ?, ?, ?)'
    )
      .bind(id, mime, dataBase64, new Date().toISOString())
      .run();
    return;
  }

  if (mode === 'kv' && env.KV) {
    await env.KV.put(`cinemaplus:image:${id}`, JSON.stringify({ mime, dataBase64 }));
    return;
  }

  memoryState.images.set(id, { mime, dataBase64 });
}

async function getPosterImage(env: Env, id: string): Promise<{ mime: string; bytes: Uint8Array } | null> {
  const mode = getStorageMode(env);
  let record: StoredImage | null = null;

  if (mode === 'd1' && env.DB) {
    await ensureD1Schema(env.DB);
    const row = await env.DB.prepare('SELECT mime, data_base64 FROM media_images WHERE id = ?')
      .bind(id)
      .first<{ mime: string; data_base64: string }>();
    if (row) record = { mime: row.mime, dataBase64: row.data_base64 };
  } else if (mode === 'kv' && env.KV) {
    record = await env.KV.get(`cinemaplus:image:${id}`, 'json');
  } else {
    record = memoryState.images.get(id) || null;
  }

  if (!record || !record.dataBase64) return null;
  const bin = atob(record.dataBase64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return { mime: record.mime || 'image/jpeg', bytes };
}

function getAllowedOrigin(request: Request): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    const reqHost = new URL(request.url).hostname.toLowerCase();
    if (
      host === reqHost ||
      host === 'cinemaplus.lat' ||
      host.endsWith('.cinemaplus.lat') ||
      host.endsWith('.workers.dev') ||
      host.endsWith('.run.app') ||
      host === 'localhost' ||
      host === '127.0.0.1'
    ) {
      return origin;
    }
  } catch {}
  return null;
}

function buildCorsHeaders(request: Request, isAuthenticatedEndpoint = false): Record<string, string> {
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Content-Type, Authorization, Range, x-upload-id, x-chunk-index, x-total-chunks, x-file-name, x-total-size, x-image-ext',
    'Access-Control-Expose-Headers': 'Content-Range, Accept-Ranges, Content-Length',
  };
  const allowedOrigin = getAllowedOrigin(request);
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Vary'] = 'Origin';
  } else if (!isAuthenticatedEndpoint) {
    headers['Access-Control-Allow-Origin'] = '*';
  }
  return headers;
}

function jsonResponse(
  request: Request,
  body: unknown,
  status = 200,
  isAuthenticatedEndpoint = false,
  extraHeaders: Record<string, string> = {}
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
      ...buildCorsHeaders(request, isAuthenticatedEndpoint),
      ...extraHeaders,
    },
  });
}

async function verifyDevAuth(request: Request, env: Env, store: DevAuthStore): Promise<boolean> {
  if (await verifyDevToken(request.headers.get('Authorization'), store.tokenSecret)) {
    return true;
  }
  const envPin = normalizePinDigits(env.DEV_PIN || '');
  return !envPin && (!store.pinHash || !store.pinSalt);
}

async function parseBodyJson(request: Request): Promise<Record<string, any>> {
  try {
    const text = await request.text();
    if (!text) return {};
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export async function handleWorkerApi(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(request, true) });
  }

  const storageMode = getStorageMode(env);
  const databaseBound = storageMode !== 'memory-fallback';

  try {
    // GET /api/site-config
    if (pathname === '/api/site-config' && method === 'GET') {
      const hostHeader = request.headers.get('x-forwarded-host') || request.headers.get('host') || url.hostname;
      const currentHost = hostHeader.split(':')[0];
      const isCustomDomainActive =
        Boolean(currentHost) &&
        !currentHost.endsWith('.workers.dev') &&
        currentHost !== 'localhost' &&
        currentHost !== '127.0.0.1';

      return jsonResponse(request, {
        publicSiteUrl: 'https://cinemaplus.lat',
        currentHost: currentHost || 'cinemaplus.lat',
        isCustomDomainActive,
        runtime: 'cloudflare-worker',
        storageMode,
        databaseBound,
        requiredBindingName: 'DB',
      });
    }

    // GET /api/catalog
    if (pathname === '/api/catalog' && method === 'GET') {
      const items = await getCatalog(env);
      return jsonResponse(request, {
        items,
        storageMode,
        databaseBound,
        requiredBindingName: 'DB',
      });
    }

    // GET /api/dev/status
    if (pathname === '/api/dev/status' && method === 'GET') {
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      const store = await getDevAuthStore(env);
      return jsonResponse(request, {
        hasConfiguredPin: Boolean(envPin || (store.pinHash && store.pinSalt)),
        managedByEnv: Boolean(envPin),
        runtime: 'cloudflare-worker',
        storageMode,
        databaseBound,
        requiredBindingName: 'DB',
      });
    }

    // POST /api/dev/open (enter developer mode without PIN when unconfigured)
    if (pathname === '/api/dev/open' && method === 'POST') {
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      const store = await getDevAuthStore(env);
      if (envPin || (store.pinHash && store.pinSalt)) {
        return jsonResponse(
          request,
          { error: 'تم تعيين رمز المطور مسبقاً، يرجى إدخاله' },
          409,
          true
        );
      }
      const token = await createDevToken(store.tokenSecret);
      return jsonResponse(request, { token, open: true, storageMode, databaseBound }, 200, true);
    }

    // POST /api/dev/claim (set initial 8-digit developer PIN)
    if (pathname === '/api/dev/claim' && method === 'POST') {
      const data = await parseBodyJson(request);
      const pin = normalizePinDigits(data.pin);
      if (!/^\d{8}$/.test(pin)) {
        return jsonResponse(request, { error: 'يجب أن يتكون رمز المطور من 8 أرقام' }, 400, true);
      }
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      const store = await getDevAuthStore(env);
      if (envPin || (store.pinHash && store.pinSalt)) {
        return jsonResponse(request, { error: 'تم تعيين رمز المطور مسبقاً' }, 409, true);
      }
      const salt = randomHex(16);
      store.pinSalt = salt;
      store.pinHash = await hashPinPBKDF2(pin, salt);
      await saveDevAuthStore(env, store);
      const token = await createDevToken(store.tokenSecret);
      return jsonResponse(request, { token, claimed: true, storageMode, databaseBound }, 200, true);
    }

    // POST /api/dev/login (verify 8-digit developer PIN)
    if (pathname === '/api/dev/login' && method === 'POST') {
      const data = await parseBodyJson(request);
      const pin = normalizePinDigits(data.pin);
      if (!/^\d{8}$/.test(pin)) {
        return jsonResponse(request, { error: 'يجب إدخال 8 أرقام كاملة' }, 400, true);
      }
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      const store = await getDevAuthStore(env);

      let valid = false;
      let claimed = false;
      if (envPin) {
        const enc = new TextEncoder();
        valid = timingSafeEqualBytes(enc.encode(pin), enc.encode(envPin));
      } else if (store.pinHash && store.pinSalt) {
        valid = await verifyPinMatch(pin, store.pinSalt, store.pinHash);
      } else {
        const salt = randomHex(16);
        store.pinSalt = salt;
        store.pinHash = await hashPinPBKDF2(pin, salt);
        await saveDevAuthStore(env, store);
        valid = true;
        claimed = true;
      }

      if (!valid) {
        return jsonResponse(request, { error: 'رمز المطور غير صحيح، حاول مرة أخرى' }, 401, true);
      }

      const token = await createDevToken(store.tokenSecret);
      return jsonResponse(
        request,
        { token, ...(claimed ? { claimed: true } : {}), storageMode, databaseBound },
        200,
        true
      );
    }

    // POST /api/dev/pin (create or update 8-digit developer PIN)
    if (pathname === '/api/dev/pin' && method === 'POST') {
      const store = await getDevAuthStore(env);
      if (!(await verifyDevAuth(request, env, store))) {
        return jsonResponse(request, { error: 'يرجى تسجيل الدخول كـ مطوّر أولاً' }, 401, true);
      }
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      if (envPin) {
        return jsonResponse(request, { error: 'الرمز مُدار من متغيرات البيئة في Cloudflare' }, 403, true);
      }
      const data = await parseBodyJson(request);
      const oldPin = normalizePinDigits(data.oldPin);
      const newPin = normalizePinDigits(data.newPin);
      if (!/^\d{8}$/.test(newPin)) {
        return jsonResponse(request, { error: 'يجب أن يتكون الرمز الجديد من 8 أرقام' }, 400, true);
      }
      if (store.pinHash && store.pinSalt) {
        const matches = await verifyPinMatch(oldPin, store.pinSalt, store.pinHash);
        if (!matches) {
          return jsonResponse(request, { error: 'الرمز الحالي غير صحيح' }, 401, true);
        }
      }
      const salt = randomHex(16);
      store.pinSalt = salt;
      store.pinHash = await hashPinPBKDF2(newPin, salt);
      await saveDevAuthStore(env, store);
      const token = await createDevToken(store.tokenSecret);
      return jsonResponse(
        request,
        { success: true, hasConfiguredPin: true, token, storageMode, databaseBound },
        200,
        true
      );
    }

    // DELETE /api/dev/pin (remove developer PIN and revert to PIN-less mode)
    if (pathname === '/api/dev/pin' && method === 'DELETE') {
      const store = await getDevAuthStore(env);
      if (!(await verifyDevAuth(request, env, store))) {
        return jsonResponse(request, { error: 'يرجى تسجيل الدخول كـ مطوّر أولاً' }, 401, true);
      }
      const envPin = normalizePinDigits(env.DEV_PIN || '');
      if (envPin) {
        return jsonResponse(request, { error: 'الرمز مُدار من متغيرات البيئة في Cloudflare' }, 403, true);
      }
      delete store.pinHash;
      delete store.pinSalt;
      await saveDevAuthStore(env, store);
      const token = await createDevToken(store.tokenSecret);
      return jsonResponse(
        request,
        { success: true, hasConfiguredPin: false, token, storageMode, databaseBound },
        200,
        true
      );
    }

    // POST /api/media (publish movie/series)
    if (pathname === '/api/media' && method === 'POST') {
      const store = await getDevAuthStore(env);
      if (!(await verifyDevAuth(request, env, store))) {
        return jsonResponse(request, { error: 'يرجى فتح وضع المطور أولاً' }, 401, true);
      }
      const data = await parseBodyJson(request);
      const title = String(data.title || '').trim();
      let videoUrl = String(data.videoUrl || '').trim();
      if (
        videoUrl &&
        !videoUrl.startsWith('/') &&
        !/^[a-z]+:/i.test(videoUrl) &&
        /^[a-z0-9.-]+\.[a-z]{2,}/i.test(videoUrl)
      ) {
        videoUrl = `https://${videoUrl}`;
      }
      if (!title) {
        return jsonResponse(request, { error: 'يرجى إدخال عنوان الفيلم أو المسلسل' }, 400, true);
      }
      if (!videoUrl || videoUrl.startsWith('blob:')) {
        return jsonResponse(request, { error: 'يرجى إدخال رابط تشغيل صحيح' }, 400, true);
      }
      const isLocalMedia = videoUrl.startsWith('/api/video/');
      const isHttpMedia = /^https?:\/\/.+/i.test(videoUrl);
      if (!isLocalMedia && !isHttpMedia) {
        return jsonResponse(
          request,
          { error: 'رابط الفيديو غير صالح، يجب أن يبدأ بـ http:// أو https://' },
          400,
          true
        );
      }

      const rawPoster = String(data.poster || '').trim();
      const safePoster =
        rawPoster.startsWith('/api/image/') ||
        /^https?:\/\/.+/i.test(rawPoster) ||
        /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=]+$/i.test(rawPoster)
          ? rawPoster
          : '';

      const newItem: CatalogItem = {
        id:
          sanitizeId(String(data.id || '')) ||
          `media_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        title,
        type: data.type === 'series' ? 'series' : 'movie',
        genre: String(data.genre || 'أكشن'),
        year: String(data.year || '2026'),
        quality: String(data.quality || '4K UHD'),
        rating: String(data.rating || '9.0'),
        duration: String(data.duration || (data.type === 'series' ? 'مسلسل' : 'فيلم كامل')),
        synopsis: String(data.synopsis || '').trim() || 'عمل مرئي عبر منصة سينما بلس.',
        poster: safePoster,
        backdrop: String(data.backdrop || safePoster || ''),
        videoUrl,
        fileSize: Number(data.fileSize) || 0,
        createdAt: new Date().toISOString(),
      };

      await addCatalogItem(env, newItem);
      return jsonResponse(
        request,
        { item: newItem, storageMode, databaseBound },
        201,
        true
      );
    }

    // DELETE /api/media/:id
    if (pathname.startsWith('/api/media/') && method === 'DELETE') {
      const store = await getDevAuthStore(env);
      if (!(await verifyDevAuth(request, env, store))) {
        return jsonResponse(request, { error: 'يرجى فتح وضع المطور أولاً' }, 401, true);
      }
      const id = decodeURIComponent(pathname.replace('/api/media/', ''));
      const removed = await removeCatalogItem(env, id);
      if (!removed) {
        return jsonResponse(request, { error: 'العنصر غير موجود' }, 404, true);
      }
      return jsonResponse(request, { success: true, id, storageMode, databaseBound }, 200, true);
    }

    // POST /api/upload/image (store poster image up to 2 MB in D1/KV/memory)
    if (pathname === '/api/upload/image' && method === 'POST') {
      const store = await getDevAuthStore(env);
      if (!(await verifyDevAuth(request, env, store))) {
        return jsonResponse(request, { error: 'يرجى فتح وضع المطور أولاً' }, 401, true);
      }
      const rawExt = (request.headers.get('x-image-ext') || '.jpg').toLowerCase();
      const allowedExt = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
      const ext = allowedExt.includes(rawExt) ? rawExt : '.jpg';
      const mime =
        ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg';

      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.length > 2 * 1024 * 1024) {
        return jsonResponse(
          request,
          { error: 'حجم صورة البوستر يتجاوز 2 ميجابايت، يفضل وضع رابط صورة خارجي' },
          413,
          true
        );
      }
      const imgId = `poster_${Date.now()}_${Math.random().toString(36).substring(2, 7)}${ext}`;
      await savePosterImage(env, imgId, mime, buf);
      return jsonResponse(request, { success: true, imageUrl: `/api/image/${imgId}` }, 200, true);
    }

    // GET /api/image/:imgId
    if (pathname.startsWith('/api/image/') && (method === 'GET' || method === 'HEAD')) {
      const imgId = sanitizeId(pathname.replace('/api/image/', ''));
      if (!imgId) return new Response('Not found', { status: 404 });
      const img = await getPosterImage(env, imgId);
      if (!img) return new Response('Not found', { status: 404 });
      return new Response(method === 'HEAD' ? null : (img.bytes as unknown as BodyInit), {
        status: 200,
        headers: {
          'Content-Type': img.mime,
          'Cache-Control': 'public, max-age=86400',
          ...buildCorsHeaders(request),
        },
      });
    }

    // Chunked large-file upload endpoints: inform user clearly on Cloudflare Workers without R2
    if (pathname.startsWith('/api/upload/')) {
      return jsonResponse(
        request,
        {
          error:
            'الرفع المباشر لملفات الفيديو الكبيرة غير متاح في بيئة Cloudflare Workers بدون تخزين R2 — استخدم خيار «إضافة برابط خارجي (Embed / جميع سيرفرات المشاهدة)».',
        },
        400,
        true
      );
    }

    return jsonResponse(request, { error: 'المسار غير موجود' }, 404);
  } catch (err: any) {
    // Never crash silently; return structured JSON diagnostics
    return jsonResponse(
      request,
      {
        error: err?.message || 'حدث خطأ غير متوقع في الخادم',
        storageMode,
        databaseBound,
        requiredBindingName: 'DB',
      },
      500
    );
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) {
      return handleWorkerApi(request, env);
    }
    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Assets binding (ASSETS) not configured', { status: 500 });
  },
};
