import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  EventId,
  NodeId,
  ORCHESTRATION_V2_WS_METHODS,
  RuntimeRequestId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadStreamItem,
} from "@t3tools/contracts";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

/** The pending question `threadWithHistory(name, 1)`'s agent asks, as its turn item and request. */
function questionFor(thread: FakeThread, question: string) {
  const answer = thread.items.at(-1)!;
  const requestId = RuntimeRequestId.make(`${thread.id}-request`);
  return {
    question: {
      ...answer,
      id: TurnItemId.make(`${thread.id}-question`),
      ordinal: answer.ordinal + 1,
      type: "user_input_request",
      requestId,
      responseMode: "message",
      questions: [
        {
          id: "choice",
          header: "Choice",
          question,
          required: true,
          allowCustomAnswer: false,
          options: [{ label: "Continue", value: "continue", description: "Resume work" }],
        },
      ],
    } as OrchestrationV2ThreadProjection["turnItems"][number],
    request: {
      id: requestId,
      nodeId: NodeId.make(`${thread.id}-node`),
      providerTurnId: null,
      nativeRequestRef: null,
      kind: "user_input",
      status: "pending",
      responseCapability: { type: "message" },
      createdAt: answer.updatedAt,
      resolvedAt: null,
    } as OrchestrationV2ThreadProjection["runtimeRequests"][number],
  };
}

type ThreadEvent = Extract<OrchestrationV2ThreadStreamItem, { readonly kind: "event" }>["event"];

/**
 * Serves `thread`'s subscription from a queue the test can push domain events into, since the
 * fake environment's own thread subscriptions take no events.
 */
function liveThread(thread: FakeThread) {
  const at = thread.runs[0]!.requestedAt;
  const shell = {
    id: thread.id,
    projectId: PROJECT_ID,
    title: thread.title,
    providerInstanceId: thread.modelSelection!.instanceId,
    modelSelection: thread.modelSelection!,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: { rootThreadId: thread.id, parentThreadId: null, relationshipToParent: null },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    createdAt: at,
    updatedAt: at,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: at,
    deletedAt: null,
  } as const;
  const projection = {
    thread: shell,
    runs: [...thread.runs],
    attempts: [],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [],
    providerTurns: [],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [...thread.items],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: thread.items.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId: thread.id,
      sourceItemId: item.id,
      item,
    })),
    updatedAt: at,
  } satisfies OrchestrationV2ThreadProjection;
  // Well past the fake's own shell sequence, so the app takes every event as new.
  let sequence = 10_000;
  const queue = Effect.runSync(Queue.unbounded<OrchestrationV2ThreadStreamItem>());
  const rpc = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () =>
    Stream.concat(
      Stream.make<ReadonlyArray<OrchestrationV2ThreadStreamItem>>(
        { kind: "snapshot", snapshotSequence: sequence, projection },
        { kind: "synchronized" },
      ),
      Stream.fromQueue(queue),
    ),
  );
  return {
    emit: async (event: Pick<ThreadEvent, "type" | "payload">) => {
      sequence += 1;
      await Effect.runPromise(
        Queue.offer(queue, {
          kind: "event",
          sequence,
          event: {
            ...event,
            id: EventId.make(`event-${sequence}`),
            threadId: thread.id,
            occurredAt: at,
          },
        } as OrchestrationV2ThreadStreamItem),
      );
    },
    [Symbol.dispose]: () => rpc[Symbol.dispose](),
  };
}

const isSlim = () =>
  document.querySelector("[data-chat-composer-surface]")?.hasAttribute("data-composer-slim");
// The card is a full pill while slim and a 24px rounded card once it grows.
const isPill = () => {
  const card = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]");
  if (!card) return false;
  return parseFloat(getComputedStyle(card).borderTopLeftRadius) >= card.offsetHeight / 2;
};
const cardRadius = () =>
  getComputedStyle(document.querySelector("[data-chat-composer-main-surface]")!)
    .borderTopLeftRadius;

