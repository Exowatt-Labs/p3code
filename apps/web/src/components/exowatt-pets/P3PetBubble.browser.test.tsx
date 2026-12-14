import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { P3_PET_BUBBLE_MS, P3PetBubble } from "./P3PetBubble";
import { isP3PetShown, p3PetBubbles } from "./petSignals";

const anchor = {
  x: 1200,
  y: 600,
  width: 120,
  height: 130,
  viewportWidth: 1440,
  viewportHeight: 900,
};
const bubble = (threadId: string, kind: "needs-you" | "finished", open = vi.fn()) => ({
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make(threadId),
  name: threadId,
  kind,
  open,
});

it("shows one bubble at a time, opens its thread on click, then shows the next", async () => {
  await using screen = await render(<P3PetBubble anchor={anchor} />);
  expect(isP3PetShown()).toBe(true);
  const open = vi.fn();
  p3PetBubbles.push(bubble("Tyr", "finished"));
  p3PetBubbles.push(bubble("Diana", "needs-you", open));
  const button = page.getByTestId("p3-pet-bubble");
  await expect.element(button).toHaveTextContent("Diananeeds you+1");
  expect(document.activeElement).not.toBe(button.element());
  await userEvent.click(button);
  expect(open).toHaveBeenCalledOnce();
  await expect.element(button).toHaveTextContent("Tyrfinished");
  await screen.unmount();
  expect(isP3PetShown()).toBe(false);
  expect(p3PetBubbles.snapshot()).toEqual([]);
});

it("auto-dismisses after a few seconds, longer when it needs you", async () => {
  using _timers = fakeTimers();
  await using _screen = await render(<P3PetBubble anchor={anchor} />);
  p3PetBubbles.push(bubble("Diana", "needs-you"));
  p3PetBubbles.push(bubble("Tyr", "finished"));
  const button = page.getByTestId("p3-pet-bubble");
  await expect.element(button).toHaveTextContent("Diananeeds you+1");
  vi.advanceTimersByTime(P3_PET_BUBBLE_MS["needs-you"]);
  await expect.element(button).toHaveTextContent("Tyrfinished");
  vi.advanceTimersByTime(P3_PET_BUBBLE_MS.finished);
  await expect.element(button).not.toBeInTheDocument();
});

it("never stays open under a resting pointer: hovering restarts the count once", async () => {
  using _timers = fakeTimers();
  await using _screen = await render(<P3PetBubble anchor={anchor} />);
  p3PetBubbles.push(bubble("Tyr", "finished"));
  const button = page.getByTestId("p3-pet-bubble");
  await expect.element(button).toBeInTheDocument();
  const ms = P3_PET_BUBBLE_MS.finished;
  const advanceTo = (time: number) => vi.advanceTimersByTime(Math.max(0, time - Date.now()));
  const shownAt = Date.now();
  // Vitest advances fake timers while a userEvent action runs, so each hover is bracketed by clock reads.
  advanceTo(shownAt + ms / 2);
  const firstHoverFrom = Date.now();
  await userEvent.hover(button);
  const firstHoverTo = Date.now();
  await userEvent.unhover(button);
  advanceTo(firstHoverTo + ms / 4);
  await userEvent.hover(button);
  // Past the first count, inside the restarted one.
  advanceTo(firstHoverFrom + ms - 1);
  expect(p3PetBubbles.snapshot()).toHaveLength(1);
  await expect.element(button).toBeInTheDocument();
  // The restarted count is over; a second restart would still hold it for at least ms / 4.
  advanceTo(firstHoverTo + ms);
  // Read at once: expect.element's polling also advances fake timers.
  expect(p3PetBubbles.snapshot()).toEqual([]);
  await expect.element(button).not.toBeInTheDocument();
});
