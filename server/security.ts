import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type express from 'express';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const WORKSPACE_ROOT = path.resolve(__dirname, '..');

const isProduction = process.env.NODE_ENV === 'production';

// Use configured SESSION_SECRET for signing guest tickets; fallback to an ephemeral
// CSPRNG secret in memory so no static fallback key is ever hardcoded.
const SESSION_SECRET: string = (() => {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  return crypto.randomBytes(32).toString('hex');
})();

const EXPECTED_OAUTH_CLIENT_ID: string | null = (() => {
  const envClientId = process.env.GOOGLE_OAUTH_CLIENT_ID?.trim();
  if (envClientId) return envClientId;
  try {
    const raw = fs.readFileSync(
      path.join(WORKSPACE_ROOT, 'firebase-applet-config.json'),
      'utf8'
    );
    const parsed = JSON.parse(raw);
    return typeof parsed?.oAuthClientId === 'string' && parsed.oAuthClientId
      ? parsed.oAuthClientId
      : null;
  } catch {
    return null;
  }
})();

export const ALLOWED_LANGUAGES = new Set([
  'auto',
  'hi',
  'bho',
  'ta',
  'mr',
  'te',
  'en',
]);

export const ALLOWED_VOICES = new Set([
  'Zephyr',
  'Kore',
  'Puck',
  'Charon',
  'Fenrir',
]);

export const ALLOWED_VAD_SENSITIVITIES = new Set(['low', 'balanced', 'high']);

export function sanitizeTimeZone(input: unknown): string {
  const candidate = typeof input === 'string' ? input.trim() : '';
  if (!candidate || candidate.length > 80) return 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch {
    return 'Asia/Kolkata';
  }
}

export function sanitizeLanguage(input: unknown): string {
  const candidate = typeof input === 'string' ? input.trim() : '';
  return ALLOWED_LANGUAGES.has(candidate) ? candidate : 'auto';
}

export function sanitizeVoiceName(input: unknown): string {
  const candidate = typeof input === 'string' ? input.trim() : '';
  return ALLOWED_VOICES.has(candidate) ? candidate : 'Zephyr';
}

export function sanitizeVadSensitivity(
  input: unknown
): 'low' | 'balanced' | 'high' {
  const candidate = typeof input === 'string' ? input.trim() : '';
  if (candidate === 'low' || candidate === 'high' || candidate === 'balanced') {
    return candidate;
  }
  return 'balanced';
}

export function normalizeIp(rawIp: string | undefined | null): string {
  if (!rawIp) return 'unknown';
  const trimmed = rawIp.trim();
  if (trimmed.startsWith('::ffff:')) {
    return trimmed.slice('::ffff:'.length);
  }
  if (trimmed === '::1') return '127.0.0.1';
  return trimmed;
}

export function isLoopbackIp(ip: string): boolean {
  return ip === '127.0.0.1' || ip === '::1' || ip === 'localhost';
}

export function extractTrustedClientIp(req: IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const rawList = Array.isArray(xff) ? xff.join(',') : xff;
  if (typeof rawList === 'string' && rawList.trim()) {
    const parts = rawList
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    if (parts.length > 0) {
      // Matches Express `trust proxy = 1`: trust the single proxy hop in front of Node
      return normalizeIp(parts[parts.length - 1]);
    }
  }
  return normalizeIp(req.socket?.remoteAddress);
}

export function getClientIpFromHttp(req: express.Request): string {
  return extractTrustedClientIp(req);
}

export function getClientIpFromUpgrade(req: IncomingMessage): string {
  return extractTrustedClientIp(req);
}

function parseConfiguredOrigins(): Set<string> {
  const origins = new Set<string>();
  const addOrigin = (raw: string | undefined) => {
    if (!raw) return;
    for (const part of raw.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        origins.add(new URL(trimmed).origin);
      } catch {
        // Ignore invalid origin entries
      }
    }
  };

  addOrigin(process.env.ALLOWED_ORIGINS);
  addOrigin(process.env.APP_URL);

  if (!isProduction) {
    origins.add('http://localhost:3000');
    origins.add('http://127.0.0.1:3000');
    origins.add('http://localhost:5173');
    origins.add('http://127.0.0.1:5173');
  }

  return origins;
}