// Its own file: it needs a desktop-wide window, which the other ChatView tests don't use.
it("the composer stays one slim row until a longer prompt, a narrow pane or a question needs the room", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("thread-slim-composer", 1);
  const { question, request } = questionFor(thread, "Which file should change?");
  using _environment = installFakeEnvironment([thread]);
  using live = liveThread(thread);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-slim-composer.")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(true));
  expect(isPill()).toBe(true);

  await userEvent.click(page.getByTestId("composer-editor"));
  await userEvent.keyboard("first line{Shift>}{Enter}{/Shift}second line");
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  expect(isPill()).toBe(false);
  expect(cardRadius()).toBe("24px");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await vi.waitFor(() => expect(isSlim()).toBe(true));

  // A pane narrower than the compact footer stacks too, and widening brings the slim row back.
  await page.viewport(860, 900);
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  await page.viewport(1400, 900);
  await vi.waitFor(() => expect(isSlim()).toBe(true));

  // A question's answer takes the full composer.
  await live.emit({ type: "turn-item.updated", payload: question });
  await live.emit({ type: "runtime-request.updated", payload: request });
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  expect(cardRadius()).toBe("24px");
  // The question card's top follows the composer's, and its header row nests 4px inside it.
  const banner = document.querySelector("[data-composer-banner-surface=attached]")!;
  expect(getComputedStyle(banner, "::before").borderTopLeftRadius).toBe("24px");
  const header = banner.querySelector("[data-composer-banner-row]")!;
  expect(getComputedStyle(header).borderTopLeftRadius).toBe("20px");
});

/** Each slim<->card switch while `run` runs, and the heights each card height animation spans. */
async function composerMorphs(run: () => Promise<void>) {
  const card = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const switches: ("slim" | "card")[] = [];
  // From the records, not the live attribute, so two switches inside one task both count.
  const observer = new MutationObserver((records) => {
    for (const record of records) switches.push(record.oldValue === null ? "slim" : "card");
  });
  observer.observe(card, {
    subtree: true,
    attributeFilter: ["data-composer-slim"],
    attributeOldValue: true,
  });
  const animate = vi.spyOn(HTMLElement.prototype, "animate");
  try {
    await run();
    observer.takeRecords().forEach((record) => {
      switches.push(record.oldValue === null ? "slim" : "card");
    });
    const heights = animate.mock.calls.flatMap(([keyframes], index) =>
      animate.mock.contexts[index] === card && Array.isArray(keyframes)
        ? [keyframes.map((frame) => Math.round(Number.parseFloat(String(frame.height))))]
        : [],
    );
    return { switches, heights };
  } finally {
    observer.disconnect();
    animate.mockRestore();
  }
}

it("typing across the slim row's edge grows the pill into the card once, and fixing a typo there never flips it back", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("thread-slim-edge", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-slim-edge.")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(true));
  await userEvent.click(page.getByTestId("composer-editor"));
  const card = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const pillHeight = Math.round(card.getBoundingClientRect().height);

  const sentence =
    "Can you look at why the deploy job keeps timing out on the staging cluster and also check whether the retry logic handles partial chunk failures";
  const typing = await composerMorphs(async () => {
    // Key by key up to the edge, then a typo fixed right there: the last word out and back in.
    let typed = 0;
    while (isSlim() && typed < sentence.length) {
      await userEvent.keyboard(sentence[typed]!);
      typed += 1;
    }
    await vi.waitFor(() => expect(isSlim()).toBe(false));
    const word = sentence.slice(typed - 6, typed);
    await userEvent.keyboard(`${"{Backspace}".repeat(6)}${word}${sentence.slice(typed)}`);
  });
  expect(typing.switches).toEqual(["card"]);
  // One grow, from the one-line pill: the pill never paints the prompt wrapped onto a second line
  // (a line taller) before it grows.
  expect(typing.heights).toHaveLength(1);
  expect(typing.heights[0]![0]).toBe(pillHeight);
  expect(typing.heights[0]![1]).toBeGreaterThan(pillHeight);

  const deleting = await composerMorphs(async () => {
    await userEvent.keyboard(`{Backspace>${String(sentence.length)}/}`);
    await vi.waitFor(() => expect(isSlim()).toBe(true));
  });
  expect(deleting.switches).toEqual(["slim"]);
  expect(deleting.heights).toHaveLength(1);
  expect(deleting.heights[0]!.at(-1)).toBe(pillHeight);
});

