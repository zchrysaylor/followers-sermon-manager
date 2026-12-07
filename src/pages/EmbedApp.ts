import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { SermonSchema } from "../../shared/schemas.js";
import { SermonCardView } from "../components/SermonCard.js";
import { SermonApi } from "../services/api.js";

export function parseEmbedLimit(search: string): number {
  const params = new URLSearchParams(search);
  const raw = params.get("limit");
  if (!raw || !/^[1-9]\d*$/.test(raw)) {
    return 5;
  }
  const parsed = Number(raw);
  return Math.min(100, Math.max(1, parsed));
}

const EmbedState = UiSchema.TaggedEnum({
  Loading: {},
  Loaded: { sermons: Schema.Array(SermonSchema) },
  Failed: { message: Schema.String },
});

export const EmbedMessage = UiSchema.TaggedEnum({
  LoadedSermons: { sermons: Schema.Array(SermonSchema) },
  FailedLoadSermons: { message: Schema.String },
});

export class LoadEmbedSermons extends Command.Service<LoadEmbedSermons>()(
  "embed/LoadEmbedSermons",
  {
    args: { limit: Schema.Int },
    success: EmbedMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      return ({ limit }) =>
        api.listSermons({ limit }).pipe(
          Effect.match({
            onSuccess: ({ sermons }) => EmbedMessage.LoadedSermons({ sermons }),
            onFailure: () =>
              EmbedMessage.FailedLoadSermons({
                message: "Error loading sermons.",
              }),
          }),
        );
    }),
  );
}

export const EmbedAppNoDeps = Html.component({
  name: "EmbedApp",
  props: Schema.Struct({ limit: Schema.Int }),
  model: EmbedState,
  message: EmbedMessage,
}).make({
  init: ($) =>
    $.set(EmbedState.Loading()).run(
      LoadEmbedSermons.make({ limit: $.props.limit }),
    ),
  update: {
    LoadedSermons: (_, { sermons }) => EmbedState.Loaded({ sermons }),
    FailedLoadSermons: (_, { message }) => EmbedState.Failed({ message }),
  },
  view: (h, model) =>
    h.div.class("container").children(
      h.main(
        h.div.attr("id", "sermons-container").children(
          EmbedState.match(model, {
            Loading: () => h.p.class("loading").children("Loading sermons..."),
            Failed: ({ message }) => h.p.class("loading").children(message),
            Loaded: ({ sermons }) =>
              sermons.length === 0
                ? h.p.class("loading").children("No sermons available.")
                : sermons.map((sermon) =>
                    h.div.key(sermon.id).children(
                      SermonCardView(h, {
                        sermon,
                        monthStyle: "short",
                        showTags: false,
                      }),
                    ),
                  ),
          }),
        ),
      ),
    ),
});

export const EmbedApp = EmbedAppNoDeps.pipe(
  Component.provide(LoadEmbedSermons.layer),
);
