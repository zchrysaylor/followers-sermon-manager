import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import {
  AudioObjectMismatchError,
  BadRequestError,
  NotFoundError,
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
} from "../shared/format.js";
import { UpdateSermonRequestSchema, type Sermon } from "../shared/schemas.js";

export function createUpdateHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      {
        route: "/api/update",
        methods: ["PUT"],
        noStore: true,
        internalErrorMessage: "Could not save the sermon. Please try again.",
      },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.authenticateRequest(req);

        const input = yield* decodeRequestBody(
          req,
          UpdateSermonRequestSchema,
          "Invalid sermon update payload",
        );

        const storage = yield* R2Storage;
        const replacingAudio =
          input.audioUrl !== undefined || input.audioFileSize !== undefined;
        let audioKey: string | undefined;

        if (replacingAudio) {
          if (
            input.audioUrl === undefined ||
            input.audioFileSize === undefined
          ) {
            return yield* new BadRequestError({
              message:
                "Invalid replacement audio. Use an MP3 file no larger than 200MB.",
            });
          }
          const extracted = extractSafeAudioKey(
            input.audioUrl,
            storage.publicUrl,
          );
          if (!extracted) {
            return yield* new BadRequestError({
              message:
                "Invalid replacement audio. Use an MP3 file no larger than 200MB.",
            });
          }
          audioKey = extracted;
        }

        const { sermons, etag } = yield* storage.getSermonsSnapshot();
        const index = sermons.findIndex((sermon) => sermon.id === input.id);
        if (index === -1) {
          return yield* new NotFoundError({ message: "Sermon not found" });
        }

        if (audioKey !== undefined) {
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
              message: "Replacement audio does not match the uploaded file",
            });
          }
        }

        const sermon: Sermon = {
          ...sermons[index],
          title: input.title,
          speaker: input.speaker,
          date: input.date,
          description: input.description,
          durationSeconds: input.durationSeconds,
          keywords: normalizeKeywords(input.keywords),
          ...(replacingAudio &&
          input.audioUrl !== undefined &&
          input.audioFileSize !== undefined
            ? {
                audioUrl: input.audioUrl,
                audioFileSize: input.audioFileSize,
              }
            : {}),
        };
        sermons[index] = sermon;

        // Keep the old audio available for podcast clients with cached feed URLs.
        yield* storage.putSermons(sermons, etag);
        return res.status(200).json(sermon);
      }),
      layer,
    );
}

const handler = createUpdateHandler();
export default handler;
