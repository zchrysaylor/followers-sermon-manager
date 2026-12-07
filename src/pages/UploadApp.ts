import { Effect, Layer, Redacted, Schema, Stream } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Progress } from "effect/ui/kit";
import {
  CANONICAL_AUDIO_CONTENT_TYPE,
  formatDuration,
  isValidCalendarDate,
  normalizeKeywords,
} from "../../shared/format.js";
import { SermonSchema } from "../../shared/schemas.js";
import { SermonCardView } from "../components/SermonCard.js";
import { SermonApi } from "../services/api.js";
import { AudioFileSlot, BrowserEffects } from "../services/browser.js";

const SecretString = Schema.Redacted(Schema.String);

// --- Leaf Login Form Component (keeps password Redacted out of page state/history) ---

export const LoginFormMessage = UiSchema.TaggedEnum({
  UpdatedPassword: { password: SecretString },
  SubmittedLogin: {},
  SucceededLogin: {},
  FailedLogin: { message: Schema.String },
});

export const LoginFormEvents = UiSchema.TaggedEnum({
  LoggedIn: {},
});

export class SubmitLogin extends Command.Service<SubmitLogin>()(
  "upload/SubmitLogin",
  {
    args: { password: SecretString },
    success: LoginFormMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      return ({ password }) =>
        api.login(password).pipe(
          Effect.match({
            onSuccess: () => LoginFormMessage.SucceededLogin(),
            onFailure: (err) =>
              LoginFormMessage.FailedLogin({ message: err.message }),
          }),
        );
    }),
  );
}

export const LoginFormNoDeps = Html.component({
  name: "LoginForm",
  model: Schema.Struct({
    password: SecretString,
    error: Schema.NullOr(Schema.String),
  }),
  message: LoginFormMessage,
  events: LoginFormEvents,
}).make({
  init: () => ({
    password: Redacted.make(""),
    error: null,
  }),
  update: {
    UpdatedPassword: ($, { password }) => $.evolve({ password, error: null }),
    SubmittedLogin: ($) =>
      Redacted.value($.model.password).length === 0
        ? $.evolve({ error: "Please enter a password" })
        : $.evolve({ error: null }).run(
            SubmitLogin.make({ password: $.model.password }),
          ),
    SucceededLogin: ($) =>
      $.set({
        password: Redacted.make(""),
        error: null,
      }).emit(LoginFormEvents.LoggedIn()),
    FailedLogin: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) =>
    h.section.attr("id", "login-section").children(
      h.h2("Admin Login"),
      h.form
        .attr("id", "login-form")
        .on("submit", LoginFormMessage.SubmittedLogin())
        .children(
          h.div.class("form-group").children(
            h.label.attr("for", "password").children("Password"),
            h.input
              .attrs({
                type: "password",
                id: "password",
                name: "password",
                autocomplete: "current-password",
                required: "",
              })
              .value(Redacted.value(model.password))
              .disabled(h.isRunning(SubmitLogin))
              .on("input", ({ value }) =>
                LoginFormMessage.UpdatedPassword({
                  password: Redacted.make(value),
                }),
              ),
          ),
          h.button
            .attr("type", "submit")
            .disabled(h.isRunning(SubmitLogin))
            .children(h.isRunning(SubmitLogin) ? "Logging in..." : "Login"),
          model.error !== null
            ? h.p
                .attrs({ id: "login-error", role: "alert" })
                .class("error")
                .children(model.error)
            : null,
        ),
    ),
});

export const LoginForm = LoginFormNoDeps.pipe(
  Component.provide(SubmitLogin.layer),
);

// --- Main Upload Page Component ---

const AudioSelectionState = UiSchema.TaggedEnum({
  Idle: {},
  Reading: { fileName: Schema.String },
  Ready: {
    fileName: Schema.String,
    fileSize: Schema.Int,
    durationSeconds: Schema.Int,
  },
  Invalid: { message: Schema.String },
});

const LatestSermonState = UiSchema.TaggedEnum({
  Loading: {},
  Empty: {},
  Loaded: { sermon: SermonSchema },
  Failed: {},
});

const BannerState = Schema.Struct({
  text: Schema.String,
  tone: Schema.Literals(["success", "error"]),
});

const FileSchema = Schema.instanceOf(File);