it("on a new thread, the centered pill grows into the card in place instead of dropping to the bottom", async () => {
  await page.viewport(1400, 900);
  using _environment = installFakeEnvironment([]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-slim-hero");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  // The shell snapshot has arrived once the sidebar lists the project.
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(true));
  await userEvent.click(page.getByTestId("composer-editor"));
  const card = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;

  const sentence =
    "Can you look at why the deploy job keeps timing out on the staging cluster and also check whether the retry logic handles partial chunk failures and then tell me";
  // Key by key, so the morph is still running when the prompt outgrows the pill.
  for (let typed = 0; isSlim() && typed < sentence.length; typed += 1) {
    await userEvent.keyboard(sentence[typed]!);
  }
  expect(isSlim()).toBe(false);
  // Steps the paused morph through its 240ms, recording where the card sits each step.
  await vi.waitFor(() => expect(card.getAnimations({ subtree: true }).length).toBeGreaterThan(0));
  const animations = card.getAnimations({ subtree: true });
  for (const animation of animations) animation.pause();
  const bottoms: number[] = [];
  for (const time of [0, 60, 120, 180, 239]) {
    for (const animation of animations) animation.currentTime = time;
    bottoms.push(card.getBoundingClientRect().bottom);
  }
  for (const animation of animations) animation.finish();
  await vi.waitFor(() => expect(card.getAnimations({ subtree: true })).toEqual([]));
  // The card grows out from the middle of the pane: it never sits lower than where it settles.
  expect(Math.max(...bottoms)).toBeLessThanOrEqual(card.getBoundingClientRect().bottom + 1);
});

/** The height animations started on the composer card while `run` runs. */
async function cardHeightAnimations(run: () => Promise<void>) {
  const animate = vi.spyOn(HTMLElement.prototype, "animate");
  try {
    await run();
    return animate.mock.contexts.flatMap((card, index) => {
      const [keyframes, options] = animate.mock.calls[index] ?? [];
      return card instanceof HTMLElement &&
        card.hasAttribute("data-chat-composer-main-surface") &&
        Array.isArray(keyframes) &&
        keyframes.some((frame) => "height" in frame)
        ? [typeof options === "object" ? options.duration : options]
        : [];
    });
  } finally {
    animate.mockRestore();
  }
}

it("the pill grows into the card in one 240ms animation, and at once with reduced motion", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("thread-slim-motion", 1);
  const { question, request } = questionFor(thread, "Which file should change?");
  using _environment = installFakeEnvironment([thread]);
  using live = liveThread(thread);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-slim-motion.")).toBeVisible();
  await vi.waitFor(() => expect(isSlim()).toBe(true));
  await userEvent.click(page.getByTestId("composer-editor"));

  const grow = () =>
    cardHeightAnimations(async () => {
      await userEvent.keyboard("first line{Shift>}{Enter}{/Shift}second line");
      await vi.waitFor(() => expect(isSlim()).toBe(false));
    });
  const shrink = () =>
    cardHeightAnimations(async () => {
      await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
      await vi.waitFor(() => expect(isSlim()).toBe(true));
    });

  expect(await grow()).toEqual([240]);
  expect(await shrink()).toEqual([200]);

  // Reversed mid-morph (Shift+Enter, then Backspace at once), the grow's reveal of the new line
  // goes with it: the one-line prompt is never left masked.
  const prompt = document.querySelector<HTMLElement>("[data-composer-prompt-surface]")!;
  const masks = () =>
    prompt
      .getAnimations()
      .filter((animation) =>
        (animation.effect as KeyframeEffect).getKeyframes().some((frame) => "clipPath" in frame),
      );
  await userEvent.keyboard("first line{Shift>}{Enter}{/Shift}");
  await vi.waitFor(() => expect(isSlim()).toBe(false));
  const reveal = masks();
  expect(reveal).toHaveLength(1);
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(isSlim()).toBe(true));
  expect(reveal[0]!.playState).toBe("idle");
  expect(masks()).toEqual([]);
  expect(getComputedStyle(prompt).clipPath).toBe("none");

  const session = cdp();
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  try {
    expect(await grow()).toEqual([]);
    expect(cardRadius()).toBe("24px");
    expect(await shrink()).toEqual([]);
    expect(isPill()).toBe(true);
  } finally {
    await session.send("Emulation.setEmulatedMedia", { features: [] });
  }

  // A question's drawer rises out of the card while the card grows under it.
  const rising: string[] = [];
  const onTransition = (event: TransitionEvent) => {
    const target = event.target as HTMLElement;
    if (target.querySelector(":scope > [data-chat-composer-top-drawer]")) {
      rising.push(event.propertyName);
    }
  };
  document.addEventListener("transitionrun", onTransition);
  try {
    const arrival = await cardHeightAnimations(async () => {
      await live.emit({ type: "turn-item.updated", payload: question });
      await live.emit({ type: "runtime-request.updated", payload: request });
      await expect.element(page.getByText("Which file should change?")).toBeVisible();
    });
    expect(arrival).toEqual([240]);
    expect(rising).toEqual(expect.arrayContaining(["opacity", "translate"]));
  } finally {
    document.removeEventListener("transitionrun", onTransition);
  }
});

