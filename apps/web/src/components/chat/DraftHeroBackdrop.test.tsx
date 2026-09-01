import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";

import { DraftHeroBackdrop } from "./DraftHeroBackdrop";

describe("DraftHeroBackdrop", () => {
  it("renders only while the new-thread hero is visible", () => {
    expect(renderToStaticMarkup(<DraftHeroBackdrop visible={false} />)).toBe("");

    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);
    expect(html).toContain('data-draft-hero-backdrop="true"');
  });

  it("renders responsive bundled artwork with theme-aware contrast", () => {
    const html = renderToStaticMarkup(<DraftHeroBackdrop visible />);

    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain("bg-white");
    expect(html).toContain("dark:bg-black");
    expect(html).toContain("<img");
    expect(html).toContain("srcSet=");
    expect(html).toContain("object-cover object-bottom");
    expect(html).toContain("opacity-[0.14]");
    expect(html).toContain("dark:opacity-[0.26]");
    expect(html).toContain("radial-gradient");
    expect(html).toContain("linear-gradient");
    expect(html).not.toContain("<svg");
    expect(html).not.toContain("http://");
    expect(html).not.toContain("https://");
  });
});
