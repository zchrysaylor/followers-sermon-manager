const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { Cause, Effect, Exit, Layer, Logger, Redacted } = require("effect");
const { TestClock } = require("effect/testing");

const {
  AuthService,
  RATE_LIMIT_MAX_FAILURES,
  SESSION_TTL_SECONDS,
  authenticatePassword,
  authenticateRequest,
  createSessionToken,
  getClientIp,
  parseCookies,
  resetRateLimits,
  setSessionCookie,
  verifySessionToken,
} = require("../dist/lib/auth.js");
const { AppConfig, validateR2Config } = require("../dist/lib/config.js");
const {
  BadRequestError,
  NotFoundError,
  R2StorageError,
  SermonsConflictError,
  ServiceUnavailableError,
} = require("../dist/lib/errors.js");
const {
  AppLiveLayer,
  parseJsonBody,
  resolveFeedSelfUrl,
  runVercelHandler,
} = require("../dist/lib/http.js");
const {
  formatRedactedLogEvent,
  redactString,
  sanitizeForLog,
} = require("../dist/lib/logger.js");
const { R2Storage, makeR2StorageService } = require("../dist/lib/r2.js");
const {
  escapeXml,
  formatRfc2822,
  generateRssFeed,
} = require("../dist/lib/rss.js");

function makeMockRes() {
  return {
    statusCode: 200,
    headers: {},
    headersSent: false,
    body: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    setHeader(name, value) {
      this.headers[name] = value;
      return this;
    },
    json(value) {
      this.body = value;
      this.headersSent = true;
      return this;
    },
    send(value) {
      this.body = value;
      this.headersSent = true;
      return this;
    },
    end() {
      this.headersSent = true;
      return this;
    },
  };
}

beforeEach(() => {
  process.env.ADMIN_PASSWORD = "super-secret-password";
  process.env.ADMIN_SESSION_SECRET = "separate-signing-secret";
  process.env.R2_ACCOUNT_ID = "test-account";
  process.env.R2_ACCESS_KEY_ID = "test-access-key";
  process.env.R2_SECRET_ACCESS_KEY = "test-secret-key";
  process.env.R2_BUCKET_NAME = "test-bucket";
  process.env.R2_PUBLIC_URL = "https://audio.example.test/";
  resetRateLimits();
});

