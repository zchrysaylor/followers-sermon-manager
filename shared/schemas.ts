import { Schema } from "effect";
import {
  CANONICAL_AUDIO_CONTENT_TYPE,
  MAX_AUDIO_URL_LENGTH,
  MAX_DESCRIPTION_LENGTH,
  MAX_DURATION_SECONDS,
  MAX_FILE_SIZE,
  MAX_ID_LENGTH,
  MAX_KEYWORDS_COUNT,
  MAX_KEYWORD_LENGTH,
  MAX_SPEAKER_LENGTH,
  MAX_TITLE_LENGTH,
  isValidCalendarDate,
  isValidSermonDate,
} from "./format.js";

const boundedTrimmedString = (maxLength: number) =>
  Schema.Trim.pipe(
    Schema.check(Schema.isMinLength(1)),
    Schema.check(Schema.isMaxLength(maxLength)),
  );

export const NonEmptyTrimmedString = boundedTrimmedString(
  MAX_DESCRIPTION_LENGTH,
);

export const SermonIdString = boundedTrimmedString(MAX_ID_LENGTH);
export const SermonTitleString = boundedTrimmedString(MAX_TITLE_LENGTH);
export const SermonSpeakerString = boundedTrimmedString(MAX_SPEAKER_LENGTH);
export const SermonDescriptionString = boundedTrimmedString(
  MAX_DESCRIPTION_LENGTH,
);
export const AudioUrlString = boundedTrimmedString(MAX_AUDIO_URL_LENGTH);

export const KeywordItemString = Schema.String.pipe(
  Schema.check(Schema.isMaxLength(MAX_KEYWORD_LENGTH)),
);

export const KeywordsInputArray = Schema.Array(KeywordItemString).pipe(
  Schema.check(Schema.isMaxLength(MAX_KEYWORDS_COUNT)),
);

export const CalendarDateString = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) => isValidCalendarDate(value), {
      message: "Date must be a valid YYYY-MM-DD calendar date",
    }),
  ),
);

export const SermonDateString = Schema.String.pipe(
  Schema.check(
    Schema.makeFilter((value) => isValidSermonDate(value), {
      message: "Invalid date",
    }),
  ),
);

export const DurationSeconds = Schema.Int.pipe(
  Schema.check(Schema.isGreaterThan(0)),
  Schema.check(Schema.isLessThanOrEqualTo(MAX_DURATION_SECONDS)),
);

export const AudioFileSize = Schema.Int.pipe(
  Schema.check(Schema.isGreaterThan(0)),
  Schema.check(Schema.isLessThanOrEqualTo(MAX_FILE_SIZE)),
);

export const AudioContentType = Schema.Literals([
  CANONICAL_AUDIO_CONTENT_TYPE,
  "audio/mp3",
]);

export const SermonSchema = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: Schema.String,
  speaker: Schema.String,
  date: Schema.String,
  audioUrl: Schema.String,
  audioFileSize: Schema.Number,
  durationSeconds: Schema.Number,
  createdAt: Schema.String,
  keywords: Schema.optionalKey(Schema.Array(Schema.String)),
});

export const PodcastMetaSchema = Schema.Struct({
  title: Schema.String,
  description: Schema.String,
  link: Schema.String,
  language: Schema.String,
  author: Schema.String,
  email: Schema.String,
  imageUrl: Schema.String,
  category: Schema.String,
  subcategory: Schema.optionalKey(Schema.String),
});

export const SermonsDataSchema = Schema.Struct({
  sermons: Schema.Array(SermonSchema),
});

export const SermonsListResponseSchema = Schema.Struct({
  sermons: Schema.Array(SermonSchema),
  total: Schema.Int,
  hasMore: Schema.Boolean,
});

export const SessionResponseSchema = Schema.Struct({
  ok: Schema.Boolean,
});

export const LoginRequestSchema = Schema.Struct({
  password: Schema.String.pipe(Schema.check(Schema.isMaxLength(1024))),
});

export const UploadUrlRequestSchema = Schema.Struct({
  title: SermonTitleString,
  description: SermonDescriptionString,
  speaker: SermonSpeakerString,
  date: CalendarDateString,
  durationSeconds: DurationSeconds,
  contentType: AudioContentType,
  fileSize: AudioFileSize,
});

export const UploadUrlResponseSchema = Schema.Struct({
  id: Schema.String,
  key: Schema.String,
  uploadUrl: Schema.String,
  audioUrl: Schema.String,
});

export const UploadCompleteRequestSchema = Schema.Struct({
  id: SermonIdString,
  title: SermonTitleString,
  description: SermonDescriptionString,
  speaker: SermonSpeakerString,
  date: SermonDateString,
  durationSeconds: DurationSeconds,
  audioUrl: AudioUrlString,
  audioFileSize: AudioFileSize,
  keywords: Schema.optional(KeywordsInputArray),
});

export const UpdateSermonRequestSchema = Schema.Struct({
  id: SermonIdString,
  title: SermonTitleString,
  speaker: SermonSpeakerString,
  date: SermonDateString,
  description: SermonDescriptionString,
  durationSeconds: DurationSeconds,
  keywords: KeywordsInputArray,
  audioUrl: Schema.optional(AudioUrlString),
  audioFileSize: Schema.optional(AudioFileSize),
});

export const DeleteSermonRequestSchema = Schema.Struct({
  id: SermonIdString,
});

export const ApiErrorResponseSchema = Schema.Struct({
  error: Schema.String,
});

export type Sermon = typeof SermonSchema.Type;
export type PodcastMeta = typeof PodcastMetaSchema.Type;
export type SermonsData = typeof SermonsDataSchema.Type;
export type SermonsListResponse = typeof SermonsListResponseSchema.Type;
export type SessionResponse = typeof SessionResponseSchema.Type;
export type LoginRequest = typeof LoginRequestSchema.Type;
export type UploadUrlRequest = typeof UploadUrlRequestSchema.Type;
export type UploadUrlResponse = typeof UploadUrlResponseSchema.Type;
export type UploadCompleteRequest = typeof UploadCompleteRequestSchema.Type;
export type UpdateSermonRequest = typeof UpdateSermonRequestSchema.Type;
export type DeleteSermonRequest = typeof DeleteSermonRequestSchema.Type;
