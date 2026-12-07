import { describe, expect, test } from "bun:test";
import { Cause, Effect, Exit, Fiber, Layer, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import type { Sermon } from "../shared/schemas.js";
import { EmbedApp, parseEmbedLimit } from "../src/pages/EmbedApp.js";
import { SermonsApp } from "../src/pages/SermonsApp.js";
import { UploadApp } from "../src/pages/UploadApp.js";
import {
  ApiError,
  ConflictApiError,
  SermonApi,
  UnauthorizedApiError,
  type SermonApiService,
} from "../src/services/api.js";
import {
  AudioDurationError,
  BrowserEffects,
  readDurationViaAudioElement,
  type BrowserEffectsService,
} from "../src/services/browser.js";

const sampleSermon: Sermon = {
  id: "s-1",
  title: "Grace <Alone> & Truth",
  description:
    "A".repeat(180) +
    " — exposition of Romans chapter three with <script>alert(1)</script>.",
  speaker: "Pastor John",
  date: "2026-02-09",
  audioUrl: "https://audio.example.test/sermons/2026-02-09-grace.mp3",
  audioFileSize: 12345,
  durationSeconds: 3900, // 1:05:00
  createdAt: "2026-02-09T12:00:00.000Z",
  keywords: ["romans", "grace"],
};

const secondSermon: Sermon = {
  id: "s-2",
  title: "Walking in Wisdom",
  description: "Short description",
  speaker: "Pastor Jane",
  date: "2026-02-02",
  audioUrl: "https://audio.example.test/sermons/2026-02-02-wisdom.mp3",
  audioFileSize: 9000,
  durationSeconds: 1800,
  createdAt: "2026-02-02T12:00:00.000Z",
};

const thirdSermon: Sermon = {
  id: "s-3",
  title: "Faith and Works",
  description: "James 2 study",
  speaker: "Pastor John",
  date: "2026-01-26",
  audioUrl: "https://audio.example.test/sermons/2026-01-26-faith.mp3",
  audioFileSize: 8000,
  durationSeconds: 1500,
  createdAt: "2026-01-26T12:00:00.000Z",
};

function makeFakeApi(
  overrides: Partial<SermonApiService> = {},
): SermonApiService {
  return {
    checkSession: () => Effect.succeed(true),
    login: () => Effect.void,
    logout: () => Effect.void,
    listSermons: () =>
      Effect.succeed({
        sermons: [sampleSermon],
        total: 1,
        hasMore: false,
      }),
    requestUploadUrl: () =>
      Effect.succeed({
        id: "new-id",
        key: "sermons/2026-09-01-new-id.mp3",
        uploadUrl: "https://r2.signed.test/upload",
        audioUrl: "https://audio.example.test/sermons/2026-09-01-new-id.mp3",
      }),
    uploadAudioToR2: () => Stream.make(25, 75, 100),
    completeUpload: (input) =>
      Effect.succeed({
        id: input.id,
        title: input.title,
        description: input.description,
        speaker: input.speaker,
        date: input.date,
        audioUrl: input.audioUrl,
        audioFileSize: input.audioFileSize,
        durationSeconds: input.durationSeconds,
        createdAt: "2026-09-01T12:00:00.000Z",
        ...(input.keywords && input.keywords.length > 0
          ? { keywords: input.keywords }
          : {}),
      }),
    updateSermon: (input) =>
      Effect.succeed({
        ...sampleSermon,
        title: input.title,
        speaker: input.speaker,
        date: input.date,
        description: input.description,
        durationSeconds: input.durationSeconds,
        keywords: input.keywords,
        ...(input.audioUrl && input.audioFileSize
          ? { audioUrl: input.audioUrl, audioFileSize: input.audioFileSize }
          : {}),
      }),
    deleteSermon: () => Effect.void,
    ...overrides,
  };
}

function runWithHost<A, E>(
  api: SermonApiService,
  browser: Partial<BrowserEffectsService>,
  program: Effect.Effect<A, E, any>,
): Promise<A> {
  const layer = Layer.mergeAll(
    SermonApi.testLayer(api),
    BrowserEffects.testLayer(browser),
  ).pipe(
    Layer.provideMerge(Layer.mergeAll(TestHost.layer(), TestClock.layer())),
  );

  return Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(layer)));
}

