import { expect, it } from "vite-plus/test";
import {
  PartialTranscriptionScheduler,
  type PartialTranscriptionClock,
} from "./partialTranscriptionScheduler";

function silentChunk(length: number): Float32Array {
  return new Float32Array(length);
}

function loudChunk(length: number): Float32Array {
  const chunk = new Float32Array(length);
  for (let index = 0; index < length; index++) chunk[index] = index % 2 === 0 ? 0.5 : -0.5;
  return chunk;
}

/** A loud chunk whose last `quietTailLength` samples are silence, so a pass sent while it's still "loud overall" can end inside a real pause. */
function loudThenQuietChunk(length: number, quietTailLength: number): Float32Array {
  const chunk = loudChunk(length);
  chunk.fill(0, length - quietTailLength);
  return chunk;
}

/** A manually-advanced fake clock: no wall-clock waits, no polling. `advance` awaits the scheduler's own per-pass deferred directly (bracket-accessed, like other private-state test reads) after each timer. Pass `{ awaitPass: false }` for a timer a test deliberately leaves pending forever (the engine's own promise never resolves within that `advance` call); awaiting it for real would hang instead of racing a guessed microtask-hop count. */
function createFakeClock() {
  let time = 0;
  let nextId = 1;
  const timers = new Map<number, { readonly due: number; readonly callback: () => void }>();

  const deps: PartialTranscriptionClock = {
    now: () => time,
    setTimeout: (callback, ms) => {
      const id = nextId++;
      timers.set(id, { due: time + ms, callback });
      return id;
    },
    clearTimeout: (handle) => {
      timers.delete(handle as number);
    },
  };

  function inFlightSettled(scheduler: PartialTranscriptionScheduler): Promise<void> {
    return (scheduler as unknown as { readonly inFlightSettled: Promise<void> }).inFlightSettled;
  }

  /** Recursively runs every timer due at or before `target`, in order, re-checking after each (a run may schedule another), then settles at `target`. */
  async function drainDueTimers(
    target: number,
    scheduler: PartialTranscriptionScheduler,
    awaitPass: boolean,
  ): Promise<void> {
    const due = [...timers.entries()]
      .filter(([, entry]) => entry.due <= target)
      .sort((a, b) => a[1].due - b[1].due)[0];
    if (!due) {
      time = target;
      return;
    }
    const [id, entry] = due;
    timers.delete(id);
    time = entry.due;
    entry.callback();
    if (awaitPass) await inFlightSettled(scheduler);
    await drainDueTimers(target, scheduler, awaitPass);
  }

  /** Advances time, running every timer due at or before the new time. By default also waits for any pass a timer kicks off to fully settle; pass `{ awaitPass: false }` when the test knows that pass will stay pending past this call. */
  async function advance(
    ms: number,
    scheduler: PartialTranscriptionScheduler,
    options?: { readonly awaitPass?: boolean },
  ): Promise<void> {
    await drainDueTimers(time + ms, scheduler, options?.awaitPass ?? true);
  }

  /** Bumps `now()` without firing any timer, to simulate work taking wall time inside a pass. */
  function fastForwardNow(ms: number): void {
    time += ms;
  }

  return { deps, advance, fastForwardNow, pendingTimerCount: () => timers.size };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("transcribes on a steady interval and reports each partial", async () => {
  const clock = createFakeClock();
  const calls: Float32Array[] = [];
  const partials: string[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples);
          return "hello";
        },
      },
    },
    { onPartial: (text) => partials.push(text) },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);

  expect(calls).toHaveLength(1);
  expect(partials).toEqual(["hello"]);

  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);

  expect(calls).toHaveLength(2);
  expect(partials).toEqual(["hello", "hello"]);

  await scheduler.stop();
});

it("skips a pass when the new audio since the last pass is near-silent", async () => {
  const clock = createFakeClock();
  const calls: Float32Array[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples);
          return "text";
        },
      },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);

  expect(calls).toHaveLength(0);

  await scheduler.stop();
});

it("keeps at most one inference in flight and drops a tick that fires while one is pending", async () => {
  const clock = createFakeClock();
  const calls: Float32Array[] = [];
  const pending = deferred<string>();
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples);
          return pending.promise;
        },
      },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler, { awaitPass: false });
  expect(calls).toHaveLength(1);

  // A second tick (and a third) fire while the first pass is still pending.
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler, { awaitPass: false });
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler, { awaitPass: false });
  expect(calls).toHaveLength(1);

  pending.resolve("done");
  await scheduler.stop();
});