export const UploadAppMessage = UiSchema.TaggedEnum({
  RestoredSession: { authenticated: Schema.Boolean },
  LoadedFormDefaults: { speaker: Schema.String, date: Schema.String },
  LoadedLatestSermon: { sermon: Schema.NullOr(SermonSchema) },
  FailedLatestSermon: {},
  CompletedLogin: {},
  ClickedLogout: {},
  CompletedLogout: {},
  UpdatedTitle: { value: Schema.String },
  UpdatedSpeaker: { value: Schema.String },
  UpdatedDate: { value: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedKeywords: { value: Schema.String },
  ChoseAudioFiles: { files: Schema.Array(FileSchema) },
  ClearedAudio: {},
  SucceededReadDuration: {
    fileName: Schema.String,
    fileSize: Schema.Int,
    durationSeconds: Schema.Int,
  },
  FailedReadDuration: { message: Schema.String },
  SubmittedUploadForm: {},
  UpdatedUploadProgress: { percent: Schema.Int },
  SucceededUpload: { sermon: SermonSchema, nextDate: Schema.String },
  FailedUpload: { message: Schema.String },
  SessionExpired: { message: Schema.String },
  DismissedBanner: {},
});

export class RestoreSession extends Command.Service<RestoreSession>()(
  "upload/RestoreSession",
  {
    success: UploadAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      return () =>
        api.checkSession().pipe(
          Effect.match({
            onSuccess: (authenticated) =>
              UploadAppMessage.RestoredSession({ authenticated }),
            onFailure: () =>
              UploadAppMessage.RestoredSession({ authenticated: false }),
          }),
        );
    }),
  );
}

export class LoadFormDefaults extends Command.Service<LoadFormDefaults>()(
  "upload/LoadFormDefaults",
  {
    success: UploadAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const browser = yield* BrowserEffects;
      return () =>
        Effect.gen(function* () {
          const speaker = yield* browser.getLastSpeaker();
          const date = yield* browser.getLocalTodayDate();
          return UploadAppMessage.LoadedFormDefaults({ speaker, date });
        });
    }),
  );
}

export class LoadLatestSermon extends Command.Service<LoadLatestSermon>()(
  "upload/LoadLatestSermon",
  {
    success: UploadAppMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      return () =>
        api.listSermons({ limit: 1, cacheBust: true }).pipe(
          Effect.match({
            onSuccess: ({ sermons }) =>
              UploadAppMessage.LoadedLatestSermon({
                sermon: sermons[0] ?? null,
              }),
            onFailure: () => UploadAppMessage.FailedLatestSermon(),
          }),
        );
    }),
  );
}

export class LogoutSession extends Command.Service<LogoutSession>()(
  "upload/LogoutSession",
  {
    success: UploadAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const slot = yield* AudioFileSlot;
      return () =>
        Effect.gen(function* () {
          yield* api.logout();
          yield* slot.clear();
          return UploadAppMessage.CompletedLogout();
        });
    }),
  );
}

export class SelectAudioFile extends Command.Service<SelectAudioFile>()(
  "upload/SelectAudioFile",
  {
    args: { file: Schema.NullOr(FileSchema) },
    success: UploadAppMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const browser = yield* BrowserEffects;
      const slot = yield* AudioFileSlot;
      return ({ file }) =>
        Effect.gen(function* () {
          yield* slot.setSelected(file);
          if (file === null) {
            return UploadAppMessage.ClearedAudio();
          }
          return yield* browser.readAudioDuration(file).pipe(
            Effect.match({
              onSuccess: (durationSeconds) =>
                UploadAppMessage.SucceededReadDuration({
                  fileName: file.name,
                  fileSize: file.size,
                  durationSeconds,
                }),
              onFailure: (err) =>
                UploadAppMessage.FailedReadDuration({ message: err.message }),
            }),
          );
        });
    }),
  );
}