describe("parseEmbedLimit", () => {
  test("parses valid limits, clamps at 100, and defaults invalid values to 5", () => {
    expect(parseEmbedLimit("")).toBe(5);
    expect(parseEmbedLimit("?limit=0")).toBe(5);
    expect(parseEmbedLimit("?limit=-1")).toBe(5);
    expect(parseEmbedLimit("?limit=abc")).toBe(5);
    expect(parseEmbedLimit("?limit=12")).toBe(12);
    expect(parseEmbedLimit("?limit=500")).toBe(100);
  });
});

describe("readDurationViaAudioElement", () => {
  test("times out stalled metadata loads and revokes object URL on timeout or interruption", async () => {
    const origAudio = globalThis.Audio;
    const origCreateObjectURL = URL.createObjectURL;
    const origRevokeObjectURL = URL.revokeObjectURL;

    const revoked: Array<string> = [];
    let removedSrcCount = 0;

    class StalledAudio {
      preload = "";
      duration = NaN;
      private _src = "";
      set src(value: string) {
        this._src = value;
      }
      get src() {
        return this._src;
      }
      addEventListener() {}
      removeEventListener() {}
      removeAttribute(name: string) {
        if (name === "src") removedSrcCount += 1;
      }
      load() {}
    }

    globalThis.Audio = StalledAudio as unknown as typeof Audio;
    URL.createObjectURL = () => "blob:test-audio";
    URL.revokeObjectURL = (url: string) => {
      revoked.push(url);
    };

    try {
      const mp3 = new File([new Uint8Array(64)], "stalled.mp3", {
        type: "audio/mpeg",
      });

      // Timeout case via TestClock
      const timeoutExit = await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            readDurationViaAudioElement(mp3),
          );
          yield* TestClock.adjust("16 seconds");
          return yield* Fiber.await(fiber);
        }).pipe(Effect.provide(TestClock.layer())),
      );
      expect(Exit.isFailure(timeoutExit)).toBe(true);
      const err = Cause.findErrorOption(timeoutExit.cause);
      expect(err._tag).toBe("Some");
      if (err._tag === "Some") {
        expect(err.value.message).toContain("Timed out");
      }
      expect(revoked).toEqual(["blob:test-audio"]);
      expect(removedSrcCount).toBe(1);

      // Interruption case revokes object URL too
      await Effect.runPromise(
        Effect.gen(function* () {
          const fiber = yield* Effect.forkChild(
            readDurationViaAudioElement(mp3),
          );
          yield* Effect.yieldNow;
          yield* Fiber.interrupt(fiber);
        }).pipe(Effect.provide(TestClock.layer())),
      );
      expect(revoked).toEqual(["blob:test-audio", "blob:test-audio"]);
      expect(removedSrcCount).toBe(2);
    } finally {
      globalThis.Audio = origAudio;
      URL.createObjectURL = origCreateObjectURL;
      URL.revokeObjectURL = origRevokeObjectURL;
    }
  });
});

describe("EmbedApp (Effect UI)", () => {
  test("renders safe sermons with UTC date & H:MM:SS duration and blocks unsafe audio URLs", async () => {
    const xssSermon: Sermon = {
      ...secondSermon,
      id: "s-xss",
      title: "Unsafe Audio Test",
      audioUrl: 'javascript:alert("xss")',
    };
    const api = makeFakeApi({
      listSermons: () =>
        Effect.succeed({
          sermons: [sampleSermon, xssSermon],
          total: 2,
          hasMore: false,
        }),
    });

    await runWithHost(
      api,
      {},
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmbedApp, { limit: 5 });
        yield* play.expect(Locator.text("Grace <Alone> & Truth")).toExist();
        yield* play
          .expect(Locator.text("Pastor John • Feb 9, 2026 • 1:05:00"))
          .toExist();
        yield* play.expect(Locator.text("Audio link unavailable.")).toExist();
      }),
    );
  });

  test("renders error state cleanly", async () => {
    const api = makeFakeApi({
      listSermons: () => Effect.fail(new ApiError({ message: "Boom" })),
    });

    await runWithHost(
      api,
      {},
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(EmbedApp, { limit: 5 });
        yield* play.expect(Locator.text("Error loading sermons.")).toExist();
      }),
    );
  });
});

