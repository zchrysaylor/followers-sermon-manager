export const MAX_FILE_SIZE = 200 * 1024 * 1024;
export const MAX_DURATION_SECONDS = 24 * 60 * 60;
export const MAX_ID_LENGTH = 128;
export const MAX_TITLE_LENGTH = 250;
export const MAX_SPEAKER_LENGTH = 150;
export const MAX_DESCRIPTION_LENGTH = 10_000;
export const MAX_KEYWORD_LENGTH = 100;
export const MAX_KEYWORDS_COUNT = 50;
export const MAX_AUDIO_URL_LENGTH = 2048;

export const CANONICAL_AUDIO_CONTENT_TYPE = "audio/mpeg";
export const SAFE_AUDIO_FILENAME_REGEX = /^[a-zA-Z0-9_-]+\.mp3$/;
export const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
export const SERMON_DATE_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d))?$/;

const UNSAFE_URL_CHARS_REGEX = /[\\\x00-\x1f\x7f]/;

export function isValidCalendarDate(value: string): boolean {
  if (!CALENDAR_DATE_REGEX.test(value)) {
    return false;
  }
  const year = Number(value.slice(0, 4));
  if (year < 1900 || year > 2100) {
    return false;
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return (
    Number.isFinite(parsed.getTime()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

export function isValidSermonDate(value: string): boolean {
  if (!SERMON_DATE_REGEX.test(value)) {
    return false;
  }
  const day = value.slice(0, 10);
  if (!isValidCalendarDate(day)) {
    return false;
  }
  return Number.isFinite(Date.parse(value));
}

export function normalizePublicUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function extractSafeAudioKey(
  audioUrl: string,
  publicUrl: string,
): string | null {
  const base = normalizePublicUrl(publicUrl);
  if (!base) {
    return null;
  }
  const prefix = `${base}/sermons/`;
  if (!audioUrl.startsWith(prefix)) {
    return null;
  }
  const filename = audioUrl.slice(prefix.length);
  if (!SAFE_AUDIO_FILENAME_REGEX.test(filename)) {
    return null;
  }
  return `sermons/${filename}`;
}

export function isSafeHttpUrl(url: string): boolean {
  if (UNSAFE_URL_CHARS_REGEX.test(url)) {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed) {
    return false;
  }
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//")) {
      return false;
    }
    try {
      const placeholderOrigin = "https://placeholder.invalid";
      const resolved = new URL(trimmed, placeholderOrigin);
      return resolved.origin === placeholderOrigin;
    } catch {
      return false;
    }
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function slugify(text: string): string {
  const slug = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  return slug || "sermon";
}

export function normalizeKeywords(
  keywords: ReadonlyArray<string>,
): Array<string> {
  const seen = new Set<string>();
  const out: Array<string> = [];
  for (const raw of keywords) {
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function formatDuration(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds)
    ? Math.max(0, Math.round(seconds))
    : 0;
  const hours = Math.floor(safeSeconds / 3600);
  const mins = Math.floor((safeSeconds % 3600) / 60);
  const secs = safeSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function formatSermonDate(
  dateStr: string,
  monthStyle: "long" | "short" = "long",
): string {
  const day = dateStr.slice(0, 10);
  if (isValidCalendarDate(day)) {
    const parsed = new Date(`${day}T00:00:00.000Z`);
    return parsed.toLocaleDateString("en-US", {
      year: "numeric",
      month: monthStyle,
      day: "numeric",
      timeZone: "UTC",
    });
  }
  const fallback = new Date(dateStr);
  if (!Number.isFinite(fallback.getTime())) {
    return dateStr;
  }
  return fallback.toLocaleDateString("en-US", {
    year: "numeric",
    month: monthStyle,
    day: "numeric",
    timeZone: "UTC",
  });
}

export function getLocalCalendarDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function sortSermons<
  T extends { readonly date: string; readonly createdAt: string },
>(sermons: ReadonlyArray<T>): Array<T> {
  return [...sermons].sort((a, b) => {
    const dayDiff = b.date.slice(0, 10).localeCompare(a.date.slice(0, 10));
    if (dayDiff !== 0) {
      return dayDiff;
    }
    const dateA = Date.parse(a.date);
    const dateB = Date.parse(b.date);
    if (Number.isFinite(dateA) && Number.isFinite(dateB) && dateA !== dateB) {
      return dateB - dateA;
    }
    const createdA = Date.parse(a.createdAt);
    const createdB = Date.parse(b.createdAt);
    if (
      Number.isFinite(createdA) &&
      Number.isFinite(createdB) &&
      createdA !== createdB
    ) {
      return createdB - createdA;
    }
    return 0;
  });
}
