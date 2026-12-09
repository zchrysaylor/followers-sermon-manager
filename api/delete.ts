import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import { NotFoundError, type AppConfigError } from "../lib/errors.js";
import {
  AppLiveLayer,
  decodeRequestBody,
  runVercelHandler,
  type AppServices,
} from "../lib/http.js";
import { R2Storage } from "../lib/r2.js";
import { extractSafeAudioKey } from "../shared/format.js";
import { DeleteSermonRequestSchema } from "../shared/schemas.js";

export function createDeleteHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/delete", methods: ["DELETE"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.authenticateRequest(req);

        const { id } = yield* decodeRequestBody(
          req,
          DeleteSermonRequestSchema,
          "Missing or invalid sermon ID",
        );

        const storage = yield* R2Storage;
        const { sermons, etag } = yield* storage.getSermonsSnapshot();
        const sermonIndex = sermons.findIndex((s) => s.id === id);
        if (sermonIndex === -1) {
          return yield* new NotFoundError({ message: "Sermon not found" });
        }

        const sermon = sermons[sermonIndex];
        const remaining = sermons.filter((_, index) => index !== sermonIndex);

        // Save updated metadata before deleting audio so a conflict leaves the
        // still-published sermon playable.
        yield* storage.putSermons(remaining, etag);

        const audioKey = extractSafeAudioKey(
          sermon.audioUrl,
          storage.publicUrl,
        );
        if (audioKey !== null) {
          const stillReferenced = remaining.some(
            (other) =>
              extractSafeAudioKey(other.audioUrl, storage.publicUrl) ===
              audioKey,
          );
          if (!stillReferenced) {
            yield* storage
              .deleteAudio(audioKey)
              .pipe(
                Effect.catch((error) =>
                  Effect.logError(
                    "Failed to delete sermon audio object",
                    error,
                  ),
                ),
              );
          }
        } else {
          yield* Effect.logWarning(
            `Skipped R2 audio deletion for sermon ${sermon.id} with invalid audioUrl`,
          );
        }

        return res.status(200).json({ message: "Sermon deleted successfully" });
      }),
      layer,
    );
}

const handler = createDeleteHandler();
export default handler;
