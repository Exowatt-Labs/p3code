import { chromium } from "playwright-core";

const WAV_PATH = "/tmp/smoke_final.wav";
const BASE = "http://localhost:7073";
const PAIR_URL = process.argv[2];
if (!PAIR_URL) {
  console.error("Usage: node tmp-dictation-smoke.mjs <pairingUrl>");
  process.exit(1);
}

const browser = await chromium.launch({
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
    `--use-file-for-fake-audio-capture=${WAV_PATH}`,
  ],
});
const context = await browser.newContext();
await context.grantPermissions(["microphone"], { origin: BASE });
const page = await context.newPage();
page.on("console", (msg) => {
  if (msg.type() === "error") console.log("[browser console error]", msg.text());
});

console.log("Opening pairing URL...");
await page.goto(PAIR_URL, { waitUntil: "networkidle", timeout: 30_000 });
await page.waitForTimeout(1_500);
const threadUrl = page.url();
console.log("Thread URL:", threadUrl);

console.log("Opening Settings > General (Dictation)...");
await page.goto(`${BASE}/settings/general`, { waitUntil: "networkidle", timeout: 30_000 });
await page.waitForTimeout(500);

// Switch the dictation engine to Local.
await page.getByRole("combobox", { name: "Dictation engine" }).click();
await page.getByRole("option", { name: /Local \(on this device\)/ }).click();
await page.waitForTimeout(500);

// Ensure live preview is on (default true; flip on if somehow off).
const livePreviewSwitch = page.getByRole("switch", {
  name: "Show text while speaking during local dictation",
});
if ((await livePreviewSwitch.getAttribute("aria-checked")) !== "true") {
  await livePreviewSwitch.click();
}
console.log(
  "Live preview switch aria-checked:",
  await livePreviewSwitch.getAttribute("aria-checked"),
);

// Download moonshine-base and wait for "Ready".
const downloadButton = page.getByRole("button", { name: /Download/ });
if (await downloadButton.isVisible().catch(() => false)) {
  console.log("Starting moonshine-base download...");
  await downloadButton.click();
  const start = Date.now();
  await page.waitForFunction(() => document.body.textContent?.includes("Ready ("), {
    timeout: 10 * 60_000,
  });
  console.log(`Model ready after ${((Date.now() - start) / 1000).toFixed(1)}s`);
} else {
  console.log("Model already downloaded.");
}

console.log("Returning to thread...");
await page.goto(threadUrl, { waitUntil: "networkidle", timeout: 30_000 });
await page.waitForTimeout(500);

console.log("Starting voice recording...");
await page.getByRole("button", { name: "Start voice input" }).click();

const partialSeen = [];
const recordStart = Date.now();
const pollMs = 200;
const totalMs = 9_000;
let lastText = null;
while (Date.now() - recordStart < totalMs) {
  const locator = page.getByTestId("voice-partial-text");
  const text = (await locator.textContent().catch(() => null)) ?? null;
  if (text && text !== lastText) {
    const t = ((Date.now() - recordStart) / 1000).toFixed(2);
    partialSeen.push({ t: `${t}s`, text });
    lastText = text;
  }
  await page.waitForTimeout(pollMs);
}

console.log("Stopping recording (final full-audio pass)...");
const stopStart = Date.now();
await page.getByRole("button", { name: "Finish voice input" }).click();

// Wait for the pill to disappear (back to idle) -> transcription committed.
await page.waitForFunction(() => !document.querySelector('[aria-label="Finish voice input"]'), {
  timeout: 30_000,
});
const finalMs = Date.now() - stopStart;

await page.waitForTimeout(300);
const draftText = await page
  .locator('[contenteditable="true"], textarea')
  .first()
  .textContent()
  .catch(() => null);

console.log("\n=== Partial text timeline ===");
for (const entry of partialSeen) console.log(`${entry.t}  ${JSON.stringify(entry.text)}`);
console.log("\n=== Final ===");
console.log("Final full-pass wall time:", `${(finalMs / 1000).toFixed(2)}s`);
console.log("Composer draft after commit:", JSON.stringify(draftText));

await browser.close();
