import {
  Cause,
  Context,
  Effect,
  Layer,
  Predicate,
  Queue,
  Redacted,
  Schema,
  Stream,
} from "effect";
import { CANONICAL_AUDIO_CONTENT_TYPE } from "../../shared/format.js";
import {
  SermonSchema,
  SermonsListResponseSchema,
  SessionResponseSchema,
  UploadUrlResponseSchema,
  type Sermon,
  type SermonsListResponse,
  type UpdateSermonRequest,
  type UploadCompleteRequest,
  type UploadUrlRequest,
  type UploadUrlResponse,
} from "../../shared/schemas.js";

export class ApiError extends Schema.TaggedError<ApiError>()("ApiError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Int),
}) {}

export class UnauthorizedApiError extends Schema.TaggedError<UnauthorizedApiError>()(
  "UnauthorizedApiError",
  {
    message: Schema.String,
  },
) {}

export class RateLimitedApiError extends Schema.TaggedError<RateLimitedApiError>()(
  "RateLimitedApiError",
  {
    message: Schema.String,
  },
) {}

export class ConflictApiError extends Schema.TaggedError<ConflictApiError>()(
  "ConflictApiError",
  {
    message: Schema.String,
  },
) {}

export interface ListSermonsOptions {
  readonly page?: number;
  readonly offset?: number;
  readonly limit?: number;
  readonly cacheBust?: boolean;
}

export interface SermonApiService {
  readonly checkSession: () => Effect.Effect<boolean, ApiError>;
  readonly login: (
    password: Redacted.Redacted<string>,
  ) => Effect.Effect<
    void,
    UnauthorizedApiError | RateLimitedApiError | ApiError
  >;
  readonly logout: () => Effect.Effect<void>;
  readonly listSermons: (
    options?: ListSermonsOptions,
  ) => Effect.Effect<SermonsListResponse, ApiError>;
  readonly requestUploadUrl: (
    input: UploadUrlRequest,
  ) => Effect.Effect<UploadUrlResponse, UnauthorizedApiError | ApiError>;
  readonly uploadAudioToR2: (
    uploadUrl: string,
    file: File,
  ) => Stream.Stream<number, ApiError>;
  readonly completeUpload: (
    input: UploadCompleteRequest,
  ) => Effect.Effect<
    Sermon,
    UnauthorizedApiError | ConflictApiError | ApiError
  >;
  readonly updateSermon: (
    input: UpdateSermonRequest,
  ) => Effect.Effect<
    Sermon,
    UnauthorizedApiError | ConflictApiError | ApiError
  >;
  readonly deleteSermon: (
    id: string,
  ) => Effect.Effect<void, UnauthorizedApiError | ConflictApiError | ApiError>;
}

const decodeSession = Schema.decodeUnknownEffect(SessionResponseSchema);
const decodeSermonsList = Schema.decodeUnknownEffect(SermonsListResponseSchema);
const decodeUploadUrl = Schema.decodeUnknownEffect(UploadUrlResponseSchema);
const decodeSermon = Schema.decodeUnknownEffect(SermonSchema);

