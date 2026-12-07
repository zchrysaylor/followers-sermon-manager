const assert = require("node:assert/strict");
const { test, beforeEach } = require("node:test");
const { Effect, Layer, Redacted } = require("effect");

const { AuthService, resetRateLimits } = require("../dist/lib/auth.js");
const { AppConfig } = require("../dist/lib/config.js");
const { RedactingLoggerLayer } = require("../dist/lib/logger.js");
const { R2Storage } = require("../dist/lib/r2.js");
const {
  AudioObjectNotFoundError,
  R2StorageError,
  SermonsConflictError,
} = require("../dist/lib/errors.js");
const { createLoginHandler } = require("../dist/api/login.js");
const { createLogoutHandler } = require("../dist/api/logout.js");
const { createSessionHandler } = require("../dist/api/session.js");
const { createUploadUrlHandler } = require("../dist/api/upload-url.js");
const {
  createUploadCompleteHandler,
} = require("../dist/api/upload-complete.js");
const { createDeleteHandler } = require("../dist/api/delete.js");
const { createSermonsHandler } = require("../dist/api/sermons.js");
const { createFeedHandler } = require("../dist/api/feed.js");

const PASSWORD = "api-test-password";
const PUBLIC_URL = "https://audio.example.test";

let sermonsStore;
let podcastMetaStore;
let headAudioMap;
let deletedKeys;
let signedCalls;
let failR2;
let conflictWrite;

function buildLayers() {
  const configLayer = AppConfig.testLayer({
    adminPassword: Redacted.make(PASSWORD),
    adminSessionSecret: Redacted.make("api-session-secret"),
    r2PublicUrl: PUBLIC_URL,
    feedSelfUrl: null,
  });

  const storageService = {
    publicUrl: PUBLIC_URL,
    getSermons: () =>
      failR2
        ? Effect.fail(
            new R2StorageError({
              operation: "getSermons",
              cause: new Error("Internal R2 secret boom"),
            }),
          )
        : Effect.succeed([...sermonsStore]),
    getSermonsSnapshot: () =>
      failR2
        ? Effect.fail(
            new R2StorageError({
              operation: "getSermonsSnapshot",
              cause: new Error("Internal R2 secret boom"),
            }),
          )
        : Effect.succeed({ sermons: [...sermonsStore], etag: '"1"' }),
    putSermons: (next) => {
      if (conflictWrite) {
        return Effect.fail(new SermonsConflictError());
      }
      if (failR2) {
        return Effect.fail(
          new R2StorageError({
            operation: "putSermons",
            cause: new Error("Internal R2 write boom"),
          }),
        );
      }
      sermonsStore = [...next];
      return Effect.void;
    },
    headAudioObject: (key) => {
      const meta = headAudioMap.get(key);
      if (!meta) {
        return Effect.fail(new AudioObjectNotFoundError({ key }));
      }
      return Effect.succeed(meta);
    },
    createPresignedUploadUrl: (key, contentType) => {
      signedCalls.push({ key, contentType });
      return Effect.succeed(`https://r2.signed.test/${key}`);
    },
    deleteAudio: (key) => {
      deletedKeys.push(key);
      return Effect.void;
    },
    getPodcastMeta: () =>
      failR2
        ? Effect.fail(
            new R2StorageError({
              operation: "getPodcastMeta",
              cause: new Error("Internal R2 meta boom"),
            }),
          )
        : Effect.succeed(podcastMetaStore),
  };

  const authLayer = AuthService.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(RedactingLoggerLayer),
  );

  const appLayer = Layer.mergeAll(
    authLayer,
    R2Storage.testLayer(storageService),
  );

  return { authLayer, appLayer };
}

async function call(
  handler,
  { method = "GET", body, headers = {}, query = {} } = {},
) {
  const res = {
    statusCode: 200,
    headers: {},
    headersSent: false,
    body: undefined,
    ended: false,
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
      this.ended = true;
      this.headersSent = true;
      return this;
    },
  };
  await handler({ method, body, headers, query }, res);
  return res;
}

