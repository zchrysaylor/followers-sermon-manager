import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Clock, Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import {
  AudioObjectMismatchError,
  BadRequestError,
  type AppConfigError,
} from "../lib/errors.js";
import {
  AppLiveLayer,
  decodeRequestBody,
  runVercelHandler,
  type AppServices,
} from "../lib/http.js";
import { R2Storage } from "../lib/r2.js";
import {
  CANONICAL_AUDIO_CONTENT_TYPE,
  extractSafeAudioKey,
  normalizeKeywords,
  sortSermons,
} from "../shared/format.js";
import { UploadCompleteRequestSchema, type Sermon } from "../shared/schemas.js";

export function createUploadCompleteHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/upload-complete", methods: ["POST"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.authenticateRequest(req);

        const input = yield* decodeRequestBody(
          req,
          UploadCompleteRequestSchema,
          "Invalid sermon payload",
        );

        const storage = yield* R2Storage;
        const audioKey = extractSafeAudioKey(input.audioUrl, storage.publicUrl);
        if (!audioKey) {
          return yield* new BadRequestError({
            message:
              "Invalid audio URL. Use an MP3 file uploaded via /api/upload-url.",
          });
        }

        const audio = yield* storage.headAudioObject(audioKey);
        const normalizedContentType = audio.contentType
          ?.split(";")[0]
          ?.trim()
          .toLowerCase();
        if (
          audio.contentLength !== input.audioFileSize ||
          normalizedContentType !== CANONICAL_AUDIO_CONTENT_TYPE
        ) {
          return yield* new AudioObjectMismatchError({
            message: "Uploaded audio does not match the expected file",
          });
        }

        const { sermons, etag } = yield* storage.getSermonsSnapshot();
        const existing = sermons.find((item) => item.id === input.id);
        if (existing) {
          if (existing.audioUrl === input.audioUrl) {
            return res.status(200).json(existing);
          }
          return yield* new BadRequestError({
            message: "A sermon with this ID already exists",
          });
        }

        const nowMs = yield* Clock.currentTimeMillis;
        const keywords = input.keywords
          ? normalizeKeywords(input.keywords)
          : undefined;
        const sermon: Sermon = {
          id: input.id,
          title: input.title,
          description: input.description,
          speaker: input.speaker,
          date: input.date,
          audioUrl: input.audioUrl,
          audioFileSize: input.audioFileSize,
          durationSeconds: input.durationSeconds,
          createdAt: new Date(nowMs).toISOString(),
          ...(keywords && keywords.length > 0 ? { keywords } : {}),
        };

        const updatedSermons = sortSermons([sermon, ...sermons]);
        yield* storage.putSermons(updatedSermons, etag);

        return res.status(200).json(sermon);
      }),
      layer,
    );
}

const handler = createUploadCompleteHandler();
export default handler;
