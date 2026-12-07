# API design and security

## Handlers

- Use `runVercelHandler` (`lib/http.ts`) with typed Effect v4 services (`AuthService`, `R2Storage`, `AppConfig`) and `AuthLiveLayer` (auth-only routes) or `AppLiveLayer` (storage routes).
- Export both `create<Name>Handler(layer?)` (for Effect layer injection in tests) and a `default` handler for Vercel.
- Reject unsupported HTTP methods with `405` and an `Allow` header; set `noStore: true` (`Cache-Control: no-store`) on all auth and mutating routes.
- Validate all request bodies with Effect `Schema` via `decodeRequestBody`; wrap `req.body` access in `Effect.try` (`parseJsonBody`) to handle Vercel's throwing JSON getter cleanly as `400`.
- Return generic messages on `500` responses; never leak `error.message`, stack traces, or internal details.
- Rely on `RedactingLoggerLayer` (`lib/logger.ts`) for structured logging; never log raw `authorization`, `cookie`, passwords, secrets, or presigned URL query parameters.
- Set `Content-Type`, `Cache-Control`, and `Access-Control-Allow-Origin` on public `200` responses inside handlers (`/api/feed`, `/api/sermons`), not as route-level overrides in `vercel.json`.

## Auth & Uploads

- `AuthService` checks per-IP rate-limit lockouts **before** verifying passwords or Bearer tokens, prefers Vercel-supplied IP headers (`x-real-ip`, `x-vercel-forwarded-for`), and parses cookies safely without throwing `URIError`.
- Audio uploads are limited to **200MB** MP3s (`audio/mpeg`) via presigned direct-to-R2 URLs (`/api/upload-url`).
- Both `/api/upload-complete` and `/api/update` validate `audioUrl` via `extractSafeAudioKey` and verify `ContentLength` and `ContentType: "audio/mpeg"` against R2 via `HeadObjectCommand` before writing `sermons.json`.
- All `sermons.json` writes use conditional R2 ETag checks (`IfMatch` / `IfNoneMatch`) and map conflicts to `409`.
- `/api/delete` saves updated metadata before deleting R2 audio, verifies the key via `extractSafeAudioKey`, and skips audio deletion if another sermon still references the same key.
