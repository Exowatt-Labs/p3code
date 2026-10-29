import { expect, it } from "vite-plus/test";
import { createLazyLoader } from "./lazyModuleLoader";

it("loads once and reuses the resolved value for later calls", async () => {
  let loadCalls = 0;
  const load = createLazyLoader(async () => {
    loadCalls++;
    return { ready: true };
  });

  await expect(load()).resolves.toEqual({ ready: true });
  await expect(load()).resolves.toEqual({ ready: true });
  expect(loadCalls).toBe(1);
});

it("shares one in-flight load across concurrent callers instead of starting a second", async () => {
  let loadCalls = 0;
  const { promise, resolve } = Promise.withResolvers<string>();
  const load = createLazyLoader(async () => {
    loadCalls++;
    return promise;
  });

  const first = load();
  const second = load();
  resolve("module");
  await expect(Promise.all([first, second])).resolves.toEqual(["module", "module"]);
  expect(loadCalls).toBe(1);
});

it("clears the cached rejection so a later call retries instead of failing forever", async () => {
  // Finding: a transient network failure on the first lazy import must not
  // poison every later download attempt until the worker is reloaded.
  let loadCalls = 0;
  const load = createLazyLoader(async () => {
    loadCalls++;
    if (loadCalls === 1) throw new Error("network unreachable");
    return "module";
  });

  await expect(load()).rejects.toThrow("network unreachable");
  await expect(load()).resolves.toBe("module");
  expect(loadCalls).toBe(2);
});

it("keeps retrying on every rejection until a load finally succeeds", async () => {
  let loadCalls = 0;
  const load = createLazyLoader(async () => {
    loadCalls++;
    if (loadCalls < 3) throw new Error(`attempt ${String(loadCalls)} failed`);
    return "module";
  });

  await expect(load()).rejects.toThrow("attempt 1 failed");
  await expect(load()).rejects.toThrow("attempt 2 failed");
  await expect(load()).resolves.toBe("module");
  expect(loadCalls).toBe(3);
});
