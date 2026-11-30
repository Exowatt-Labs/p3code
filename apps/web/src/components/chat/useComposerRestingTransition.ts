import { motionDuration, motionEasing } from "~/lib/motion";
import { observeResize } from "~/lib/observeResize";
import { shouldAnimateComposerRestingTransition } from "../composerFooterLayout";
import { useEffect, useLayoutEffect, useRef } from "react";
import { usePanelAnimationsSuppressed } from "../../panelAnimations";

const COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS = 50;
const COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX = 4;

type ContentOffsets = {
  promptFromTop: number | null;
  promptFromLeft: number | null;
  promptHeight: number | null;
  actionFromBottom: number | null;
  actionFromRight: number | null;
  attachFromBottom: number | null;
  attachFromLeft: number | null;
  controlsFromBottom: number | null;
  controlsFromLeft: number | null;
  surfaceBottomInset: number | null;
};

const PROMPT_SELECTOR =
  '[data-composer-prompt-surface="true"], [data-chat-composer-transition-prompt="true"]';
const ACTION_SELECTOR = '[data-chat-composer-transition-actions="true"]';
const ATTACH_SELECTOR = '[data-chat-composer-attach="true"]';

function visibleTransitionElement(element: HTMLElement, selector: string): HTMLElement | null {
  return (
    Array.from(element.querySelectorAll<HTMLElement>(selector)).find(
      (candidate) => candidate.getClientRects().length > 0,
    ) ?? null
  );
}

/**
 * Animates the composer card between layouts: the mobile resting row and the full card
 * (`isCollapsed`), and the desktop one-row pill and the stacked card (`slim`). The card's height
 * animates once per change (a FLIP on the committed layout, never per keystroke) while the prompt,
 * attach and send controls slide from where they were, so text never jumps or clips.
 */