beforeEach(() => {
  resetRateLimits();
  sermonsStore = [
    {
      id: "s-new",
      title: "Newer Sermon",
      description: "Desc newer",
      speaker: "Pastor A",
      date: "2026-09-10",
      audioUrl: `${PUBLIC_URL}/sermons/2026-09-10-newer.mp3`,
      audioFileSize: 5000,
      durationSeconds: 1800,
      createdAt: "2026-09-10T12:00:00.000Z",
      keywords: ["romans"],
    },
    {
      id: "s-old",
      title: "Older Sermon",
      description: "Desc older",
      speaker: "Pastor B",
      date: "2026-08-01",
      audioUrl: `${PUBLIC_URL}/sermons/2026-08-01-older.mp3`,
      audioFileSize: 4000,
      durationSeconds: 1500,
      createdAt: "2026-08-01T12:00:00.000Z",
    },
  ];
  podcastMetaStore = {
    title: "Church Podcast",
    description: "Weekly sermons",
    link: "https://church.example.test",
    language: "en-US",
    author: "Followers",
    email: "hello@church.example.test",
    imageUrl: "https://church.example.test/cover.jpg",
    category: "Religion & Spirituality",
    subcategory: "Christianity",
  };
  headAudioMap = new Map();
  deletedKeys = [];
  signedCalls = [];
  failR2 = false;
  conflictWrite = false;
});

test("login, session (with Cache-Control: no-store), and logout round-trip cleanly", async () => {
  const { authLayer } = buildLayers();
  const login = createLoginHandler(authLayer);
  const session = createSessionHandler(authLayer);
  const logout = createLogoutHandler(authLayer);

  const unauth = await call(session, { method: "GET" });
  assert.equal(unauth.statusCode, 200);
  assert.deepEqual(unauth.body, { ok: false });
  assert.equal(unauth.headers["Cache-Control"], "no-store");

  // Malformed cookie never crashes session endpoint with 500
  const malformedCookie = await call(session, {
    method: "GET",
    headers: { cookie: "x=%; sm_admin=%" },
  });
  assert.equal(malformedCookie.statusCode, 200);
  assert.deepEqual(malformedCookie.body, { ok: false });

  const loginRes = await call(login, {
    method: "POST",
    body: { password: PASSWORD },
    headers: { "x-forwarded-proto": "https" },
  });
  assert.equal(loginRes.statusCode, 200);
  assert.equal(loginRes.headers["Cache-Control"], "no-store");
  assert.match(
    loginRes.headers["Set-Cookie"],
    /HttpOnly; SameSite=Strict; Secure/,
  );
  const cookie = loginRes.headers["Set-Cookie"].split(";")[0];

  const authed = await call(session, { method: "GET", headers: { cookie } });
  assert.equal(authed.statusCode, 200);
  assert.deepEqual(authed.body, { ok: true });
  assert.equal(authed.headers["Cache-Control"], "no-store");

  const logoutRes = await call(logout, { method: "POST" });
  assert.equal(logoutRes.statusCode, 200);
  assert.equal(logoutRes.headers["Cache-Control"], "no-store");
  assert.match(logoutRes.headers["Set-Cookie"], /Max-Age=0/);
});

