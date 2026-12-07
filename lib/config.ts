import { Context, Effect, Layer, Redacted } from "effect";
import { isSafeHttpUrl, normalizePublicUrl } from "../shared/format.js";
import { AppConfigError } from "./errors.js";

export interface AppConfigShape {
  readonly adminPassword: Redacted.Redacted<string>;
  readonly adminSessionSecret: Redacted.Redacted<string>;
  readonly r2AccountId: string;
  readonly r2AccessKeyId: string;
  readonly r2SecretAccessKey: Redacted.Redacted<string>;
  readonly r2BucketName: string;
  readonly r2PublicUrl: string;
  readonly feedSelfUrl: string | null;
  readonly nodeEnv: string;
}

const DEFAULT_TEST_CONFIG: AppConfigShape = {
  adminPassword: Redacted.make("test-only-password"),
  adminSessionSecret: Redacted.make("test-only-session-secret"),
  r2AccountId: "test-account",
  r2AccessKeyId: "test-access-key",
  r2SecretAccessKey: Redacted.make("test-secret-key"),
  r2BucketName: "test-bucket",
  r2PublicUrl: "https://audio.example.test",
  feedSelfUrl: null,
  nodeEnv: "test",
};

export function readEnvConfig(
  env: NodeJS.ProcessEnv = process.env,
): AppConfigShape {
  const adminPasswordRaw = env.ADMIN_PASSWORD ?? "";
  const adminSessionSecretRaw =
    env.ADMIN_SESSION_SECRET || adminPasswordRaw || "";
  const feedSelfUrlRaw = env.FEED_SELF_URL?.trim() ?? "";

  return {
    adminPassword: Redacted.make(adminPasswordRaw),
    adminSessionSecret: Redacted.make(adminSessionSecretRaw),
    r2AccountId: (env.R2_ACCOUNT_ID ?? "").trim(),
    r2AccessKeyId: (env.R2_ACCESS_KEY_ID ?? "").trim(),
    r2SecretAccessKey: Redacted.make((env.R2_SECRET_ACCESS_KEY ?? "").trim()),
    r2BucketName: (env.R2_BUCKET_NAME ?? "").trim(),
    r2PublicUrl: normalizePublicUrl(env.R2_PUBLIC_URL ?? ""),
    feedSelfUrl:
      feedSelfUrlRaw && isSafeHttpUrl(feedSelfUrlRaw) ? feedSelfUrlRaw : null,
    nodeEnv: env.NODE_ENV ?? "development",
  };
}

export const validateR2Config = Effect.fnUntraced(function* (
  config: AppConfigShape,
): Effect.fn.Return<
  {
    readonly accountId: string;
    readonly accessKeyId: string;
    readonly secretAccessKey: string;
    readonly bucketName: string;
    readonly publicUrl: string;
  },
  AppConfigError
> {
  const missing: Array<string> = [];
  if (!config.r2AccountId) missing.push("R2_ACCOUNT_ID");
  if (!config.r2AccessKeyId) missing.push("R2_ACCESS_KEY_ID");
  if (!Redacted.value(config.r2SecretAccessKey)) {
    missing.push("R2_SECRET_ACCESS_KEY");
  }
  if (!config.r2BucketName) missing.push("R2_BUCKET_NAME");
  if (!config.r2PublicUrl) missing.push("R2_PUBLIC_URL");

  if (missing.length > 0) {
    return yield* new AppConfigError({
      message: `Missing required R2 configuration: ${missing.join(", ")}`,
    });
  }

  return {
    accountId: config.r2AccountId,
    accessKeyId: config.r2AccessKeyId,
    secretAccessKey: Redacted.value(config.r2SecretAccessKey),
    bucketName: config.r2BucketName,
    publicUrl: config.r2PublicUrl,
  };
});

export class AppConfig extends Context.Service<AppConfig, AppConfigShape>()(
  "sermon-manager/AppConfig",
) {
  static readonly layer: Layer.Layer<AppConfig> = Layer.sync(AppConfig, () =>
    readEnvConfig(process.env),
  );

  static readonly testLayer = (
    overrides: Partial<AppConfigShape> = {},
  ): Layer.Layer<AppConfig> =>
    Layer.succeed(AppConfig, {
      ...DEFAULT_TEST_CONFIG,
      ...overrides,
    });
}
