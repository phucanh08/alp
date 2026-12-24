import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { expect } from "@playwright/test";

const FIXTURE_TITLE = "Certificate fixture";
const PLAIN_TITLE = "Plain HTTP fixture";

function firstLanAddress() {
  for (const addresses of Object.values(os.networkInterfaces())) {
    for (const address of addresses ?? []) {
      if (address.family === "IPv4" && !address.internal) return address.address;
    }
  }
  throw new Error("The certificate regression needs a non-loopback IPv4 address");
}

function createCertificate(dir, name, { lanAddress, expired = false }) {
  const keyPath = path.join(dir, `${name}.key`);
  const certPath = path.join(dir, `${name}.crt`);
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-subj",
      "/CN=localhost",
      "-addext",
      `subjectAltName=DNS:localhost,IP:127.0.0.1,IP:${lanAddress}`,
      ...(expired
        ? ["-not_before", "20240101000000Z", "-not_after", "20240102000000Z"]
        : ["-days", "2"]),
    ],
    { stdio: "ignore" },
  );
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

function fixturePage(otherOrigin) {
  return `<!doctype html><html><head><title>${FIXTURE_TITLE}</title></head><body>
<h1>${FIXTURE_TITLE}</h1>
<img src="/pixel.svg" onload="document.body.dataset.sameImage='loaded'" onerror="document.body.dataset.sameImage='blocked'">
<img src="${otherOrigin}/pixel.svg" onload="document.body.dataset.otherImage='loaded'" onerror="document.body.dataset.otherImage='blocked'">
<script>fetch('/api').then((r) => r.text()).then((t) => { document.body.dataset.fetch = t; }, () => { document.body.dataset.fetch = 'blocked'; });</script>
</body></html>`;
}

function handleFixture(otherOrigin) {
  return (request, response) => {
    if (request.url === "/pixel.svg") {
      response.writeHead(200, { "content-type": "image/svg+xml" });
      response.end('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>');
      return;
    }
    if (request.url === "/api") {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("pong");
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(fixturePage(otherOrigin()));
  };
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", () => resolve(server.address().port));
  });
}

function closeServer(server) {
  server.closeAllConnections?.();
  return new Promise((resolve) => server.close(() => resolve()));
}

async function rawTool(client, name, args) {
  const result = await client.callTool({ name, args });
  return result.structuredContent;
}

/**
 * Untrusted HTTPS in the in-app browser: loopback opens without asking, another address shows the
 * warning until the user continues, a rotated certificate asks again, an expired certificate says
 * so, an HTTPS URL on a plain HTTP port offers http://, and the agent cannot click past any of it.
 */
