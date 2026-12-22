import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import { loadConfig } from "./config.js";
import { isBearerTokenValidAsync } from "./auth.js";

const roots: string[] = [];
const CONFIG_PASSWORD_HASH = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";

async function createAlpHome(config: unknown): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "alp-config-auth-"));
  roots.push(root);
  const alpHome = path.join(root, ".alp");
  await mkdir(alpHome, { recursive: true });
  await writeFile(path.join(alpHome, "config.json"), JSON.stringify(config, null, 2));
  return alpHome;
}

describe("daemon auth config", () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  test("loads optional auth password hash from config.json", async () => {
    const alpHome = await createAlpHome({
      version: 1,
      daemon: {
        auth: { password: CONFIG_PASSWORD_HASH },
      },
    });

    const config = loadConfig(alpHome, { env: {} });

    expect(config.auth?.password).toBe(CONFIG_PASSWORD_HASH);
    expect(
      await isBearerTokenValidAsync({ password: config.auth?.password, token: "correct-password" }),
    ).toBe(true);
  });

  test("lets ALP_PASSWORD override config.json auth password hash", async () => {
    const alpHome = await createAlpHome({
      version: 1,
      daemon: {
        auth: { password: CONFIG_PASSWORD_HASH },
      },
    });

    const config = loadConfig(alpHome, {
      env: { ALP_PASSWORD: "from-env" },
    });

    expect(config.auth?.password).not.toBe(CONFIG_PASSWORD_HASH);
    expect(config.auth?.password).toMatch(/^\$2[aby]\$12\$/);
    expect(
      await isBearerTokenValidAsync({ password: config.auth?.password, token: "from-env" }),
    ).toBe(true);
  });

  test.each([undefined, ""])("treats %j as unset and keeps the persisted hash", async (value) => {
    const alpHome = await createAlpHome({
      version: 1,
      daemon: { auth: { password: CONFIG_PASSWORD_HASH } },
    });
    const config = loadConfig(alpHome, { env: { ALP_PASSWORD: value } });
    expect(config.auth).toEqual({ password: CONFIG_PASSWORD_HASH, managedByEnv: false });
  });

  test("leaves auth disabled when ALP_PASSWORD is empty and nothing is persisted", async () => {
    const alpHome = await createAlpHome({ version: 1 });
    expect(loadConfig(alpHome, { env: { ALP_PASSWORD: "" } }).auth).toBeUndefined();
  });

  test.each([" ", "   ", "\t\n"])(
    "rejects whitespace-only ALP_PASSWORD %j instead of running without a password",
    async (value) => {
      const alpHome = await createAlpHome({ version: 1 });
      expect(() => loadConfig(alpHome, { env: { ALP_PASSWORD: value } })).toThrow(
        expect.objectContaining({ variable: "ALP_PASSWORD", reason: "whitespace_only" }),
      );
    },
  );

  test("accepts a password of exactly 72 UTF-8 bytes", async () => {
    const alpHome = await createAlpHome({ version: 1 });
    const config = loadConfig(alpHome, { env: { ALP_PASSWORD: "a".repeat(72) } });
    expect(config.auth?.managedByEnv).toBe(true);
  });

  test("accepts a ALP_PASSWORD over 72 UTF-8 bytes", async () => {
    const alpHome = await createAlpHome({ version: 1 });
    // Long generated secrets (for example `openssl rand -hex 64`) have always been accepted.
    const config = loadConfig(alpHome, { env: { ALP_PASSWORD: "a".repeat(128) } });
    expect(config.auth?.managedByEnv).toBe(true);
    expect(config.auth?.password).toEqual(expect.any(String));
  });
});
