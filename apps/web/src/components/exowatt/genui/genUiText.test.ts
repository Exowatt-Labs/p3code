import { describe, expect, it } from "vite-plus/test";

import { sectionTone, splitLeadingEmoji, tidyEmoji } from "./genUiText";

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