test("upload-url validates date, size, and normalizes contentType to audio/mpeg", async () => {
  const { appLayer } = buildLayers();
  const uploadUrl = createUploadUrlHandler(appLayer);
  const headers = { authorization: `Bearer ${PASSWORD}` };

  // Reject path traversal / non-calendar date
  for (const badBody of [
    {
      title: "Test",
      description: "Desc",
      speaker: "Speaker",
      date: "../sermons.json#",
      durationSeconds: 100,
      contentType: "audio/mpeg",
      fileSize: 1024,
    },
    {
      title: "Test",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-02-30",
      durationSeconds: 100,
      contentType: "audio/mpeg",
      fileSize: 1024,
    },
    {
      title: "Test",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 100,
      contentType: "text/plain",
      fileSize: 1024,
    },
    {
      title: "Test",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 100,
      contentType: "audio/mpeg",
      fileSize: 201 * 1024 * 1024,
    },
  ]) {
    const res = await call(uploadUrl, {
      method: "POST",
      body: badBody,
      headers,
    });
    assert.equal(res.statusCode, 400);
  }
  assert.equal(signedCalls.length, 0);

  // Accepts audio/mp3 from browsers and normalizes signed contentType to audio/mpeg
  const okRes = await call(uploadUrl, {
    method: "POST",
    body: {
      title: "Café & Grace",
      description: "Study",
      speaker: "Pastor",
      date: "2026-09-05",
      durationSeconds: 1200,
      contentType: "audio/mp3",
      fileSize: 2048,
    },
    headers,
  });
  assert.equal(okRes.statusCode, 200);
  assert.equal(okRes.headers["Cache-Control"], "no-store");
  assert.match(
    okRes.body.key,
    /^sermons\/2026-09-05-cafe-grace-[a-f0-9-]+\.mp3$/,
  );
  assert.equal(signedCalls[0].contentType, "audio/mpeg");
});

test("upload-complete verifies audioUrl + R2 HeadObject and inserts backdated sermons in chronological order", async () => {
  const { appLayer } = buildLayers();
  const uploadComplete = createUploadCompleteHandler(appLayer);
  const headers = { authorization: `Bearer ${PASSWORD}` };

  // External audioUrl rejected before touching R2
  const externalRes = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "ext-1",
      title: "External",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 100,
      audioUrl: "https://evil.example/sermons/a.mp3",
      audioFileSize: 1024,
    },
  });
  assert.equal(externalRes.statusCode, 400);

  // Missing object in R2 rejected with 400
  const missingObj = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "missing-1",
      title: "Missing",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-01",
      durationSeconds: 100,
      audioUrl: `${PUBLIC_URL}/sermons/missing.mp3`,
      audioFileSize: 1024,
    },
  });
  assert.equal(missingObj.statusCode, 400);

  // Mismatched size rejected with 400
  headAudioMap.set("sermons/2026-08-15-middle.mp3", {
    contentLength: 9999,
    contentType: "audio/mpeg",
  });
  const mismatch = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "mid-1",
      title: "Middle Sermon",
      description: "Backdated",
      speaker: "Speaker",
      date: "2026-08-15",
      durationSeconds: 900,
      audioUrl: `${PUBLIC_URL}/sermons/2026-08-15-middle.mp3`,
      audioFileSize: 1024,
    },
  });
  assert.equal(mismatch.statusCode, 400);

  // Matching R2 object succeeds and lands between s-new (2026-09-10) and s-old (2026-08-01)
  const ok = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "mid-1",
      title: "  Middle Sermon  ",
      description: "Backdated",
      speaker: "Speaker",
      date: "2026-08-15",
      durationSeconds: 900,
      audioUrl: `${PUBLIC_URL}/sermons/2026-08-15-middle.mp3`,
      audioFileSize: 9999,
      keywords: [" acts ", "", "acts", "grace"],
    },
  });
  assert.equal(ok.statusCode, 200);
  assert.deepEqual(
    sermonsStore.map((s) => s.id),
    ["s-new", "mid-1", "s-old"],
  );
  assert.deepEqual(ok.body.keywords, ["acts", "grace"]);
});