describe("UploadApp (Effect UI)", () => {
  test("login flow, upload with progress, 409 retry reusing R2 upload, persistent error banners, and success auto-dismiss", async () => {
    let uploadUrlRequests = 0;
    let r2Uploads = 0;
    let completeAttempts = 0;
    let savedSpeaker = "";
    let listCalls = 0;
    const latestList: Array<Sermon> = [sampleSermon];

    const api = makeFakeApi({
      checkSession: () => Effect.succeed(false),
      login: (pw) =>
        Redacted.value(pw) === "secret123"
          ? Effect.void
          : Effect.fail(
              new UnauthorizedApiError({ message: "Invalid password" }),
            ),
      listSermons: (opts) => {
        listCalls += 1;
        expect(opts?.cacheBust).toBe(true);
        return Effect.succeed({
          sermons: latestList.slice(0, 1),
          total: latestList.length,
          hasMore: false,
        });
      },
      requestUploadUrl: () => {
        uploadUrlRequests += 1;
        return Effect.succeed({
          id: "u-1",
          key: "sermons/2026-09-01-hope-u-1.mp3",
          uploadUrl: "https://r2.signed.test/u-1",
          audioUrl:
            "https://audio.example.test/sermons/2026-09-01-hope-u-1.mp3",
        });
      },
      uploadAudioToR2: () => {
        r2Uploads += 1;
        return Stream.make(50, 100);
      },
      completeUpload: (input) => {
        completeAttempts += 1;
        if (completeAttempts === 1) {
          return Effect.fail(
            new ConflictApiError({
              message: "Sermons changed while saving. Please try again.",
            }),
          );
        }
        const created: Sermon = {
          id: input.id,
          title: input.title,
          description: input.description,
          speaker: input.speaker,
          date: input.date,
          audioUrl: input.audioUrl,
          audioFileSize: input.audioFileSize,
          durationSeconds: input.durationSeconds,
          createdAt: "2026-09-01T12:00:00.000Z",
          ...(input.keywords ? { keywords: input.keywords } : {}),
        };
        latestList.unshift(created);
        return Effect.succeed(created);
      },
    });

    await runWithHost(
      api,
      {
        getLastSpeaker: () => Effect.succeed("Pastor Saved"),
        setLastSpeaker: (s) =>
          Effect.sync(() => {
            savedSpeaker = s;
          }),
        getLocalTodayDate: () => Effect.succeed("2026-09-01"),
        readAudioDuration: () => Effect.succeed(1845),
      },
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(UploadApp, {});

        yield* play.expect(Locator.text("Admin Login")).toExist();

        yield* play.type(HtmlLocator.label("Password"), "wrong");
        yield* play.click(HtmlLocator.role("button", { name: "Login" }));
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Invalid password");

        yield* play.type(HtmlLocator.label("Password"), "secret123");
        yield* play.click(HtmlLocator.role("button", { name: "Login" }));
        yield* play.expect(Locator.text("Upload New Sermon")).toExist();
        yield* play
          .expect(HtmlLocator.label("Speaker"))
          .toHaveValue("Pastor Saved");
        yield* play.expect(HtmlLocator.label("Date")).toHaveValue("2026-09-01");

        yield* play.type(HtmlLocator.label("Sermon Title"), "Hope in Christ");
        yield* play.type(HtmlLocator.label("Description"), "Romans 8 study");
        yield* play.type(
          HtmlLocator.label("Tags (comma-separated)"),
          "romans, hope",
        );

        const mp3 = new File([new Uint8Array(1024)], "hope.mp3", {
          type: "audio/mpeg",
        });
        yield* play.change(HtmlLocator.label("Audio File (MP3)"), {
          files: [mp3],
        });
        yield* play
          .expect(Locator.text("Selected: hope.mp3 • Duration: 30:45"))
          .toExist();

        // First submit hits 409 conflict; error banner stays visible past 5s
        yield* play.click(
          HtmlLocator.role("button", { name: "Upload Sermon" }),
        );
        yield* TestClock.adjust("6 seconds");
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Sermons changed while saving. Please try again.");
        expect(uploadUrlRequests).toBe(1);
        expect(r2Uploads).toBe(1);
        expect(savedSpeaker).toBe("Pastor Saved");

        // Retry submit reuses the uploaded R2 file without re-uploading
        yield* play.click(
          HtmlLocator.role("button", { name: "Upload Sermon" }),
        );
        expect(uploadUrlRequests).toBe(1);
        expect(r2Uploads).toBe(1);
        expect(completeAttempts).toBe(2);

        yield* play
          .expect(Locator.text("Sermon uploaded successfully!"))
          .toExist();
        yield* play.expect(HtmlLocator.label("Sermon Title")).toHaveValue("");
        yield* play
          .expect(HtmlLocator.label("Speaker"))
          .toHaveValue("Pastor Saved");
        yield* play.expect(HtmlLocator.label("Date")).toHaveValue("2026-09-01");
        yield* play.expect(Locator.text("Hope in Christ")).toExist();
        expect(listCalls).toBeGreaterThanOrEqual(3);

        // Success banner auto-dismisses after 5 seconds
        yield* TestClock.adjust("5 seconds");
        yield* play
          .expect(Locator.text("Sermon uploaded successfully!"))
          .toBeAbsent();
      }),
    );
  });

  test("401 after R2 upload lets user log back in and retry without re-uploading the MP3", async () => {
    let r2Uploads = 0;
    let completeAttempts = 0;

    const api = makeFakeApi({
      checkSession: () => Effect.succeed(true),
      login: () => Effect.void,
      uploadAudioToR2: () => {
        r2Uploads += 1;
        return Stream.make(100);
      },
      completeUpload: (input) => {
        completeAttempts += 1;
        if (completeAttempts === 1) {
          return Effect.fail(
            new UnauthorizedApiError({
              message: "Authentication failed. Please log in again.",
            }),
          );
        }
        return Effect.succeed({
          id: input.id,
          title: input.title,
          description: input.description,
          speaker: input.speaker,
          date: input.date,
          audioUrl: input.audioUrl,
          audioFileSize: input.audioFileSize,
          durationSeconds: input.durationSeconds,
          createdAt: "2026-09-01T12:00:00.000Z",
        });
      },
    });

    await runWithHost(
      api,
      {
        getLocalTodayDate: () => Effect.succeed("2026-09-01"),
        readAudioDuration: () => Effect.succeed(900),
      },
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(UploadApp, {});
        yield* play.type(HtmlLocator.label("Sermon Title"), "Retry After 401");
        yield* play.type(HtmlLocator.label("Speaker"), "Pastor John");
        yield* play.type(HtmlLocator.label("Description"), "Desc");
        const mp3 = new File([new Uint8Array(2048)], "retry.mp3", {
          type: "audio/mpeg",
        });
        yield* play.change(HtmlLocator.label("Audio File (MP3)"), {
          files: [mp3],
        });

        // First submit uploads to R2 then hits 401 on completeUpload
        yield* play.click(
          HtmlLocator.role("button", { name: "Upload Sermon" }),
        );
        expect(r2Uploads).toBe(1);
        yield* play.expect(Locator.text("Admin Login")).toExist();

        // Log back in; form & selected file are still ready (no required blocker)
        yield* play.type(HtmlLocator.label("Password"), "secret123");
        yield* play.click(HtmlLocator.role("button", { name: "Login" }));
        yield* play
          .expect(Locator.text("Selected: retry.mp3 • Duration: 15:00"))
          .toExist();

        // Retry submit completes without re-uploading to R2
        yield* play.click(
          HtmlLocator.role("button", { name: "Upload Sermon" }),
        );
        expect(r2Uploads).toBe(1);
        expect(completeAttempts).toBe(2);
        yield* play
          .expect(Locator.text("Sermon uploaded successfully!"))
          .toExist();
      }),
    );
  });

  test("invalid audio file shows error and clears cleanly when valid file is chosen afterward", async () => {
    let calls = 0;
    const api = makeFakeApi();

    await runWithHost(
      api,
      {
        readAudioDuration: () => {
          calls += 1;
          return calls === 1
            ? Effect.fail(
                new AudioDurationError({
                  message: "Choose a valid MP3 (.mp3) audio file.",
                }),
              )
            : Effect.succeed(600);
        },
      },
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(UploadApp, {});
        const badFile = new File([new Uint8Array(10)], "notes.txt", {
          type: "text/plain",
        });
        yield* play.change(HtmlLocator.label("Audio File (MP3)"), {
          files: [badFile],
        });
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Choose a valid MP3 (.mp3) audio file.");

        const goodFile = new File([new Uint8Array(1024)], "sermon.mp3", {
          type: "audio/mpeg",
        });
        yield* play.change(HtmlLocator.label("Audio File (MP3)"), {
          files: [goodFile],
        });
        yield* play
          .expect(Locator.text("Selected: sermon.mp3 • Duration: 10:00"))
          .toExist();
        yield* play
          .expect(Locator.text("Choose a valid MP3 (.mp3) audio file."))
          .toBeAbsent();
      }),
    );
  });
});

