import { describe, expect, it } from "vite-plus/test";

import { splitLeadingEmoji } from "./exowattTitleEmoji";

describe("splitLeadingEmoji", () => {
  it.each([
    ["📥 Intake", "📥", "Intake"],
    ["🏋️ Coach", "🏋️", "Coach"],
    ["👍🏽 Thanks", "👍🏽", "Thanks"],
    ["👩‍💻 Dev work", "👩‍💻", "Dev work"],
    ["🏳️‍🌈 Pride", "🏳️‍🌈", "Pride"],
    ["🇺🇸 Taxes", "🇺🇸", "Taxes"],
    ["🏴󠁧󠁢󠁥󠁮󠁧󠁿 England", "🏴󠁧󠁢󠁥󠁮󠁧󠁿", "England"],
    ["1️⃣ First", "1️⃣", "First"],
    ["❤️Love", "❤️", "Love"],
    ["📰📥 Two", "📰", "📥 Two"],
  ])("lifts the emoji from %s", (title, emoji, rest) => {
    expect(splitLeadingEmoji(title)).toEqual({ emoji, rest });
  });

  it.each(["Fix login", "© 2026 report", "1 thing", "# heading", "📥", "Intake 📥", ""])(
    "leaves %s alone",
    (title) => {
      expect(splitLeadingEmoji(title)).toEqual({ emoji: null, rest: title });
    },
  );
});
