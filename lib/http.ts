import type { VercelRequest, VercelResponse } from "@vercel/node";
import {
  Cause,
  Effect,
  Exit,
  Layer,
  ManagedRuntime,
  Predicate,
  Schema,
} from "effect";
import { AuthService } from "./auth.js";
import { AppConfig } from "./config.js";
import {
  BadRequestError,
  type ApiHandlerError,
  type AppConfigError,
} from "./errors.js";
import { RedactingLoggerLayer } from "./logger.js";
import { R2Storage } from "./r2.js";
import { DEFAULT_FEED_SELF_URL } from "./rss.js";

const SAFE_HOST_REGEX = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$/;

export type AuthServices = AppConfig | AuthService;
export type AppServices = AppConfig | AuthService | R2Storage;

export const AuthLiveLayer: Layer.Layer<AuthServices> = AuthService.layer.pipe(
  Layer.provideMerge(AppConfig.layer),
  Layer.provideMerge(RedactingLoggerLayer),
);

export const AppLiveLayer: Layer.Layer<AppServices, AppConfigError> =
  Layer.mergeAll(AuthService.layer, R2Storage.layer).pipe(
    Layer.provideMerge(AppConfig.layer),
    Layer.provideMerge(RedactingLoggerLayer),
  );

// Reuse warm-instance runtimes for the default production layers so S3Client
// and config are not rebuilt on every serverless invocation.
const liveMemoMap = Layer.makeMemoMapUnsafe();
let cachedAuthRuntime: ManagedRuntime.ManagedRuntime<
  AuthServices,
  never
> | null = null;
let cachedAppRuntime: ManagedRuntime.ManagedRuntime<
  AppServices,
  AppConfigError
> | null = null;

function getAuthRuntime(): ManagedRuntime.ManagedRuntime<AuthServices, never> {
  if (cachedAuthRuntime === null) {
    cachedAuthRuntime = ManagedRuntime.make(AuthLiveLayer, {
      memoMap: liveMemoMap,
    });
  }
  return cachedAuthRuntime;
}

function getAppRuntime(): ManagedRuntime.ManagedRuntime<
  AppServices,
  AppConfigError
> {
  if (cachedAppRuntime === null) {
    cachedAppRuntime = ManagedRuntime.make(AppLiveLayer, {
      memoMap: liveMemoMap,
    });
  }
  return cachedAppRuntime;
}

export const parseJsonBody = Effect.fnUntraced(function* (
  req: VercelRequest,
): Effect.fn.Return<Record<string, unknown>, BadRequestError> {
  // @vercel/node defines `req.body` as a lazy getter that throws ApiError(400)
  // when Content-Type is application/json and the payload is malformed JSON.
  let body: unknown = yield* Effect.try({
    try: () => (req as { body?: unknown }).body,
    catch: () => new BadRequestError({ message: "Invalid JSON body" }),
  });
  if (typeof body === "string") {
    body = yield* Effect.try({
      try: () => JSON.parse(body as string) as unknown,
      catch: () => new BadRequestError({ message: "Invalid JSON body" }),
    });
  }
  if (
    !Predicate.isObject(body) ||
    Array.isArray(body) ||
    Buffer.isBuffer(body)
  ) {
    return yield* new BadRequestError({ message: "Invalid JSON body" });
  }
  return body as Record<string, unknown>;
});

export function decodeRequestBody<S extends Schema.Decoder<unknown>>(
  req: VercelRequest,
  schema: S,
  errorMessage?: string,
): Effect.Effect<S["Type"], BadRequestError> {
  const decode = Schema.decodeUnknownEffect(schema);
  return Effect.gen(function* () {
    const raw = yield* parseJsonBody(req);
    return yield* decode(raw).pipe(
      Effect.mapError(
        () =>
          new BadRequestError({
            message: errorMessage ?? "Invalid request body",
          }),
      ),
    );
  });
}

