import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import { CheckIcon, MicIcon, XIcon } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

const WAVEFORM_BAR_COUNT = 28;
const WAVEFORM_BAR_IDS = Array.from({ length: WAVEFORM_BAR_COUNT }, (_, index) => String(index));

/** How much of the preview's *tail* the narrow pill shows, so the newest words (where the text keeps growing) stay visible instead of the oldest. */
const PARTIAL_PREVIEW_TAIL_CHARS = 60;

function partialTextPreview(text: string): string {
  // `Array.from` splits by code point, not UTF-16 code unit, so a tail slice
  // never cuts a surrogate pair in half.
  const characters = Array.from(text);
  if (characters.length <= PARTIAL_PREVIEW_TAIL_CHARS) return text;
  const tailCharacters = characters.slice(-PARTIAL_PREVIEW_TAIL_CHARS);
  // Prefer starting the tail at a word boundary over mid-word, dropping the
  // leading partial word; keep the raw tail if it has no space to break on.
  const firstSpaceIndex = tailCharacters.indexOf(" ");
  const trimmed =
    firstSpaceIndex >= 0 && firstSpaceIndex < tailCharacters.length - 1
      ? tailCharacters.slice(firstSpaceIndex + 1)
      : tailCharacters;
  return `\u2026${trimmed.join("")}`;
}

type SpeechPresentation = {
  status: string | null;
  /** The pill mounts and the plain mic button hides: a busy state or an error to show/dismiss. */
  showsConfirm: boolean;
  /** The pill's stop/check button renders. False in "error", where there is nothing to confirm. */
  showsConfirmButton: boolean;
  confirmEnabled: boolean;
};

export function resolveSpeechPresentation(
  state: VoiceInputState,
  progress: { downloaded: number; total: number } | null,
): SpeechPresentation {
  switch (state.phase) {
    case "idle":
      return {
        status: null,
        showsConfirm: false,
        showsConfirmButton: false,
        confirmEnabled: false,
      };
    case "error":
      return {
        status: state.error ?? "Voice input failed",
        showsConfirm: true,
        showsConfirmButton: false,
        confirmEnabled: false,
      };
    case "preparing":
      return {
        status: progress
          ? `Downloading speech model ${Math.round((progress.downloaded / Math.max(1, progress.total)) * 100)}%`
          : "Preparing",
        showsConfirm: true,
        showsConfirmButton: true,
        confirmEnabled: false,
      };
    case "recording":
      return {
        status: "Recording",
        showsConfirm: true,
        showsConfirmButton: true,
        confirmEnabled: true,
      };
    case "transcribing":
      return {
        status: "Transcribing",
        showsConfirm: true,
        showsConfirmButton: true,
        confirmEnabled: false,
      };
  }
}

function formatElapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const VoiceWaveform = memo(function VoiceWaveform(props: { level: number }) {
  const prefersReducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const barsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const levelsRef = useRef(Array<number>(WAVEFORM_BAR_COUNT).fill(0));

  // oxlint-disable-next-line t3code/react-effect-budget -- paints mic levels on the bars without re-rendering them
  useEffect(() => {
    const levels = levelsRef.current;
    levels.copyWithin(0, 1);
    levels[levels.length - 1] = props.level;
    barsRef.current.forEach((bar, index) => {
      if (!bar) return;
      const level = levels[index] ?? 0;
      bar.style.opacity = String(0.22 + level * 0.78);
      bar.style.transform = `scaleY(${prefersReducedMotion ? 0.35 : Math.max(0.08, level)})`;
    });
  }, [prefersReducedMotion, props.level]);

  return (
    <div
      aria-hidden
      className="flex h-5 min-w-0 flex-1 items-center justify-between gap-px overflow-hidden"
    >
      {WAVEFORM_BAR_IDS.map((id, index) => (
        <span
          key={id}
          ref={(bar) => {
            barsRef.current[index] = bar;
          }}
          className="h-full w-0.5 shrink-0 origin-center rounded-full bg-primary opacity-25 transition-[transform,opacity] duration-100 ease-out motion-reduce:transition-none"
          style={{ transform: `scaleY(${prefersReducedMotion ? 0.35 : 0.08})` }}
        />
      ))}
    </div>
  );
});

