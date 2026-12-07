import { Effect, Layer, Schema, Stream } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { AlertDialog, Dialog, DialogDismissReason } from "effect/ui/kit";
import {
  CANONICAL_AUDIO_CONTENT_TYPE,
  formatDuration,
  isSafeHttpUrl,
  isValidCalendarDate,
  normalizeKeywords,
  sortSermons,
} from "../../shared/format.js";
import { SermonSchema, type Sermon } from "../../shared/schemas.js";
import { SermonCardView } from "../components/SermonCard.js";
import { SermonApi } from "../services/api.js";
import { AudioFileSlot, BrowserEffects } from "../services/browser.js";

const PAGE_LIMIT = 10;
const FileSchema = Schema.instanceOf(File);

const ReplacementAudioState = UiSchema.TaggedEnum({
  None: {},
  Reading: { fileName: Schema.String },
  Ready: {
    fileName: Schema.String,
    fileSize: Schema.Int,
    durationSeconds: Schema.Int,
  },
  Invalid: { message: Schema.String },
});

const MessageBanner = Schema.Struct({
  text: Schema.String,
  tone: Schema.Literals(["success", "error", "info"]),
});

const EditorModel = Schema.Struct({
  sermon: SermonSchema,
  title: Schema.String,
  speaker: Schema.String,
  date: Schema.String,
  description: Schema.String,
  keywords: Schema.String,
  durationSeconds: Schema.String,
  saving: Schema.Boolean,
  message: Schema.NullOr(MessageBanner),
  replacement: ReplacementAudioState,
  fileInputKey: Schema.Int,
});

const DeleteConfirmModel = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  deleting: Schema.Boolean,
});

export const SermonsAppMessage = UiSchema.TaggedEnum({
  VerifiedAuth: { authenticated: Schema.Boolean },
  ClickedLogout: {},
  CompletedLogout: {},
  LoadedPage: {
    append: Schema.Boolean,
    sermons: Schema.Array(SermonSchema),
    total: Schema.Int,
    hasMore: Schema.Boolean,
  },
  FailedLoadPage: { append: Schema.Boolean, message: Schema.String },
  ClickedLoadMore: {},
  ToggledDescription: { id: Schema.String },
  ClickedEdit: { id: Schema.String },
  RequestedCloseEditor: { reason: DialogDismissReason },
  UpdatedEditTitle: { value: Schema.String },
  UpdatedEditSpeaker: { value: Schema.String },
  UpdatedEditDate: { value: Schema.String },
  UpdatedEditDescription: { value: Schema.String },
  UpdatedEditKeywords: { value: Schema.String },
  UpdatedEditDuration: { value: Schema.String },
  ChoseReplacementFiles: { files: Schema.Array(FileSchema) },
  ClearedReplacementAudio: {},
  SucceededReplacementDuration: {
    fileName: Schema.String,
    fileSize: Schema.Int,
    durationSeconds: Schema.Int,
  },
  FailedReplacementDuration: { message: Schema.String },
  SubmittedEditForm: {},
  UpdatedEditProgress: { text: Schema.String },
  SucceededSaveEdit: { sermon: SermonSchema },
  FailedSaveEdit: { message: Schema.String },
  ClickedDelete: { id: Schema.String },
  RequestedCloseDelete: { reason: DialogDismissReason },
  ConfirmedDelete: {},
  SucceededDelete: { id: Schema.String },
  FailedDelete: { message: Schema.String, unauthorized: Schema.Boolean },
});

export class CheckAdminSession extends Command.Service<CheckAdminSession>()(
  "sermons/CheckAdminSession",
  {
    success: SermonsAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const browser = yield* BrowserEffects;
      return () =>
        api.checkSession().pipe(
          Effect.catch(() => Effect.succeed(false)),
          Effect.flatMap((authenticated) =>
            authenticated
              ? Effect.succeed(
                  SermonsAppMessage.VerifiedAuth({ authenticated: true }),
                )
              : browser
                  .navigateTo("/index.html")
                  .pipe(
                    Effect.as(
                      SermonsAppMessage.VerifiedAuth({ authenticated: false }),
                    ),
                  ),
          ),
        );
    }),
  );
}

