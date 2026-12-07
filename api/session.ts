import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import type { AppConfigError } from "../lib/errors.js";
import {
  AuthLiveLayer,
  runVercelHandler,
  type AuthServices,
} from "../lib/http.js";

export function createSessionHandler(
  layer: Layer.Layer<AuthServices, AppConfigError> = AuthLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/session", methods: ["GET"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        return yield* auth.authenticateRequest(req).pipe(
          Effect.map(() => res.status(200).json({ ok: true })),
          Effect.catchTag("UnauthorizedError", () =>
            Effect.succeed(res.status(200).json({ ok: false })),
          ),
          Effect.catchTag("RateLimitedError", (err) => {
            res.setHeader("Retry-After", String(err.retryAfterSeconds));
            return Effect.succeed(
              res.status(429).json({ ok: false, error: err.message }),
            );
          }),
        );
      }),
      layer,
    );
}

const handler = createSessionHandler();
export default handler;