it("on a phone with panel animations on, the composer opens and closes in one animation without moving its text onto the controls", async () => {
  await page.viewport(390, 844);
  const thread = threadWithHistory("thread-phone-motion", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    panelAnimationDurationMs: 240,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-phone-motion.")).toBeVisible();
  const card = document.querySelector<HTMLElement>("[data-chat-composer-main-surface]")!;
  const collapsed = () =>
    card.querySelector<HTMLElement>("[data-chat-composer-surface]")?.dataset
      .chatComposerMobileCollapsed === "true";
  (document.activeElement as HTMLElement | null)?.blur();
  await vi.waitFor(() => expect(collapsed()).toBe(true));
  await vi.waitFor(() => expect(card.getAnimations({ subtree: true })).toEqual([]));

  // Pauses what runs in the card and steps it through its 240ms, checking each frame: the card
  // between its two sizes, the prompt inside it, and what shows of the editor (the reveal clips
  // its bottom while the card grows) clear of the footer controls.
  const problems: string[] = [];
  const heights: number[] = [];
  const stepThrough = async (label: string) => {
    await vi.waitFor(() => expect(card.getAnimations({ subtree: true }).length).toBeGreaterThan(0));
    const animations = card.getAnimations({ subtree: true });
    for (const animation of animations) animation.pause();
    for (const time of [0, 30, 60, 90, 120, 180, 239]) {
      for (const animation of animations) animation.currentTime = time;
      const cardRect = card.getBoundingClientRect();
      heights.push(Math.round(cardRect.height));
      const prompt = card.querySelector<HTMLElement>("[data-composer-prompt-surface]");
      const editor = prompt?.querySelector<HTMLElement>("[data-testid=composer-editor]");
      const controls = card.querySelector<HTMLElement>('[data-chat-composer-controls="footer"]');
      const promptRect = prompt?.getBoundingClientRect();
      if (!prompt || !editor || !controls || !promptRect || promptRect.height === 0) continue;
      const clipped = /inset\(\S+ \S+ ([\d.]+)px/.exec(getComputedStyle(prompt).clipPath);
      const shownBottom = Math.min(
        editor.getBoundingClientRect().bottom,
        promptRect.bottom - (clipped ? Number(clipped[1]) : 0),
      );
      if (promptRect.top < cardRect.top - 0.5 || promptRect.bottom > cardRect.bottom + 0.5) {
        problems.push(`${label} ${String(time)}ms: prompt outside the card`);
      }
      if (shownBottom > controls.getBoundingClientRect().top + 0.5) {
        problems.push(`${label} ${String(time)}ms: text over the controls`);
      }
    }
    for (const animation of animations) animation.finish();
  };

  const opened = await cardHeightAnimations(async () => {
    await page.getByRole("button", { name: "Expand composer" }).click();
    await stepThrough("open");
    await vi.waitFor(() => expect(collapsed()).toBe(false));
  });
  expect(opened).toEqual([240]);
  expect(heights.at(0)).toBeLessThan(heights.at(-1)!);
  expect(new Set(heights).size).toBeGreaterThan(3);

  heights.length = 0;
  const closed = await cardHeightAnimations(async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await stepThrough("close");
    await vi.waitFor(() => expect(collapsed()).toBe(true));
  });
  expect(closed).toEqual([240]);
  expect(heights.at(0)).toBeGreaterThan(heights.at(-1)!);
  expect(problems).toEqual([]);
});