export class UploadSermon extends Command.Service<UploadSermon>()(
  "upload/UploadSermon",
  {
    args: {
      title: Schema.String,
      speaker: Schema.String,
      date: Schema.String,
      description: Schema.String,
      keywords: Schema.Array(Schema.String),
      durationSeconds: Schema.Int,
    },
    success: UploadAppMessage,
    stream: true,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const browser = yield* BrowserEffects;
      const slot = yield* AudioFileSlot;

      return (args) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const file = yield* slot.getSelected();
            if (file === null) {
              return Stream.make(
                UploadAppMessage.FailedUpload({
                  message: "No audio file selected.",
                }),
              );
            }

            yield* browser.setLastSpeaker(args.speaker);
            const previousUpload = yield* slot.getUploaded();

            const uploadStream =
              previousUpload !== null && previousUpload.file === file
                ? Stream.make(
                    UploadAppMessage.UpdatedUploadProgress({ percent: 100 }),
                  ).pipe(
                    Stream.concat(
                      Stream.fromEffect(
                        api
                          .completeUpload({
                            id: previousUpload.id,
                            title: args.title,
                            description: args.description,
                            speaker: args.speaker,
                            date: args.date,
                            durationSeconds: args.durationSeconds,
                            audioUrl: previousUpload.audioUrl,
                            audioFileSize: file.size,
                            ...(args.keywords.length > 0
                              ? { keywords: args.keywords }
                              : {}),
                          })
                          .pipe(
                            Effect.flatMap((sermon) =>
                              Effect.gen(function* () {
                                yield* slot.clear();
                                const nextDate =
                                  yield* browser.getLocalTodayDate();
                                return UploadAppMessage.SucceededUpload({
                                  sermon,
                                  nextDate,
                                });
                              }),
                            ),
                          ),
                      ),
                    ),
                  )
                : Stream.unwrap(
                    api
                      .requestUploadUrl({
                        title: args.title,
                        description: args.description,
                        speaker: args.speaker,
                        date: args.date,
                        durationSeconds: args.durationSeconds,
                        contentType: CANONICAL_AUDIO_CONTENT_TYPE,
                        fileSize: file.size,
                      })
                      .pipe(
                        Effect.map((uploadTarget) =>
                          api
                            .uploadAudioToR2(uploadTarget.uploadUrl, file)
                            .pipe(
                              Stream.map((percent) =>
                                UploadAppMessage.UpdatedUploadProgress({
                                  percent,
                                }),
                              ),
                              Stream.concat(
                                Stream.fromEffect(
                                  Effect.gen(function* () {
                                    yield* slot.setUploaded({
                                      file,
                                      id: uploadTarget.id,
                                      audioUrl: uploadTarget.audioUrl,
                                    });
                                    const sermon = yield* api.completeUpload({
                                      id: uploadTarget.id,
                                      title: args.title,
                                      description: args.description,
                                      speaker: args.speaker,
                                      date: args.date,
                                      durationSeconds: args.durationSeconds,
                                      audioUrl: uploadTarget.audioUrl,
                                      audioFileSize: file.size,
                                      ...(args.keywords.length > 0
                                        ? { keywords: args.keywords }
                                        : {}),
                                    });
                                    yield* slot.clear();
                                    const nextDate =
                                      yield* browser.getLocalTodayDate();
                                    return UploadAppMessage.SucceededUpload({
                                      sermon,
                                      nextDate,
                                    });
                                  }),
                                ),
                              ),
                            ),
                        ),
                      ),
                  );

            return uploadStream.pipe(
              Stream.catchTag("UnauthorizedApiError", (err) =>
                Stream.make(
                  UploadAppMessage.SessionExpired({ message: err.message }),
                ),
              ),
              Stream.catch((err) =>
                Stream.fromEffect(
                  Effect.gen(function* () {
                    if (
                      err._tag === "ApiError" &&
                      err.status !== undefined &&
                      err.status >= 400 &&
                      err.status < 500
                    ) {
                      yield* slot.setUploaded(null);
                    }
                    return UploadAppMessage.FailedUpload({
                      message: err.message,
                    });
                  }),
                ),
              ),
            );
          }),
        );
    }),
  );
}

export class AutoDismissBanner extends Command.Service<AutoDismissBanner>()(
  "upload/AutoDismissBanner",
  {
    success: UploadAppMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(() =>
      Effect.sleep("5 seconds").pipe(
        Effect.as(UploadAppMessage.DismissedBanner()),
      ),
    ),
  );
}

const UploadAppModel = Schema.Struct({
  authStatus: Schema.Literals(["checking", "unauthenticated", "authenticated"]),
  title: Schema.String,
  speaker: Schema.String,
  date: Schema.String,
  description: Schema.String,
  keywords: Schema.String,
  fileInputKey: Schema.Int,
  audio: AudioSelectionState,
  uploading: Schema.Boolean,
  uploadProgress: Schema.Int,
  banner: Schema.NullOr(BannerState),
  latestSermon: LatestSermonState,
});

