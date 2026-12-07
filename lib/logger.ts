import { Cause, Logger, Predicate, Redacted, References } from "effect";

const SENSITIVE_KEY_PATTERN =
  /(authorization|cookie|set-cookie|password|secret|token|access[-_]?key|api[-_]?key|credential)/i;

const BEARER_TOKEN_PATTERN = /\b(Bearer\s+)[^\s"',;]+/gi;
const BASIC_TOKEN_PATTERN = /\b(Basic\s+)[^\s"',;]+/gi;
const COOKIE_PAIR_PATTERN = /\b(sm_admin=)[^;\s"']+/gi;
const AWS_QUERY_SECRET_PATTERN =
  /([?&](?:X-Amz-Signature|X-Amz-Credential|X-Amz-Security-Token)=)[^&\s"']+/gi;
const JSON_SECRET_FIELD_PATTERN =
  /("(?:authorization|cookie|set-cookie|password|secret|token|access[-_]?key|api[-_]?key|credential)"\s*:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")/gi;

const REDACTED_VALUE = "[REDACTED]";

export function redactString(input: string): string {
  return input
    .replace(BEARER_TOKEN_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(BASIC_TOKEN_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(COOKIE_PAIR_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(AWS_QUERY_SECRET_PATTERN, `$1${REDACTED_VALUE}`)
    .replace(JSON_SECRET_FIELD_PATTERN, `$1${REDACTED_VALUE}$3`);
}

export function sanitizeForLog(
  value: unknown,
  seen: WeakSet<object> = new WeakSet(),
): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (Redacted.isRedacted(value)) {
    return REDACTED_VALUE;
  }
  if (typeof value === "string") {
    return redactString(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Buffer.isBuffer(value)) {
    return redactString(value.toString("utf8"));
  }
  if (value instanceof Error) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const record = value as Error & {
      code?: unknown;
      statusCode?: unknown;
      requestId?: unknown;
      _tag?: unknown;
      operation?: unknown;
      cause?: unknown;
    };
    const out: Record<string, unknown> = {
      name: record.name,
      message: redactString(record.message),
    };
    if (typeof record._tag === "string") out._tag = record._tag;
    if (typeof record.operation === "string") out.operation = record.operation;
    if (record.code !== undefined) out.code = sanitizeForLog(record.code, seen);
    if (record.statusCode !== undefined) out.statusCode = record.statusCode;
    if (record.requestId !== undefined) out.requestId = record.requestId;
    if (record.cause !== undefined) {
      out.cause = sanitizeForLog(record.cause, seen);
    }
    if (record.stack) {
      out.stack = redactString(
        record.stack.split("\n").slice(0, 5).join(" | "),
      );
    }
    return out;
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    return value.map((item) => sanitizeForLog(item, seen));
  }
  if (Predicate.isObject(value)) {
    if (seen.has(value)) return "[Circular]";
    seen.add(value);
    const sanitized: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        sanitized[key] = REDACTED_VALUE;
      } else {
        sanitized[key] = sanitizeForLog(entry, seen);
      }
    }
    return sanitized;
  }
  return redactString(String(value));
}

function formatLogArg(arg: unknown): string {
  if (arg === null) return "null";
  if (arg === undefined) return "undefined";
  const sanitized = sanitizeForLog(arg);
  if (typeof sanitized === "string") {
    return sanitized;
  }
  try {
    return JSON.stringify(sanitized);
  } catch {
    return redactString(String(sanitized));
  }
}

function sanitizeCause(cause: Cause.Cause<unknown>): Array<unknown> {
  return cause.reasons.map((reason) => {
    switch (reason._tag) {
      case "Fail":
        return { _tag: "Fail", error: sanitizeForLog(reason.error) };
      case "Die":
        return { _tag: "Die", defect: sanitizeForLog(reason.defect) };
      case "Interrupt":
        return { _tag: "Interrupt", fiberId: reason.fiberId };
    }
  });
}

export function safeLog(label: string, ...args: ReadonlyArray<unknown>): void {
  const timestamp = new Date().toISOString();
  const message = args.map(formatLogArg).join(" ");
  console.log(`[${timestamp}] ${label}: ${message}`);
}

export function safeError(label: string, error: unknown): void {
  const timestamp = new Date().toISOString();
  const formatted = formatLogArg(error);
  console.log(`[${timestamp}] ${label} ERROR: ${formatted}`);
}

export function formatRedactedLogEvent(
  options: Logger.Options<unknown>,
): string {
  const timestamp = options.date.toISOString();
  const level = options.logLevel.toUpperCase();
  const message = Array.isArray(options.message)
    ? options.message.map(formatLogArg).join(" ")
    : formatLogArg(options.message);

  const rawAnnotations = options.fiber.getRef(References.CurrentLogAnnotations);
  const annotationEntries = Object.entries(rawAnnotations);
  let annotationsText = "";
  if (annotationEntries.length > 0) {
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of annotationEntries) {
      sanitized[key] = SENSITIVE_KEY_PATTERN.test(key)
        ? REDACTED_VALUE
        : sanitizeForLog(value);
    }
    annotationsText = ` ${JSON.stringify(sanitized)}`;
  }

  let causeText = "";
  if (options.cause.reasons.length > 0) {
    try {
      causeText = ` | ${JSON.stringify(sanitizeCause(options.cause))}`;
    } catch {
      causeText = ` | ${redactString(Cause.pretty(options.cause))}`;
    }
  }

  return `[${timestamp}] [${level}] ${message}${annotationsText}${causeText}`;
}

export const redactingLogger: Logger.Logger<unknown, void> = Logger.make(
  (options) => {
    console.log(formatRedactedLogEvent(options));
  },
);

export const RedactingLoggerLayer = Logger.layer([redactingLogger]);