describe("SermonsApp (Effect UI + Kit Dialog & AlertDialog)", () => {
  test("redirects unauthenticated users to /index.html", async () => {
    const navigated: Array<string> = [];
    const api = makeFakeApi({ checkSession: () => Effect.succeed(false) });

    await runWithHost(
      api,
      {
        navigateTo: (url) =>
          Effect.sync(() => {
            navigated.push(url);
          }),
      },
      Effect.gen(function* () {
        yield* HtmlPlay.make(SermonsApp, {});
        expect(navigated).toEqual(["/index.html"]);
      }),
    );
  });

  test("delete followed by Load More uses offset pagination and never skips a sermon", async () => {
    let backing = [sampleSermon, secondSermon, thirdSermon];

    const api = makeFakeApi({
      listSermons: (opts) => {
        const offset = opts?.offset ?? 0;
        const limit = 2; // simulate 2 items per fetch
        const slice = backing.slice(offset, offset + limit);
        return Effect.succeed({
          sermons: slice,
          total: backing.length,
          hasMore: offset + slice.length < backing.length,
        });
      },
      deleteSermon: (id) =>
        Effect.sync(() => {
          backing = backing.filter((s) => s.id !== id);
        }),
    });

    await runWithHost(
      api,
      {},
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SermonsApp, {});
        // Initially loaded s-1 and s-2 (hasMore: true, s-3 waiting at index 2)
        yield* play.expect(Locator.text("Grace <Alone> & Truth")).toExist();
        yield* play.expect(Locator.text("Walking in Wisdom")).toExist();
        yield* play.expect(Locator.text("Faith and Works")).toBeAbsent();

        // Delete s-1; backing now has [s-2, s-3], client holds [s-2] (length 1)
        yield* play.click(
          Locator.inside(
            Locator.attr("data-id", sampleSermon.id),
            HtmlLocator.role("button", { name: "Delete" }),
          ),
        );
        yield* play.click(
          Locator.inside(
            HtmlLocator.role("alertdialog"),
            HtmlLocator.role("button", { name: "Delete" }),
          ),
        );
        yield* play.expect(Locator.text("Grace <Alone> & Truth")).toBeAbsent();

        // Clicking Load More requests offset=1 and fetches s-3 without skipping it!
        yield* play.click(HtmlLocator.role("button", { name: "Load More" }));
        yield* play.expect(Locator.text("Walking in Wisdom")).toExist();
        yield* play.expect(Locator.text("Faith and Works")).toExist();
        yield* play
          .expect(HtmlLocator.role("button", { name: "Load More" }))
          .toBeAbsent();
      }),
    );
  });

  test("supports Read more toggle, Edit Dialog with replacement MP3 + 409 retry, and Delete AlertDialog", async () => {
    let r2Uploads = 0;
    let updateAttempts = 0;

    const api = makeFakeApi({
      listSermons: () =>
        Effect.succeed({
          sermons: [sampleSermon, secondSermon],
          total: 2,
          hasMore: false,
        }),
      uploadAudioToR2: () => {
        r2Uploads += 1;
        return Stream.make(40, 100);
      },
      updateSermon: (input) => {
        updateAttempts += 1;
        if (updateAttempts === 1) {
          return Effect.fail(
            new ConflictApiError({
              message: "Sermons changed while saving. Please try again.",
            }),
          );
        }
        return Effect.succeed({
          ...sampleSermon,
          title: input.title,
          speaker: input.speaker,
          date: input.date,
          description: input.description,
          durationSeconds: input.durationSeconds,
          keywords: input.keywords,
          ...(input.audioUrl && input.audioFileSize
            ? { audioUrl: input.audioUrl, audioFileSize: input.audioFileSize }
            : {}),
        });
      },
    });

    await runWithHost(
      api,
      { readAudioDuration: () => Effect.succeed(2100) },
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SermonsApp, {});

        // Accessible Read more button toggles aria-expanded
        const readMore = HtmlLocator.role("button", { name: "Read more" });
        yield* play.expect(readMore).toHaveAttribute("aria-expanded", "false");
        yield* play.click(readMore);
        const readLess = HtmlLocator.role("button", { name: "Read less" });
        yield* play.expect(readLess).toHaveAttribute("aria-expanded", "true");

        // Edit Sermon opens Dialog, replaces MP3, hits 409, retries without re-uploading
        const firstCard = Locator.attr("data-id", sampleSermon.id);
        yield* play.click(
          Locator.inside(
            firstCard,
            HtmlLocator.role("button", { name: "Edit" }),
          ),
        );
        yield* play.expect(Locator.text("Edit Sermon")).toExist();
        yield* play.type(HtmlLocator.label("Sermon Title"), "Edited Title");
        const replacementMp3 = new File([new Uint8Array(4096)], "new.mp3", {
          type: "audio/mpeg",
        });
        yield* play.change(HtmlLocator.label("Replace Audio File (MP3)"), {
          files: [replacementMp3],
        });
        yield* play
          .expect(Locator.text("Replacement duration: 35:00"))
          .toExist();

        // First save uploads to R2 then hits 409 conflict
        yield* play.click(HtmlLocator.role("button", { name: "Save Changes" }));
        expect(r2Uploads).toBe(1);
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Sermons changed while saving. Please try again.");

        // Retry save reuses uploaded replacement MP3 without second R2 upload
        yield* play.click(HtmlLocator.role("button", { name: "Save Changes" }));
        expect(r2Uploads).toBe(1);
        expect(updateAttempts).toBe(2);

        yield* play.expect(Locator.text("Edited Title")).toExist();
        yield* play
          .expect(Locator.text("Sermon updated successfully!"))
          .toExist();
      }),
    );
  });

  test("surfaces delete 409 conflict in accessible alert banner without resetting list", async () => {
    const api = makeFakeApi({
      deleteSermon: () =>
        Effect.fail(
          new ConflictApiError({
            message: "Sermons changed while deleting. Please try again.",
          }),
        ),
    });

    await runWithHost(
      api,
      {},
      Effect.gen(function* () {
        const play = yield* HtmlPlay.make(SermonsApp, {});
        yield* play.click(HtmlLocator.role("button", { name: "Delete" }));
        yield* play.click(
          Locator.inside(
            HtmlLocator.role("alertdialog"),
            HtmlLocator.role("button", { name: "Delete" }),
          ),
        );
        yield* play
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Sermons changed while deleting. Please try again.");
        yield* play.expect(Locator.text("Grace <Alone> & Truth")).toExist();
      }),
    );
  });
});