function RecordingStatus(props: { level: number; partialText: string | null }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  // oxlint-disable-next-line t3code/react-effect-budget -- ticks the recording clock while mounted
  useEffect(() => {
    const startedAt = Date.now();
    const timer = window.setInterval(
      () => setElapsedSeconds(Math.floor((Date.now() - startedAt) / 1_000)),
      250,
    );
    return () => window.clearInterval(timer);
  }, []);

  return (
    <>
      {props.partialText ? (
        // Provisional preview only: never written into the composer draft (see
        // docs/internals/voice-input.md "Streaming"). Replaces the waveform so
        // the narrow pill has room for a few words of live text.
        <Tooltip>
          <TooltipTrigger
            render={
              // `dir="rtl"` on the container (not `truncate`'s LTR ellipsis)
              // clips a too-wide preview's *start*, keeping the newest words
              // (already the tail, from `partialTextPreview`) visible instead
              // of hidden off the right edge; `bdi` keeps the text itself LTR.
              <span
                data-testid="voice-partial-text"
                dir="rtl"
                className="min-w-0 flex-1 overflow-hidden text-ellipsis whitespace-nowrap text-left text-xs text-secondary-label italic"
              >
                <bdi dir="ltr">{partialTextPreview(props.partialText)}</bdi>
              </span>
            }
          />
          <TooltipPopup side="top">{props.partialText}</TooltipPopup>
        </Tooltip>
      ) : (
        <VoiceWaveform level={props.level} />
      )}
      <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
      <span className="shrink-0 text-secondary-label text-xs tabular-nums">
        {formatElapsed(elapsedSeconds)}
      </span>
    </>
  );
}

export function ComposerSpeechStatus(props: {
  state: VoiceInputState;
  progress: { downloaded: number; total: number } | null;
  level: number;
}) {
  const presentation = resolveSpeechPresentation(props.state, props.progress);

  if (!presentation.status) return null;
  const isRecording = props.state.phase === "recording";
  const isError = props.state.phase === "error";
  const partialText = props.state.phase === "recording" ? (props.state.partialText ?? null) : null;

  return (
    <div
      className="flex h-7 min-w-0 flex-1 items-center gap-2"
      role="status"
      aria-live={isRecording ? "off" : "polite"}
      aria-label={partialText ?? presentation.status}
    >
      {isRecording ? (
        <RecordingStatus level={props.level} partialText={partialText} />
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                className={cn(
                  "min-w-0 flex-1 truncate text-right text-sm text-secondary-label",
                  isError && "text-destructive",
                )}
              >
                {presentation.status}
              </span>
            }
          />
          <TooltipPopup side="top">{presentation.status}</TooltipPopup>
        </Tooltip>
      )}
    </div>
  );
}

export function ComposerSpeechCancelButton(props: { state: VoiceInputState; onCancel(): void }) {
  if (props.state.phase === "idle") return null;
  const label =
    props.state.phase === "error"
      ? props.state.errorAction === "settings"
        ? "Microphone permission is blocked: dismiss and open browser settings"
        : "Dismiss voice input error"
      : "Cancel voice input";

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            onPointerDown={(event) => event.preventDefault()}
            onClick={props.onCancel}
            className="shrink-0"
          >
            <XIcon />
          </Button>
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function ComposerSpeechButton(props: {
  state: VoiceInputState;
  progress: { downloaded: number; total: number } | null;
  disabled?: boolean;
  disabledReason?: string | undefined;
  onStart(): void;
}) {
  const presentation = resolveSpeechPresentation(props.state, props.progress);
  const label = props.disabledReason ?? "Start voice input";

  // `showsConfirm` is true for every non-idle phase, including "error" (the pill renders
  // instead and owns the settings-blocked affordance via ComposerSpeechCancelButton).
  if (presentation.showsConfirm) return null;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={label}
            aria-disabled={props.disabled}
            onPointerDown={(event) => event.preventDefault()}
            onClick={() => {
              if (props.disabled) return;
              props.onStart();
            }}
            className="relative shrink-0"
          >
            <MicIcon />
          </Button>
        }
      />
      <TooltipPopup side="top">{label}</TooltipPopup>
    </Tooltip>
  );
}

export function ComposerSpeechRecordingPill(props: {
  state: VoiceInputState;
  progress: { downloaded: number; total: number } | null;
  level: number;
  onStop(): void;
  onCancel(): void;
}) {
  const presentation = resolveSpeechPresentation(props.state, props.progress);
  if (!presentation.showsConfirm) return null;

  const label = presentation.confirmEnabled
    ? "Finish voice input"
    : (presentation.status ?? "Voice input is busy");

  return (
    // The pill's round controls: Buttons follow --control-radius, so the pill sets it.
    <div className="flex h-10 w-48 min-w-0 items-center gap-2 rounded-full border [--control-radius:9999px] border-border/50 bg-background/80 p-1 sm:h-9 sm:w-64">
      <ComposerSpeechCancelButton state={props.state} onCancel={props.onCancel} />
      <ComposerSpeechStatus state={props.state} progress={props.progress} level={props.level} />
      {presentation.showsConfirmButton ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                aria-label={label}
                disabled={!presentation.confirmEnabled}
                onPointerDown={(event) => event.preventDefault()}
                onClick={props.onStop}
                className="shrink-0"
              >
                {presentation.confirmEnabled ? <CheckIcon /> : <Spinner aria-hidden />}
              </Button>
            }
          />
          <TooltipPopup side="top">{label}</TooltipPopup>
        </Tooltip>
      ) : null}
    </div>
  );
}
