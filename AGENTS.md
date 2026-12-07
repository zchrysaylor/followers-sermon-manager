# Sermon Manager

TypeScript sermon management app for churches built with **Effect v4** and **Effect UI**, deployed on Vercel with Cloudflare R2 storage.

## Commands

Package manager: **Bun** (`bun install`). Node `>=22.12.0` is required for ESM `effect` imports in CommonJS API builds.

- `bun run build` — typecheck frontend (`tsc --noEmit`) and bundle Effect UI entrypoints into `public/js/src/`.
- `bun run build:api` — compile API, server libraries, and shared TypeScript (`tsc -p tsconfig.api.json`) to `dist/`.
- `bun run test` — compile the API, run backend tests (`node --test tests/*.test.cjs`), and run Effect UI tests (`bun test tests/*.test.ts`).
- `bun run format` / `bun run format:check` — format or verify Prettier style.
- `bun run check` — run `build`, `format:check`, and `test`.

Never run `bun run deploy` or `bun run deploy:cloud` proactively. They deploy
directly to production; run one only when the user explicitly asks for a
deployment after confirming the changes have been reviewed and merged.

Never log sensitive data; use `RedactingLoggerLayer` (`lib/logger.ts`) which automatically redacts authorization, cookies, passwords, secrets, tokens, and presigned URL credentials.

## Task-specific guidance

Read the relevant documents for your task:

- [Architecture and TypeScript configurations](.agents/docs/architecture.md)
- [TypeScript conventions and formatting](.agents/docs/typescript.md)
- [Frontend patterns](.agents/docs/frontend.md)
- [API design, security, and uploads](.agents/docs/api-and-security.md)
- [Development, testing, and deployment](.agents/docs/development.md)