test("logger redacts sensitive keys, tokens, cookies, presigned URLs, Redacted values, annotations, and causes", () => {
  const circular = { token: "tok_123", ok: "visible" };
  circular.self = circular;

  const sanitized = sanitizeForLog({
    authorization: "Bearer top-secret",
    cookie: "sm_admin=abc.def",
    "set-cookie": "sm_admin=xyz; HttpOnly",
    password: "pw",
    nested: {
      adminSecret: "shh",
      accessKeyId: "AKIA123",
      secretAccessKey: "SECRET123",
      safe: "hello",
    },
    redactedField: Redacted.make("never-print"),
    circular,
    err: new Error(
      "Failed with Bearer leak123 and sm_admin=cookieval and https://r2.test/a.mp3?X-Amz-Signature=sig999&X-Amz-Credential=cred888",
    ),
  });

  assert.equal(sanitized.authorization, "[REDACTED]");
  assert.equal(sanitized.cookie, "[REDACTED]");
  assert.equal(sanitized["set-cookie"], "[REDACTED]");
  assert.equal(sanitized.password, "[REDACTED]");
  assert.equal(sanitized.nested.adminSecret, "[REDACTED]");
  assert.equal(sanitized.nested.accessKeyId, "[REDACTED]");
  assert.equal(sanitized.nested.secretAccessKey, "[REDACTED]");
  assert.equal(sanitized.nested.safe, "hello");
  assert.equal(sanitized.redactedField, "[REDACTED]");
  assert.equal(sanitized.circular.token, "[REDACTED]");
  assert.equal(sanitized.circular.self, "[Circular]");
  assert.doesNotMatch(
    sanitized.err.message,
    /leak123|cookieval|sig999|cred888/,
  );
  assert.match(sanitized.err.message, /Bearer \[REDACTED\]/);
  assert.match(sanitized.err.message, /sm_admin=\[REDACTED\]/);
  assert.match(sanitized.err.message, /X-Amz-Signature=\[REDACTED\]/);
  assert.match(sanitized.err.message, /X-Amz-Credential=\[REDACTED\]/);

  assert.equal(
    redactString(
      'Basic dXNlcjpwYXNz Bearer abc123 {"password":"p1","secret":"s1"}',
    ),
    'Basic [REDACTED] Bearer [REDACTED] {"password":"[REDACTED]","secret":"[REDACTED]"}',
  );

  // Nested sensitive annotations and Defect Cause redaction
  const lines = [];
  const captureLogger = Logger.make((options) => {
    lines.push(formatRedactedLogEvent(options));
  });
  const defectCause = Cause.die({
    headers: { cookie: "other_cookie=secret_cookie_val" },
    presigned:
      "https://r2.test/sermons/a.mp3?X-Amz-Signature=deadbeef&X-Amz-Credential=key123",
  });
  Effect.runSync(
    Effect.logError("auth check", defectCause).pipe(
      Effect.annotateLogs({
        authorization: "Bearer secret-val",
        nested: { password: "nested-password", ok: "keep" },
        route: "/api/login",
      }),
      Effect.provide(Logger.layer([captureLogger])),
    ),
  );
  assert.equal(lines.length, 1);
  assert.doesNotMatch(
    lines[0],
    /secret-val|nested-password|secret_cookie_val|deadbeef|key123/,
  );
  assert.match(lines[0], /"authorization":"\[REDACTED\]"/);
  assert.match(lines[0], /"password":"\[REDACTED\]"/);
  assert.match(lines[0], /"cookie":"\[REDACTED\]"/);
  assert.match(lines[0], /X-Amz-Signature=\[REDACTED\]/);
  assert.match(lines[0], /"route":"\/api\/login"/);
});

test("auth rate limiter checks lockout BEFORE password or Bearer verification (both paths)", () => {
  const req = { headers: { "x-real-ip": "203.0.113.10" } };

  for (let i = 1; i < RATE_LIMIT_MAX_FAILURES; i++) {
    const res = authenticatePassword(req, "wrong");
    assert.equal(res.ok, false);
    assert.equal(res.status, 401);
  }

  // 10th failure triggers 429 lockout
  const tenth = authenticatePassword(req, "wrong");
  assert.equal(tenth.ok, false);
  assert.equal(tenth.status, 429);
  assert.ok(tenth.retryAfterSeconds >= 1);

  // Subsequent attempt with the CORRECT password must STILL be blocked with 429
  const correctWhileLocked = authenticatePassword(req, "super-secret-password");
  assert.equal(correctWhileLocked.ok, false);
  assert.equal(correctWhileLocked.status, 429);

  // Subsequent attempt with the CORRECT Bearer token must STILL be blocked with 429
  const bearerWhileLocked = authenticateRequest({
    headers: {
      "x-real-ip": "203.0.113.10",
      authorization: "Bearer super-secret-password",
    },
  });
  assert.equal(bearerWhileLocked.ok, false);
  assert.equal(bearerWhileLocked.status, 429);

  // Lockout reached purely via Bearer path on a second IP
  const ip2 = "203.0.113.20";
  for (let i = 1; i < RATE_LIMIT_MAX_FAILURES; i++) {
    const r = authenticateRequest({
      headers: { "x-real-ip": ip2, authorization: "Bearer wrong" },
    });
    assert.equal(r.status, 401);
  }
  const bearerTenth = authenticateRequest({
    headers: { "x-real-ip": ip2, authorization: "Bearer wrong" },
  });
  assert.equal(bearerTenth.status, 429);

  const bearerValidAfterLockout = authenticateRequest({
    headers: {
      "x-real-ip": ip2,
      authorization: "Bearer super-secret-password",
    },
  });
  assert.equal(bearerValidAfterLockout.status, 429);

  // A third IP is unaffected
  const otherIp = authenticatePassword(
    { headers: { "x-real-ip": "203.0.113.11" } },
    "super-secret-password",
  );
  assert.equal(otherIp.ok, true);
});

