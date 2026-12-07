import type { VercelRequest, VercelResponse } from "@vercel/node";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "crypto";
import { Clock, Context, Effect, Layer, Redacted, Schema } from "effect";
import { AppConfig, readEnvConfig, type AppConfigShape } from "./config.js";
import { RateLimitedError, UnauthorizedError } from "./errors.js";

type AuthOk = { readonly ok: true };
type AuthFail = {
  readonly ok: false;
  readonly status: 401 | 429;
  readonly error: string;
  readonly retryAfterSeconds?: number;
};

export type AuthResult = AuthOk | AuthFail;

export const COOKIE_NAME = "sm_admin";
export const SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
export const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
export const RATE_LIMIT_MAX_FAILURES = 10;

interface FailureRecord {
  count: number;
  resetAt: number;
}

const failuresByIp = new Map<string, FailureRecord>();

const SessionPayloadSchema = Schema.Struct({
  v: Schema.Literal(1),
  iat: Schema.Int,
  exp: Schema.Int,
  n: Schema.String,
});

const decodeSessionPayload = Schema.decodeUnknownOption(SessionPayloadSchema);

function firstHeaderValue(value: string | Array<string> | undefined): string {
  if (typeof value === "string") {
    return value.trim();
  }
  if (Array.isArray(value) && value.length > 0) {
    return String(value[0] ?? "").trim();
  }
  return "";
}

// Assumes deployment behind Vercel edge, which overwrites `x-real-ip` and
// `x-vercel-forwarded-for`. Off-platform, prefer direct socket peer over
// client-supplied `x-forwarded-for`. Note that `failuresByIp` is in-memory per
// serverless instance, so rate limiting is best-effort across cold starts.
export function getClientIp(req: VercelRequest): string {
  const realIp = firstHeaderValue(req.headers["x-real-ip"]);
  if (realIp) {
    return realIp;
  }

  const vercelXff = firstHeaderValue(req.headers["x-vercel-forwarded-for"]);
  if (vercelXff) {
    const first = vercelXff.split(",")[0]?.trim();
    if (first) return first;
  }

  const socket = (req as { socket?: { remoteAddress?: unknown } }).socket;
  if (typeof socket?.remoteAddress === "string" && socket.remoteAddress) {
    return socket.remoteAddress;
  }

  const xff = firstHeaderValue(req.headers["x-forwarded-for"]);
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }

  return "unknown";
}

function getActiveLockout(ip: string, now: number): RateLimitedError | null {
  const existing = failuresByIp.get(ip);
  if (!existing) {
    return null;
  }
  if (existing.resetAt <= now) {
    failuresByIp.delete(ip);
    return null;
  }
  if (existing.count >= RATE_LIMIT_MAX_FAILURES) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resetAt - now) / 1000),
    );
    return new RateLimitedError({
      message: "Too many failed authentication attempts",
      retryAfterSeconds,
    });
  }
  return null;
}

function recordAuthFailure(
  ip: string,
  now: number,
): UnauthorizedError | RateLimitedError {
  if (failuresByIp.size > 2000) {
    for (const [key, value] of failuresByIp) {
      if (value.resetAt <= now) {
        failuresByIp.delete(key);
      }
    }
  }

  const existing = failuresByIp.get(ip);
  if (!existing || existing.resetAt <= now) {
    failuresByIp.set(ip, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return new UnauthorizedError({ message: "Unauthorized" });
  }

  existing.count += 1;
  if (existing.count >= RATE_LIMIT_MAX_FAILURES) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resetAt - now) / 1000),
    );
    return new RateLimitedError({
      message: "Too many failed authentication attempts",
      retryAfterSeconds,
    });
  }

  return new UnauthorizedError({ message: "Unauthorized" });
}

function clearAuthFailuresForIp(ip: string): void {
  failuresByIp.delete(ip);
}

export function resetRateLimits(): void {
  failuresByIp.clear();
}

function base64UrlEncode(buf: Buffer): string {
  return buf
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlDecode(input: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    return null;
  }
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + "=".repeat(padLen);
  try {
    return Buffer.from(padded, "base64");
  } catch {
    return null;
  }
}

function sha256(data: string): Buffer {
  return createHash("sha256").update(data, "utf8").digest();
}

function safeStringEqual(a: string, b: string): boolean {
  const ah = sha256(a);
  const bh = sha256(b);
  return timingSafeEqual(ah, bh);
}

function signBytes(data: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(data, "utf8").digest();
}

