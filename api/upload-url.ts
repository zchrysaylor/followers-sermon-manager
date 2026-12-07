import type { VercelRequest, VercelResponse } from "@vercel/node";
import { randomUUID } from "crypto";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import type { AppConfigError } from "../lib/errors.js";
import {
  AppLiveLayer,
  decodeRequestBody,
  runVercelHandler,
  type AppServices,
} from "../lib/http.js";
import { R2Storage } from "../lib/r2.js";
import { CANONICAL_AUDIO_CONTENT_TYPE, slugify } from "../shared/format.js";
import { UploadUrlRequestSchema } from "../shared/schemas.js";

export function createUploadUrlHandler(
  layer: Layer.Layer<AppServices, AppConfigError> = AppLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/upload-url", methods: ["POST"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.authenticateRequest(req);

        const input = yield* decodeRequestBody(
          req,
          UploadUrlRequestSchema,
          "Invalid upload metadata. Check title, speaker, date, duration, and MP3 file size (max 200MB).",
        );

        const storage = yield* R2Storage;
        const id = randomUUID();
        const slug = slugify(input.title);
        const key = `sermons/${input.date}-${slug}-${id}.mp3`;

        const uploadUrl = yield* storage.createPresignedUploadUrl(
          key,
          CANONICAL_AUDIO_CONTENT_TYPE,
        );
        const audioUrl = `${storage.publicUrl}/${key}`;

        return res.status(200).json({
          id,
          key,
          uploadUrl,
          audioUrl,
        });
      }),
      layer,
    );
}

const handler = createUploadUrlHandler();
export default handler;
