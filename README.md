# Sermon Manager

A self-hosted sermon management application built with **Effect v4** and **Effect UI**, deployed on Vercel with Cloudflare R2 storage. It allows a church pastor to upload, edit, and organize sermons via a simple web interface and automatically:

1. Stores MP3 audio files in Cloudflare R2 via direct presigned uploads
2. Generates a podcast-spec RSS feed (`GET`/`HEAD /api/feed`) for Apple Podcasts, Spotify, YouTube Music, and other podcast apps
3. Displays sermons on the church's website via an embeddable player (`/embed.html`)

## Tech Stack

- **Language:** TypeScript (`strict` + `exactOptionalPropertyTypes`)
- **Framework:** Effect v4 (`effect@4.2.1`) and Effect UI (`effect/ui`, `effect/ui/html`, `effect/ui/kit`)
- **Frontend Bundler:** Bun (`bun build` with ESM code splitting to `public/js/src/`)
- **Backend:** Vercel serverless functions (`@vercel/node`, Node `>=22.12.0`)
- **Storage:** Cloudflare R2 (S3-compatible) for audio files, `sermons.json`, and `podcastMeta.json`
- **Deployment:** Vercel

## Project Structure

```
sermon-manager/
├── public/                        # Static frontend shells & assets
│   ├── index.html                 # Admin login & upload page mount
│   ├── sermons.html               # Admin sermon list, edit & delete mount
│   ├── embed.html                 # Public embeddable player mount
│   ├── css/styles.css
│   └── js/                        # Bundled JS output (gitignored)
├── src/                           # Frontend Effect UI source
│   ├── upload.ts                  # Upload page browser entrypoint
│   ├── sermons.ts                 # Sermons page browser entrypoint
│   ├── embed.ts                   # Embed page browser entrypoint
│   ├── pages/
│   │   ├── UploadApp.ts
│   │   ├── SermonsApp.ts
│   │   └── EmbedApp.ts
│   ├── components/
│   │   └── SermonCard.ts
│   └── services/
│       ├── api.ts
│       └── browser.ts
├── api/                           # Vercel serverless functions (Effect v4)
│   ├── login.ts
│   ├── logout.ts
│   ├── session.ts
│   ├── upload-url.ts
│   ├── upload-complete.ts
│   ├── update.ts
│   ├── delete.ts
│   ├── sermons.ts
│   └── feed.ts
├── lib/                           # Effect v4 server services
│   ├── auth.ts
│   ├── config.ts
│   ├── errors.ts
│   ├── http.ts
│   ├── logger.ts
│   ├── r2.ts
│   └── rss.ts
├── shared/                        # Shared Effect schemas & pure helpers
│   ├── format.ts
│   ├── schemas.ts
│   └── types.ts
├── tests/                         # Backend (node:test) & Effect UI (bun:test)
│   ├── shared.test.cjs
│   ├── lib.test.cjs
│   ├── api.test.cjs
│   ├── update.test.cjs
│   └── ui.test.ts
├── package.json
├── tsconfig.json
├── tsconfig.api.json
└── vercel.json
```

## Setup Instructions

### 1. Cloudflare R2 Setup

1. Create a Cloudflare account at https://cloudflare.com
2. Go to **R2** in the Cloudflare dashboard
3. Create a bucket named `sermons`
4. Enable **Public Access** on the bucket (this generates a `pub-xxx.r2.dev` URL)
5. Go to **Manage R2 API Tokens** and create a new API token with **Read & Write** permission
6. Copy the **Access Key ID**, **Secret Access Key**, and **Account ID**
7. Upload a podcast cover image to your bucket as `cover.jpg` (square, 1400×1400px to 3000×3000px for Apple Podcasts)

### 2. Initialize Sermons Data

Upload an empty `sermons.json` file to your R2 bucket:

```json
{ "sermons": [] }
```

Create a `podcastMeta.json` file in your R2 bucket with your church's information:

