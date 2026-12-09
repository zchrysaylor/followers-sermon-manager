import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { Context, Effect, Layer, Predicate, Schema } from "effect";
import {
  PodcastMetaSchema,
  SermonSchema,
  type PodcastMeta,
  type Sermon,
  type SermonsData,
} from "../shared/schemas.js";
import { AppConfig, validateR2Config } from "./config.js";
import {
  AudioObjectNotFoundError,
  R2StorageError,
  SermonsConflictError,
  type AppConfigError,
} from "./errors.js";

export { SermonsConflictError } from "./errors.js";

export interface SermonsSnapshot {
  readonly sermons: Array<Sermon>;
  readonly etag: string | null;
}

export interface AudioObjectMetadata {
  readonly contentLength: number | undefined;
  readonly contentType: string | undefined;
}

export interface R2StorageService {
  readonly publicUrl: string;
  readonly getSermons: () => Effect.Effect<Array<Sermon>, R2StorageError>;
  readonly getSermonsSnapshot: () => Effect.Effect<
    SermonsSnapshot,
    R2StorageError
  >;
  readonly putSermons: (
    sermons: ReadonlyArray<Sermon>,
    etag: string | null,
  ) => Effect.Effect<void, SermonsConflictError | R2StorageError>;
  readonly headAudioObject: (
    key: string,
  ) => Effect.Effect<
    AudioObjectMetadata,
    AudioObjectNotFoundError | R2StorageError
  >;
  readonly createPresignedUploadUrl: (
    key: string,
    contentType: string,
    expiresInSeconds?: number,
  ) => Effect.Effect<string, R2StorageError>;
  readonly deleteAudio: (key: string) => Effect.Effect<void, R2StorageError>;
  readonly getPodcastMeta: () => Effect.Effect<
    PodcastMeta | null,
    R2StorageError
  >;
}

const decodeSermonOption = Schema.decodeUnknownOption(SermonSchema);
const decodePodcastMeta = Schema.decodeUnknownEffect(PodcastMetaSchema);

function getAwsErrorMeta(error: unknown): {
  readonly name: string | undefined;
  readonly statusCode: number | undefined;
} {
  if (!Predicate.isObject(error)) {
    return { name: undefined, statusCode: undefined };
  }
  const record = error as {
    name?: unknown;
    $metadata?: { httpStatusCode?: unknown };
  };
  return {
    name: typeof record.name === "string" ? record.name : undefined,
    statusCode:
      typeof record.$metadata?.httpStatusCode === "number"
        ? record.$metadata.httpStatusCode
        : undefined,
  };
}

function isNotFoundAwsError(error: unknown): boolean {
  const { name, statusCode } = getAwsErrorMeta(error);
  return statusCode === 404 || name === "NotFound" || name === "NoSuchKey";
}

function isPreconditionFailedAwsError(error: unknown): boolean {
  const { name, statusCode } = getAwsErrorMeta(error);
  return (
    statusCode === 412 ||
    statusCode === 409 ||
    name === "PreconditionFailed" ||
    name === "ConditionalRequestConflict"
  );
}

function normalizeLegacySermonEntry(raw: unknown): unknown {
  if (!Predicate.isObject(raw) || Array.isArray(raw)) {
    return raw;
  }
  const entry = raw as Record<string, unknown>;
  if (!("keywords" in entry)) {
    return entry;
  }
  if (entry.keywords === null || entry.keywords === undefined) {
    const { keywords: _omitted, ...rest } = entry;
    return rest;
  }
  if (Array.isArray(entry.keywords)) {
    return {
      ...entry,
      keywords: entry.keywords.filter(
        (tag): tag is string => typeof tag === "string",
      ),
    };
  }
  const { keywords: _invalid, ...rest } = entry;
  return rest;
}