it("backs off the interval after a slow pass, up to the max, then resets once fast again", async () => {
  const clock = createFakeClock();
  const durations = [1_500, 3_000, 200];
  let callIndex = 0;
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          void samples;
          const duration = durations[callIndex++] ?? 200;
          clock.fastForwardNow(duration);
          return "text";
        },
      },
    },
    { onPartial: () => undefined, baseIntervalMs: 1_000, maxIntervalMs: 4_000 },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));

  // First pass: fires at 1s, takes 1.5s (> 1s base) -> backs off to 2s.
  await clock.advance(1_000, scheduler);
  scheduler.push(loudChunk(16_000));
  // Second pass fires 2s after the first resolved and takes 3s (> 2s) -> backs off to 4s (capped).
  await clock.advance(2_000, scheduler);
  scheduler.push(loudChunk(16_000));
  // Third pass fires 4s later and is fast (200ms < 4s) -> resets to the 1s base.
  await clock.advance(4_000, scheduler);

  expect(callIndex).toBe(3);
  await scheduler.stop();
});

it("gives up on partials after consecutive passes exceed the max interval", async () => {
  const clock = createFakeClock();
  let callCount = 0;
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async () => {
          callCount++;
          clock.fastForwardNow(5_000); // always slower than the 4s cap
          return "text";
        },
      },
    },
    {
      onPartial: () => undefined,
      baseIntervalMs: 1_000,
      maxIntervalMs: 4_000,
      giveUpAfterConsecutiveSlowPasses: 2,
    },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(callCount).toBe(1);

  scheduler.push(loudChunk(16_000));
  await clock.advance(4_000, scheduler);
  expect(callCount).toBe(2);

  // Having given up, no further ticks fire even though more audio and time pass.
  scheduler.push(loudChunk(16_000));
  await clock.advance(10_000, scheduler);
  expect(callCount).toBe(2);
  expect(clock.pendingTimerCount()).toBe(0);

  await scheduler.stop();
});

it("gives up after consecutive failed passes too, not only slow ones, and clears the preview", async () => {
  const clock = createFakeClock();
  let callCount = 0;
  const partials: string[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async () => {
          callCount++;
          throw new Error("engine crashed");
        },
      },
    },
    {
      onPartial: (text) => partials.push(text),
      baseIntervalMs: 1_000,
      giveUpAfterConsecutiveSlowPasses: 2,
    },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(callCount).toBe(1);

  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(callCount).toBe(2);
  // The waveform returns once partials are given up on.
  expect(partials).toEqual([""]);

  scheduler.push(loudChunk(16_000));
  await clock.advance(10_000, scheduler);
  expect(callCount).toBe(2);

  await scheduler.stop();
});

it("drops a pass's partial if the scheduler was stopped before it resolved", async () => {
  const clock = createFakeClock();
  const pending = deferred<string>();
  const partials: string[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    { ...clock.deps, engine: { transcribe: async () => pending.promise } },
    { onPartial: (text) => partials.push(text) },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler, { awaitPass: false });

  const stopPromise = scheduler.stop();
  pending.resolve("late result, after the recording already ended");
  await stopPromise;

  expect(partials).toEqual([]);
});

it("commits the stable prefix on a pause and continues the window from there", async () => {
  const clock = createFakeClock();
  const results = ["the purple hedgehog", "ordered forty seven umbrellas"];
  let callIndex = 0;
  const partials: string[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: { transcribe: async () => results[callIndex++] ?? "" },
    },
    { onPartial: (text) => partials.push(text) },
  );

  scheduler.start();
  // Loud, but trailing into a brief real pause of its own (the last 250ms),
  // so this pass's end is a genuine pause boundary, not an arbitrary cut.
  scheduler.push(loudThenQuietChunk(16_000, 4_000));
  await clock.advance(1_000, scheduler);
  expect(partials).toEqual(["the purple hedgehog"]);
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  // A pause: no new loud audio since the last pass.
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(partials).toEqual(["the purple hedgehog", "the purple hedgehog"]);
  expect(scheduler.getAccumulated().committedText).toBe("the purple hedgehog");
  expect(scheduler.getAccumulated().committedOffsetSamples).toBe(16_000);

  // Speech resumes; the next pass's result is appended to the committed prefix.
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(partials.at(-1)).toBe("the purple hedgehog ordered forty seven umbrellas");

  await scheduler.stop();
});

it("never commits text for audio a rolling-window pass did not fully cover (long utterance crossing the window)", async () => {
  const clock = createFakeClock();
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: { transcribe: async (samples) => `len:${samples.length}` },
    },
    { onPartial: () => undefined, windowSeconds: 20, sampleRate: 16_000 },
  );

  scheduler.start();
  // 25s of continuous loud audio: once the uncommitted span exceeds the 20s
  // window, a pass only covers the rolling tail, not everything back to the
  // committed offset.
  for (let second = 0; second < 25; second++) {
    scheduler.push(loudChunk(16_000));
    await clock.advance(1_000, scheduler);
  }
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);

  // The last completed pass before the silence started at 5s in (lossy), so
  // committing it would drop that first 5s of speech forever. Nothing is
  // committed instead: what *is* accumulated (nothing) truthfully covers all
  // the audio it claims to.
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  await scheduler.stop();
});

