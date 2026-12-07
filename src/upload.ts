import { Effect, Layer } from "effect";
import { BrowserHost } from "effect/ui/html";
import { UploadApp } from "./pages/UploadApp.js";
import { SermonApi } from "./services/api.js";
import { AudioAutoPauseLayer, BrowserEffects } from "./services/browser.js";

const PlatformLayer = Layer.mergeAll(SermonApi.layer, BrowserEffects.layer);

export const Main = Layer.suspend(() => {
  const container = document.getElementById("app")!;
  container.replaceChildren();
  return Layer.mergeAll(
    BrowserHost.mount(UploadApp, {}, container),
    AudioAutoPauseLayer,
  );
}).pipe(Layer.provide(PlatformLayer));

Layer.launch(Main).pipe(Effect.runFork);