export function isAllowedWebSocketOrigin(req: IncomingMessage): {
  allowed: boolean;
  reason?: string;
} {
  const originHeader = req.headers.origin;
  const clientIp = getClientIpFromUpgrade(req);
  const explicitListConfigured = Boolean(process.env.ALLOWED_ORIGINS?.trim());
  const allowedOrigins = parseConfiguredOrigins();

  // If the client didn't send an Origin header (non-browser tools), only allow local loopback in dev
  if (!originHeader) {
    if (!isProduction && isLoopbackIp(clientIp)) {
      return { allowed: true };
    }
    return { allowed: false, reason: 'Missing Origin header' };
  }

  let normalizedOrigin: string;
  try {
    normalizedOrigin = new URL(originHeader).origin;
  } catch {
    return { allowed: false, reason: 'Malformed Origin header' };
  }

  if (allowedOrigins.has(normalizedOrigin)) {
    return { allowed: true };
  }

  // When an explicit ALLOWED_ORIGINS list is NOT set, also permit exact same-host origin
  // (covers preview and dynamic Cloud Run URLs while rejecting cross-site origins).
  if (!explicitListConfigured) {
    const forwardedHost = req.headers['x-forwarded-host'];
    const hostHeader =
      (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost) ||
      req.headers.host;
    if (hostHeader) {
      const expectedHttps = `https://${hostHeader}`;
      const expectedHttp = `http://${hostHeader}`;
      if (
        normalizedOrigin === expectedHttps ||
        (!isProduction && normalizedOrigin === expectedHttp)
      ) {
        return { allowed: true };
      }
    }
  }

  return { allowed: false, reason: 'Origin not in allowlist' };
}

export class SlidingWindowRateLimiter {
  private hits = new Map<string, number[]>();
  private readonly windowMs: number;
  private readonly maxHits: number;
  private readonly maxTrackedKeys: number;

  constructor(options: {
    windowMs: number;
    maxHits: number;
    maxTrackedKeys?: number;
  }) {
    this.windowMs = options.windowMs;
    this.maxHits = options.maxHits;
    this.maxTrackedKeys = options.maxTrackedKeys ?? 5000;
  }

  public check(key: string): {
    allowed: boolean;
    remaining: number;
    retryAfterSec: number;
  } {
    const now = Date.now();
    const cutoff = now - this.windowMs;

    if (this.hits.size >= this.maxTrackedKeys && !this.hits.has(key)) {
      this.prune(cutoff);
    }

    const existing = this.hits.get(key) || [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= this.maxHits) {
      const oldest = active[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + this.windowMs - now) / 1000));
      this.hits.set(key, active);
      return { allowed: false, remaining: 0, retryAfterSec };
    }

    active.push(now);
    this.hits.set(key, active);
    return {
      allowed: true,
      remaining: Math.max(0, this.maxHits - active.length),
      retryAfterSec: 0,
    };
  }

  private prune(cutoff: number) {
    for (const [k, list] of this.hits.entries()) {
      const filtered = list.filter((ts) => ts > cutoff);
      if (filtered.length === 0) {
        this.hits.delete(k);
      } else {
        this.hits.set(k, filtered);
      }
    }
    // If still full after expiry prune, clear oldest half safely
    if (this.hits.size >= this.maxTrackedKeys) {
      let toDrop = Math.floor(this.hits.size / 2);
      for (const k of this.hits.keys()) {
        this.hits.delete(k);
        toDrop--;
        if (toDrop <= 0) break;
      }
    }
  }
}

export function createRateLimitMiddleware(
  limiter: SlidingWindowRateLimiter,
  scopeName: string
): express.RequestHandler {
  return (req, res, next) => {
    const ip = getClientIpFromHttp(req);
    const result = limiter.check(`${scopeName}:${ip}`);
    if (!result.allowed) {
      res.setHeader('Retry-After', String(result.retryAfterSec));
      res.status(429).json({
        error: `Too many requests. Please wait ${result.retryAfterSec}s and try again.`,
      });
      return;
    }
    next();
  };
}