```json
{
  "title": "Your Church Name Sermons",
  "description": "Weekly sermons from Your Church Name",
  "link": "https://yourchurch.com",
  "language": "en",
  "author": "Your Church Name",
  "email": "pastor@yourchurch.com",
  "imageUrl": "https://pub-xxx.r2.dev/cover.jpg",
  "category": "Religion & Spirituality",
  "subcategory": "Christianity"
}
```

### 3. Environment Variables

Copy `.env.example` to `.env.local` for local development, then replace every placeholder. Set the same values in Vercel's project settings. Never commit `.env` or `.env.local`.

```
R2_ACCOUNT_ID=your_cloudflare_account_id
R2_ACCESS_KEY_ID=your_r2_access_key
R2_SECRET_ACCESS_KEY=your_r2_secret_key
R2_BUCKET_NAME=sermons
R2_PUBLIC_URL=https://pub-xxxx.r2.dev
FEED_SELF_URL=https://your-app.vercel.app/api/feed
ADMIN_PASSWORD=choose_a_strong_password_here
ADMIN_SESSION_SECRET=choose_a_different_random_string_here
```

Use independent strong values for `ADMIN_PASSWORD` and `ADMIN_SESSION_SECRET` (which signs HMAC-SHA256 session cookies). Set `FEED_SELF_URL` in production so the CDN-cached RSS `<atom:link rel="self">` always uses your canonical domain rather than the request host header.

### 4. Installation, Build & Checks

```bash
# Install dependencies
bun install

# Typecheck and bundle the Effect UI frontend
bun run build

# Run full check suite (frontend build, Prettier check, API build, backend & UI tests)
bun run check
```

### 5. Local Development

```bash
# Run locally with Vercel CLI
bunx vercel dev
```

### Codex Cloud Development

The repository includes an `AGENTS.md` with project layout, commands, conventions, and security guidance.

Create a Codex Cloud environment with:

```bash
bun install --frozen-lockfile
```

No application secrets are needed to compile or run automated tests (`bun run check`); tests inject Effect mock layers for R2 and browser APIs.

#### Production deployment from Codex Cloud

Do not put deployment in the setup script. This repository has no staging environment, so every deployment command immediately updates production. Deploy only when explicitly requested after review and merge.

- Local linked checkout: `bun run deploy`
- Unattended Codex Cloud (with encrypted `VERCEL_TOKEN`, `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`): `bun run deploy:cloud`

### 6. Deployment

```bash
bun run deploy
```

Or connect your GitHub repository to Vercel for automatic deployments on push.

## Usage

### Uploading Sermons

1. Visit `https://your-app.vercel.app/index.html`
2. Enter the admin password (`ADMIN_PASSWORD`)
3. Fill in the sermon details (including optional comma-separated tags) and select an MP3 file
4. Audio duration is read client-side via `<audio>` metadata without decoding the entire file into memory
5. Uploads stream directly to Cloudflare R2 using a presigned URL (`audio/mpeg`) with live progress and automatic retry reuse if a save conflict (`409`) or session timeout (`401`) occurs

#### Cloudflare R2 CORS

Because the browser uploads directly to R2, configure CORS on your R2 bucket:

```json
[
  {
    "AllowedOrigins": ["http://localhost:3000", "https://your-app.vercel.app"],
    "AllowedMethods": ["PUT", "GET", "HEAD"],
    "AllowedHeaders": ["*"],
    "ExposeHeaders": ["ETag"],
    "MaxAgeSeconds": 3600
  }
]
```

### Viewing, Editing, and Deleting Sermons

After logging in, open **View Sermons** (`/sermons.html`) to browse sermons with audio playback (playing one sermon automatically pauses others).

- **Edit** opens an accessible dialog pre-filled with the sermon's metadata, tags, duration, and current audio. Optional MP3 replacement uploads directly to R2 and verifies the object before updating `sermons.json`.
- **Delete** opens an accessible confirmation dialog, removes the sermon metadata conditionally before cleaning up R2 audio, and skips audio deletion if another sermon references the same file.
- Overlapping writes use conditional R2 ETag locking (`IfMatch`/`IfNoneMatch`) and return `409` on conflict.

