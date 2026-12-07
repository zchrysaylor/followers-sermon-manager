import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import type { AppConfigError } from "../lib/errors.js";
import {
  AuthLiveLayer,
  runVercelHandler,
  type AuthServices,
} from "../lib/http.js";

export function createLogoutHandler(
  layer: Layer.Layer<AuthServices, AppConfigError> = AuthLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/logout", methods: ["POST"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        yield* auth.clearSessionCookie(req, res);
        return res.status(200).json({ ok: true });
      }),
      layer,
    );
}

const handler = createLogoutHandler();
export default handler;
