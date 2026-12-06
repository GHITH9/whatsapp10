import zlib from 'zlib';

export interface PortableVideoPayload {
  v: 1;
  i: string; // 10-char short ID
  t: string; // title
  u: string; // real public R2 / direct MP4/MKV or HLS .m3u8 URL
  m?: string; // mimeType
  th?: string; // thumbnailUrl
  r?: string; // resolution
  d?: number; // durationSeconds
  s?: number; // fileSize
}

export function encodePortableToken(payload: PortableVideoPayload): string {
  try {
    const compact: Record<string, unknown> = {
      v: 1,
      i: payload.i,
      t: payload.t.slice(0, 140),
      u: payload.u,
    };
    if (payload.m) compact.m = payload.m;
    if (payload.th) compact.th = payload.th;
    if (payload.r) compact.r = payload.r;
    if (payload.d && payload.d > 0) compact.d = payload.d;
    if (payload.s && payload.s > 0) compact.s = payload.s;

    const json = JSON.stringify(compact);
    // Synchronous URL-safe Base64 JSON with j_ prefix so browsers decode in 0ms without DB/zlib
    return `j_${Buffer.from(json, 'utf-8').toString('base64url')}`;
  } catch {
    return '';
  }
}

export function decodePortableToken(token: string): PortableVideoPayload | null {
  try {
    const clean = String(token || '').trim();
    if (!clean || clean.length > 8192) return null;

    let jsonStr = '';
    if (clean.startsWith('j_')) {
      jsonStr = Buffer.from(clean.slice(2), 'base64url').toString('utf-8');
    } else {
      const rawBuf = Buffer.from(clean, 'base64url');
      const inflated = zlib.inflateRawSync(rawBuf, { maxOutputLength: 16 * 1024 });
      jsonStr = inflated.toString('utf-8');
    }

    const parsed = JSON.parse(jsonStr) as PortableVideoPayload;
    if (!parsed || parsed.v !== 1 || typeof parsed.u !== 'string' || typeof parsed.i !== 'string') {
      return null;
    }
    const urlObj = new URL(parsed.u);
    if (urlObj.protocol !== 'http:' && urlObj.protocol !== 'https:') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