export async function runBrowserCertificatesRegression({
  page,
  client,
  call,
  serverId,
  browserWorkspaceId,
  artifactDir,
  evaluateMain,
}) {
  const lanAddress = firstLanAddress();
  const certificateDir = fs.mkdtempSync(path.join(os.tmpdir(), "alp-browser-certificates-"));
  const first = createCertificate(certificateDir, "first", { lanAddress });
  const rotated = createCertificate(certificateDir, "rotated", { lanAddress });
  const expired = createCertificate(certificateDir, "expired", { lanAddress, expired: true });

  let expiredPort = 0;
  const otherOrigin = () => `https://${lanAddress}:${expiredPort}`;
  const trustedServer = https.createServer(first, handleFixture(otherOrigin));
  const expiredServer = https.createServer(expired, handleFixture(otherOrigin));
  const plainServer = http.createServer((request, response) => {
    if (request.url === "/redir") {
      response.writeHead(302, { location: `${otherOrigin()}/#/after` });
      response.end();
      return;
    }
    response.writeHead(200, { "content-type": "text/html" });
    response.end(`<!doctype html><title>${PLAIN_TITLE}</title><h1>${PLAIN_TITLE}</h1>`);
  });
  const fixturePort = await listen(trustedServer);
  expiredPort = await listen(expiredServer);
  const plainPort = await listen(plainServer);

  const localhostUrl = `https://localhost:${fixturePort}/`;
  const lanUrl = `https://${lanAddress}:${fixturePort}/`;
  const lanHost = `${lanAddress}:${fixturePort}`;
  const screenshot = (name) =>
    page.screenshot({ path: path.join(artifactDir, `certificates-${name}.png`) });
  const warning = page.getByTestId("browser-page-problem-certificate");
  const notTls = page.getByTestId("browser-page-problem-not-tls");
  const notSecure = page.getByTestId("browser-not-secure");
  const readGuestState = async (browserId) =>
    JSON.parse(
      (
        await call("browser_evaluate", {
          browserId,
          function:
            "() => ({ title: document.title, href: location.href, ...document.body.dataset })",
        })
      ).resultJson,
    );

  await page.getByTestId(`sidebar-workspace-row-${serverId}:${browserWorkspaceId}`).click();
  await page
    .getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`)
    .waitFor({ state: "visible" });

  const { browserId } = await call("browser_new_tab", { url: localhostUrl });
  const result = { lanAddress };
  try {
    await page
      .getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`)
      .getByTestId(`workspace-tab-browser_${browserId}`)
      .click();

    // Loopback: no warning, for the user or the agent.
    await call("browser_wait", { browserId, text: FIXTURE_TITLE });
    await expect(warning).toBeHidden();
    await expect(notSecure).toBeVisible();
    result.localhost = await readGuestState(browserId);
    expect(result.localhost).toMatchObject({ sameImage: "loaded", fetch: "pong" });
    await screenshot("localhost");

    // Another address: the agent is refused and the user sees the warning.
    const refused = await rawTool(client, "browser_navigate", { browserId, url: lanUrl });
    expect(refused).toMatchObject({ ok: false, error: { code: "browser_denied" } });
    expect(refused.error.message).toContain("not trusted");
    expect(refused.error.message).toContain(lanHost);
    result.agentRefusal = refused.error.message;
    await expect(warning).toBeVisible();
    await expect(warning).toContainText(lanHost);
    await expect(warning).toContainText("self-signed");
    await expect(notSecure).toBeHidden();
    await screenshot("warning-lan");

    // Back leaves the warning.
    await page.getByTestId("browser-certificate-back").click();
    await expect(warning).toBeHidden();
    await call("browser_wait", { browserId, text: FIXTURE_TITLE });

    // Continue loads the page at the address the user asked for, fragment included; same-host
    // subresources load, the other untrusted host stays blocked.
    await rawTool(client, "browser_navigate", { browserId, url: `${lanUrl}#/login` });
    await expect(warning).toBeVisible();
    await page.getByTestId("browser-certificate-continue").click();
    await expect(warning).toBeHidden();
    await call("browser_wait", { browserId, text: FIXTURE_TITLE });
    await expect
      .poll(async () => (await readGuestState(browserId)).otherImage, { timeout: 10_000 })
      .toBe("blocked");
    result.allowed = await readGuestState(browserId);
    expect(result.allowed).toMatchObject({
      href: `${lanUrl}#/login`,
      sameImage: "loaded",
      otherImage: "blocked",
      fetch: "pong",
    });
    await expect(notSecure).toBeVisible();
    await screenshot("allowed-lan");

    // A script popup is its own window in the opener's profile, so the exception covers it.
    // Closing the server's connections makes the popup verify the certificate itself.
    trustedServer.closeAllConnections?.();
    await call("browser_evaluate", {
      browserId,
      function: `() => { window.open("${lanUrl}popup", "certificate-popup", "width=420,height=320"); return true; }`,
    });
    await expect
      .poll(
        () =>
          evaluateMain(`
            const { BrowserWindow } = process.mainModule.require("electron");
            const popup = BrowserWindow.getAllWindows().find((candidate) =>
              candidate.webContents.getURL().endsWith("/popup"),
            );
            return popup && !popup.webContents.isLoading() ? popup.webContents.getTitle() : null;
          `),
        { timeout: 15_000 },
      )
      .toBe(FIXTURE_TITLE);
    result.popupTitle = FIXTURE_TITLE;
    await evaluateMain(`
      const { BrowserWindow } = process.mainModule.require("electron");
      for (const candidate of BrowserWindow.getAllWindows()) {
        if (candidate.webContents.getURL().endsWith("/popup")) candidate.close();
      }
      return true;
    `);

    // The agent can now use the page the user allowed.
    const navigated = await rawTool(client, "browser_navigate", { browserId, url: lanUrl });
    expect(navigated).toMatchObject({ ok: true });

    // A rotated certificate asks again.
    trustedServer.setSecureContext(rotated);
    trustedServer.closeAllConnections?.();
    const rotatedRefusal = await rawTool(client, "browser_navigate", { browserId, url: lanUrl });
    expect(rotatedRefusal).toMatchObject({ ok: false, error: { code: "browser_denied" } });
    await expect(warning).toBeVisible();
    await screenshot("warning-rotated");

    // An expired certificate reached through an HTTP redirect says so, names the redirect
    // target, and continuing lands on that target with its fragment.
    const expiredRefusal = await rawTool(client, "browser_navigate", {
      browserId,
      url: `http://${lanAddress}:${plainPort}/redir`,
    });
    expect(expiredRefusal).toMatchObject({ ok: false });
    expect(expiredRefusal.error.message).toContain(`${lanAddress}:${expiredPort}`);
    await expect(warning).toBeVisible();
    await expect(warning).toContainText("expired");
    await expect(warning).toContainText(`${lanAddress}:${expiredPort}`);
    await screenshot("warning-expired");
    await page.getByTestId("browser-certificate-continue").click();
    await expect(warning).toBeHidden();
    await call("browser_wait", { browserId, text: FIXTURE_TITLE });
    result.expiredAfterRedirect = (await readGuestState(browserId)).href;
    expect(result.expiredAfterRedirect).toBe(`${otherOrigin()}/#/after`);

    // HTTPS on a port that speaks plain HTTP cannot be bypassed; it offers http:// instead.
    const plainRefusal = await rawTool(client, "browser_navigate", {
      browserId,
      url: `https://${lanAddress}:${plainPort}/`,
    });
    expect(plainRefusal).toMatchObject({ ok: false, error: { code: "browser_denied" } });
    expect(plainRefusal.error.message).toContain("http://");
    await expect(notTls).toBeVisible();
    await screenshot("not-tls");
    await notTls.getByRole("button", { name: "Open with http://" }).click();
    await expect(notTls).toBeHidden();
    await call("browser_wait", { browserId, text: PLAIN_TITLE });
    await expect(notSecure).toBeHidden();
    result.plainHttp = await readGuestState(browserId);
    return result;
  } catch (error) {
    await screenshot("failure").catch(() => undefined);
    throw error;
  } finally {
    await call("browser_close_tab", { browserId }).catch(() => undefined);
    await Promise.all([trustedServer, expiredServer, plainServer].map(closeServer));
    fs.rmSync(certificateDir, { recursive: true, force: true });
  }
}