export class LogoutAndRedirect extends Command.Service<LogoutAndRedirect>()(
  "sermons/LogoutAndRedirect",
  {
    success: SermonsAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const browser = yield* BrowserEffects;
      return () =>
        Effect.gen(function* () {
          yield* api.logout();
          yield* browser.navigateTo("/index.html");
          return SermonsAppMessage.CompletedLogout();
        });
    }),
  );
}

export class LoadSermonsPage extends Command.Service<LoadSermonsPage>()(
  "sermons/LoadSermonsPage",
  {
    args: { offset: Schema.Int, append: Schema.Boolean },
    success: SermonsAppMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      return ({ offset, append }) =>
        api.listSermons({ offset, limit: PAGE_LIMIT, cacheBust: true }).pipe(
          Effect.match({
            onSuccess: ({ sermons, total, hasMore }) =>
              SermonsAppMessage.LoadedPage({
                append,
                sermons,
                total,
                hasMore,
              }),
            onFailure: () =>
              SermonsAppMessage.FailedLoadPage({
                append,
                message: append
                  ? "Error loading more sermons. Please try again."
                  : "Error loading sermons.",
              }),
          }),
        );
    }),
  );
}

export class SelectReplacementAudio extends Command.Service<SelectReplacementAudio>()(
  "sermons/SelectReplacementAudio",
  {
    args: { file: Schema.NullOr(FileSchema) },
    success: SermonsAppMessage,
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
            return SermonsAppMessage.ClearedReplacementAudio();
          }
          return yield* browser.readAudioDuration(file).pipe(
            Effect.match({
              onSuccess: (durationSeconds) =>
                SermonsAppMessage.SucceededReplacementDuration({
                  fileName: file.name,
                  fileSize: file.size,
                  durationSeconds,
                }),
              onFailure: (err) =>
                SermonsAppMessage.FailedReplacementDuration({
                  message: err.message,
                }),
            }),
          );
        });
    }),
  );
}

export class ClearReplacementSlot extends Command.Service<ClearReplacementSlot>()(
  "sermons/ClearReplacementSlot",
  {
    success: Schema.Void,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const slot = yield* AudioFileSlot;
      return () => slot.clear();
    }),
  );
}