export function parseCookies(req: VercelRequest): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) {
    return {};
  }
  const cookieStr = Array.isArray(header) ? header.join(";") : header;
  const out = Object.create(null) as Record<string, string>;

  for (const part of cookieStr.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const rawValue = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawValue);
    } catch {
      // Preserve raw value so malformed auth cookies still fail verification cleanly
      // without crashing with URIError.
      out[key] = rawValue;
    }
  }

  return out;
}

export function createSessionToken(
  signingSecret: string,
  nowMs: number = Date.now(),
): string {
  const nowSeconds = Math.floor(nowMs / 1000);
  const payload = {
    v: 1 as const,
    iat: nowSeconds,
    exp: nowSeconds + SESSION_TTL_SECONDS,
    n: base64UrlEncode(randomBytes(16)),
  };

  const payloadB64u = base64UrlEncode(Buffer.from(JSON.stringify(payload)));
  const sigB64u = base64UrlEncode(signBytes(payloadB64u, signingSecret));
  return `${payloadB64u}.${sigB64u}`;
}

export function verifySessionToken(
  token: string,
  signingSecret: string,
  nowMs: number = Date.now(),
): boolean {
  if (!signingSecret) {
    return false;
  }
  const parts = token.split(".");
  if (parts.length !== 2) {
    return false;
  }
  const [payloadB64u, sigB64u] = parts;
  const payloadBuf = base64UrlDecode(payloadB64u);
  if (!payloadBuf) {
    return false;
  }
  const sigBuf = base64UrlDecode(sigB64u);
  if (!sigBuf) {
    return false;
  }

  const expectedSig = signBytes(payloadB64u, signingSecret);
  if (expectedSig.length !== sigBuf.length) {
    return false;
  }
  if (!timingSafeEqual(expectedSig, sigBuf)) {
    return false;
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(payloadBuf.toString("utf8"));
  } catch {
    return false;
  }

  const decoded = decodeSessionPayload(parsedJson);
  if (decoded._tag === "None") {
    return false;
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  const { iat, exp } = decoded.value;
  if (iat > nowSeconds + 60) {
    return false;
  }
  if (exp < iat || exp - iat > SESSION_TTL_SECONDS + 60) {
    return false;
  }
  return exp >= nowSeconds;
}

function extractBearerToken(req: VercelRequest): string | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader !== "string" || !authHeader) {
    return null;
  }
  const parts = authHeader.split(" ");
  if (parts.length !== 2 || parts[0] !== "Bearer") {
    return null;
  }
  return parts[1] || null;
}

function isHttps(req: VercelRequest, nodeEnv: string): boolean {
  const proto = firstHeaderValue(req.headers["x-forwarded-proto"]);
  if (proto) {
    return proto.split(",")[0]?.trim() === "https";
  }
  return nodeEnv === "production";
}

function buildSetSessionCookie(
  req: VercelRequest,
  config: AppConfigShape,
  nowMs: number = Date.now(),
): string {
  const signingSecret = Redacted.value(config.adminSessionSecret);
  const token = createSessionToken(signingSecret, nowMs);
  const secure = isHttps(req, config.nodeEnv) ? "; Secure" : "";
  return (
    `${COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict` +
    `${secure}; Max-Age=${SESSION_TTL_SECONDS}`
  );
}

function buildClearSessionCookie(
  req: VercelRequest,
  config: AppConfigShape,
): string {
  const secure = isHttps(req, config.nodeEnv) ? "; Secure" : "";
  return (
    `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Strict` +
    `${secure}; Max-Age=0`
  );
}

function checkRequestSync(
  req: VercelRequest,
  config: AppConfigShape,
  nowMs: number,
): UnauthorizedError | RateLimitedError | null {
  const adminPassword = Redacted.value(config.adminPassword);
  const signingSecret = Redacted.value(config.adminSessionSecret);
  if (!adminPassword || !signingSecret) {
    return new UnauthorizedError({ message: "Unauthorized" });
  }

  const cookies = parseCookies(req);
  const session = cookies[COOKIE_NAME];
  if (session !== undefined) {
    if (verifySessionToken(session, signingSecret, nowMs)) {
      return null;
    }
    return new UnauthorizedError({ message: "Unauthorized" });
  }

  const bearer = extractBearerToken(req);
  if (bearer !== null) {
    const ip = getClientIp(req);
    const lockout = getActiveLockout(ip, nowMs);
    if (lockout !== null) {
      return lockout;
    }
    if (safeStringEqual(bearer, adminPassword)) {
      clearAuthFailuresForIp(ip);
      return null;
    }
    return recordAuthFailure(ip, nowMs);
  }

  return new UnauthorizedError({ message: "Unauthorized" });
}

