import crypto from 'crypto';

const SHORT_ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz';

// Process-level fallback signing key if STREAM_SIGNING_SECRET is not provided in env
const EPHEMERAL_SIGNING_SECRET = crypto.randomBytes(32).toString('hex');

export function getSigningSecret(): string {
  const envSecret = (process.env.STREAM_SIGNING_SECRET || '').trim();
  return envSecret || EPHEMERAL_SIGNING_SECRET;
}

export function generateShortId(length = 10): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += SHORT_ID_ALPHABET[bytes[i] % SHORT_ID_ALPHABET.length];
  }
  return out;
}

export function signStreamToken(videoId: string, expiresAtMs: number): string {
  const payload = `${videoId}:${expiresAtMs}`;
  return crypto.createHmac('sha256', getSigningSecret()).update(payload).digest('base64url');
}

export function verifyStreamToken(
  videoId: string,
  token: string | null | undefined,
  expiresRaw: string | null | undefined
): { valid: boolean; reason?: string } {
  if (!token || !expiresRaw) {
    return { valid: false, reason: 'Missing token or expiration timestamp' };
  }
  const expiresAtMs = Number(expiresRaw);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return { valid: false, reason: 'Stream token has expired' };
  }
  const expected = signStreamToken(videoId, expiresAtMs);
  const actualBuf = Buffer.from(token);
  const expectedBuf = Buffer.from(expected);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return { valid: false, reason: 'Invalid stream signature' };
  }
  return { valid: true };
}

function extractHostname(rawUrl: string | undefined): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname.toLowerCase();
  } catch {
    return '';
  }
}

export function matchDomainPattern(hostname: string, pattern: string): boolean {
  const cleanHost = hostname.trim().toLowerCase();
  const cleanPattern = pattern.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0];
  if (!cleanHost || !cleanPattern) return false;
  if (cleanPattern.startsWith('*.')) {
    const suffix = cleanPattern.slice(2);
    return cleanHost === suffix || cleanHost.endsWith(`.${suffix}`);
  }
  return cleanHost === cleanPattern;
}

export function validateReferer(
  refererHeader: string | undefined,
  originHeader: string | undefined,
  requestHostHeader: string | undefined,
  allowedDomains: string[]
): { allowed: boolean; refererHost: string } {
  const refererHost = extractHostname(refererHeader) || extractHostname(originHeader);
  const requestHost = String(requestHostHeader || '').split(':')[0].toLowerCase();

  // No Referer/Origin (direct curl, hotlink scraper, or stripped header)
  if (!refererHost) {
    return { allowed: false, refererHost: '' };
  }

  // Always allow same-origin playback (e.g., from /e/:id or /w/:id on the host itself)
  if (requestHost && refererHost === requestHost) {
    return { allowed: true, refererHost };
  }

  // Check allowlist
  const isListed = allowedDomains.some((pattern) => matchDomainPattern(refererHost, pattern));
  return { allowed: isListed, refererHost };
}

export function hashPasscode(passcode: string, salt: string): string {
  return crypto.scryptSync(passcode, salt, 32).toString('hex');
}

export function verifyPasscode(passcode: string, salt: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashPasscode(passcode, salt), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  if (actual.length !== expected.length) return false;
  return crypto.timingSafeEqual(actual, expected);
}

export function createSessionToken(secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      iat: Date.now(),
      exp: Date.now() + 7 * 24 * 60 * 60 * 1000,
    })
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

export function verifySessionToken(authHeader: string | undefined, secret: string): boolean {
  if (!authHeader || !authHeader.startsWith('Bearer ')) return false;
  const token = authHeader.slice(7).trim();
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expectedSig = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return false;
  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8'));
    return typeof decoded.exp === 'number' && decoded.exp > Date.now();
  } catch {
    return false;
  }
}