test("auth rate limit lockout expires cleanly via Effect Clock", async () => {
  const testLayer = Layer.mergeAll(
    TestClock.layer(),
    AuthService.layer.pipe(
      Layer.provide(
        AppConfig.testLayer({
          adminPassword: Redacted.make("pw-clock"),
          adminSessionSecret: Redacted.make("sig-clock"),
        }),
      ),
    ),
  );

  const req = { headers: { "x-real-ip": "198.51.100.7" } };

  const program = Effect.gen(function* () {
    const auth = yield* AuthService;
    for (let i = 0; i < RATE_LIMIT_MAX_FAILURES; i++) {
      yield* Effect.exit(auth.authenticatePassword(req, "wrong"));
    }

    const locked = yield* Effect.exit(
      auth.authenticatePassword(req, "pw-clock"),
    );
    assert.equal(Exit.isFailure(locked), true);

    yield* TestClock.adjust("16 minutes");

    const unlocked = yield* Effect.exit(
      auth.authenticatePassword(req, "pw-clock"),
    );
    assert.equal(Exit.isSuccess(unlocked), true);
  });

  await Effect.runPromise(program.pipe(Effect.provide(testLayer)));
});

test("getClientIp prefers x-real-ip and x-vercel-forwarded-for over x-forwarded-for", () => {
  assert.equal(
    getClientIp({
      headers: {
        "x-real-ip": "198.51.100.1",
        "x-vercel-forwarded-for": "198.51.100.2",
        "x-forwarded-for": "1.1.1.1, 2.2.2.2",
      },
      socket: { remoteAddress: "127.0.0.1" },
    }),
    "198.51.100.1",
  );
  assert.equal(
    getClientIp({
      headers: {
        "x-vercel-forwarded-for": "198.51.100.2, 198.51.100.3",
        "x-forwarded-for": "1.1.1.1",
      },
      socket: { remoteAddress: "127.0.0.1" },
    }),
    "198.51.100.2",
  );
  assert.equal(
    getClientIp({
      headers: { "x-forwarded-for": "1.1.1.1" },
      socket: { remoteAddress: "127.0.0.1" },
    }),
    "127.0.0.1",
  );
  assert.equal(
    getClientIp({
      headers: { "x-forwarded-for": "198.51.100.9, 10.0.0.1" },
    }),
    "198.51.100.9",
  );
});

