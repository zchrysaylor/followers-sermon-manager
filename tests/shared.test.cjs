const assert = require("node:assert/strict");
const { test } = require("node:test");
const { Effect, Exit, Schema } = require("effect");

const {
  MAX_DURATION_SECONDS,
  MAX_FILE_SIZE,
  MAX_KEYWORDS_COUNT,
  MAX_KEYWORD_LENGTH,
  MAX_TITLE_LENGTH,
  extractSafeAudioKey,
  formatDuration,
  formatSermonDate,
  getLocalCalendarDate,
  isSafeHttpUrl,
  isValidCalendarDate,
  isValidSermonDate,
  normalizeKeywords,
  normalizePublicUrl,
  slugify,
  sortSermons,
} = require("../dist/shared/format.js");
const {
  DeleteSermonRequestSchema,
  PodcastMetaSchema,
  SermonSchema,
  UpdateSermonRequestSchema,
  UploadCompleteRequestSchema,
  UploadUrlRequestSchema,
} = require("../dist/shared/schemas.js");
const { generateRssFeed } = require("../dist/lib/rss.js");

test("date validation accepts real calendar and ISO dates and rejects invalid ones", () => {
  assert.equal(isValidCalendarDate("2026-02-28"), true);
  assert.equal(isValidCalendarDate("2024-02-29"), true);
  assert.equal(isValidCalendarDate("2026-02-29"), false);
  assert.equal(isValidCalendarDate("2026-02-30"), false);
  assert.equal(isValidCalendarDate("2026-13-01"), false);
  assert.equal(isValidCalendarDate("0000-01-01"), false);
  assert.equal(isValidCalendarDate("2026-02-09T10:30:00.000Z"), false);
  assert.equal(isValidCalendarDate("../etc/passwd"), false);

  assert.equal(isValidSermonDate("2026-02-09"), true);
  assert.equal(isValidSermonDate("2026-08-30T10:30:00.000Z"), true);
  assert.equal(isValidSermonDate("2026-08-30T10:30:00-05:00"), true);
  assert.equal(isValidSermonDate("2026-08-30T24:00:00Z"), false);
  assert.equal(isValidSermonDate("2026-08-30T10:30:00+99:99"), false);
  assert.equal(isValidSermonDate("0000-01-01T00:00:00Z"), false);
  assert.equal(isValidSermonDate("2026-02-30"), false);
  assert.equal(isValidSermonDate("not-a-date"), false);
});

test("extractSafeAudioKey enforces PUBLIC_URL/sermons/ prefix and safe filename", () => {
  assert.equal(
    normalizePublicUrl("https://audio.example.test///"),
    "https://audio.example.test",
  );
  assert.equal(
    extractSafeAudioKey(
      "https://audio.example.test/sermons/2026-09-01-grace-123.mp3",
      "https://audio.example.test/",
    ),
    "sermons/2026-09-01-grace-123.mp3",
  );
  for (const [audioUrl, publicUrl] of [
    ["https://audio.example.test/sermons.json", "https://audio.example.test"],
    [
      "https://audio.example.test/sermons/../podcastMeta.json",
      "https://audio.example.test",
    ],
    [
      "https://audio.example.test/sermons/sub/file.mp3",
      "https://audio.example.test",
    ],
    [
      "https://audio.example.test/sermons/file.mp3?download=1",
      "https://audio.example.test",
    ],
    [
      "https://audio.example.test/sermons/file.mp3#section",
      "https://audio.example.test",
    ],
    ["https://evil.example/sermons/file.mp3", "https://audio.example.test"],
    ["/sermons/file.mp3", ""],
    ["/sermons/file.mp3", "   "],
  ]) {
    assert.equal(extractSafeAudioKey(audioUrl, publicUrl), null);
  }
});

test("isSafeHttpUrl allows http/https/relative paths and blocks unsafe or protocol-relative URLs", () => {
  assert.equal(isSafeHttpUrl("https://audio.example.test/sermons/a.mp3"), true);
  assert.equal(isSafeHttpUrl("http://localhost:3000/a.mp3"), true);
  assert.equal(isSafeHttpUrl("/sermons/a.mp3"), true);

  for (const unsafe of [
    "//evil.example/a.mp3",
    "/\\evil.example/a.mp3",
    "/\t/evil.example/a.mp3",
    "/\n/evil.example/a.mp3",
    "/\r/evil.example/a.mp3",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "   ",
  ]) {
    assert.equal(isSafeHttpUrl(unsafe), false, JSON.stringify(unsafe));
  }
});

test("slugify normalizes diacritics and falls back to sermon", () => {
  assert.equal(slugify("Café & Grace: Part 1!"), "cafe-grace-part-1");
  assert.equal(slugify("!!!   ---"), "sermon");
});

test("formatDuration supports under and over one hour", () => {
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(65), "1:05");
  assert.equal(formatDuration(3605), "1:00:05");
  assert.equal(formatDuration(-10), "0:00");
});

test("formatSermonDate preserves calendar day in UTC", () => {
  assert.equal(formatSermonDate("2026-02-09", "long"), "February 9, 2026");
  assert.equal(formatSermonDate("2026-02-09", "short"), "Feb 9, 2026");
  assert.equal(
    formatSermonDate("2026-08-30T00:00:00.000Z", "long"),
    "August 30, 2026",
  );
});

test("getLocalCalendarDate returns YYYY-MM-DD for local components", () => {
  const sample = new Date(2026, 1, 9, 23, 30, 0);
  assert.equal(getLocalCalendarDate(sample), "2026-02-09");
});