function checkPasswordSync(
  req: VercelRequest,
  password: string,
  config: AppConfigShape,
  nowMs: number,
): UnauthorizedError | RateLimitedError | null {
  const adminPassword = Redacted.value(config.adminPassword);
  if (!adminPassword) {
    return new UnauthorizedError({ message: "Unauthorized" });
  }

  const ip = getClientIp(req);
  const lockout = getActiveLockout(ip, nowMs);
  if (lockout !== null) {
    return lockout;
  }

  if (safeStringEqual(password, adminPassword)) {
    clearAuthFailuresForIp(ip);
    return null;
  }
  return recordAuthFailure(ip, nowMs);
}

export interface AuthServiceShape {
  readonly authenticateRequest: (
    req: VercelRequest,
  ) => Effect.Effect<void, UnauthorizedError | RateLimitedError>;
  readonly authenticatePassword: (
    req: VercelRequest,
    password: string,
  ) => Effect.Effect<void, UnauthorizedError | RateLimitedError>;
  readonly setSessionCookie: (
    req: VercelRequest,
    res: VercelResponse,
  ) => Effect.Effect<void>;
  readonly clearSessionCookie: (
    req: VercelRequest,
    res: VercelResponse,
  ) => Effect.Effect<void>;
}

export class AuthService extends Context.Service<
  AuthService,
  AuthServiceShape
>()("sermon-manager/AuthService") {
  static readonly layer: Layer.Layer<AuthService, never, AppConfig> =
    Layer.effect(
      AuthService,
      Effect.gen(function* () {
        const config = yield* AppConfig;

        const authenticateRequestEffect = Effect.fn(
          "AuthService.authenticateRequest",
        )(function* (req: VercelRequest) {
          const nowMs = yield* Clock.currentTimeMillis;
          const failure = checkRequestSync(req, config, nowMs);
          if (failure !== null) {
            return yield* failure;
          }
        });

        const authenticatePasswordEffect = Effect.fn(
          "AuthService.authenticatePassword",
        )(function* (req: VercelRequest, password: string) {
          const nowMs = yield* Clock.currentTimeMillis;
          const failure = checkPasswordSync(req, password, config, nowMs);
          if (failure !== null) {
            return yield* failure;
          }
        });

        const setSessionCookieEffect = Effect.fn(
          "AuthService.setSessionCookie",
        )(function* (req: VercelRequest, res: VercelResponse) {
          const nowMs = yield* Clock.currentTimeMillis;
          res.setHeader(
            "Set-Cookie",
            buildSetSessionCookie(req, config, nowMs),
          );
        });

        const clearSessionCookieEffect = Effect.fn(
          "AuthService.clearSessionCookie",
        )(function* (req: VercelRequest, res: VercelResponse) {
          res.setHeader("Set-Cookie", buildClearSessionCookie(req, config));
        });

        return AuthService.of({
          authenticateRequest: authenticateRequestEffect,
          authenticatePassword: authenticatePasswordEffect,
          setSessionCookie: setSessionCookieEffect,
          clearSessionCookie: clearSessionCookieEffect,
        });
      }),
    );
}

function errorToAuthResult(
  error: UnauthorizedError | RateLimitedError | null,
): AuthResult {
  if (error === null) {
    return { ok: true };
  }
  if (error._tag === "RateLimitedError") {
    return {
      ok: false,
      status: 429,
      error: error.message,
      retryAfterSeconds: error.retryAfterSeconds,
    };
  }
  return {
    ok: false,
    status: 401,
    error: error.message,
  };
}

export function authenticateRequest(req: VercelRequest): AuthResult {
  const config = readEnvConfig(process.env);
  return errorToAuthResult(checkRequestSync(req, config, Date.now()));
}

export function authenticatePassword(
  req: VercelRequest,
  password: string,
): AuthResult {
  const config = readEnvConfig(process.env);
  return errorToAuthResult(
    checkPasswordSync(req, password, config, Date.now()),
  );
}

export function setSessionCookie(
  req: VercelRequest,
  res: VercelResponse,
): void {
  const config = readEnvConfig(process.env);
  res.setHeader("Set-Cookie", buildSetSessionCookie(req, config, Date.now()));
}

export function clearSessionCookie(
  req: VercelRequest,
  res: VercelResponse,
): void {
  const config = readEnvConfig(process.env);
  res.setHeader("Set-Cookie", buildClearSessionCookie(req, config));
}

export function authenticate(req: VercelRequest): boolean {
  return authenticateRequest(req).ok;
}
