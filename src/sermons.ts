import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { SermonsApp } from "./pages/SermonsApp.js";
import { SermonApi } from "./services/api.js";
import { AudioAutoPauseLayer, BrowserEffects } from "./services/browser.js";

const PlatformLayer = Layer.mergeAll(SermonApi.layer, BrowserEffects.layer);

export const Main = Layer.suspend(() =>
  Layer.mergeAll(
    BrowserHost.mount(SermonsApp, {}, document.getElementById("app")!),
    AudioAutoPauseLayer,
  ),
).pipe(Layer.provide(PlatformLayer));

Layer.launch(Main).pipe(Effect.runFork);