test("delete handles missing/string body, blocks bucket-root deletion, and preserves shared audio", async () => {
  const { appLayer } = buildLayers();
  const del = createDeleteHandler(appLayer);
  const headers = { authorization: `Bearer ${PASSWORD}` };

  // Missing body returns 400 (no 500 crash)
  const missingBody = await call(del, { method: "DELETE", headers });
  assert.equal(missingBody.statusCode, 400);

  // Malformed audioUrl pointing at bucket-root file must NOT delete sermons.json
  sermonsStore.push({
    id: "malicious",
    title: "Bad",
    description: "Bad",
    speaker: "Bad",
    date: "2026-07-01",
    audioUrl: `${PUBLIC_URL}/sermons.json`,
    audioFileSize: 100,
    durationSeconds: 100,
    createdAt: "2026-07-01T00:00:00.000Z",
  });
  const badKeyRes = await call(del, {
    method: "DELETE",
    headers,
    body: JSON.stringify({ id: "malicious" }),
  });
  assert.equal(badKeyRes.statusCode, 200);
  assert.deepEqual(deletedKeys, []);

  // Shared audioUrl referenced by another sermon must NOT be deleted from R2
  sermonsStore.push({
    ...sermonsStore[0],
    id: "s-shared-clone",
  });
  const sharedRes = await call(del, {
    method: "DELETE",
    headers,
    body: { id: "s-shared-clone" },
  });
  assert.equal(sharedRes.statusCode, 200);
  assert.deepEqual(deletedKeys, []);
});

test("sermons endpoint validates pagination params, computes exact hasMore, and hides 500 details", async () => {
  const { appLayer } = buildLayers();
  const sermons = createSermonsHandler(appLayer);

  for (const query of [
    { page: "0" },
    { page: "-1" },
    { page: "abc" },
    { offset: "-1" },
    { offset: "abc" },
    { limit: "0" },
    { limit: "101" },
    { limit: "NaN" },
  ]) {
    const bad = await call(sermons, { method: "GET", query });
    assert.equal(bad.statusCode, 400);
    assert.equal(bad.headers["Cache-Control"], undefined);
  }

  // Offset pagination returns exact slice and accurate hasMore
  const offsetSlice = await call(sermons, {
    method: "GET",
    query: { offset: "1", limit: "1" },
  });
  assert.equal(offsetSlice.statusCode, 200);
  assert.deepEqual(
    offsetSlice.body.sermons.map((s) => s.id),
    ["s-old"],
  );
  assert.equal(offsetSlice.body.total, 2);
  assert.equal(offsetSlice.body.hasMore, false);

  // Exact multiple of limit: total=2, limit=2 -> hasMore MUST be false
  const exact = await call(sermons, { method: "GET", query: { limit: "2" } });
  assert.equal(exact.statusCode, 200);
  assert.equal(exact.body.sermons.length, 2);
  assert.equal(exact.body.total, 2);
  assert.equal(exact.body.hasMore, false);
  assert.match(exact.headers["Cache-Control"], /s-maxage=60/);
  assert.equal(exact.headers["Access-Control-Allow-Origin"], "*");

  // 500 error does not set CDN cache headers or leak details
  failR2 = true;
  const errRes = await call(sermons, { method: "GET" });
  assert.equal(errRes.statusCode, 500);
  assert.equal(errRes.headers["Cache-Control"], undefined);
  assert.deepEqual(errRes.body, { error: "Internal server error" });
});

test("feed endpoint supports HEAD, sets RSS headers only on 200, returns clean 503/500 JSON", async () => {
  const { appLayer } = buildLayers();
  const feed = createFeedHandler(appLayer);

  const headRes = await call(feed, {
    method: "HEAD",
    headers: { host: "sermons.church.org" },
  });
  assert.equal(headRes.statusCode, 200);
  assert.equal(headRes.ended, true);
  assert.equal(headRes.body, undefined);
  assert.equal(
    headRes.headers["Content-Type"],
    "application/rss+xml; charset=utf-8",
  );
  assert.match(headRes.headers["Cache-Control"], /s-maxage=300/);

  const getRes = await call(feed, {
    method: "GET",
    headers: { host: "sermons.church.org" },
  });
  assert.equal(getRes.statusCode, 200);
  assert.match(
    getRes.body,
    /<atom:link href="https:\/\/sermons\.church\.org\/api\/feed" rel="self"/,
  );

  // Missing metadata -> 503 JSON, NOT application/rss+xml
  podcastMetaStore = null;
  const res503 = await call(feed, { method: "GET" });
  assert.equal(res503.statusCode, 503);
  assert.equal(res503.headers["Content-Type"], undefined);
  assert.equal(res503.headers["Cache-Control"], undefined);

  // Storage failure -> 500 JSON without details
  failR2 = true;
  const res500 = await call(feed, { method: "GET" });
  assert.equal(res500.statusCode, 500);
  assert.deepEqual(res500.body, { error: "Internal server error" });
  assert.equal(res500.headers["Content-Type"], undefined);
});