test("sortSermons orders newest date first with createdAt tie-breaker", () => {
  const sorted = sortSermons([
    { id: "old", date: "2026-01-01", createdAt: "2026-09-01T00:00:00.000Z" },
    { id: "same-1", date: "2026-05-10", createdAt: "2026-05-10T10:00:00.000Z" },
    { id: "same-2", date: "2026-05-10", createdAt: "2026-05-10T12:00:00.000Z" },
    { id: "newest", date: "2026-09-01", createdAt: "2026-09-01T00:00:00.000Z" },
  ]);
  assert.deepEqual(
    sorted.map((s) => s.id),
    ["newest", "same-2", "same-1", "old"],
  );
});

test("normalizeKeywords trims, deduplicates, and removes empty tags", () => {
  assert.deepEqual(normalizeKeywords([" acts ", "", "  ", "romans", "acts"]), [
    "acts",
    "romans",
  ]);
});

test("Effect v4 request schemas decode valid inputs and reject invalid or oversized payloads", () => {
  const decodeUploadUrl = Schema.decodeUnknownExit(UploadUrlRequestSchema);
  const validUploadUrl = decodeUploadUrl({
    title: "  Grace Alone  ",
    description: "  Romans 3  ",
    speaker: "  Pastor John  ",
    date: "2026-09-01",
    durationSeconds: 1800,
    contentType: "audio/mpeg",
    fileSize: 1024,
  });
  assert.equal(Exit.isSuccess(validUploadUrl), true);
  if (Exit.isSuccess(validUploadUrl)) {
    assert.equal(validUploadUrl.value.title, "Grace Alone");
  }

  for (const invalidUploadUrl of [
    {
      title: "   ",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 10,
      contentType: "audio/mpeg",
      fileSize: 10,
    },
    {
      title: "a".repeat(MAX_TITLE_LENGTH + 1),
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 10,
      contentType: "audio/mpeg",
      fileSize: 10,
    },
    {
      title: "Title",
      description: "Desc",
      speaker: "Speaker",
      date: "../bad",
      durationSeconds: 10,
      contentType: "audio/mpeg",
      fileSize: 10,
    },
    {
      title: "Title",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 1.5,
      contentType: "audio/mpeg",
      fileSize: 10,
    },
    {
      title: "Title",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: MAX_DURATION_SECONDS + 1,
      contentType: "audio/mpeg",
      fileSize: 10,
    },
    {
      title: "Title",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 10,
      contentType: "audio/mpeg",
      fileSize: MAX_FILE_SIZE + 1,
    },
  ]) {
    assert.equal(Exit.isFailure(decodeUploadUrl(invalidUploadUrl)), true);
  }

  const decodeComplete = Schema.decodeUnknownExit(UploadCompleteRequestSchema);
  assert.equal(
    Exit.isSuccess(
      decodeComplete({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-09-01",
        durationSeconds: 600,
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 5000,
      }),
    ),
    true,
  );
  assert.equal(
    Exit.isFailure(
      decodeComplete({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-09-01",
        durationSeconds: 600,
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 5000,
        keywords: [1],
      }),
    ),
    true,
  );
  assert.equal(
    Exit.isFailure(
      decodeComplete({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-09-01",
        durationSeconds: 600,
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 5000,
        keywords: Array.from({ length: MAX_KEYWORDS_COUNT + 1 }, () => "tag"),
      }),
    ),
    true,
  );
  assert.equal(
    Exit.isFailure(
      decodeComplete({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-09-01",
        durationSeconds: 600,
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 5000,
        keywords: ["x".repeat(MAX_KEYWORD_LENGTH + 1)],
      }),
    ),
    true,
  );

  const decodeUpdate = Schema.decodeUnknownExit(UpdateSermonRequestSchema);
  assert.equal(
    Exit.isSuccess(
      decodeUpdate({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-08-30T10:30:00.000Z",
        durationSeconds: 600,
        keywords: ["acts"],
      }),
    ),
    true,
  );
  assert.equal(
    Exit.isFailure(
      decodeUpdate({
        id: "abc",
        title: "Title",
        description: "Desc",
        speaker: "Speaker",
        date: "2026-08-30",
        durationSeconds: 600,
        keywords: ["acts"],
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: MAX_FILE_SIZE + 1,
      }),
    ),
    true,
  );

  const decodeDelete = Schema.decodeUnknownExit(DeleteSermonRequestSchema);
  assert.equal(Exit.isFailure(decodeDelete({ id: "   " })), true);

  const decodedSermon = Effect.runSync(
    Schema.decodeUnknownEffect(SermonSchema)({
      id: "1",
      title: "T",
      description: "D",
      speaker: "S",
      date: "2026-09-01",
      audioUrl: "https://audio.example.test/sermons/a.mp3",
      audioFileSize: 10,
      durationSeconds: 10,
      createdAt: "2026-09-01T00:00:00.000Z",
    }),
  );
  assert.equal(decodedSermon.id, "1");

  const decodedMeta = Effect.runSync(
    Schema.decodeUnknownEffect(PodcastMetaSchema)({
      title: "Pod",
      description: "Desc",
      link: "https://example.test",
      language: "en",
      author: "Church",
      email: "a@example.test",
      imageUrl: "https://example.test/cover.jpg",
      category: "Religion",
    }),
  );
  assert.equal(decodedMeta.subcategory, undefined);
});

test("generateRssFeed omits nested subcategory when missing", () => {
  const xml = generateRssFeed([], {
    title: "Pod",
    description: "Desc",
    link: "https://example.test",
    language: "en",
    author: "Church",
    email: "a@example.test",
    imageUrl: "https://example.test/cover.jpg",
    category: "Religion",
  });
  assert.match(xml, /<itunes:category text="Religion"><\/itunes:category>/);
});
