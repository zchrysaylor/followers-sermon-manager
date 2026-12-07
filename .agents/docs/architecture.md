# Architecture

- `src/` — frontend Effect UI TypeScript (`pages/`, `components/`, `services/`, and browser entrypoints `upload.ts`, `sermons.ts`, `embed.ts`), bundled by `bun build` into `public/js/src/`.
- `api/` — Vercel serverless functions written as Effect v4 programs using `runVercelHandler`.
- `lib/` — Effect v4 server services (`config.ts`, `auth.ts`, `r2.ts`, `rss.ts`, `logger.ts`, `errors.ts`, `http.ts`).
- `shared/` — Effect v4 schemas (`schemas.ts`), pure validation/formatting helpers (`format.ts`), and re-exported types (`types.ts`) shared between frontend and API.
- `public/` — static HTML mount shells (`index.html`, `sermons.html`, `embed.html`), CSS (`css/styles.css`), and images.
- `tests/` — backend tests (`*.test.cjs` via `node --test`) and Effect UI tests (`*.test.ts` via `bun test`).

## TypeScript configurations

Both configurations enable `strict: true` and `exactOptionalPropertyTypes: true` (required by `effect/ui`):

- `tsconfig.json` — `ESNext` + `moduleResolution: "bundler"` + `noEmit: true`; typechecks `src/**/*.ts` and `shared/**/*.ts`. `bun run build:ui` bundles the browser entrypoints with code splitting into `public/js/src/`.
- `tsconfig.api.json` — `NodeNext` module/resolution; compiles `api/**/*.ts`, `lib/**/*.ts`, and `shared/**/*.ts` to `dist/`.