### Podcast RSS Feed

The RSS feed is available at:

```
https://your-app.vercel.app/api/feed
```

Submit this URL to:

- Apple Podcasts: https://podcastsconnect.apple.com
- Spotify for Creators: https://creators.spotify.com
- YouTube Music / Podcast directories

### Embedding in Squarespace

Add an **Embed Block** to your page:

```html
<iframe
  src="https://your-app.vercel.app/embed.html?limit=5"
  width="100%"
  height="600"
  frameborder="0"
  style="border:none;"
>
</iframe>
```

The `limit` query parameter controls how many sermons to display (`1`–`100`, default `5`).

## API Endpoints

### POST /api/login

- Authenticates `ADMIN_PASSWORD` (with per-IP rate-limit lockout checked prior to verification) and sets an `HttpOnly; SameSite=Strict` signed session cookie
- JSON body: `{ "password": "..." }`
- Returns `{ "ok": true }` with `Cache-Control: no-store`

### POST /api/logout

- Clears the session cookie and returns `{ "ok": true }` with `Cache-Control: no-store`

### GET /api/session

- Returns `{ "ok": true }` or `{ "ok": false }` with `Cache-Control: no-store` (or `429` with `Retry-After` if rate-limited)

### POST /api/upload-url

- Requires admin authentication; validates metadata and MP3 file size (max 200MB) with Effect Schema
- Returns `{ "id", "key", "uploadUrl", "audioUrl" }` signed for `audio/mpeg`

### POST /api/upload-complete

- Requires admin authentication; validates `audioUrl` and verifies the uploaded object's `ContentLength` and `ContentType` (`audio/mpeg`) in R2 via `HeadObjectCommand`
- Inserts the sermon in chronological order (date descending) using conditional ETag writes; idempotent on retries with the same `id` and `audioUrl`

### PUT /api/update

- Requires admin authentication; updates an existing sermon while preserving its ID and creation date
- Optional replacement fields (`audioUrl`, `audioFileSize`) are verified in R2 before saving
- Returns `404` for unknown IDs, `400` for invalid payloads, and `409` on concurrent write conflict

### DELETE /api/delete

- Requires admin authentication; JSON body `{ "id": "sermon-uuid" }`
- Saves updated `sermons.json` conditionally before deleting the R2 audio object, and verifies key safety and shared-reference checks before deleting from R2

### GET /api/sermons

- Public endpoint returning `{ "sermons", "total", "hasMore" }`
- Supports `?page=N&limit=M` or `?offset=N&limit=M` (`limit` up to `100`)
- Sets `Cache-Control` and CORS headers on `200` responses only

### GET & HEAD /api/feed

- Public endpoint returning the podcast RSS 2.0 XML feed (`application/rss+xml; charset=utf-8`)
- Supports `HEAD` requests and sets `Cache-Control` and CORS headers on `200` responses only

## Security Notes

- Admin authentication uses HMAC-SHA256 signed `HttpOnly; SameSite=Strict` cookies (`Secure` over HTTPS) and timing-safe password comparison.
- Per-IP brute-force lockout is checked before password/Bearer verification (best-effort in-memory per serverless instance).
- Security headers in `vercel.json` enforce `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, deny framing on admin pages (`X-Frame-Options: DENY` and `Content-Security-Policy: frame-ancestors 'none'`), and allow embedding only on `/embed.html` (`Content-Security-Policy: frame-ancestors *`).
- Frontend rendering uses Effect UI DOM nodes (no `innerHTML`) and validates all audio URLs before binding `src`/`href`.
- Server logs automatically redact authorization headers, cookies, passwords, secrets, tokens, and AWS presigned URL credentials.

## Future Enhancements

- YouTube video upload automation
- Search and tag filtering UI
- Analytics dashboard

## License

MIT
