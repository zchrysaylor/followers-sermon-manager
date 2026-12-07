import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { EmbedApp, parseEmbedLimit } from "./pages/EmbedApp.js";
import { SermonApi } from "./services/api.js";
import { AudioAutoPauseLayer } from "./services/browser.js";

export const Main = Layer.suspend(() =>
  Layer.mergeAll(
    BrowserHost.mount(
      EmbedApp,
      { limit: parseEmbedLimit(window.location.search) },
      document.getElementById("app")!,
    ),
    AudioAutoPauseLayer,
  ),
).pipe(Layer.provide(SermonApi.layer));

Layer.launch(Main).pipe(Effect.runFork);