// Guest voice demo quota: max 10 guest voice sessions per IP per hour
const guestVoiceQuotaLimiter = new SlidingWindowRateLimiter({
  windowMs: 60 * 60 * 1000,
  maxHits: 10,
});

export function consumeGuestVoiceQuota(clientIp: string): {
  allowed: boolean;
  retryAfterSec: number;
} {
  const res = guestVoiceQuotaLimiter.check(`guest-voice:${clientIp}`);
  return { allowed: res.allowed, retryAfterSec: res.retryAfterSec };
}

// WebSocket concurrency limits
const MAX_CONCURRENT_WS_PER_IP = 2;
const MAX_CONCURRENT_WS_GLOBAL = 50;
const wsPerIpCounts = new Map<string, number>();
let wsGlobalCount = 0;

export function acquireWebSocketSlot(clientIp: string): {
  allowed: boolean;
  reason?: string;
  release: () => void;
} {
  if (wsGlobalCount >= MAX_CONCURRENT_WS_GLOBAL) {
    return {
      allowed: false,
      reason: 'Server voice capacity reached. Please retry shortly.',
      release: () => {},
    };
  }

  const currentForIp = wsPerIpCounts.get(clientIp) ?? 0;
  if (currentForIp >= MAX_CONCURRENT_WS_PER_IP) {
    return {
      allowed: false,
      reason: `Maximum ${MAX_CONCURRENT_WS_PER_IP} concurrent live voice connections allowed per client.`,
      release: () => {},
    };
  }

  wsGlobalCount += 1;
  wsPerIpCounts.set(clientIp, currentForIp + 1);

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    wsGlobalCount = Math.max(0, wsGlobalCount - 1);
    const count = wsPerIpCounts.get(clientIp) ?? 0;
    if (count <= 1) {
      wsPerIpCounts.delete(clientIp);
    } else {
      wsPerIpCounts.set(clientIp, count - 1);
    }
  };

  return { allowed: true, release };
}

// Signed Guest Ticket Helpers (HMAC-SHA256, bound to client User-Agent hash)
interface GuestTicketPayload {
  kind: 'guest';
  jti: string;
  uaHash: string;
  iat: number;
  exp: number;
}

function normalizeUserAgent(userAgent: string | string[] | undefined): string {
  const raw = Array.isArray(userAgent) ? userAgent[0] : userAgent;
  const trimmed = typeof raw === 'string' ? raw.trim().slice(0, 256) : '';
  return trimmed || 'unknown-ua';
}

function hashUserAgent(userAgent: string | string[] | undefined): string {
  return crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(`ua:${normalizeUserAgent(userAgent)}`)
    .digest('hex')
    .slice(0, 24);
}

export function issueGuestTicket(userAgent: string | string[] | undefined): {
  token: string;
  expiresInSeconds: number;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const ttlSec = 3600; // 1 hour
  const payload: GuestTicketPayload = {
    kind: 'guest',
    jti: crypto.randomBytes(12).toString('hex'),
    uaHash: hashUserAgent(userAgent),
    iat: nowSec,
    exp: nowSec + ttlSec,
  };

  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  return {
    token: `${payloadB64}.${sig}`,
    expiresInSeconds: ttlSec,
  };
}

export function verifyGuestTicket(
  token: string | null | undefined,
  userAgent: string | string[] | undefined
): { valid: boolean; reason?: string } {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'Missing guest session ticket.' };
  }

  const parts = token.trim().split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'Malformed guest session ticket.' };
  }

  const [payloadB64, providedSig] = parts;
  if (!payloadB64 || !providedSig) {
    return { valid: false, reason: 'Invalid guest session ticket.' };
  }

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(payloadB64)
    .digest('base64url');

  const providedBuf = Buffer.from(providedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    providedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(providedBuf, expectedBuf)
  ) {
    return { valid: false, reason: 'Invalid guest ticket signature.' };
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(payloadB64, 'base64url').toString('utf8')
    ) as GuestTicketPayload;

    if (parsed.kind !== 'guest' || !parsed.exp || !parsed.uaHash) {
      return { valid: false, reason: 'Malformed guest ticket payload.' };
    }

    const nowSec = Math.floor(Date.now() / 1000);
    if (parsed.exp <= nowSec) {
      return { valid: false, reason: 'Guest session ticket expired.' };
    }

    if (parsed.uaHash !== hashUserAgent(userAgent)) {
      return { valid: false, reason: 'Guest session ticket client mismatch.' };
    }

    return { valid: true };
  } catch {
    return { valid: false, reason: 'Unreadable guest session ticket.' };
  }
}