export class SaveEditedSermon extends Command.Service<SaveEditedSermon>()(
  "sermons/SaveEditedSermon",
  {
    args: {
      id: Schema.String,
      title: Schema.String,
      speaker: Schema.String,
      date: Schema.String,
      uploadDate: Schema.String,
      description: Schema.String,
      keywords: Schema.Array(Schema.String),
      durationSeconds: Schema.Int,
    },
    success: SermonsAppMessage,
    stream: true,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const slot = yield* AudioFileSlot;

      return (args) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const file = yield* slot.getSelected();
            const previousUpload = yield* slot.getUploaded();

            const saveStream =
              file === null
                ? Stream.fromEffect(
                    api
                      .updateSermon({
                        id: args.id,
                        title: args.title,
                        speaker: args.speaker,
                        date: args.date,
                        description: args.description,
                        keywords: args.keywords,
                        durationSeconds: args.durationSeconds,
                      })
                      .pipe(
                        Effect.map((sermon) =>
                          SermonsAppMessage.SucceededSaveEdit({ sermon }),
                        ),
                      ),
                  )
                : previousUpload !== null && previousUpload.file === file
                  ? Stream.fromEffect(
                      Effect.gen(function* () {
                        const sermon = yield* api.updateSermon({
                          id: args.id,
                          title: args.title,
                          speaker: args.speaker,
                          date: args.date,
                          description: args.description,
                          keywords: args.keywords,
                          durationSeconds: args.durationSeconds,
                          audioUrl: previousUpload.audioUrl,
                          audioFileSize: file.size,
                        });
                        yield* slot.clear();
                        return SermonsAppMessage.SucceededSaveEdit({ sermon });
                      }),
                    )
                  : Stream.unwrap(
                      api
                        .requestUploadUrl({
                          title: args.title,
                          description: args.description,
                          speaker: args.speaker,
                          date: args.uploadDate,
                          durationSeconds: args.durationSeconds,
                          contentType: CANONICAL_AUDIO_CONTENT_TYPE,
                          fileSize: file.size,
                        })
                        .pipe(
                          Effect.map((uploadTarget) =>
                            Stream.make(
                              SermonsAppMessage.UpdatedEditProgress({
                                text: "Uploading replacement audio...",
                              }),
                            ).pipe(
                              Stream.concat(
                                api
                                  .uploadAudioToR2(uploadTarget.uploadUrl, file)
                                  .pipe(
                                    Stream.map((percent) =>
                                      SermonsAppMessage.UpdatedEditProgress({
                                        text: `Uploading replacement audio... ${percent}%`,
                                      }),
                                    ),
                                  ),
                              ),
                              Stream.concat(
                                Stream.fromEffect(
                                  Effect.gen(function* () {
                                    yield* slot.setUploaded({
                                      file,
                                      id: uploadTarget.id,
                                      audioUrl: uploadTarget.audioUrl,
                                    });
                                    const sermon = yield* api.updateSermon({
                                      id: args.id,
                                      title: args.title,
                                      speaker: args.speaker,
                                      date: args.date,
                                      description: args.description,
                                      keywords: args.keywords,
                                      durationSeconds: args.durationSeconds,
                                      audioUrl: uploadTarget.audioUrl,
                                      audioFileSize: file.size,
                                    });
                                    yield* slot.clear();
                                    return SermonsAppMessage.SucceededSaveEdit({
                                      sermon,
                                    });
                                  }),
                                ),
                              ),
                            ),
                          ),
                        ),
                    );

            return saveStream.pipe(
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
                    return SermonsAppMessage.FailedSaveEdit({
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

export class DeleteSermonCommand extends Command.Service<DeleteSermonCommand>()(
  "sermons/DeleteSermonCommand",
  {
    args: { id: Schema.String },
    success: SermonsAppMessage,
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* SermonApi;
      const browser = yield* BrowserEffects;
      return ({ id }) =>
        api.deleteSermon(id).pipe(
          Effect.matchEffect({
            onSuccess: () =>
              Effect.succeed(SermonsAppMessage.SucceededDelete({ id })),
            onFailure: (err) =>
              err._tag === "UnauthorizedApiError"
                ? browser.navigateTo("/index.html").pipe(
                    Effect.as(
                      SermonsAppMessage.FailedDelete({
                        message: err.message,
                        unauthorized: true,
                      }),
                    ),
                  )
                : Effect.succeed(
                    SermonsAppMessage.FailedDelete({
                      message: err.message,
                      unauthorized: false,
                    }),
                  ),
          }),
        );
    }),
  );
}

const SermonsAppModel = Schema.Struct({
  authChecked: Schema.Boolean,
  authenticated: Schema.Boolean,
  loading: Schema.Boolean,
  loadingMore: Schema.Boolean,
  loadError: Schema.NullOr(Schema.String),
  sermons: Schema.Array(SermonSchema),
  total: Schema.Int,
  hasMore: Schema.Boolean,
  expandedIds: Schema.Array(Schema.String),
  listBanner: Schema.NullOr(MessageBanner),
  editor: Schema.NullOr(EditorModel),
  deleteTarget: Schema.NullOr(DeleteConfirmModel),
});

function createEditorState(sermon: Sermon): typeof EditorModel.Type {
  return {
    sermon,
    title: sermon.title,
    speaker: sermon.speaker,
    date: sermon.date.slice(0, 10),
    description: sermon.description,
    keywords: (sermon.keywords ?? []).join(", "),
    durationSeconds: String(sermon.durationSeconds),
    saving: false,
    message: null,
    replacement: ReplacementAudioState.None(),
    fileInputKey: 0,
  };
}

export const SermonsAppNoDeps = Html.component({
  name: "SermonsApp",
  model: SermonsAppModel,
  message: SermonsAppMessage,
}).make({
  init: ($) =>
    $.set({
      authChecked: false,
      authenticated: false,
      loading: true,
      loadingMore: false,
      loadError: null,
      sermons: [],
      total: 0,
      hasMore: false,
      expandedIds: [],
      listBanner: null,
      editor: null,
      deleteTarget: null,
    }).run(CheckAdminSession.make()),

  update: {
    VerifiedAuth: ($, { authenticated }) =>
      authenticated
        ? $.evolve({
            authChecked: true,
            authenticated: true,
            loading: true,
          }).run(LoadSermonsPage.make({ offset: 0, append: false }))
        : $.evolve({
            authChecked: true,
            authenticated: false,
            loading: false,
          }),

    ClickedLogout: ($) => $.run(LogoutAndRedirect.make()),
    CompletedLogout: ($) => $.evolve({ authenticated: false }),

    LoadedPage: ($, { append, sermons, total, hasMore }) => {
      const nextSermons = append
        ? [
            ...$.model.sermons,
            ...sermons.filter(
              (incoming) =>
                !$.model.sermons.some(
                  (existing) => existing.id === incoming.id,
                ),
            ),
          ]
        : sermons;
      return $.evolve({
        loading: false,
        loadingMore: false,
        loadError: null,
        sermons: nextSermons,
        total,
        hasMore,
      });
    },

    FailedLoadPage: ($, { append, message }) =>
      append
        ? $.evolve({
            loadingMore: false,
            listBanner: { text: message, tone: "error" },
          })
        : $.evolve({
            loading: false,
            loadError: message,
          }),

    ClickedLoadMore: ($) =>
      $.model.loadingMore || !$.model.hasMore
        ? $.model
        : $.evolve({ loadingMore: true, listBanner: null }).run(
            LoadSermonsPage.make({
              offset: $.model.sermons.length,
              append: true,
            }),
          ),

    ToggledDescription: ($, { id }) =>
      $.evolve({
        expandedIds: (ids) =>
          ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
      }),

    ClickedEdit: ($, { id }) => {
      const sermon = $.model.sermons.find((item) => item.id === id);
      if (!sermon) {
        return $.model;
      }
      return $.evolve({
        editor: createEditorState(sermon),
      }).run(Command.asNoop(ClearReplacementSlot.make()));
    },

    RequestedCloseEditor: ($) => {
      if ($.model.editor?.saving) {
        return $.model;
      }
      return $.evolve({ editor: null }).run(
        Command.interrupt(SelectReplacementAudio),
        Command.asNoop(ClearReplacementSlot.make()),
      );
    },

    UpdatedEditTitle: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, title: value } : null),
      }),
    UpdatedEditSpeaker: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, speaker: value } : null),
      }),
    UpdatedEditDate: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, date: value } : null),
      }),
    UpdatedEditDescription: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, description: value } : null),
      }),
    UpdatedEditKeywords: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, keywords: value } : null),
      }),
    UpdatedEditDuration: ($, { value }) =>
      $.evolve({
        editor: (ed) => (ed ? { ...ed, durationSeconds: value } : null),
      }),

    ChoseReplacementFiles: ($, { files }) => {
      const editor = $.model.editor;
      if (!editor) {
        return $.model;
      }
      const file = files[0] ?? null;
      if (file === null) {
        return $.evolve({
          editor: {
            ...editor,
            replacement: ReplacementAudioState.None(),
            durationSeconds: String(editor.sermon.durationSeconds),
            message: null,
          },
        }).run(SelectReplacementAudio.make({ file: null }));
      }
      return $.evolve({
        editor: {
          ...editor,
          replacement: ReplacementAudioState.Reading({ fileName: file.name }),
          message: null,
        },
      }).run(SelectReplacementAudio.make({ file }));
    },

    ClearedReplacementAudio: ($) =>
      $.evolve({
        editor: (ed) =>
          ed ? { ...ed, replacement: ReplacementAudioState.None() } : null,
      }),

    SucceededReplacementDuration: (
      $,
      { fileName, fileSize, durationSeconds },
    ) =>
      $.evolve({
        editor: (ed) =>
          ed
            ? {
                ...ed,
                durationSeconds: String(durationSeconds),
                replacement: ReplacementAudioState.Ready({
                  fileName,
                  fileSize,
                  durationSeconds,
                }),
              }
            : null,
      }),

    FailedReplacementDuration: ($, { message }) =>
      $.evolve({
        editor: (ed) =>
          ed
            ? {
                ...ed,
                replacement: ReplacementAudioState.Invalid({ message }),
              }
            : null,
      }),

    SubmittedEditForm: ($) => {
      const editor = $.model.editor;
      if (!editor || editor.saving) {
        return $.model;
      }
      if (editor.replacement._tag === "Reading") {
        return $.evolve({
          editor: {
            ...editor,
            message: {
              text: "Please wait for the audio duration to be calculated.",
              tone: "info",
            },
          },
        });
      }
      if (editor.replacement._tag === "Invalid") {
        return $.evolve({
          editor: {
            ...editor,
            message: { text: editor.replacement.message, tone: "error" },
          },
        });
      }
      const title = editor.title.trim();
      const speaker = editor.speaker.trim();
      const description = editor.description.trim();
      const dateInput = editor.date.trim();
      const durationSeconds = Number(editor.durationSeconds);

      if (!title || !speaker || !description) {
        return $.evolve({
          editor: {
            ...editor,
            message: {
              text: "Title, speaker, and description are required.",
              tone: "error",
            },
          },
        });
      }
      if (!isValidCalendarDate(dateInput)) {
        return $.evolve({
          editor: {
            ...editor,
            message: { text: "Please enter a valid date.", tone: "error" },
          },
        });
      }
      if (!Number.isSafeInteger(durationSeconds) || durationSeconds <= 0) {
        return $.evolve({
          editor: {
            ...editor,
            message: {
              text: "Duration must be a positive whole number of seconds.",
              tone: "error",
            },
          },
        });
      }

      // Preserve the publication time on legacy ISO records unless the date changed.
      const dateToSave =
        dateInput === editor.sermon.date.slice(0, 10)
          ? editor.sermon.date
          : dateInput;
      const keywords = normalizeKeywords(editor.keywords.split(","));

      return $.evolve({
        editor: {
          ...editor,
          saving: true,
          message: { text: "Saving changes...", tone: "info" },
        },
      }).run(
        SaveEditedSermon.make({
          id: editor.sermon.id,
          title,
          speaker,
          date: dateToSave,
          uploadDate: dateInput,
          description,
          keywords,
          durationSeconds,
        }),
      );
    },

    UpdatedEditProgress: ($, { text }) =>
      $.evolve({
        editor: (ed) =>
          ed ? { ...ed, message: { text, tone: "info" } } : null,
      }),

    SucceededSaveEdit: ($, { sermon }) =>
      $.evolve({
        sermons: (items) =>
          sortSermons(
            items.map((item) => (item.id === sermon.id ? sermon : item)),
          ),
        editor: null,
        listBanner: { text: "Sermon updated successfully!", tone: "success" },
      }),

    FailedSaveEdit: ($, { message }) =>
      $.evolve({
        editor: (ed) =>
          ed
            ? {
                ...ed,
                saving: false,
                message: { text: message, tone: "error" },
              }
            : null,
      }),

    ClickedDelete: ($, { id }) => {
      const sermon = $.model.sermons.find((item) => item.id === id);
      if (!sermon) {
        return $.model;
      }
      return $.evolve({
        deleteTarget: { id: sermon.id, title: sermon.title, deleting: false },
      });
    },

    RequestedCloseDelete: ($) =>
      $.model.deleteTarget?.deleting
        ? $.model
        : $.evolve({ deleteTarget: null }),

    ConfirmedDelete: ($) => {
      const target = $.model.deleteTarget;
      if (!target || target.deleting) {
        return $.model;
      }
      return $.evolve({
        deleteTarget: { ...target, deleting: true },
        listBanner: null,
      }).run(DeleteSermonCommand.make({ id: target.id }));
    },

    SucceededDelete: ($, { id }) =>
      $.evolve({
        sermons: (items) => items.filter((item) => item.id !== id),
        expandedIds: (ids) => ids.filter((item) => item !== id),
        total: (t) => Math.max(0, t - 1),
        deleteTarget: null,
        listBanner: { text: "Sermon deleted successfully!", tone: "success" },
      }),

    FailedDelete: ($, { message }) =>
      $.evolve({
        deleteTarget: null,
        listBanner: { text: message, tone: "error" },
      }),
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
        h.h1("Sermons"),
        h.nav(
          h.a.attr("href", "/index.html").children("Upload Sermon"),
          h.button
            .attrs({ type: "button", id: "logout-btn" })
            .class("secondary")
            .on("click", SermonsAppMessage.ClickedLogout())
            .children("Logout"),
        ),
      ),
      h.main(
        model.listBanner !== null
          ? h.p
              .attrs({
                id: "sermons-message",
                role: model.listBanner.tone === "error" ? "alert" : "status",
              })
              .class("message", model.listBanner.tone)
              .children(model.listBanner.text)
          : null,
        h.div.attr("id", "sermons-container").children(
          model.loading
            ? h.p.class("loading").children("Loading sermons...")
            : model.loadError !== null
              ? h.p.class("loading").children(model.loadError)
              : model.sermons.length === 0
                ? h.p.class("loading").children("No sermons available.")
                : model.sermons.map((sermon) =>
                    h.div.key(sermon.id).children(
                      SermonCardView(h, {
                        sermon,
                        monthStyle: "long",
                        showTags: true,
                        collapsible: true,
                        expanded: model.expandedIds.includes(sermon.id),
                        onToggleDescription:
                          SermonsAppMessage.ToggledDescription({
                            id: sermon.id,
                          }),
                        onEdit: SermonsAppMessage.ClickedEdit({
                          id: sermon.id,
                        }),
                        onDelete: SermonsAppMessage.ClickedDelete({
                          id: sermon.id,
                        }),
                      }),
                    ),
                  ),
        ),
        model.hasMore
          ? h.div
              .attr("id", "pagination")
              .class("pagination")
              .children(
                h.button
                  .attrs({ type: "button", id: "load-more" })
                  .class("secondary")
                  .disabled(model.loadingMore)
                  .on("click", SermonsAppMessage.ClickedLoadMore())
                  .children(model.loadingMore ? "Loading..." : "Load More"),
              )
          : null,
      ),

      // Accessible Edit Sermon Dialog (effect/ui/kit)
      Dialog(h, {
        key: "edit-sermon",
        props: { open: model.editor !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: ({ reason }) =>
            SermonsAppMessage.RequestedCloseEditor({ reason }),
          Settled: () => undefined,
        },
        view: (dialog) => {
          const editor = model.editor;
          return h.div(
            dialog.portal(h.div)?.children(
              dialog.backdrop(h.div.class("dialog-backdrop")),
              dialog.viewport(h.div.class("dialog-viewport")).children(
                dialog
                  .popup(h.div.attr("id", "edit-dialog").class("dialog-popup"))
                  .children(
                    dialog
                      .title(h.h2.attr("id", "edit-heading"))
                      .children("Edit Sermon"),
                    editor !== null
                      ? h.form
                          .attrs({
                            id: "edit-form",
                            "aria-busy": editor.saving ? "true" : undefined,
                          })
                          .on("submit", SermonsAppMessage.SubmittedEditForm())
                          .children(
                            h.fieldset
                              .attr("id", "edit-fields")
                              .disabled(editor.saving)
                              .children(
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-title")
                                    .children("Sermon Title"),
                                  h.input
                                    .attrs({
                                      type: "text",
                                      id: "edit-title",
                                      name: "title",
                                      required: "",
                                    })
                                    .value(editor.title)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditTitle({
                                        value,
                                      }),
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-speaker")
                                    .children("Speaker"),
                                  h.input
                                    .attrs({
                                      type: "text",
                                      id: "edit-speaker",
                                      name: "speaker",
                                      required: "",
                                    })
                                    .value(editor.speaker)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditSpeaker({
                                        value,
                                      }),
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-date")
                                    .children("Date"),
                                  h.input
                                    .attrs({
                                      type: "date",
                                      id: "edit-date",
                                      name: "date",
                                      required: "",
                                    })
                                    .value(editor.date)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditDate({
                                        value,
                                      }),
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-description")
                                    .children("Description"),
                                  h.textarea
                                    .attrs({
                                      id: "edit-description",
                                      name: "description",
                                      rows: "4",
                                      required: "",
                                    })
                                    .value(editor.description)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditDescription({
                                        value,
                                      }),
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-keywords")
                                    .children("Tags (comma-separated)"),
                                  h.input
                                    .attrs({
                                      type: "text",
                                      id: "edit-keywords",
                                      name: "keywords",
                                      placeholder:
                                        "e.g., colossians, acts, romans",
                                    })
                                    .value(editor.keywords)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditKeywords({
                                        value,
                                      }),
                                    ),
                                  h.small
                                    .class("help-text")
                                    .children(
                                      "Add tags to organize sermons into playlists",
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-duration")
                                    .children("Duration (seconds)"),
                                  h.input
                                    .attrs({
                                      type: "number",
                                      id: "edit-duration",
                                      name: "durationSeconds",
                                      min: "1",
                                      step: "1",
                                      required: "",
                                    })
                                    .value(editor.durationSeconds)
                                    .on("input", ({ value }) =>
                                      SermonsAppMessage.UpdatedEditDuration({
                                        value,
                                      }),
                                    ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-current-audio")
                                    .children("Current Audio"),
                                  isSafeHttpUrl(editor.sermon.audioUrl)
                                    ? h.div(
                                        h.a
                                          .attrs({
                                            id: "edit-audio-link",
                                            href: editor.sermon.audioUrl,
                                            target: "_blank",
                                            rel: "noopener noreferrer",
                                          })
                                          .children(
                                            editor.sermon.audioUrl
                                              .split("/")
                                              .pop() || "Open current audio",
                                          ),
                                        h.audio.attrs({
                                          id: "edit-current-audio",
                                          controls: "",
                                          src: editor.sermon.audioUrl,
                                        }),
                                      )
                                    : h.p
                                        .class("error")
                                        .children(
                                          "Current audio link invalid.",
                                        ),
                                ),
                                h.div.class("form-group").children(
                                  h.label
                                    .attr("for", "edit-audio")
                                    .children("Replace Audio File (MP3)"),
                                  h.input
                                    .key(`edit-audio-${editor.fileInputKey}`)
                                    .attrs({
                                      type: "file",
                                      id: "edit-audio",
                                      accept: ".mp3,audio/mpeg",
                                      "aria-describedby": "edit-audio-help",
                                    })
                                    .on("change", ({ files }) =>
                                      SermonsAppMessage.ChoseReplacementFiles({
                                        files,
                                      }),
                                    ),
                                  h.small
                                    .attr("id", "edit-audio-help")
                                    .class("help-text")
                                    .children(
                                      "Optional. Keep this empty to use the current audio. Maximum 200MB.",
                                    ),
                                  ReplacementAudioState.match(
                                    editor.replacement,
                                    {
                                      None: () => null,
                                      Reading: () =>
                                        h.p
                                          .attrs({
                                            id: "edit-duration-info",
                                            role: "status",
                                          })
                                          .class("info")
                                          .children("Calculating duration..."),
                                      Ready: ({ durationSeconds }) =>
                                        h.p
                                          .attrs({
                                            id: "edit-duration-info",
                                            role: "status",
                                          })
                                          .class("info")
                                          .children(
                                            `Replacement duration: ${formatDuration(durationSeconds)}`,
                                          ),
                                      Invalid: ({ message }) =>
                                        h.p
                                          .attrs({
                                            id: "edit-duration-info",
                                            role: "alert",
                                          })
                                          .class("error")
                                          .children(message),
                                    },
                                  ),
                                ),
                                h.div.class("edit-form-actions").children(
                                  h.button
                                    .attrs({ type: "submit", id: "edit-save" })
                                    .children(
                                      editor.saving
                                        ? "Saving..."
                                        : "Save Changes",
                                    ),
                                  dialog
                                    .close(
                                      h.button
                                        .attrs({
                                          type: "button",
                                          id: "edit-cancel",
                                        })
                                        .class("secondary"),
                                    )
                                    .children("Cancel"),
                                ),
                              ),
                            editor.message !== null
                              ? h.p
                                  .attrs({
                                    id: "edit-message",
                                    role:
                                      editor.message.tone === "error"
                                        ? "alert"
                                        : "status",
                                  })
                                  .class("message", editor.message.tone)
                                  .children(editor.message.text)
                              : null,
                          )
                      : null,
                  ),
              ),
            ),
          );
        },
      }),

      // Accessible Delete Confirmation AlertDialog (effect/ui/kit)
      AlertDialog(h, {
        key: "delete-sermon",
        props: { open: model.deleteTarget !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: ({ reason }) =>
            SermonsAppMessage.RequestedCloseDelete({ reason }),
          Settled: () => undefined,
        },
        view: (alertDialog) => {
          const target = model.deleteTarget;
          return h.div(
            alertDialog.portal(h.div)?.children(
              alertDialog.backdrop(h.div.class("dialog-backdrop")),
              alertDialog.viewport(h.div.class("dialog-viewport")).children(
                alertDialog
                  .popup(h.div.class("dialog-popup confirm-dialog"))
                  .children(
                    alertDialog.title(h.h2).children("Delete Sermon"),
                    alertDialog
                      .description(h.p.class("confirm-description"))
                      .children(
                        target !== null
                          ? `Are you sure you want to delete "${target.title}"? This cannot be undone.`
                          : "",
                      ),
                    h.div.class("edit-form-actions").children(
                      alertDialog
                        .initialFocus(
                          alertDialog.close(
                            h.button
                              .attr("type", "button")
                              .class("secondary")
                              .disabled(target?.deleting ?? false),
                          ),
                        )
                        .children("Cancel"),
                      h.button
                        .attr("type", "button")
                        .class("delete")
                        .disabled(target?.deleting ?? false)
                        .on("click", SermonsAppMessage.ConfirmedDelete())
                        .children(target?.deleting ? "Deleting..." : "Delete"),
                    ),
                  ),
              ),
            ),
          );
        },
      }),
    ),
});

export const SermonsAppCommandsLayer = Layer.mergeAll(
  CheckAdminSession.layer,
  LogoutAndRedirect.layer,
  LoadSermonsPage.layer,
  SelectReplacementAudio.layer,
  ClearReplacementSlot.layer,
  SaveEditedSermon.layer,
  DeleteSermonCommand.layer,
).pipe(Layer.provide(AudioFileSlot.layer));

export const SermonsApp = SermonsAppNoDeps.pipe(
  Component.provide(SermonsAppCommandsLayer),
);