export const UploadAppNoDeps = Html.component({
  name: "UploadApp",
  model: UploadAppModel,
  message: UploadAppMessage,
}).make({
  init: ($) =>
    $.set({
      authStatus: "checking",
      title: "",
      speaker: "",
      date: "",
      description: "",
      keywords: "",
      fileInputKey: 0,
      audio: AudioSelectionState.Idle(),
      uploading: false,
      uploadProgress: 0,
      banner: null,
      latestSermon: LatestSermonState.Loading(),
    }).run(
      RestoreSession.make(),
      LoadFormDefaults.make(),
      LoadLatestSermon.make(),
    ),

  update: {
    RestoredSession: ($, { authenticated }) =>
      $.evolve({
        authStatus: authenticated ? "authenticated" : "unauthenticated",
      }),
    LoadedFormDefaults: ($, { speaker, date }) =>
      $.evolve({
        speaker: (current) => (current.length > 0 ? current : speaker),
        date: (current) => (current.length > 0 ? current : date),
      }),
    LoadedLatestSermon: ($, { sermon }) =>
      $.evolve({
        latestSermon:
          sermon === null
            ? LatestSermonState.Empty()
            : LatestSermonState.Loaded({ sermon }),
      }),
    FailedLatestSermon: ($) =>
      $.evolve({ latestSermon: LatestSermonState.Failed() }),
    CompletedLogin: ($) =>
      $.evolve({
        authStatus: "authenticated",
        banner: null,
      }).run(LoadLatestSermon.make()),
    ClickedLogout: ($) => $.run(LogoutSession.make()),
    CompletedLogout: ($) =>
      $.evolve({
        authStatus: "unauthenticated",
        uploading: false,
        uploadProgress: 0,
        audio: AudioSelectionState.Idle(),
        fileInputKey: (k) => k + 1,
      }).run(LoadLatestSermon.make()),
    UpdatedTitle: ($, { value }) => $.evolve({ title: value }),
    UpdatedSpeaker: ($, { value }) => $.evolve({ speaker: value }),
    UpdatedDate: ($, { value }) => $.evolve({ date: value }),
    UpdatedDescription: ($, { value }) => $.evolve({ description: value }),
    UpdatedKeywords: ($, { value }) => $.evolve({ keywords: value }),
    ChoseAudioFiles: ($, { files }) => {
      const file = files[0] ?? null;
      if (file === null) {
        return $.evolve({ audio: AudioSelectionState.Idle() }).run(
          SelectAudioFile.make({ file: null }),
        );
      }
      return $.evolve({
        audio: AudioSelectionState.Reading({ fileName: file.name }),
      }).run(SelectAudioFile.make({ file }));
    },
    ClearedAudio: ($) => $.evolve({ audio: AudioSelectionState.Idle() }),
    SucceededReadDuration: ($, { fileName, fileSize, durationSeconds }) =>
      $.evolve({
        audio: AudioSelectionState.Ready({
          fileName,
          fileSize,
          durationSeconds,
        }),
      }),
    FailedReadDuration: ($, { message }) =>
      $.evolve({
        audio: AudioSelectionState.Invalid({ message }),
      }),
    SubmittedUploadForm: ($) => {
      if ($.model.uploading) {
        return $.model;
      }
      if ($.model.authStatus !== "authenticated") {
        return $.evolve({
          authStatus: "unauthenticated",
          banner: { text: "Not authenticated", tone: "error" },
        }).run(Command.interrupt(AutoDismissBanner));
      }
      const title = $.model.title.trim();
      const speaker = $.model.speaker.trim();
      const date = $.model.date.trim();
      const description = $.model.description.trim();
      if (!title || !speaker || !description) {
        return $.evolve({
          banner: {
            text: "Please fill in title, speaker, and description.",
            tone: "error",
          },
        }).run(Command.interrupt(AutoDismissBanner));
      }
      if (!isValidCalendarDate(date)) {
        return $.evolve({
          banner: { text: "Please select a valid sermon date.", tone: "error" },
        }).run(Command.interrupt(AutoDismissBanner));
      }
      if ($.model.audio._tag === "Reading") {
        return $.evolve({
          banner: {
            text: "Please wait for audio duration to be calculated.",
            tone: "error",
          },
        }).run(Command.interrupt(AutoDismissBanner));
      }
      if ($.model.audio._tag !== "Ready") {
        return $.evolve({
          banner: {
            text:
              $.model.audio._tag === "Invalid"
                ? $.model.audio.message
                : "Please select a valid MP3 audio file.",
            tone: "error",
          },
        }).run(Command.interrupt(AutoDismissBanner));
      }

      const keywords = normalizeKeywords($.model.keywords.split(","));
      return $.evolve({
        uploading: true,
        uploadProgress: 0,
        banner: null,
      }).run(
        Command.interrupt(AutoDismissBanner),
        UploadSermon.make({
          title,
          speaker,
          date,
          description,
          keywords,
          durationSeconds: $.model.audio.durationSeconds,
        }),
      );
    },
    UpdatedUploadProgress: ($, { percent }) =>
      $.evolve({ uploadProgress: percent }),
    SucceededUpload: ($, { nextDate }) =>
      $.evolve({
        title: "",
        description: "",
        keywords: "",
        date: nextDate,
        fileInputKey: (k) => k + 1,
        audio: AudioSelectionState.Idle(),
        uploading: false,
        uploadProgress: 0,
        banner: { text: "Sermon uploaded successfully!", tone: "success" },
      }).run(LoadLatestSermon.make(), AutoDismissBanner.make()),
    FailedUpload: ($, { message }) =>
      $.evolve({
        uploading: false,
        banner: { text: message, tone: "error" },
      }).run(Command.interrupt(AutoDismissBanner)),
    SessionExpired: ($, { message }) =>
      $.evolve({
        authStatus: "unauthenticated",
        uploading: false,
        uploadProgress: 0,
        banner: { text: message, tone: "error" },
      }).run(Command.interrupt(AutoDismissBanner)),
    DismissedBanner: ($) => $.evolve({ banner: null }),
  },

  view: (h, model) =>
    h.div.class("container").children(
      h.div
        .class("logo-container")
        .children(
          h.img
            .attrs({ src: "/images/followers_logo.png", alt: "Followers Logo" })
            .class("logo"),
        ),
      h.header(
        h.h1("Sermon Manager"),
        h.nav(h.a.attr("href", "/sermons.html").children("View Sermons")),
      ),
      h.main(
        model.authStatus === "checking"
          ? h.section(h.p.class("loading").children("Checking session..."))
          : model.authStatus === "unauthenticated"
            ? h.div(
                model.banner !== null
                  ? h.p
                      .attr("role", "alert")
                      .class("message", model.banner.tone)
                      .children(model.banner.text)
                  : null,
                LoginForm(h, {
                  onEmit: {
                    LoggedIn: () => UploadAppMessage.CompletedLogin(),
                  },
                }),
              )
            : h.section.attr("id", "upload-section").children(
                h.h2("Upload New Sermon"),
                h.form
                  .attr("id", "upload-form")
                  .on("submit", UploadAppMessage.SubmittedUploadForm())
                  .children(
                    h.div.class("form-group").children(
                      h.label.attr("for", "title").children("Sermon Title"),
                      h.input
                        .attrs({
                          type: "text",
                          id: "title",
                          name: "title",
                          required: "",
                        })
                        .value(model.title)
                        .disabled(model.uploading)
                        .on("input", ({ value }) =>
                          UploadAppMessage.UpdatedTitle({ value }),
                        ),
                    ),
                    h.div.class("form-group").children(
                      h.label.attr("for", "speaker").children("Speaker"),
                      h.input
                        .attrs({
                          type: "text",
                          id: "speaker",
                          name: "speaker",
                          required: "",
                        })
                        .value(model.speaker)
                        .disabled(model.uploading)
                        .on("input", ({ value }) =>
                          UploadAppMessage.UpdatedSpeaker({ value }),
                        ),
                    ),
                    h.div.class("form-group").children(
                      h.label.attr("for", "date").children("Date"),
                      h.input
                        .attrs({
                          type: "date",
                          id: "date",
                          name: "date",
                          required: "",
                        })
                        .value(model.date)
                        .disabled(model.uploading)
                        .on("input", ({ value }) =>
                          UploadAppMessage.UpdatedDate({ value }),
                        ),
                    ),
                    h.div.class("form-group").children(
                      h.label
                        .attr("for", "description")
                        .children("Description"),
                      h.textarea
                        .attrs({
                          id: "description",
                          name: "description",
                          rows: "4",
                          required: "",
                        })
                        .value(model.description)
                        .disabled(model.uploading)
                        .on("input", ({ value }) =>
                          UploadAppMessage.UpdatedDescription({ value }),
                        ),
                    ),
                    h.div.class("form-group").children(
                      h.label
                        .attr("for", "keywords")
                        .children("Tags (comma-separated)"),
                      h.input
                        .attrs({
                          type: "text",
                          id: "keywords",
                          name: "keywords",
                          placeholder: "e.g., colossians, acts, romans",
                        })
                        .value(model.keywords)
                        .disabled(model.uploading)
                        .on("input", ({ value }) =>
                          UploadAppMessage.UpdatedKeywords({ value }),
                        ),
                      h.small
                        .class("help-text")
                        .children(
                          "Add tags to organize sermons into playlists",
                        ),
                    ),
                    h.div.class("form-group").children(
                      h.label.attr("for", "audio").children("Audio File (MP3)"),
                      h.input
                        .key(`audio-file-${model.fileInputKey}`)
                        .attrs({
                          type: "file",
                          id: "audio",
                          name: "audio",
                          accept: ".mp3,audio/mpeg",
                        })
                        .disabled(model.uploading)
                        .on("change", ({ files }) =>
                          UploadAppMessage.ChoseAudioFiles({ files }),
                        ),
                      AudioSelectionState.match(model.audio, {
                        Idle: () => null,
                        Reading: () =>
                          h.p
                            .attrs({ id: "duration-info", role: "status" })
                            .class("info")
                            .children("Calculating duration..."),
                        Ready: ({ fileName, durationSeconds }) =>
                          h.p
                            .attrs({ id: "duration-info", role: "status" })
                            .class("info")
                            .children(
                              `Selected: ${fileName} • Duration: ${formatDuration(durationSeconds)}`,
                            ),
                        Invalid: ({ message }) =>
                          h.p
                            .attrs({ id: "duration-info", role: "alert" })
                            .class("error")
                            .children(message),
                      }),
                    ),
                    model.uploading
                      ? Progress(h, {
                          props: { value: model.uploadProgress, max: 100 },
                          view: (progress) =>
                            progress
                              .root(
                                h.div
                                  .attr("id", "progress-container")
                                  .class("progress-container"),
                              )
                              .children(
                                progress
                                  .label(h.span.class("visually-hidden"))
                                  .children("Audio upload progress"),
                                progress
                                  .track(h.div.class("progress-bar"))
                                  .children(
                                    progress.indicator(
                                      h.div
                                        .attr("id", "progress-fill")
                                        .class("progress-fill"),
                                    ),
                                  ),
                                progress
                                  .value(
                                    h.span
                                      .attr("id", "progress-text")
                                      .class("progress-text"),
                                  )
                                  .children(`${model.uploadProgress}%`),
                              ),
                        })
                      : null,
                    h.button
                      .attrs({ type: "submit", id: "submit-btn" })
                      .disabled(model.uploading)
                      .children(
                        model.uploading ? "Uploading..." : "Upload Sermon",
                      ),
                    h.button
                      .attrs({ type: "button", id: "logout-btn" })
                      .class("secondary")
                      .disabled(model.uploading)
                      .on("click", UploadAppMessage.ClickedLogout())
                      .children("Logout"),
                  ),
                model.banner !== null
                  ? h.p
                      .attrs({
                        id: "upload-message",
                        role:
                          model.banner.tone === "error" ? "alert" : "status",
                      })
                      .class("message", model.banner.tone)
                      .children(model.banner.text)
                  : null,
              ),
        h.section.attr("id", "sermons-list-section").children(
          h.h2("Latest Sermon"),
          h.div.attr("id", "sermons-list").children(
            LatestSermonState.match(model.latestSermon, {
              Loading: () => h.p("Loading sermons..."),
              Empty: () => h.p("No sermons uploaded yet."),
              Failed: () => h.p("Error loading sermons."),
              Loaded: ({ sermon }) =>
                SermonCardView(h, {
                  sermon,
                  monthStyle: "long",
                  showTags: true,
                }),
            }),
          ),
        ),
      ),
    ),
});

export const UploadAppCommandsLayer = Layer.mergeAll(
  RestoreSession.layer,
  LoadFormDefaults.layer,
  LoadLatestSermon.layer,
  LogoutSession.layer,
  SelectAudioFile.layer,
  UploadSermon.layer,
  AutoDismissBanner.layer,
).pipe(Layer.provide(AudioFileSlot.layer));

export const UploadApp = UploadAppNoDeps.pipe(
  Component.provide(UploadAppCommandsLayer),
);