it("does not commit when the committed pass's own trailing audio was not actually silent", async () => {
  const clock = createFakeClock();
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: { transcribe: async () => "the purple hedgehog" },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  // Loud all the way to its own end: whatever pause follows started only
  // *after* this pass's content, not inside it.
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);

  // Committing here would lock in a transcript that was cut off mid-speech.
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  await scheduler.stop();
});

it("gates on just the newest tail of audio, not the mean since a (possibly long) last pass", async () => {
  const clock = createFakeClock();
  const calls: Float32Array[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples);
          return "text";
        },
      },
    },
    { onPartial: () => undefined, silenceRms: 0.3 },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(calls).toHaveLength(1);

  // A long quiet stretch followed by a loud burst right before the tick
  // fires: the *mean* since the last pass reads as near-silent (mostly
  // quiet), but the newest ~400ms is clearly still speech.
  scheduler.push(silentChunk(64_000));
  scheduler.push(loudChunk(6_400));
  await clock.advance(1_000, scheduler);

  expect(calls).toHaveLength(2);
  await scheduler.stop();
});

it("extracts the correct tail audio even when the recording is made of many tiny chunks", async () => {
  const clock = createFakeClock();
  const calls: number[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples.length);
          return "x";
        },
      },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  // 16,000 single-sample pushes (as a worklet emitting tiny frames would),
  // all loud so no chunk is silent on its own.
  for (let index = 0; index < 16_000; index++) scheduler.push(loudChunk(1));
  await clock.advance(1_000, scheduler);

  expect(calls).toEqual([16_000]);
  await scheduler.stop();
});

it("commits once speech stops even though no ordinary pass's own tail ever lands in the pause (realistic speech-then-pause, ticks not aligned to the speech end)", async () => {
  // Finding 3: an ordinary pass always ends exactly where the gate just read
  // loud, so it can never itself satisfy the quiet-boundary check a commit
  // needs. Speech stops partway between two 1s ticks here (not at a pass
  // boundary), so without a closing pass nothing would ever commit.
  const clock = createFakeClock();
  const calls: number[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples.length);
          return `pass-${calls.length}`;
        },
      },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  // Two full seconds of continuous speech.
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(calls).toEqual([16_000, 32_000]);
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  // Speech actually stopped right after the second pass's own window ended,
  // but the gate only sees that on this tick, a full second later: the
  // closing pass bridges the gap so the *next* tick can commit.
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(calls).toEqual([16_000, 32_000, 48_000]);
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  // Still silent: the closing pass's own end is now a verified pause
  // boundary, so this tick commits it.
  scheduler.push(silentChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(calls).toEqual([16_000, 32_000, 48_000]); // no further inference once committed
  expect(scheduler.getAccumulated()).toEqual({
    committedText: "pass-3",
    committedOffsetSamples: 48_000,
  });

  await scheduler.stop();
});

it("never issues more than one closing pass through a long silence once it finds nothing new to commit", async () => {
  // Companion to the commit test above: once a closing pass's own result is
  // empty (there was nothing left to transcribe), later quiet ticks must not
  // keep re-invoking the engine over ever-growing silence.
  const clock = createFakeClock();
  let callCount = 0;
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async () => {
          callCount++;
          return "";
        },
      },
    },
    { onPartial: () => undefined },
  );

  scheduler.start();
  scheduler.push(loudChunk(16_000));
  await clock.advance(1_000, scheduler);
  expect(callCount).toBe(1); // the ordinary pass, result empty (e.g. breath noise)

  // Many quiet ticks in a row.
  for (let tick = 0; tick < 10; tick++) {
    scheduler.push(silentChunk(16_000));
    await clock.advance(1_000, scheduler);
  }

  // One closing pass tried once the gate first went quiet, then none after.
  expect(callCount).toBe(2);
  expect(scheduler.getAccumulated()).toEqual({ committedText: "", committedOffsetSamples: 0 });

  await scheduler.stop();
});

it("runs a closing pass for a brief reply that lands entirely between ticks, even before any ordinary pass has run", async () => {
  // The gate's 400ms tail can already be quiet by the next tick even though
  // a brief reply landed earlier in it; without tracking that, there is no
  // earlier pass for `maybeRunClosingPass` to bridge past, so no preview.
  const clock = createFakeClock();
  const calls: Float32Array[] = [];
  const partials: string[] = [];
  const scheduler = new PartialTranscriptionScheduler(
    {
      ...clock.deps,
      engine: {
        transcribe: async (samples) => {
          calls.push(samples);
          return "yes";
        },
      },
    },
    { onPartial: (text) => partials.push(text) },
  );

  scheduler.start();
  // A ~300ms loud burst (the reply), then silence for the rest of the 1s
  // tick interval - by the time the tick fires, the newest 400ms is already
  // quiet, so the ordinary gate alone would never catch this speech.
  scheduler.push(loudChunk(4_800));
  scheduler.push(silentChunk(11_200));
  await clock.advance(1_000, scheduler);

  expect(calls).toHaveLength(1);
  expect(partials).toEqual(["yes"]);

  await scheduler.stop();
});
