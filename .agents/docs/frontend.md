# Frontend patterns

- Build pages and reusable UI with **Effect UI** (`effect/ui`, `effect/ui/html`, `effect/ui/kit`):
  - Model component state, messages, and events with `Schema` / `UiSchema.TaggedEnum`.
  - Keep side effects in `Command.Service` and Effect `Context.Service` layers (`SermonApi`, `BrowserEffects`, `AudioFileSlot`).
  - Keep secret inputs such as passwords in `Schema.Redacted(Schema.String)` inside leaf components (`LoginForm`).
  - Keep non-serializable browser objects (`File`) out of component Models; store them in `AudioFileSlot`.
  - Use `effect/ui/kit` accessible primitives (`Dialog`, `AlertDialog`, `Progress`) instead of browser `alert()`/`confirm()`.
- Never build HTML strings or use `innerHTML`; render with `h.*` builders and validate external audio URLs with `isSafeHttpUrl`.
- Read MP3 duration via off-DOM `<audio>` metadata (`readDurationViaAudioElement`, with 15s timeout and object URL cleanup) instead of `AudioContext.decodeAudioData`.
- Entrypoints (`src/upload.ts`, `src/sermons.ts`, `src/embed.ts`) mount via `BrowserHost.mount` wrapped in `Layer.suspend` + `AudioAutoPauseLayer` and provide only platform layers.
- Write UI tests in `tests/ui.test.ts` using `HtmlPlay`, `HtmlLocator`, `TestHost`, and `TestClock`.