const XHR_UPLOAD_TIMEOUT_MS = 30 * 60 * 1000;

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) {
    return null;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function extractErrorMessage(body: unknown, fallback: string): string {
  if (Predicate.isObject(body)) {
    const record = body as { error?: unknown };
    if (typeof record.error === "string" && record.error.trim().length > 0) {
      return record.error;
    }
  }
  return fallback;
}

const fetchResponse = Effect.fnUntraced(function* (
  url: string,
  init?: RequestInit,
): Effect.fn.Return<
  { readonly response: Response; readonly body: unknown },
  ApiError
> {
  const response = yield* Effect.tryPromise({
    try: () => fetch(url, init),
    catch: () =>
      new ApiError({
        message: "Network request failed. Please check your connection.",
      }),
  });
  const body = yield* Effect.tryPromise({
    try: () => parseJsonSafe(response),
    catch: () =>
      new ApiError({
        message: "Could not read server response.",
        status: response.status,
      }),
  });
  return { response, body };
});

export class SermonApi extends Context.Service<SermonApi, SermonApiService>()(
  "sermon-manager/SermonApi",
) {
  static readonly layer: Layer.Layer<SermonApi> = Layer.sync(SermonApi, () =>
    SermonApi.of({
      checkSession: Effect.fn("SermonApi.checkSession")(function* () {
        const { response, body } = yield* fetchResponse("/api/session", {
          cache: "no-store",
        });
        if (!response.ok) {
          return false;
        }
        const decoded = yield* decodeSession(body).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                message: "Unexpected session response",
                status: response.status,
              }),
          ),
        );
        return decoded.ok;
      }),

      login: Effect.fn("SermonApi.login")(function* (
        password: Redacted.Redacted<string>,
      ) {
        const { response, body } = yield* fetchResponse("/api/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ password: Redacted.value(password) }),
        });
        if (response.ok) {
          return;
        }
        if (response.status === 429) {
          return yield* new RateLimitedApiError({
            message: "Too many failed attempts. Please wait and try again.",
          });
        }
        if (response.status === 401) {
          return yield* new UnauthorizedApiError({
            message: "Invalid password",
          });
        }
        return yield* new ApiError({
          message: extractErrorMessage(body, "Login failed. Please try again."),
          status: response.status,
        });
      }),

      logout: Effect.fn("SermonApi.logout")(function* () {
        yield* fetchResponse("/api/logout", { method: "POST" }).pipe(
          Effect.ignore,
        );
      }),

      listSermons: Effect.fn("SermonApi.listSermons")(function* (
        options: ListSermonsOptions = {},
      ) {
        const params = new URLSearchParams();
        if (options.offset !== undefined) {
          params.set("offset", String(options.offset));
        } else if (options.page !== undefined) {
          params.set("page", String(options.page));
        }
        if (options.limit !== undefined) {
          params.set("limit", String(options.limit));
        }
        if (options.cacheBust) {
          params.set("refresh", String(Date.now()));
        }
        const query = params.toString();
        const url = query ? `/api/sermons?${query}` : "/api/sermons";
        const { response, body } = yield* fetchResponse(
          url,
          options.cacheBust ? { cache: "no-store" } : undefined,
        );
        if (!response.ok) {
          return yield* new ApiError({
            message: extractErrorMessage(body, "Failed to load sermons."),
            status: response.status,
          });
        }
        return yield* decodeSermonsList(body).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                message: "Unexpected sermon list response.",
                status: response.status,
              }),
          ),
        );
      }),

      requestUploadUrl: Effect.fn("SermonApi.requestUploadUrl")(function* (
        input: UploadUrlRequest,
      ) {
        const { response, body } = yield* fetchResponse("/api/upload-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...input,
            contentType: CANONICAL_AUDIO_CONTENT_TYPE,
          }),
        });
        if (response.status === 401) {
          return yield* new UnauthorizedApiError({
            message: "Authentication failed. Please log in again.",
          });
        }
        if (!response.ok) {
          return yield* new ApiError({
            message: extractErrorMessage(body, "Upload initialization failed."),
            status: response.status,
          });
        }
        return yield* decodeUploadUrl(body).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                message: "Unexpected upload URL response.",
                status: response.status,
              }),
          ),
        );
      }),

      uploadAudioToR2: (uploadUrl: string, file: File) =>
        Stream.callback<number, ApiError>((queue) =>
          Effect.gen(function* () {
            const xhr = new XMLHttpRequest();
            let settled = false;

            const finish = (fn: () => void) => {
              if (settled) return;
              settled = true;
              fn();
            };

            yield* Effect.addFinalizer(() =>
              Effect.sync(() => {
                if (!settled) {
                  settled = true;
                  xhr.abort();
                }
              }),
            );

            xhr.upload.addEventListener("progress", (event: ProgressEvent) => {
              if (event.lengthComputable && event.total > 0) {
                const percent = Math.min(
                  100,
                  Math.max(0, Math.round((event.loaded / event.total) * 100)),
                );
                Queue.offerUnsafe(queue, percent);
              }
            });

            xhr.addEventListener("load", () => {
              if (xhr.status >= 200 && xhr.status < 300) {
                finish(() => {
                  Queue.offerUnsafe(queue, 100);
                  Queue.endUnsafe(queue);
                });
              } else {
                finish(() => {
                  Queue.failCauseUnsafe(
                    queue,
                    Cause.fail(
                      new ApiError({
                        message: `Audio upload failed (HTTP ${xhr.status}). Please try again.`,
                        status: xhr.status,
                      }),
                    ),
                  );
                });
              }
            });

            xhr.addEventListener("error", () => {
              finish(() => {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(
                    new ApiError({
                      message: "Audio upload failed. Please try again.",
                    }),
                  ),
                );
              });
            });

            xhr.addEventListener("timeout", () => {
              finish(() => {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(
                    new ApiError({
                      message: "Audio upload timed out. Please try again.",
                    }),
                  ),
                );
              });
            });

            xhr.addEventListener("abort", () => {
              finish(() => {
                Queue.failCauseUnsafe(
                  queue,
                  Cause.fail(
                    new ApiError({
                      message: "Audio upload was cancelled.",
                    }),
                  ),
                );
              });
            });

            xhr.open("PUT", uploadUrl);
            xhr.timeout = XHR_UPLOAD_TIMEOUT_MS;
            xhr.setRequestHeader("Content-Type", CANONICAL_AUDIO_CONTENT_TYPE);
            xhr.send(file);
          }),
        ),

      completeUpload: Effect.fn("SermonApi.completeUpload")(function* (
        input: UploadCompleteRequest,
      ) {
        const { response, body } = yield* fetchResponse(
          "/api/upload-complete",
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(input),
          },
        );
        if (response.status === 401) {
          return yield* new UnauthorizedApiError({
            message: "Authentication failed. Please log in again.",
          });
        }
        if (response.status === 409) {
          return yield* new ConflictApiError({
            message: extractErrorMessage(
              body,
              "Sermons changed while saving. Please try again.",
            ),
          });
        }
        if (!response.ok) {
          return yield* new ApiError({
            message: extractErrorMessage(body, "Failed to finalize upload."),
            status: response.status,
          });
        }
        return yield* decodeSermon(body).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                message: "Unexpected sermon response.",
                status: response.status,
              }),
          ),
        );
      }),

      updateSermon: Effect.fn("SermonApi.updateSermon")(function* (
        input: UpdateSermonRequest,
      ) {
        const { response, body } = yield* fetchResponse("/api/update", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(input),
        });
        if (response.status === 401) {
          return yield* new UnauthorizedApiError({
            message:
              "Your session has expired. Log in again on the Upload Sermon page, then retry saving.",
          });
        }
        if (response.status === 409) {
          return yield* new ConflictApiError({
            message: extractErrorMessage(
              body,
              "Sermons changed while saving. Please try again.",
            ),
          });
        }
        if (!response.ok) {
          return yield* new ApiError({
            message: extractErrorMessage(
              body,
              "Could not save the sermon. Please try again.",
            ),
            status: response.status,
          });
        }
        return yield* decodeSermon(body).pipe(
          Effect.mapError(
            () =>
              new ApiError({
                message: "Unexpected updated sermon response.",
                status: response.status,
              }),
          ),
        );
      }),

      deleteSermon: Effect.fn("SermonApi.deleteSermon")(function* (id: string) {
        const { response, body } = yield* fetchResponse("/api/delete", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id }),
        });
        if (response.status === 401) {
          return yield* new UnauthorizedApiError({
            message: "Your session has expired. Please log in again.",
          });
        }
        if (response.status === 409) {
          return yield* new ConflictApiError({
            message: extractErrorMessage(
              body,
              "Sermons changed while deleting. Please try again.",
            ),
          });
        }
        if (!response.ok) {
          return yield* new ApiError({
            message: extractErrorMessage(body, "Failed to delete sermon."),
            status: response.status,
          });
        }
      }),
    }),
  );

  static readonly testLayer = (
    service: SermonApiService,
  ): Layer.Layer<SermonApi> => Layer.succeed(SermonApi, service);
}
