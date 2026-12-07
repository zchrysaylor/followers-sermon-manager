import { Context, Effect, Layer, Schema } from "effect";
import { getLocalCalendarDate, MAX_FILE_SIZE } from "../../shared/format.js";

export class AudioDurationError extends Schema.TaggedError<AudioDurationError>()(
  "AudioDurationError",
  {
    message: Schema.String,
  },
) {}

export interface PendingUploadedAudio {
  readonly file: File;
  readonly id: string;
  readonly audioUrl: string;
}

export interface BrowserEffectsService {
  readonly readAudioDuration: (
    file: File,
  ) => Effect.Effect<number, AudioDurationError>;
  readonly getLastSpeaker: () => Effect.Effect<string>;
  readonly setLastSpeaker: (speaker: string) => Effect.Effect<void>;
  readonly getLocalTodayDate: () => Effect.Effect<string>;
  readonly navigateTo: (url: string) => Effect.Effect<void>;
}

const LAST_SPEAKER_KEY = "lastSpeaker";

export function validateAudioFile(file: File): AudioDurationError | null {
  if (!file.name.toLowerCase().endsWith(".mp3")) {
    return new AudioDurationError({
      message: "Choose a valid MP3 (.mp3) audio file.",
    });
  }
  if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
    return new AudioDurationError({
      message: "Choose a non-empty MP3 file no larger than 200MB.",
    });
  }
  return null;
}

const AUDIO_METADATA_TIMEOUT = "15 seconds";

export function readDurationViaAudioElement(
  file: File,
): Effect.Effect<number, AudioDurationError> {
  const validationError = validateAudioFile(file);
  if (validationError !== null) {
    return Effect.fail(validationError);
  }

  return Effect.callback<number, AudioDurationError>((resume) => {
    const objectUrl = URL.createObjectURL(file);
    const audio = new Audio();
    audio.preload = "metadata";
    let settled = false;

    const cleanup = () => {
      audio.removeEventListener("loadedmetadata", onLoaded);
      audio.removeEventListener("error", onError);
      audio.removeAttribute("src");
      audio.load();
      URL.revokeObjectURL(objectUrl);
    };

    const onLoaded = () => {
      if (settled) return;
      settled = true;
      const duration = Math.round(audio.duration);
      cleanup();
      if (!Number.isFinite(duration) || duration <= 0) {
        resume(
          Effect.fail(
            new AudioDurationError({
              message:
                "Could not read this audio. Please choose another MP3 file.",
            }),
          ),
        );
        return;
      }
      resume(Effect.succeed(duration));
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resume(
        Effect.fail(
          new AudioDurationError({
            message:
              "Could not read this audio. Please choose another MP3 file.",
          }),
        ),
      );
    };

    audio.addEventListener("loadedmetadata", onLoaded);
    audio.addEventListener("error", onError);
    audio.src = objectUrl;

    return Effect.sync(() => {
      if (!settled) {
        settled = true;
        cleanup();
      }
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: AUDIO_METADATA_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new AudioDurationError({
            message:
              "Timed out reading audio duration. Please choose another MP3 file.",
          }),
        ),
    }),
  );
}

export class BrowserEffects extends Context.Service<
  BrowserEffects,
  BrowserEffectsService
>()("sermon-manager/BrowserEffects") {
  static readonly layer: Layer.Layer<BrowserEffects> = Layer.sync(
    BrowserEffects,
    () =>
      BrowserEffects.of({
        readAudioDuration: readDurationViaAudioElement,
        getLastSpeaker: () =>
          Effect.sync(() => {
            try {
              return window.localStorage.getItem(LAST_SPEAKER_KEY) ?? "";
            } catch {
              return "";
            }
          }),
        setLastSpeaker: (speaker: string) =>
          Effect.sync(() => {
            try {
              window.localStorage.setItem(LAST_SPEAKER_KEY, speaker);
            } catch {
              // Ignore storage quota/privacy-mode errors.
            }
          }),
        getLocalTodayDate: () => Effect.sync(() => getLocalCalendarDate()),
        navigateTo: (url: string) =>
          Effect.sync(() => {
            window.location.href = url;
          }),
      }),
  );

  static readonly testLayer = (
    overrides: Partial<BrowserEffectsService> = {},
  ): Layer.Layer<BrowserEffects> =>
    Layer.succeed(BrowserEffects, {
      readAudioDuration: () => Effect.succeed(1800),
      getLastSpeaker: () => Effect.succeed(""),
      setLastSpeaker: () => Effect.void,
      getLocalTodayDate: () => Effect.succeed("2026-09-01"),
      navigateTo: () => Effect.void,
      ...overrides,
    });
}

export interface AudioFileSlotService {
  readonly getSelected: () => Effect.Effect<File | null>;
  readonly setSelected: (file: File | null) => Effect.Effect<void>;
  readonly getUploaded: () => Effect.Effect<PendingUploadedAudio | null>;
  readonly setUploaded: (
    uploaded: PendingUploadedAudio | null,
  ) => Effect.Effect<void>;
  readonly clear: () => Effect.Effect<void>;
}

export class AudioFileSlot extends Context.Service<
  AudioFileSlot,
  AudioFileSlotService
>()("sermon-manager/AudioFileSlot") {
  static readonly layer: Layer.Layer<AudioFileSlot> = Layer.sync(
    AudioFileSlot,
    () => {
      let selected: File | null = null;
      let uploaded: PendingUploadedAudio | null = null;
      return AudioFileSlot.of({
        getSelected: () => Effect.sync(() => selected),
        setSelected: (file) =>
          Effect.sync(() => {
            selected = file;
            if (uploaded && uploaded.file !== file) {
              uploaded = null;
            }
          }),
        getUploaded: () => Effect.sync(() => uploaded),
        setUploaded: (next) =>
          Effect.sync(() => {
            uploaded = next;
          }),
        clear: () =>
          Effect.sync(() => {
            selected = null;
            uploaded = null;
          }),
      });
    },
  );
}

// Automatically pause other <audio> elements on the page when one begins playing.
export const AudioAutoPauseLayer: Layer.Layer<never> = Layer.effectDiscard(
  Effect.acquireRelease(
    Effect.sync(() => {
      const onPlay = (event: Event) => {
        const target = event.target;
        if (!(target instanceof HTMLAudioElement)) {
          return;
        }
        const players = document.querySelectorAll("audio");
        for (const player of players) {
          if (player !== target && !player.paused) {
            player.pause();
          }
        }
      };
      document.addEventListener("play", onPlay, true);
      return onPlay;
    }),
    (onPlay) =>
      Effect.sync(() => {
        document.removeEventListener("play", onPlay, true);
      }),
  ),
);