// Google OAuth Token Server-Side Verification (cached briefly by SHA-256 hash)
export interface VerifiedGoogleIdentity {
  sub: string;
  email: string | null;
  scope: string;
  expiresAtMs: number;
}

const verifiedGoogleCache = new Map<string, VerifiedGoogleIdentity>();

function hashTokenForCache(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export async function verifyGoogleAccessToken(
  accessToken: string | null | undefined
): Promise<VerifiedGoogleIdentity | null> {
  if (!accessToken || typeof accessToken !== 'string') return null;
  const trimmed = accessToken.trim();
  if (trimmed.length < 20 || trimmed.length > 4096) return null;

  const cacheKey = hashTokenForCache(trimmed);
  const cached = verifiedGoogleCache.get(cacheKey);
  const now = Date.now();
  if (cached && cached.expiresAtMs > now + 5000) {
    return cached;
  }
  verifiedGoogleCache.delete(cacheKey);

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch('https://oauth2.googleapis.com/tokeninfo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ access_token: trimmed }).toString(),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!resp.ok) {
      return null;
    }

    const data = (await resp.json()) as Record<string, unknown>;
    if (!data || data.error) {
      return null;
    }

    const expiresInSec = Number(data.expires_in || 0);
    if (!Number.isFinite(expiresInSec) || expiresInSec <= 0) {
      return null;
    }

    const scopeStr = typeof data.scope === 'string' ? data.scope : '';
    const hasCalendarScope =
      scopeStr.includes('https://www.googleapis.com/auth/calendar') ||
      scopeStr.includes('https://www.googleapis.com/auth/calendar.events') ||
      scopeStr.includes('https://www.googleapis.com/auth/calendar.readonly');

    if (!hasCalendarScope) {
      return null;
    }

    // If aud/azp is provided and our app OAuth client ID is configured, verify audience
    if (EXPECTED_OAUTH_CLIENT_ID) {
      const aud = typeof data.aud === 'string' ? data.aud : '';
      const azp = typeof data.azp === 'string' ? data.azp : '';
      if (aud && aud !== EXPECTED_OAUTH_CLIENT_ID && azp !== EXPECTED_OAUTH_CLIENT_ID) {
        return null;
      }
    }

    const identity: VerifiedGoogleIdentity = {
      sub:
        (typeof data.sub === 'string' && data.sub) ||
        (typeof data.user_id === 'string' && data.user_id) ||
        (typeof data.email === 'string' && data.email) ||
        `google-${cacheKey.slice(0, 12)}`,
      email: typeof data.email === 'string' ? data.email : null,
      scope: scopeStr,
      expiresAtMs: Math.min(now + 60_000, now + expiresInSec * 1000),
    };

    if (verifiedGoogleCache.size > 1000) {
      verifiedGoogleCache.clear();
    }
    verifiedGoogleCache.set(cacheKey, identity);
    return identity;
  } catch {
    return null;
  }
}

export interface CallerAuthContext {
  mode: 'google' | 'guest';
  googleIdentity?: VerifiedGoogleIdentity;
  accessToken?: string;
}

export async function authenticateRestCaller(
  req: express.Request
): Promise<CallerAuthContext | null> {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim();
    const verified = await verifyGoogleAccessToken(token);
    if (!verified) {
      return null;
    }
    return {
      mode: 'google',
      googleIdentity: verified,
      accessToken: token,
    };
  }

  const guestHeader = req.headers['x-guest-token'];
  const guestToken = Array.isArray(guestHeader) ? guestHeader[0] : guestHeader;
  const ticketCheck = verifyGuestTicket(guestToken, req.headers['user-agent']);
  if (ticketCheck.valid) {
    return { mode: 'guest' };
  }

  return null;
}

export const securityHeadersMiddleware: express.RequestHandler = (
  _req,
  res,
  next
) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'microphone=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (isProduction) {
    res.setHeader(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    );
  }
  next();
};
