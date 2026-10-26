import { chromium } from "playwright";
const browser = await chromium.launch({
  executablePath: "/home/crijock/.cache/ms-playwright/chromium-1248/chrome-linux-arm64/chrome",
});
const ctx = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  colorScheme: "dark",
  storageState: "/tmp/p3dev/state.json",
});
const page = await ctx.newPage();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.goto("http://localhost:5733/orchestrator");
await page.locator("[data-orchestrator-panel]").first().waitFor({ timeout: 40000 });
await page.waitForTimeout(5000);
await page.addStyleTag({
  content: "[data-slot='toast'],[data-sonner-toaster]{display:none!important}",
});
await page.screenshot({ path: "/tmp/v2-1440.png" });
await page.setViewportSize({ width: 1920, height: 1080 });
await page.waitForTimeout(1500);
await page.screenshot({ path: "/tmp/v2-1920.png" });
// drag split to 50%
const h = page.getByRole("separator", { name: "Resize chat and board" });
const b = await h.boundingBox();
await page.mouse.move(b.x + 3, b.y + 200);
await page.mouse.down();
await page.mouse.move(1000, b.y + 200, { steps: 5 });
await page.mouse.up();
await page.waitForTimeout(500);
console.log(
  "split",
  await h.getAttribute("aria-valuenow"),
  await page.evaluate(() => localStorage.getItem("p3:orchestrator:split:v1")),
);
await browser.close();
