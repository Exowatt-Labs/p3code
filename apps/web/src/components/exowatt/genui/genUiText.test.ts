import { describe, expect, it } from "vite-plus/test";

import { clip, sectionTone, splitLeadingEmoji, tidyEmoji } from "./genUiText";

describe("tidyEmoji", () => {
  it("keeps one emoji per row and never two side by side", () => {
    expect(tidyEmoji("🟡 🍔 Skinny Louie 🎉")).toBe("🟡 Skinny Louie");
    expect(tidyEmoji("🟢🟢 Done")).toBe("🟢 Done");
    expect(tidyEmoji("👩‍💻 Pair 👍🏽 ok")).toBe("👩‍💻 Pair ok");
    expect(tidyEmoji("No emoji here")).toBe("No emoji here");
  });
  it("drops all of them when the row already has a lane mark", () => {
    expect(tidyEmoji("🟡 Book Palma 🍷", false)).toBe("Book Palma");
  });
});

describe("sectionTone / splitLeadingEmoji", () => {
  it("reads the lane from a leading emoji or plain words", () => {
    expect(sectionTone("🟡 Say yes")).toEqual({ tone: "yellow", label: "Say yes" });
    expect(sectionTone("🟢 Done")).toEqual({ tone: "green", label: "Done" });
    expect(sectionTone("Working")).toEqual({ tone: "info", label: "Working" });
    expect(sectionTone("Ideas")).toEqual({ tone: "neutral", label: "Ideas" });
  });
  it("splits a title's icon emoji", () => {
    expect(splitLeadingEmoji("🍽️ Drop Palma 🎉")).toEqual({ emoji: "🍽️", rest: "Drop Palma" });
    expect(splitLeadingEmoji("Verizon")).toEqual({ emoji: null, rest: "Verizon" });
  });
});

describe("clip", () => {
  it("keeps short text and cuts long text at a word", () => {
    expect(clip("short  text", 140)).toBe("short text");
    expect(clip("one two three four five six", 15)).toBe("one two three…");
    expect(clip("**Go**, see [the PR](https://x.y/1) `now`", 140)).toBe("Go, see the PR now");
    expect(clip("- What you do: open it\n- then this", 140)).toBe("What you do: open it then this");
  });
});
