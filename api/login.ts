import type { VercelRequest, VercelResponse } from "@vercel/node";
import { Effect, type Layer } from "effect";
import { AuthService } from "../lib/auth.js";
import type { AppConfigError } from "../lib/errors.js";
import {
  AuthLiveLayer,
  decodeRequestBody,
  runVercelHandler,
  type AuthServices,
} from "../lib/http.js";
import { LoginRequestSchema } from "../shared/schemas.js";

export function createLoginHandler(
  layer: Layer.Layer<AuthServices, AppConfigError> = AuthLiveLayer,
): (req: VercelRequest, res: VercelResponse) => Promise<VercelResponse> {
  return (req, res) =>
    runVercelHandler(
      req,
      res,
      { route: "/api/login", methods: ["POST"], noStore: true },
      Effect.gen(function* () {
        const auth = yield* AuthService;
        const { password } = yield* decodeRequestBody(
          req,
          LoginRequestSchema,
          "Invalid login request",
        );
        yield* auth.authenticatePassword(req, password);
        yield* auth.setSessionCookie(req, res);
        return res.status(200).json({ ok: true });
      }),
      layer,
    );
}

const handler = createLoginHandler();
export default handler;