export function resolveFeedSelfUrl(
  req: VercelRequest,
  configuredSelfUrl: string | null,
): string {
  if (configuredSelfUrl) {
    return configuredSelfUrl;
  }

  const forwardedHost = req.headers["x-forwarded-host"];
  const rawHost =
    typeof forwardedHost === "string"
      ? forwardedHost.split(",")[0]?.trim()
      : typeof req.headers.host === "string"
        ? req.headers.host.trim()
        : "";

  if (rawHost && SAFE_HOST_REGEX.test(rawHost)) {
    const protoHeader = req.headers["x-forwarded-proto"];
    const proto =
      typeof protoHeader === "string" &&
      protoHeader.split(",")[0]?.trim() === "http"
        ? "http"
        : "https";
    return `${proto}://${rawHost}/api/feed`;
  }

  return DEFAULT_FEED_SELF_URL;
}

export interface VercelHandlerOptions {
  readonly route: string;
  readonly methods: ReadonlyArray<string>;
  readonly noStore?: boolean;
  readonly internalErrorMessage?: string;
}

export async function runVercelHandler<R>(
  req: VercelRequest,
  res: VercelResponse,
  options: VercelHandlerOptions,
  program: Effect.Effect<VercelResponse | void, ApiHandlerError, R>,
  layer: Layer.Layer<R, AppConfigError>,
): Promise<VercelResponse> {
  if (options.noStore) {
    res.setHeader("Cache-Control", "no-store");
  }

  const method = req.method ?? "";
  if (!options.methods.includes(method)) {
    res.setHeader("Allow", options.methods.join(", "));
    return res.status(405).json({ error: "Method not allowed" });
  }

  const annotated = program.pipe(
    Effect.annotateLogs({ route: options.route, method }),
  );

  let exit: Exit.Exit<VercelResponse | void, ApiHandlerError>;
  if ((layer as unknown) === AuthLiveLayer) {
    exit = await getAuthRuntime().runPromiseExit(
      annotated as Effect.Effect<
        VercelResponse | void,
        ApiHandlerError,
        AuthServices
      >,
    );
  } else if ((layer as unknown) === AppLiveLayer) {
    exit = await getAppRuntime().runPromiseExit(
      annotated as Effect.Effect<
        VercelResponse | void,
        ApiHandlerError,
        AppServices
      >,
    );
  } else {
    exit = await Effect.runPromiseExit(annotated.pipe(Effect.provide(layer)));
  }

  if (Exit.isSuccess(exit)) {
    return res;
  }

  if (res.headersSent) {
    return res;
  }

  const failure = Cause.findErrorOption(exit.cause);
  if (failure._tag === "Some") {
    const error = failure.value;
    switch (error._tag) {
      case "BadRequestError":
        return res.status(400).json({ error: error.message });
      case "UnauthorizedError":
        return res.status(401).json({ error: error.message });
      case "RateLimitedError":
        res.setHeader("Retry-After", String(error.retryAfterSeconds));
        return res.status(429).json({ error: error.message });
      case "NotFoundError":
        return res.status(404).json({ error: error.message });
      case "SermonsConflictError":
        return res.status(409).json({ error: error.message });
      case "AudioObjectNotFoundError":
        return res.status(400).json({
          error: "Uploaded audio has not finished uploading. Please try again.",
        });
      case "AudioObjectMismatchError":
        return res.status(400).json({ error: error.message });
      case "ServiceUnavailableError":
        return res.status(503).json({ error: error.message });
      case "R2StorageError":
      case "AppConfigError": {
        await Effect.runPromise(
          Effect.logError(`Handler failed: ${error._tag}`, error).pipe(
            Effect.annotateLogs({ route: options.route, method }),
            Effect.provide(RedactingLoggerLayer),
          ),
        );
        return res.status(500).json({
          error: options.internalErrorMessage ?? "Internal server error",
        });
      }
    }
  }

  await Effect.runPromise(
    Effect.logError("Unhandled handler defect", exit.cause).pipe(
      Effect.annotateLogs({ route: options.route, method }),
      Effect.provide(RedactingLoggerLayer),
    ),
  );
  return res.status(500).json({
    error: options.internalErrorMessage ?? "Internal server error",
  });
}
