import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let materializeProviderImage: typeof import("./provider-image-output.js").materializeProviderImage;

describe.skipIf(process.platform === "win32")("materializeProviderImage", () => {
  const originalAlpHome = process.env.ALP_HOME;
  let testHome: string | null = null;

  beforeEach(async () => {
    testHome = mkdtempSync(path.join(os.tmpdir(), "alp-provider-images-posix-"));
    process.env.ALP_HOME = testHome;
    vi.resetModules();
    ({ materializeProviderImage } = await import("./provider-image-output.js"));
  });

  afterEach(() => {
    if (originalAlpHome === undefined) {
      delete process.env.ALP_HOME;
    } else {
      process.env.ALP_HOME = originalAlpHome;
    }
    if (testHome) {
      rmSync(testHome, { recursive: true, force: true });
      testHome = null;
    }
  });

  test("writes image attachments under a private directory in the alp home", async () => {
    const materialized = await materializeProviderImage({
      data: "YWJjMTIz",
      mimeType: "image/png",
    });
    const attachmentDir = path.dirname(materialized.path);

    // Exactly "alp-attachments" — no mkdtemp suffix. The old per-process temp
    // directory is what let the OS reap these images out from under the app.
    expect(path.basename(attachmentDir)).toBe("alp-attachments");
    expect(attachmentDir).toBe(path.join(testHome as string, "alp-attachments"));
    expect(existsSync(materialized.path)).toBe(true);
    expect(statSync(attachmentDir).mode & 0o777).toBe(0o700);
    expect(statSync(materialized.path).mode & 0o777).toBe(0o600);
  });
  test("rejects a cached attachment directory replaced with a symlink", async () => {
    const image = { data: "c3ltbGluayByZWdyZXNzaW9u", mimeType: "image/png" };
    const first = await materializeProviderImage(image);
    const dir = path.dirname(first.path);
    const target = mkdtempSync(path.join(os.tmpdir(), "alp-image-symlink-test-"));
    const targetFile = path.join(target, path.basename(first.path));
    try {
      rmSync(dir, { recursive: true });
      writeFileSync(targetFile, "symlink target");
      symlinkSync(target, dir, "dir");

      await expect(materializeProviderImage(image)).rejects.toThrow();
      expect(readFileSync(targetFile, "utf8")).toBe("symlink target");
    } finally {
      rmSync(target, { recursive: true, force: true });
    }
  });
});
