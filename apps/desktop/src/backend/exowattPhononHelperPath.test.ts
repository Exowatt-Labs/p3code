import { expect, it } from "vite-plus/test";

import { resolveDesktopPhononHelperPath } from "./exowattPhononHelperPath.ts";

const base = {
  platform: "darwin" as const,
  processArch: "arm64",
  resourcesPath: "/Applications/P3 Code.app/Contents/Resources",
  rootDir: "/src/p3code",
};

it("points the server at the bundled helper, or the dev build, on Apple silicon only", () => {
  const present = () => true;
  expect(resolveDesktopPhononHelperPath({ ...base, isPackaged: true }, present)).toBe(
    "/Applications/P3 Code.app/Contents/Resources/phonon-helper/p3-phonon-helper",
  );
  expect(resolveDesktopPhononHelperPath({ ...base, isPackaged: false }, present)).toBe(
    "/src/p3code/native/phonon-helper/.build/release/p3-phonon-helper",
  );
  expect(
    resolveDesktopPhononHelperPath({ ...base, isPackaged: true }, () => false),
  ).toBeUndefined();
  expect(
    resolveDesktopPhononHelperPath({ ...base, processArch: "x64", isPackaged: true }, present),
  ).toBeUndefined();
  expect(
    resolveDesktopPhononHelperPath({ ...base, platform: "linux", isPackaged: true }, present),
  ).toBeUndefined();
});