test("malformed cookies and __proto__ cookie names do not crash, and x-forwarded-proto comma lists set Secure", () => {
  const cookies = parseCookies({
    headers: { cookie: "bad=%; __proto__=polluted; ok=hello%20world" },
  });
  assert.equal(Object.getPrototypeOf(cookies), null);
  assert.equal(cookies.bad, "%");
  assert.equal(cookies.ok, "hello world");

  // Comma-separated x-forwarded-proto still sets Secure flag
  const res = makeMockRes();
  setSessionCookie({ headers: { "x-forwarded-proto": "https, http" } }, res);
  assert.match(res.headers["Set-Cookie"], /; Secure/);
  const validPair = res.headers["Set-Cookie"].split(";")[0];

  // Malformed unrelated cookie alongside valid session cookie still authenticates
  assert.equal(
    authenticateRequest({ headers: { cookie: `x=%; ${validPair}` } }).ok,
    true,
  );

  // Stale or malformed sm_admin cookie fails closed with 401 even alongside valid Bearer
  for (const cookie of ["sm_admin=%E0%A4%A", "sm_admin=stale.token"]) {
    const result = authenticateRequest({
      headers: {
        cookie,
        authorization: "Bearer super-secret-password",
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, 401);
  }
});

test("session token verifies expiry, future iat, and fails closed on missing/mismatched secrets", () => {
  const now = 1_700_000_000_000;
  const token = createSessionToken("secret-a", now);
  assert.equal(verifySessionToken(token, "secret-a", now + 1000), true);
  assert.equal(verifySessionToken(token, "secret-b", now + 1000), false);
  assert.equal(verifySessionToken(token, "", now + 1000), false);
  assert.equal(verifySessionToken(token, "secret-a", now - 120_000), false);
  assert.equal(
    verifySessionToken(
      token,
      "secret-a",
      now + (SESSION_TTL_SECONDS + 1) * 1000,
    ),
    false,
  );
});

test("validateR2Config and R2Storage.layer fail with AppConfigError when R2 env is missing", async () => {
  const exit = Effect.runSyncExit(
    validateR2Config({
      adminPassword: Redacted.make("pw"),
      adminSessionSecret: Redacted.make("sig"),
      r2AccountId: "",
      r2AccessKeyId: "",
      r2SecretAccessKey: Redacted.make(""),
      r2BucketName: "",
      r2PublicUrl: "",
      feedSelfUrl: null,
      nodeEnv: "test",
    }),
  );
  assert.equal(Exit.isFailure(exit), true);

  const layerExit = await Effect.runPromiseExit(
    Effect.gen(function* () {
      yield* R2Storage;
    }).pipe(
      Effect.provide(
        R2Storage.layer.pipe(
          Layer.provide(
            AppConfig.testLayer({ r2AccountId: "", r2BucketName: "" }),
          ),
        ),
      ),
    ),
  );
  assert.equal(Exit.isFailure(layerExit), true);
  assert.equal(
    Cause.findErrorOption(layerExit.cause).value?._tag,
    "AppConfigError",
  );
});

test("RSS feed escapes XML/control chars, omits empty keywords, pads RFC 2822 day, and sets episodic type", () => {
  assert.equal(escapeXml("ok\x00\x08\x0B\x1F\t\n<tag>"), "ok\t\n&lt;tag&gt;");
  assert.equal(
    formatRfc2822("2026-02-09T00:00:00.000Z"),
    "Mon, 09 Feb 2026 00:00:00 GMT",
  );
  assert.equal(formatRfc2822("not-a-date"), null);

  const xml = generateRssFeed(
    [
      {
        id: "id<&>\"'",
        title: "Sermon\x00 1",
        description: "Desc 1",
        speaker: "Pastor",
        date: "2026-02-09",
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 1000,
        durationSeconds: 300,
        createdAt: "2026-02-09T12:00:00.000Z",
        keywords: [],
      },
      {
        id: "id-bad-date",
        title: "Sermon 2",
        description: "Desc 2",
        speaker: "Pastor",
        date: "invalid-date",
        audioUrl: "https://audio.example.test/sermons/b.mp3",
        audioFileSize: 2000,
        durationSeconds: 400,
        createdAt: "2026-03-05T08:09:10.000Z",
        keywords: ["acts", "grace"],
      },
    ],
    {
      title: "Podcast",
      description: "Desc",
      link: "https://example.test",
      language: "en-US<tag>",
      author: "Church",
      email: "church@example.test",
      imageUrl: "https://example.test/cover.jpg",
      category: "Religion",
      subcategory: "Christianity",
    },
    "https://custom.example.test/api/feed",
  );

  assert.match(xml, /<itunes:type>episodic<\/itunes:type>/);
  assert.match(xml, /<title>Sermon 1<\/title>/);
  assert.match(xml, /<language>en-US&lt;tag&gt;<\/language>/);
  assert.match(
    xml,
    /<guid isPermaLink="false">id&lt;&amp;&gt;&quot;&apos;<\/guid>/,
  );
  assert.match(xml, /<pubDate>Mon, 09 Feb 2026 00:00:00 GMT<\/pubDate>/);
  assert.match(xml, /<pubDate>Thu, 05 Mar 2026 08:09:10 GMT<\/pubDate>/);
  assert.doesNotMatch(xml, /<itunes:keywords><\/itunes:keywords>/);
  assert.match(xml, /<itunes:keywords>acts,grace<\/itunes:keywords>/);
  assert.match(
    xml,
    /<atom:link href="https:\/\/custom\.example\.test\/api\/feed" rel="self" type="application\/rss\+xml"\/>/,
  );
});

test("R2Storage decodes legacy sermons.json resiliently and maps AWS errors to typed Effect errors", async () => {
  let sermonsPayload = null;
  const mockClient = {
    async send(command) {
      const name = command.constructor.name;
      if (name === "GetObjectCommand" && command.input.Key === "sermons.json") {
        if (sermonsPayload === null) {
          throw Object.assign(new Error("Missing"), { name: "NoSuchKey" });
        }
        return {
          ETag: '"v2"',
          Body: {
            transformToString: async () => JSON.stringify(sermonsPayload),
          },
        };
      }
      if (
        name === "GetObjectCommand" &&
        command.input.Key === "podcastMeta.json"
      ) {
        return {
          Body: {
            transformToString: async () => JSON.stringify({ invalid: true }),
          },
        };
      }
      if (name === "PutObjectCommand") {
        throw Object.assign(new Error("Conflict"), {
          name: "ConditionalRequestConflict",
          $metadata: { httpStatusCode: 409 },
        });
      }
      if (name === "HeadObjectCommand") {
        throw Object.assign(new Error("NotFound"), {
          name: "NotFound",
          $metadata: { httpStatusCode: 404 },
        });
      }
      return {};
    },
  };

  const service = makeR2StorageService({
    client: mockClient,
    getBucket: () => "bucket",
    getPublicUrl: () => "https://audio.example.test",
  });

  // NoSuchKey -> empty snapshot
  assert.deepEqual(await Effect.runPromise(service.getSermonsSnapshot()), {
    sermons: [],
    etag: null,
  });

  // Missing `sermons` property -> empty list instead of 500
  sermonsPayload = {};
  assert.deepEqual(await Effect.runPromise(service.getSermonsSnapshot()), {
    sermons: [],
    etag: '"v2"',
  });

  // Mixed legacy records: null keywords normalized, non-string keywords filtered,
  // extra unknown properties preserved; read-only getSermons skips corrupt entry
  // while write-side getSermonsSnapshot refuses to drop corrupt records!
  sermonsPayload = {
    sermons: [
      {
        id: "valid-1",
        title: "Sermon 1",
        description: "Desc 1",
        speaker: "Pastor",
        date: "2026-02-09",
        audioUrl: "https://audio.example.test/sermons/a.mp3",
        audioFileSize: 1000,
        durationSeconds: 300,
        createdAt: "2026-02-09T00:00:00.000Z",
        keywords: null,
        legacyExtraField: "keep-me",
      },
      {
        id: "valid-2",
        title: "Sermon 2",
        description: "Desc 2",
        speaker: "Pastor",
        date: "2026-02-10",
        audioUrl: "https://audio.example.test/sermons/b.mp3",
        audioFileSize: 2000,
        durationSeconds: 400,
        createdAt: "2026-02-10T00:00:00.000Z",
        keywords: ["acts", 42, null, "grace"],
      },
      { id: "corrupt-missing-fields" },
    ],
  };
  const readOnlyList = await Effect.runPromise(service.getSermons());
  assert.equal(readOnlyList.length, 2);
  assert.equal(readOnlyList[0].keywords, undefined);
  assert.equal(readOnlyList[0].legacyExtraField, "keep-me");
  assert.deepEqual(readOnlyList[1].keywords, ["acts", "grace"]);

  // Write snapshot refuses to proceed when corrupt records would otherwise be dropped
  const corruptSnapshotExit = await Effect.runPromiseExit(
    service.getSermonsSnapshot(),
  );
  assert.equal(Exit.isFailure(corruptSnapshotExit), true);
  assert.equal(
    Cause.findErrorOption(corruptSnapshotExit.cause).value?._tag,
    "R2StorageError",
  );

  // Without corrupt records, write snapshot succeeds and preserves extra fields
  sermonsPayload = { sermons: sermonsPayload.sermons.slice(0, 2) };
  const cleanSnapshot = await Effect.runPromise(service.getSermonsSnapshot());
  assert.equal(cleanSnapshot.sermons.length, 2);
  assert.equal(cleanSnapshot.sermons[0].legacyExtraField, "keep-me");

  // 409 ConditionalRequestConflict -> SermonsConflictError
  const conflictExit = await Effect.runPromiseExit(
    service.putSermons([], '"1"'),
  );
  assert.equal(Exit.isFailure(conflictExit), true);
  assert.equal(
    Cause.findErrorOption(conflictExit.cause).value instanceof
      SermonsConflictError,
    true,
  );

  // HeadObject 404 -> AudioObjectNotFoundError
  const headExit = await Effect.runPromiseExit(
    service.headAudioObject("sermons/missing.mp3"),
  );
  assert.equal(Exit.isFailure(headExit), true);
  assert.equal(
    Cause.findErrorOption(headExit.cause).value?._tag,
    "AudioObjectNotFoundError",
  );

  // Invalid podcastMeta.json -> R2StorageError
  const metaExit = await Effect.runPromiseExit(service.getPodcastMeta());
  assert.equal(Exit.isFailure(metaExit), true);
  assert.equal(
    Cause.findErrorOption(metaExit.cause).value?._tag,
    "R2StorageError",
  );
});

test("parseJsonBody rejects Buffer bodies and runVercelHandler hides 500 details", async () => {
  const bufExit = Effect.runSyncExit(
    parseJsonBody({ body: Buffer.from('{"a":1}') }),
  );
  assert.equal(Exit.isFailure(bufExit), true);

  const res405 = makeMockRes();
  await runVercelHandler(
    { method: "POST", headers: {} },
    res405,
    { route: "/api/test", methods: ["GET", "HEAD"], noStore: true },
    Effect.void,
    AppLiveLayer,
  );
  assert.equal(res405.statusCode, 405);
  assert.equal(res405.headers.Allow, "GET, HEAD");
  assert.equal(res405.headers["Cache-Control"], "no-store");

  const res400 = makeMockRes();
  await runVercelHandler(
    { method: "GET", headers: {} },
    res400,
    { route: "/api/test", methods: ["GET"] },
    Effect.fail(new BadRequestError({ message: "Bad input" })),
    AppLiveLayer,
  );
  assert.equal(res400.statusCode, 400);
  assert.deepEqual(res400.body, { error: "Bad input" });

  const res404 = makeMockRes();
  await runVercelHandler(
    { method: "GET", headers: {} },
    res404,
    { route: "/api/test", methods: ["GET"] },
    Effect.fail(new NotFoundError({ message: "Missing" })),
    AppLiveLayer,
  );
  assert.equal(res404.statusCode, 404);

  const res503 = makeMockRes();
  await runVercelHandler(
    { method: "GET", headers: {} },
    res503,
    { route: "/api/test", methods: ["GET"] },
    Effect.fail(new ServiceUnavailableError({ message: "Not configured" })),
    AppLiveLayer,
  );
  assert.equal(res503.statusCode, 503);

  const res500 = makeMockRes();
  await runVercelHandler(
    { method: "GET", headers: {} },
    res500,
    { route: "/api/test", methods: ["GET"] },
    Effect.fail(
      new R2StorageError({
        operation: "getSermons",
        cause: new Error("secret internal credentials details"),
      }),
    ),
    AppLiveLayer,
  );
  assert.equal(res500.statusCode, 500);
  assert.deepEqual(res500.body, { error: "Internal server error" });
  assert.equal("details" in res500.body, false);
});

test("resolveFeedSelfUrl uses configured URL, validates host header, and rejects injection", () => {
  assert.equal(
    resolveFeedSelfUrl(
      { headers: { host: "evil.example" } },
      "https://pod.church.org/api/feed",
    ),
    "https://pod.church.org/api/feed",
  );
  assert.equal(
    resolveFeedSelfUrl(
      {
        headers: {
          "x-forwarded-host": "sermons.church.org",
          "x-forwarded-proto": "https",
        },
      },
      null,
    ),
    "https://sermons.church.org/api/feed",
  );
  assert.equal(
    resolveFeedSelfUrl(
      { headers: { host: "evil.example/../../bad\r\nX-Inject: 1" } },
      null,
    ),
    "https://followers-sermon-manager.vercel.app/api/feed",
  );
});