export function makeR2StorageService(options: {
  readonly client: S3Client;
  readonly getBucket: () => string;
  readonly getPublicUrl: () => string;
}): R2StorageService {
  const { client, getBucket, getPublicUrl } = options;

  const readSermonsRaw = Effect.fnUntraced(function* (
    operation: string,
    allowPartialOnCorrupt: boolean,
  ): Effect.fn.Return<SermonsSnapshot, R2StorageError> {
    const response = yield* Effect.tryPromise({
      try: () =>
        client.send(
          new GetObjectCommand({
            Bucket: getBucket(),
            Key: "sermons.json",
          }),
        ),
      catch: (cause) => cause,
    }).pipe(
      Effect.catch((cause) =>
        isNotFoundAwsError(cause)
          ? Effect.succeed(null)
          : Effect.fail(
              new R2StorageError({
                operation,
                cause,
              }),
            ),
      ),
    );

    if (response === null) {
      return { sermons: [], etag: null };
    }

    if (!response.ETag) {
      return yield* new R2StorageError({
        operation,
        cause: new Error("Missing sermons ETag"),
      });
    }

    const body = yield* Effect.tryPromise({
      try: async () => (await response.Body?.transformToString()) ?? "",
      catch: (cause) =>
        new R2StorageError({
          operation: `${operation}.readBody`,
          cause,
        }),
    });

    if (!body) {
      return { sermons: [], etag: response.ETag };
    }

    const parsedJson = yield* Effect.try({
      try: () => JSON.parse(body) as unknown,
      catch: (cause) =>
        new R2StorageError({
          operation: `${operation}.parseJson`,
          cause,
        }),
    });

    if (!Predicate.isObject(parsedJson) || Array.isArray(parsedJson)) {
      return yield* new R2StorageError({
        operation: `${operation}.decode`,
        cause: new Error("sermons.json root must be an object"),
      });
    }

    const rawSermons = (parsedJson as { sermons?: unknown }).sermons;
    if (rawSermons === undefined || rawSermons === null) {
      return { sermons: [], etag: response.ETag };
    }
    if (!Array.isArray(rawSermons)) {
      return yield* new R2StorageError({
        operation: `${operation}.decode`,
        cause: new Error("sermons.json sermons field must be an array"),
      });
    }

    const sermons: Array<Sermon> = [];
    let skippedCount = 0;
    for (const entry of rawSermons) {
      const normalized = normalizeLegacySermonEntry(entry);
      const decoded = decodeSermonOption(normalized);
      if (decoded._tag === "Some") {
        // Preserve any unknown extra properties on legacy records so writes
        // never silently strip fields added outside this schema.
        const preserved =
          Predicate.isObject(normalized) && !Array.isArray(normalized)
            ? ({
                ...(normalized as Record<string, unknown>),
                ...decoded.value,
              } as Sermon)
            : decoded.value;
        sermons.push(preserved);
      } else {
        skippedCount += 1;
      }
    }

    if (skippedCount > 0) {
      if (!allowPartialOnCorrupt) {
        return yield* new R2StorageError({
          operation: `${operation}.decode`,
          cause: new Error(
            `Refusing write snapshot: ${skippedCount} sermon record(s) in sermons.json failed validation`,
          ),
        });
      }
      yield* Effect.logWarning(
        `Skipped ${skippedCount} invalid sermon record(s) in sermons.json`,
      );
    }

    return { sermons, etag: response.ETag };
  });

  const getSermonsSnapshotEffect = Effect.fn("R2Storage.getSermonsSnapshot")(
    function* (): Effect.fn.Return<SermonsSnapshot, R2StorageError> {
      return yield* readSermonsRaw("getSermonsSnapshot", false);
    },
  );

  const getSermonsEffect = Effect.fn("R2Storage.getSermons")(function* () {
    const snapshot = yield* readSermonsRaw("getSermons", true);
    return snapshot.sermons;
  });

  const putSermonsEffect = Effect.fn("R2Storage.putSermons")(function* (
    sermons: ReadonlyArray<Sermon>,
    etag: string | null,
  ): Effect.fn.Return<void, SermonsConflictError | R2StorageError> {
    const data: SermonsData = { sermons };
    const command = new PutObjectCommand({
      Bucket: getBucket(),
      Key: "sermons.json",
      Body: JSON.stringify(data, null, 2),
      ContentType: "application/json",
      ...(etag === null ? { IfNoneMatch: "*" } : { IfMatch: etag }),
    });

    yield* Effect.tryPromise({
      try: () => client.send(command),
      catch: (cause) =>
        isPreconditionFailedAwsError(cause)
          ? new SermonsConflictError()
          : new R2StorageError({ operation: "putSermons", cause }),
    });
  });

  const headAudioObjectEffect = Effect.fn("R2Storage.headAudioObject")(
    function* (
      key: string,
    ): Effect.fn.Return<
      AudioObjectMetadata,
      AudioObjectNotFoundError | R2StorageError
    > {
      const response = yield* Effect.tryPromise({
        try: () =>
          client.send(
            new HeadObjectCommand({
              Bucket: getBucket(),
              Key: key,
            }),
          ),
        catch: (cause) =>
          isNotFoundAwsError(cause)
            ? new AudioObjectNotFoundError({ key })
            : new R2StorageError({ operation: "headAudioObject", cause }),
      });

      return {
        contentLength: response.ContentLength,
        contentType: response.ContentType,
      };
    },
  );

  const createPresignedUploadUrlEffect = Effect.fn(
    "R2Storage.createPresignedUploadUrl",
  )(function* (
    key: string,
    contentType: string,
    expiresInSeconds: number = 10 * 60,
  ): Effect.fn.Return<string, R2StorageError> {
    const command = new PutObjectCommand({
      Bucket: getBucket(),
      Key: key,
      ContentType: contentType,
    });
    return yield* Effect.tryPromise({
      try: () => getSignedUrl(client, command, { expiresIn: expiresInSeconds }),
      catch: (cause) =>
        new R2StorageError({ operation: "createPresignedUploadUrl", cause }),
    });
  });

  const deleteAudioEffect = Effect.fn("R2Storage.deleteAudio")(function* (
    key: string,
  ): Effect.fn.Return<void, R2StorageError> {
    yield* Effect.tryPromise({
      try: () =>
        client.send(
          new DeleteObjectCommand({
            Bucket: getBucket(),
            Key: key,
          }),
        ),
      catch: (cause) => new R2StorageError({ operation: "deleteAudio", cause }),
    });
  });

  const getPodcastMetaEffect = Effect.fn("R2Storage.getPodcastMeta")(
    function* (): Effect.fn.Return<PodcastMeta | null, R2StorageError> {
      const response = yield* Effect.tryPromise({
        try: () =>
          client.send(
            new GetObjectCommand({
              Bucket: getBucket(),
              Key: "podcastMeta.json",
            }),
          ),
        catch: (cause) => cause,
      }).pipe(
        Effect.catch((cause) =>
          isNotFoundAwsError(cause)
            ? Effect.succeed(null)
            : Effect.fail(
                new R2StorageError({
                  operation: "getPodcastMeta",
                  cause,
                }),
              ),
        ),
      );

      if (response === null) {
        return null;
      }

      const body = yield* Effect.tryPromise({
        try: async () => (await response.Body?.transformToString()) ?? "",
        catch: (cause) =>
          new R2StorageError({
            operation: "getPodcastMeta.readBody",
            cause,
          }),
      });

      if (!body) {
        return null;
      }

      const parsedJson = yield* Effect.try({
        try: () => JSON.parse(body) as unknown,
        catch: (cause) =>
          new R2StorageError({
            operation: "getPodcastMeta.parseJson",
            cause,
          }),
      });

      return yield* decodePodcastMeta(parsedJson).pipe(
        Effect.mapError(
          (cause) =>
            new R2StorageError({
              operation: "getPodcastMeta.decode",
              cause,
            }),
        ),
      );
    },
  );

  return {
    get publicUrl() {
      return getPublicUrl();
    },
    getSermons: getSermonsEffect,
    getSermonsSnapshot: getSermonsSnapshotEffect,
    putSermons: putSermonsEffect,
    headAudioObject: headAudioObjectEffect,
    createPresignedUploadUrl: createPresignedUploadUrlEffect,
    deleteAudio: deleteAudioEffect,
    getPodcastMeta: getPodcastMetaEffect,
  };
}

export class R2Storage extends Context.Service<R2Storage, R2StorageService>()(
  "sermon-manager/R2Storage",
) {
  static readonly layer: Layer.Layer<R2Storage, AppConfigError, AppConfig> =
    Layer.effect(
      R2Storage,
      Effect.gen(function* () {
        const config = yield* AppConfig;
        const validated = yield* validateR2Config(config);
        const client = new S3Client({
          region: "auto",
          endpoint: `https://${validated.accountId}.r2.cloudflarestorage.com`,
          credentials: {
            accessKeyId: validated.accessKeyId,
            secretAccessKey: validated.secretAccessKey,
          },
        });
        return R2Storage.of(
          makeR2StorageService({
            client,
            getBucket: () => validated.bucketName,
            getPublicUrl: () => validated.publicUrl,
          }),
        );
      }),
    );

  static readonly testLayer = (
    service: R2StorageService,
  ): Layer.Layer<R2Storage> => Layer.succeed(R2Storage, service);
}