test("throwing req.body getter (Vercel malformed JSON) returns 400 instead of 500", async () => {
  const { authLayer } = buildLayers();
  const login = createLoginHandler(authLayer);
  const res = {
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
  };
  const throwingReq = {
    method: "POST",
    headers: { "content-type": "application/json" },
    get body() {
      throw new Error("Invalid JSON");
    },
  };
  await login(throwingReq, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { error: "Invalid JSON body" });
});

test("session returns 429 with Retry-After when IP is rate-limited, and routes return 405 with Allow", async () => {
  const { authLayer, appLayer } = buildLayers();
  const login = createLoginHandler(authLayer);
  const session = createSessionHandler(authLayer);
  const del = createDeleteHandler(appLayer);

  const methodErr = await call(del, { method: "POST" });
  assert.equal(methodErr.statusCode, 405);
  assert.equal(methodErr.headers.Allow, "DELETE");

  const ip = "203.0.113.77";
  for (let i = 0; i < 10; i++) {
    await call(login, {
      method: "POST",
      headers: { "x-real-ip": ip },
      body: { password: "wrong" },
    });
  }

  const rateLimited = await call(session, {
    method: "GET",
    headers: { "x-real-ip": ip, authorization: `Bearer ${PASSWORD}` },
  });
  assert.equal(rateLimited.statusCode, 429);
  assert.ok(Number(rateLimited.headers["Retry-After"]) >= 1);
  assert.equal(rateLimited.body.ok, false);
});

test("upload-complete retry is idempotent and 409 conflicts on delete/upload-complete leave storage intact", async () => {
  const { appLayer } = buildLayers();
  const uploadComplete = createUploadCompleteHandler(appLayer);
  const del = createDeleteHandler(appLayer);
  const headers = { authorization: `Bearer ${PASSWORD}` };

  headAudioMap.set("sermons/2026-09-10-newer.mp3", {
    contentLength: 5000,
    contentType: "audio/mpeg",
  });
  // Idempotent retry with same id and audioUrl returns 200 with existing sermon
  const retryOk = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "s-new",
      title: "Newer Sermon",
      description: "Desc newer",
      speaker: "Pastor A",
      date: "2026-09-10",
      durationSeconds: 1800,
      audioUrl: `${PUBLIC_URL}/sermons/2026-09-10-newer.mp3`,
      audioFileSize: 5000,
    },
  });
  assert.equal(retryOk.statusCode, 200);
  assert.equal(retryOk.body.id, "s-new");

  // 409 conflict on upload-complete
  headAudioMap.set("sermons/2026-09-11-conflict.mp3", {
    contentLength: 2048,
    contentType: "audio/mpeg",
  });
  conflictWrite = true;
  const conflictComplete = await call(uploadComplete, {
    method: "POST",
    headers,
    body: {
      id: "conflict-id",
      title: "Conflict",
      description: "Desc",
      speaker: "Speaker",
      date: "2026-09-11",
      durationSeconds: 600,
      audioUrl: `${PUBLIC_URL}/sermons/2026-09-11-conflict.mp3`,
      audioFileSize: 2048,
    },
  });
  assert.equal(conflictComplete.statusCode, 409);

  // 409 conflict on delete must NOT delete audio
  const conflictDelete = await call(del, {
    method: "DELETE",
    headers,
    body: { id: "s-new" },
  });
  assert.equal(conflictDelete.statusCode, 409);
  assert.deepEqual(deletedKeys, []);
});
