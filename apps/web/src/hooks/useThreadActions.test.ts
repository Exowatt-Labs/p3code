import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { navigateAfterThreadDeletion } from "./useThreadActions";
import { toastManager } from "../components/ui/toast";

describe("navigateAfterThreadDeletion", () => {
  afterEach(() => vi.restoreAllMocks());

  it("reports a rejected navigation without failing the completed deletion", async () => {
    const addToast = vi.spyOn(toastManager, "add").mockReturnValue("navigation-error");

    await expect(
      navigateAfterThreadDeletion(() => Promise.reject(new Error("route unavailable"))),
    ).resolves.toBeUndefined();

    expect(addToast).toHaveBeenCalledOnce();
    expect(addToast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Thread deleted, but navigation failed",
        description: "route unavailable",
      }),
    );
  });
});

describe("restartThreadSessionFlow", () => {
  const target = {
    environmentId: EnvironmentId.make("env-1"),
    threadId: ThreadId.make("thread-1"),
  };
  const ok = async () => AsyncResult.success<unknown, unknown>(undefined);

  function flow(
    status: string | null,
    confirm: ((message: string) => Promise<boolean>) | null,
    stop: Parameters<typeof restartThreadSessionFlow>[0]["stop"] = ok,
  ) {
    return restartThreadSessionFlow({
      target,
      session: status === null ? null : { status },
      title: "Release prep",
      confirm,
      stop,
    });
  }

  it("is a no-op without a live session", async () => {
    let stops = 0;
    const result = await flow(null, null, async () => {
      stops += 1;
      return ok();
    });
    expect(result).toMatchObject({ _tag: "Success", value: "no-live-session" });
    expect(stops).toBe(0);
  });

  it("stops an idle session with the server-side idle re-check", async () => {
    const inputs: Array<{ onlyIfIdle?: true }> = [];
    const result = await flow("ready", null, async (input) => {
      inputs.push(input);
      return ok();
    });
    expect(result).toMatchObject({ _tag: "Success", value: "restart-requested" });
    expect(inputs).toEqual([{ threadId: target.threadId, onlyIfIdle: true }]);
  });

  it.each(["running", "starting"])(
    "confirms before forcing a %s session and then stops unconditionally",
    async (status) => {
      const inputs: Array<{ onlyIfIdle?: true }> = [];
      let message = "";
      const result = await flow(
        status,
        async (nextMessage) => {
          message = nextMessage;
          return true;
        },
        async (input) => {
          inputs.push(input);
          return ok();
        },
      );
      expect(result).toMatchObject({ _tag: "Success", value: "restart-forced" });
      expect(message).toContain('Restart the session for "Release prep"?');
      expect(inputs).toEqual([{ threadId: target.threadId }]);
    },
  );

  it("does not stop when the user declines", async () => {
    let stops = 0;
    const result = await flow(
      "running",
      async () => false,
      async () => {
        stops += 1;
        return ok();
      },
    );
    expect(result).toMatchObject({ _tag: "Success", value: "cancelled" });
    expect(stops).toBe(0);
  });

  it("keeps dialog failures observable and does not stop", async () => {
    let stops = 0;
    const result = await flow(
      "running",
      () => Promise.reject(new Error("dialog unavailable")),
      async () => {
        stops += 1;
        return ok();
      },
    );
    expect(result._tag).toBe("Failure");
    expect(stops).toBe(0);
  });

  it("refuses a running session when no dialog is available", async () => {
    const result = await flow("running", null);
    expect(result._tag).toBe("Failure");
  });

  it("collapses concurrent activations into one confirmation and one stop", async () => {
    let confirms = 0;
    let stops = 0;
    let release: (value: boolean) => void = () => {};
    const confirm = () => {
      confirms += 1;
      return new Promise<boolean>((resolve) => {
        release = resolve;
      });
    };
    const stop = async () => {
      stops += 1;
      return ok();
    };
    const first = flow("running", confirm, stop);
    const second = flow("running", confirm, stop);
    const secondResult = await second;
    expect(secondResult).toMatchObject({ _tag: "Success", value: "cancelled" });
    release(true);
    expect(await first).toMatchObject({ _tag: "Success", value: "restart-forced" });
    expect(confirms).toBe(1);
    expect(stops).toBe(1);
  });
});
