import { Schema } from "effect";

export class BadRequestError extends Schema.TaggedError<BadRequestError>()(
  "BadRequestError",
  {
    message: Schema.String,
  },
) {}

export class UnauthorizedError extends Schema.TaggedError<UnauthorizedError>()(
  "UnauthorizedError",
  {
    message: Schema.String,
  },
) {}

export class RateLimitedError extends Schema.TaggedError<RateLimitedError>()(
  "RateLimitedError",
  {
    message: Schema.String,
    retryAfterSeconds: Schema.Int,
  },
) {}

export class NotFoundError extends Schema.TaggedError<NotFoundError>()(
  "NotFoundError",
  {
    message: Schema.String,
  },
) {}

export class SermonsConflictError extends Schema.TaggedError<SermonsConflictError>()(
  "SermonsConflictError",
  {
    message: Schema.String,
  },
) {
  constructor(
    props: { readonly message: string } = {
      message: "Sermons changed while saving. Please try again.",
    },
  ) {
    super(props);
  }
}

export class AudioObjectNotFoundError extends Schema.TaggedError<AudioObjectNotFoundError>()(
  "AudioObjectNotFoundError",
  {
    key: Schema.String,
  },
) {}

export class AudioObjectMismatchError extends Schema.TaggedError<AudioObjectMismatchError>()(
  "AudioObjectMismatchError",
  {
    message: Schema.String,
  },
) {}

export class ServiceUnavailableError extends Schema.TaggedError<ServiceUnavailableError>()(
  "ServiceUnavailableError",
  {
    message: Schema.String,
  },
) {}

export class R2StorageError extends Schema.TaggedError<R2StorageError>()(
  "R2StorageError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    const detail =
      this.cause instanceof Error ? this.cause.message : String(this.cause);
    return `R2 ${this.operation} failed: ${detail}`;
  }
}

export class AppConfigError extends Schema.TaggedError<AppConfigError>()(
  "AppConfigError",
  {
    message: Schema.String,
  },
) {}

export type ApiHandlerError =
  | BadRequestError
  | UnauthorizedError
  | RateLimitedError
  | NotFoundError
  | SermonsConflictError
  | AudioObjectNotFoundError
  | AudioObjectMismatchError
  | ServiceUnavailableError
  | R2StorageError
  | AppConfigError;
