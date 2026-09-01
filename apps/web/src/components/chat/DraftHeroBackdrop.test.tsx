import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { DraftHeroBackdrop } from "./DraftHeroBackdrop";

describe("DraftHeroBackdrop", () => {
  it("renders only while the new-thread hero is visible", () => {
    expect(renderToStaticMarkup(<DraftHeroBackdrop visible={false} />)).toBe("");

    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);
    expect(html).toContain('data-draft-hero-backdrop="true"');
  });

  it("uses theme-aware native artwork without image dependencies", () => {
    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);

    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("bg-white");
    expect(html).toContain("dark:bg-black");
    expect(html).toContain("<svg");
    expect(html.match(/<path/g)).toHaveLength(4);
    expect(html).toContain("radial-gradient");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  });
});