export function useComposerRestingTransition(
  isCollapsed: boolean,
  restingControlsRef: React.RefObject<HTMLDivElement | null>,
  onOverlayHeightChange: (height: number) => void,
  animationsActive: boolean,
  animationDurationMs: number,
  slim = false,
) {
  // The pill morph ignores the panel animation setting (off by default) and waits out route
  // changes; reduced motion zeroes its duration token.
  const morphActive = !usePanelAnimationsSuppressed();
  const elementRef = useRef<HTMLDivElement>(null);
  const isCollapsedRef = useRef(isCollapsed);
  const previousCollapsedRef = useRef(isCollapsed);
  const previousSlimRef = useRef(slim);
  const previousHeightRef = useRef<number | null>(null);
  const previousContentOffsetsRef = useRef<ContentOffsets>({
    promptFromTop: null,
    promptFromLeft: null,
    promptHeight: null,
    actionFromBottom: null,
    actionFromRight: null,
    attachFromBottom: null,
    attachFromLeft: null,
    controlsFromBottom: null,
    controlsFromLeft: null,
    surfaceBottomInset: null,
  });
  const animationRef = useRef<Animation | null>(null);
  // Whether the running animation is a pill <-> card morph, which a retarget keeps.
  const morphingRef = useRef(false);
  // The body's size when the running animation started; only a later change retargets it.
  const animatedBodySizeRef = useRef<{ width: number; height: number } | null>(null);
  const animationTargetHeightRef = useRef<number | null>(null);
  const contentAnimationsRef = useRef<Animation[]>([]);
  const stateChangeAnimationsRef = useRef<Animation[]>([]);
  const pinnedOverlayRef = useRef<HTMLElement | null>(null);
  const transitionCleanupTimeoutRef = useRef<number | null>(null);
  const transitionLayoutRequestRef = useRef(0);
  const hasCompletedInitialLayoutRef = useRef(false);

  const clearOverlayPin = () => {
    // The overlay belongs to the chat view and outlives this composer, so it
    // is remembered from pin time rather than re-resolved through a ref that
    // React may already have detached during unmount.
    const overlay = pinnedOverlayRef.current;
    pinnedOverlayRef.current = null;
    overlay?.style.removeProperty("height");
    overlay?.style.removeProperty("display");
    overlay?.style.removeProperty("flex-direction");
    overlay?.style.removeProperty("justify-content");
  };

  const clearTransitionStyles = () => {
    const element = elementRef.current;
    const footer = element?.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
    element?.style.removeProperty("overflow");
    element
      ?.closest<HTMLElement>('[data-slot="composer-shell"]')
      ?.style.removeProperty("--chat-composer-radius");
    element
      ?.querySelector<HTMLElement>('[data-chat-composer-surface="true"]')
      ?.style.removeProperty("height");
    footer?.style.removeProperty("position");
    footer?.style.removeProperty("top");
    footer?.style.removeProperty("bottom");
    footer?.style.removeProperty("left");
    footer?.style.removeProperty("right");
    footer?.style.removeProperty("height");
    clearOverlayPin();
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the collapsed flag into a ref read by ResizeObserver callbacks and running animations
  useLayoutEffect(() => {
    isCollapsedRef.current = isCollapsed;
  });

  const transitionToCurrentGeometry = (stateChanged: boolean, morphed = false) => {
    const element = elementRef.current;
    const surface = element?.querySelector<HTMLElement>('[data-chat-composer-surface="true"]');
    if (!element || !surface) return;

    const nextIsCollapsed = isCollapsedRef.current;

    const prompt = visibleTransitionElement(element, PROMPT_SELECTOR);
    const action = visibleTransitionElement(element, ACTION_SELECTOR);
    const attach = visibleTransitionElement(element, ATTACH_SELECTOR);
    const footer = element.querySelector<HTMLElement>('[data-chat-composer-footer="true"]');
    const continuousControls = element.dataset.inlineRestingControls === "true";
    const controls = nextIsCollapsed
      ? restingControlsRef.current
      : element.querySelector<HTMLElement>('[data-chat-composer-controls="footer"]');

    const interruptedAnimation = animationRef.current;
    const morphing = morphed || (interruptedAnimation !== null && morphingRef.current);
    const interruptedPromptRect = interruptedAnimation
      ? (prompt?.getBoundingClientRect() ?? null)
      : null;
    const interruptedPromptTop = interruptedPromptRect?.top ?? null;
    const interruptedActionRect = interruptedAnimation
      ? (action?.getBoundingClientRect() ?? null)
      : null;
    const interruptedActionTop = interruptedActionRect?.top ?? null;
    const interruptedAttachRect = interruptedAnimation
      ? (attach?.getBoundingClientRect() ?? null)
      : null;
    const interruptedControlsLeft = interruptedAnimation
      ? (controls?.getBoundingClientRect().left ?? null)
      : null;
    const interruptedControlsTop = interruptedAnimation
      ? (controls?.getBoundingClientRect().top ?? null)
      : null;
    const interruptedHeight = interruptedAnimation ? element.getBoundingClientRect().height : null;
    const interruptedTargetHeight = animationTargetHeightRef.current;
    const interruptedCurrentTime =
      typeof interruptedAnimation?.currentTime === "number"
        ? interruptedAnimation.currentTime
        : null;
    const interruptedDuration = interruptedAnimation?.effect?.getComputedTiming().duration;
    if (transitionCleanupTimeoutRef.current !== null) {
      window.clearTimeout(transitionCleanupTimeoutRef.current);
      transitionCleanupTimeoutRef.current = null;
    }
    interruptedAnimation?.cancel();
    animationRef.current = null;
    for (const animation of contentAnimationsRef.current) animation.cancel();
    contentAnimationsRef.current = [];
    // A reversed morph (Shift+Enter, then Backspace) drops the half-played one's reveals too.
    if (stateChanged || morphed) {
      for (const animation of stateChangeAnimationsRef.current) animation.cancel();
      stateChangeAnimationsRef.current = [];
    }
    clearTransitionStyles();

    const nextRect = element.getBoundingClientRect();
    const nextHeight = nextRect.height;
    // The chat view resize-observes the overlay to place the timeline
    // inset, the scroll-to-end pill, and the mini player. Publishing the
    // destination height here turns that feedback into one update instead
    // of a ChatView re-render on every animation frame.
    const overlay = element.closest<HTMLElement>('[data-chat-composer-overlay="true"]');
    const overlayRect = overlay?.getBoundingClientRect();
    const overlayHeight = overlayRect?.height ?? null;
    const nextPromptRect = prompt?.getBoundingClientRect() ?? null;
    const nextActionRect = action?.getBoundingClientRect() ?? null;
    const nextAttachRect = attach?.getBoundingClientRect() ?? null;
    const nextControlsRect = controls?.getBoundingClientRect() ?? null;
    const footerBottom = footer ? nextRect.bottom - footer.getBoundingClientRect().bottom : 1;
    const previousHeight = interruptedHeight ?? previousHeightRef.current;
    const targetChanged =
      interruptedTargetHeight === null || Math.abs(interruptedTargetHeight - nextHeight) >= 0.5;
    const shouldAnimate = shouldAnimateComposerRestingTransition({
      hasCompletedInitialLayout: hasCompletedInitialLayoutRef.current,
      stateChanged: stateChanged || morphed,
      hasInterruptedAnimation: interruptedHeight !== null,
    });
    // The pill grows on the drawer curve and settles back on a plain ease-out, with no overshoot.
    const grows = previousHeight !== null && nextHeight > previousHeight;
    const fullDuration = morphing ? motionDuration(grows ? "grow" : "shrink") : animationDurationMs;
    const easing = motionEasing(morphing && !grows ? "ui" : "drawer");
    const animates =
      shouldAnimate &&
      (morphing ? morphActive : animationsActive) &&
      fullDuration > 0 &&
      previousHeight !== null &&
      Math.abs(previousHeight - nextHeight) >= 0.5;
    // A shrinking card still covers its old height while it animates, so the overlay holds that
    // height and the timeline keeps its inset until the card is down (the overlay's resize observer
    // publishes the new one when the pin clears); the last row never slides under it.
    const shrinkHeld =
      animates && previousHeight !== null ? Math.max(0, previousHeight - nextHeight) : 0;
    if (overlayHeight !== null) {
      onOverlayHeightChange(overlayHeight + shrinkHeld);
    }

    if (animates && previousHeight !== null) {
      const remainingDuration =
        typeof interruptedDuration === "number" && interruptedCurrentTime !== null
          ? Math.max(1, interruptedDuration - interruptedCurrentTime)
          : fullDuration;
      const duration =
        interruptedHeight !== null && !targetChanged ? remainingDuration : fullDuration;
      element.style.overflow = "clip";
      surface.style.height = "100%";
      morphingRef.current = morphing;
      if (morphing) {
        // A pill's radius is half its height, so the shrinking card would snap to a capsule at
        // its taller height; the 24px a one-row pill already has holds until the morph ends.
        element
          .closest<HTMLElement>('[data-slot="composer-shell"]')
          ?.style.setProperty("--chat-composer-radius", "1.5rem");
      }

      // A new thread's overlay fills the pane and centers the composer; pinning it to flex-end would
      // drop the composer to the bottom for the whole morph. Nothing scrolls behind it to hold.
      if (overlay && overlayHeight !== null && !overlay.hasAttribute("data-draft-hero")) {
        overlay.style.height = `${String(overlayHeight + shrinkHeld)}px`;
        overlay.style.display = "flex";
        overlay.style.flexDirection = "column";
        overlay.style.justifyContent = "flex-end";
        pinnedOverlayRef.current = overlay;
      }

      if (footer) {
        footer.style.position = "absolute";
        footer.style.top = "auto";
        footer.style.bottom = `${String(footerBottom)}px`;
        footer.style.height = "3rem";
        if (nextIsCollapsed) {
          footer.style.left = "auto";
          footer.style.right = "1px";
        } else {
          footer.style.left = "1px";
          footer.style.right = "1px";
        }
      }

      const animation = element.animate(
        [{ height: `${previousHeight}px` }, { height: `${nextHeight}px` }],
        { duration, easing, fill: "both" },
      );
      animationRef.current = animation;
      animationTargetHeightRef.current = nextHeight;
      const bodyRect = element
        .querySelector<HTMLElement>('[data-chat-composer-body="true"]')
        ?.getBoundingClientRect();
      animatedBodySizeRef.current = bodyRect
        ? { width: bodyRect.width, height: bodyRect.height }
        : null;

      const animatedRect = element.getBoundingClientRect();
      const previousBottom =
        overlayRect && previousContentOffsetsRef.current.surfaceBottomInset !== null
          ? overlayRect.bottom - previousContentOffsetsRef.current.surfaceBottomInset
          : animatedRect.bottom;
      const bottomShift = previousBottom - animatedRect.bottom;
      const previousPromptTop =
        interruptedPromptTop ??
        (previousContentOffsetsRef.current.promptFromTop === null
          ? null
          : animatedRect.top + bottomShift + previousContentOffsetsRef.current.promptFromTop);
      const previousActionTop =
        interruptedActionTop ??
        (previousContentOffsetsRef.current.actionFromBottom === null
          ? null
          : previousBottom - previousContentOffsetsRef.current.actionFromBottom);
      const contentAnimations: Animation[] = [];
      // previousX is the left edge, or the right edge for right-aligned content.
      const animateContentPosition = (
        content: HTMLElement | null,
        previousTop: number | null,
        previousX: number | null = null,
        alignX: "left" | "right" = "left",
      ) => {
        if (!content || previousTop === null) return;
        const rect = content.getBoundingClientRect();
        const offset = previousTop - rect.top;
        const offsetX = previousX === null ? 0 : previousX - rect[alignX];
        if (Math.abs(offset) < 0.5 && Math.abs(offsetX) < 0.5) return;
        contentAnimations.push(
          content.animate(
            [{ transform: `translate(${offsetX}px, ${offset}px)` }, { transform: "none" }],
            { duration, easing, fill: "backwards" },
          ),
        );
      };
      const previousOffsets = previousContentOffsetsRef.current;
      const previousLeftOf = (fromLeft: number | null) =>
        fromLeft === null ? null : animatedRect.left + fromLeft;
      if (morphing) {
        // Pill and card place the prompt, attach and send differently, so each slides on both axes.
        animateContentPosition(
          prompt,
          previousPromptTop,
          interruptedPromptRect?.left ?? previousLeftOf(previousOffsets.promptFromLeft),
        );
        animateContentPosition(
          attach,
          interruptedAttachRect?.top ??
            (previousOffsets.attachFromBottom === null
              ? null
              : previousBottom - previousOffsets.attachFromBottom),
          interruptedAttachRect?.left ?? previousLeftOf(previousOffsets.attachFromLeft),
        );
        animateContentPosition(
          action,
          previousActionTop,
          interruptedActionRect?.right ??
            (previousOffsets.actionFromRight === null
              ? null
              : animatedRect.right - previousOffsets.actionFromRight),
          "right",
        );
      } else {
        animateContentPosition(prompt, previousPromptTop);
        animateContentPosition(action, previousActionTop);
      }
      if (continuousControls && !morphing) {
        const previousControlsTop =
          interruptedControlsTop ??
          (previousContentOffsetsRef.current.controlsFromBottom === null
            ? null
            : previousBottom - previousContentOffsetsRef.current.controlsFromBottom);
        const previousControlsLeft =
          interruptedControlsLeft ??
          (previousContentOffsetsRef.current.controlsFromLeft === null
            ? null
            : animatedRect.left + previousContentOffsetsRef.current.controlsFromLeft);
        animateContentPosition(controls, previousControlsTop, previousControlsLeft);
      }
      contentAnimationsRef.current = contentAnimations;

      let startedStateChanges: Animation[] = [];
      if (stateChanged || morphed) {
        const stateChangeAnimations: Animation[] = [];

        const previousPromptHeight = previousContentOffsetsRef.current.promptHeight;
        const footerTop = footer?.getBoundingClientRect().top ?? null;
        if (
          !nextIsCollapsed &&
          prompt &&
          nextPromptRect &&
          footerTop !== null &&
          previousPromptHeight !== null &&
          nextPromptRect.height - previousPromptHeight >= 0.5
        ) {
          stateChangeAnimations.push(
            prompt.animate(
              promptRevealKeyframes({
                newLines: nextPromptRect.height - previousPromptHeight,
                growth: nextHeight - previousHeight,
                gap: footerTop - nextPromptRect.bottom,
              }),
              { duration, easing, fill: "backwards" },
            ),
          );
        }

        const arrivingControls = nextIsCollapsed
          ? restingControlsRef.current
          : element.querySelector<HTMLElement>('[data-chat-composer-controls="footer"]');
        if (stateChanged && arrivingControls && !continuousControls) {
          const drift = nextIsCollapsed
            ? -COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX
            : COMPOSER_RESTING_CONTROLS_ARRIVAL_DRIFT_PX;
          stateChangeAnimations.push(
            arrivingControls.animate(
              [
                { opacity: 0, transform: `translateY(${String(drift)}px)` },
                { opacity: 1, transform: "none" },
              ],
              {
                duration: nextIsCollapsed ? duration : duration / 2,
                delay: nextIsCollapsed ? 0 : duration / 2,
                fill: "backwards",
                easing,
              },
            ),
          );
        }

        const arrivingImagePreviews = nextIsCollapsed
          ? Array.from(
              element.querySelectorAll<HTMLElement>('[data-chat-composer-resting-images="true"]'),
            )
          : Array.from(
              element.querySelectorAll<HTMLElement>('[data-chat-composer-expanded-image="true"]'),
            );
        for (const imagePreview of arrivingImagePreviews) {
          stateChangeAnimations.push(
            imagePreview.animate([{ opacity: 0 }, { opacity: 1 }], {
              duration: nextIsCollapsed ? duration : duration / 2,
              delay: nextIsCollapsed ? 0 : duration / 2,
              fill: "backwards",
              easing,
            }),
          );
        }
        stateChangeAnimationsRef.current = stateChangeAnimations;
        startedStateChanges = stateChangeAnimations;
      }
      // Start every piece on the clock now. Chromium otherwise holds new animations until the
      // compositor picks up the moved content, which kept the card at its old size, clipping a new
      // line, for the frames after a slow commit. (The document timeline shares performance's origin.)
      // Every piece fills backwards, so one started after this frame's time still draws its start.
      const startTime = performance.now();
      for (const started of [animation, ...contentAnimations, ...startedStateChanges]) {
        started.startTime = startTime;
      }

      const finishTransition = (cancelAnimations: boolean) => {
        if (animationRef.current !== animation) return;
        if (transitionCleanupTimeoutRef.current !== null) {
          window.clearTimeout(transitionCleanupTimeoutRef.current);
          transitionCleanupTimeoutRef.current = null;
        }
        if (cancelAnimations) {
          animation.cancel();
          for (const contentAnimation of contentAnimationsRef.current) {
            contentAnimation.cancel();
          }
          for (const stateChangeAnimation of stateChangeAnimationsRef.current) {
            stateChangeAnimation.cancel();
          }
        }
        animationRef.current = null;
        animationTargetHeightRef.current = null;
        morphingRef.current = false;
        contentAnimationsRef.current = [];
        stateChangeAnimationsRef.current = [];
        animation.cancel();
        clearTransitionStyles();
      };
      void animation.finished.catch(() => undefined).then(() => finishTransition(false));
      // A suspended document timeline can leave `finished` pending while
      // these measurement styles remain active. Wall-clock cleanup makes
      // the natural layout the eventual source of truth in that case.
      transitionCleanupTimeoutRef.current = window.setTimeout(
        () => finishTransition(true),
        duration + COMPOSER_RESTING_TRANSITION_CLEANUP_BUFFER_MS,
      );
    } else {
      animationTargetHeightRef.current = null;
      morphingRef.current = false;
    }

    previousCollapsedRef.current = nextIsCollapsed;
    previousHeightRef.current = nextHeight;
    previousContentOffsetsRef.current = contentOffsets(
      nextRect,
      nextPromptRect,
      nextActionRect,
      nextAttachRect,
      nextControlsRect,
      overlayRect ? overlayRect.bottom - nextRect.bottom : null,
    );
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the FLIP animation against committed DOM geometry before paint when the collapsed state changes
  useLayoutEffect(() => {
    const requestId = transitionLayoutRequestRef.current + 1;
    transitionLayoutRequestRef.current = requestId;
    const stateChanged = previousCollapsedRef.current !== isCollapsed;
    // A non-Git context strip enters or leaves flow through ChatView state in
    // an earlier layout effect. Let React flush that parent update before the
    // FLIP reads its destination geometry, while still running before paint.
    queueMicrotask(() => {
      if (transitionLayoutRequestRef.current !== requestId) return;
      const morphed = previousSlimRef.current !== slim;
      previousSlimRef.current = slim;
      transitionToCurrentGeometry(stateChanged, morphed);
    });
    return () => {
      if (transitionLayoutRequestRef.current === requestId) {
        transitionLayoutRequestRef.current += 1;
      }
    };
  }, [isCollapsed, slim, transitionToCurrentGeometry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes composer and body resize to record geometry and retarget a running animation
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element) return;

    const body = element.querySelector<HTMLElement>('[data-chat-composer-body="true"]');
    return observeResize(body ? [element, body] : element, (entries) => {
      if (animationRef.current) {
        // The layout change that started the animation reports here too; retargeting on it would
        // restart the animation in the same frame (and loop the observer).
        const bodySize = entries.find((entry) => entry.target === body)?.borderBoxSize[0];
        const started = animatedBodySizeRef.current;
        if (
          bodySize &&
          (started === null ||
            Math.abs(bodySize.inlineSize - started.width) >= 0.5 ||
            Math.abs(bodySize.blockSize - started.height) >= 0.5)
        ) {
          transitionToCurrentGeometry(false);
        }
        return;
      }
      const elementRect = element.getBoundingClientRect();
      const rectOf = (selector: string) =>
        visibleTransitionElement(element, selector)?.getBoundingClientRect() ?? null;
      const controlsRect = isCollapsedRef.current
        ? (restingControlsRef.current?.getBoundingClientRect() ?? null)
        : rectOf('[data-chat-composer-controls="footer"]');
      previousHeightRef.current = elementRect.height;
      previousContentOffsetsRef.current = contentOffsets(
        elementRect,
        rectOf(PROMPT_SELECTOR),
        rectOf(ACTION_SELECTOR),
        rectOf(ATTACH_SELECTOR),
        controlsRect,
        (element
          .closest<HTMLElement>('[data-chat-composer-overlay="true"]')
          ?.getBoundingClientRect().bottom ?? elementRect.bottom) - elementRect.bottom,
      );
    });
  }, [restingControlsRef, transitionToCurrentGeometry]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the cleanup timer, cancels Web Animations and strips inline transition styles on unmount
  useEffect(() => {
    hasCompletedInitialLayoutRef.current = true;
    return () => {
      if (transitionCleanupTimeoutRef.current !== null) {
        window.clearTimeout(transitionCleanupTimeoutRef.current);
        transitionCleanupTimeoutRef.current = null;
      }
      animationRef.current?.cancel();
      animationRef.current = null;
      animationTargetHeightRef.current = null;
      for (const animation of contentAnimationsRef.current) animation.cancel();
      contentAnimationsRef.current = [];
      for (const animation of stateChangeAnimationsRef.current) animation.cancel();
      stateChangeAnimationsRef.current = [];
      clearTransitionStyles();
    };
  }, [clearTransitionStyles]);

  return elementRef;
}

/**
 * While the card grows, the prompt's new lines would sit on the footer (pinned to the bottom); hide
 * just the part the footer still covers. Offsets are in the card's eased progress, so the edge
 * tracks the footer; lines the prompt already showed are never hidden.
 */
export function promptRevealKeyframes({
  newLines,
  growth,
  gap,
}: {
  newLines: number;
  growth: number;
  gap: number;
}): Keyframe[] {
  const hidden = (progress: number) =>
    Math.min(newLines, Math.max(0, growth * (1 - progress) - gap));
  const inset = (progress: number) => `inset(0 0 ${String(hidden(progress))}px 0)`;
  if (growth <= 0) return [{ clipPath: inset(1) }, { clipPath: inset(1) }];
  // The hidden height is flat at newLines, falls linearly, then is flat at 0.
  const breaks = [1 - (newLines + gap) / growth, 1 - gap / growth].filter(
    (offset) => offset > 0 && offset < 1,
  );
  return [0, ...breaks, 1].map((offset) => ({ offset, clipPath: inset(offset) }));
}

/** Where each piece sits inside the card, from the edge it stays anchored to. */
function contentOffsets(
  card: DOMRect,
  prompt: DOMRect | null,
  action: DOMRect | null,
  attach: DOMRect | null,
  controls: DOMRect | null,
  surfaceBottomInset: number | null,
): ContentOffsets {
  return {
    promptFromTop: prompt === null ? null : prompt.top - card.top,
    promptFromLeft: prompt === null ? null : prompt.left - card.left,
    promptHeight: prompt?.height ?? null,
    actionFromBottom: action === null ? null : card.bottom - action.top,
    actionFromRight: action === null ? null : card.right - action.right,
    attachFromBottom: attach === null ? null : card.bottom - attach.top,
    attachFromLeft: attach === null ? null : attach.left - card.left,
    controlsFromBottom: controls === null ? null : card.bottom - controls.top,
    controlsFromLeft: controls === null ? null : controls.left - card.left,
    surfaceBottomInset,
  };
}
