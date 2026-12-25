import http from "node:http";
import path from "node:path";
import { expect } from "@playwright/test";

const PAGE_TITLE = "Network fixture";
const LANDING_TITLE = "Landing fixture";
const FORM_TITLE = "Form fixture";

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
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
 * Installs an interceptor on the browser guests' sessions that fails chosen paths of the fixture
 * with ERR_NETWORK_CHANGED (-21), as a VPN or Wi-Fi switch does mid-load, and passes every other
 * request through. It records each request it sees, so the test can tell a reload from a resent
 * form. The app's own window keeps its session: the interceptor refuses to touch it.
 */
const installInterceptor = (port) => `
  const { BrowserWindow, webContents } = process.mainModule.require("electron");
  const http = process.mainModule.require("node:http");
  const state = (globalThis.__alpNetworkChange ??= { fail: {}, hits: [], sessions: new Set() });
  const hostSessions = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.session));
  const guests = webContents.getAllWebContents().filter((c) => c.getType() === "webview");
  if (guests.length === 0) throw new Error("no browser guest to intercept");
  for (const guest of guests) {
    const ses = guest.session;
    if (hostSessions.has(ses)) throw new Error("the browser guest shares the app window's session");
    if (state.sessions.has(ses)) continue;
    state.sessions.add(ses);
    ses.protocol.interceptStreamProtocol("http", (request, callback) => {
      const url = new URL(request.url);
      if (url.port === "${port}") {
        state.hits.push({ method: request.method, path: url.pathname });
        if ((state.fail[url.pathname] ?? 0) > 0) {
          state.fail[url.pathname] -= 1;
          callback({ error: -21 });
          return;
        }
      }
      if (request.method !== "GET") {
        callback({ statusCode: 200, headers: { "content-type": "text/html" }, data: null });
        return;
      }
      http
        .get(request.url, (res) => callback({ statusCode: res.statusCode, headers: res.headers, data: res }))
        .on("error", () => callback({ error: -2 }));
    });
  }
  return true;
`;

const removeInterceptor = `
  const state = globalThis.__alpNetworkChange;
  for (const ses of state?.sessions ?? []) ses.protocol.uninterceptProtocol("http");
  delete globalThis.__alpNetworkChange;
  return true;
`;

/**
 * ERR_NETWORK_CHANGED in the in-app browser: a page reloads by itself and loads once the network
 * settles, gives up after a few tries with a message that names only the host, never resends a
 * form, and stops trying when the tab goes somewhere else.
 */
export async function runBrowserNetworkChangeRegression({
  page,
  call,
  client,
  serverId,
  browserWorkspaceId,
  artifactDir,
  evaluateMain,
}) {
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://fixture");
    response.writeHead(200, { "content-type": "text/html" });
    if (pathname === "/form") {
      response.end(
        `<!doctype html><title>${FORM_TITLE}</title><h1>${FORM_TITLE}</h1><form method="post" action="/submit"><input name="user" value="mo"></form>`,
      );
      return;
    }
    const title = pathname === "/landing" ? LANDING_TITLE : PAGE_TITLE;
    response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>`);
  });
  const port = await listen(server);
  const origin = `http://127.0.0.1:${port}`;
  const host = `127.0.0.1:${port}`;
  const screenshot = (name) =>
    page.screenshot({ path: path.join(artifactDir, `network-change-${name}.png`) });
  const panel = page.getByTestId("browser-page-problem-network-changed");
  const retry = page.getByTestId("browser-network-changed-retry");
  const failNext = (pathname, count) =>
    evaluateMain(
      `globalThis.__alpNetworkChange.fail[${JSON.stringify(pathname)}] = ${count}; return true;`,
    );
  const hitsFor = async (pathname) =>
    JSON.parse(
      await evaluateMain(
        `return JSON.stringify(globalThis.__alpNetworkChange.hits.filter((h) => h.path === ${JSON.stringify(pathname)}));`,
      ),
    );
  const guestTitle = async (browserId) =>
    JSON.parse(
      (await call("browser_evaluate", { browserId, function: "() => document.title" })).resultJson,
    );

  await page.getByTestId(`sidebar-workspace-row-${serverId}:${browserWorkspaceId}`).click();
  await page
    .getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`)
    .waitFor({ state: "visible" });

  const { browserId } = await call("browser_new_tab", { url: `${origin}/landing` });
  const result = { host };
  try {
    await page
      .getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`)
      .getByTestId(`workspace-tab-browser_${browserId}`)
      .click();
    await call("browser_wait", { browserId, text: LANDING_TITLE });
    await evaluateMain(installInterceptor(port));

    // Two failures, then the network settles: the page reloads by itself and loads.
    await failNext("/flaky", 2);
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/flaky` });
    await call("browser_wait", { browserId, text: PAGE_TITLE, timeoutMs: 15_000 });
    await expect(panel).toBeHidden();
    result.flakyHits = await hitsFor("/flaky");
    expect(result.flakyHits).toEqual([
      { method: "GET", path: "/flaky" },
      { method: "GET", path: "/flaky" },
      { method: "GET", path: "/flaky" },
    ]);
    await screenshot("reloaded");

    // The network never settles: after the tries the user sees the host and a way to try again.
    // The query of a login URL is never shown.
    await failNext("/always", 100);
    await rawTool(client, "browser_navigate", {
      browserId,
      url: `${origin}/always?SAMLRequest=secret-token`,
    });
    await expect(panel).toBeVisible({ timeout: 20_000 });
    await expect(panel).toContainText(host);
    await expect(panel).not.toContainText("secret-token");
    await expect(panel).not.toContainText("ERR_NETWORK_CHANGED");
    await expect(retry).toBeVisible();
    result.exhaustedHits = (await hitsFor("/always")).length;
    expect(result.exhaustedHits).toBe(4);
    result.exhaustedText = await panel.innerText();
    await screenshot("exhausted");

    // Try again once the network is back loads the same address.
    await failNext("/always", 0);
    await retry.click();
    await expect(panel).toBeHidden();
    await call("browser_wait", { browserId, text: PAGE_TITLE, timeoutMs: 15_000 });

    // A form submission the network change interrupted is never sent again, as POST or GET.
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/form` });
    await call("browser_wait", { browserId, text: FORM_TITLE });
    await failNext("/submit", 1);
    await call("browser_evaluate", {
      browserId,
      function: "() => { setTimeout(() => document.forms[0].submit(), 0); return true; }",
    });
    await expect(panel).toBeVisible({ timeout: 10_000 });
    await expect(panel).toContainText(host);
    await expect(retry).toBeHidden();
    // Longer than every automatic try would take.
    await page.waitForTimeout(8_000);
    result.formHits = await hitsFor("/submit");
    expect(result.formHits).toEqual([{ method: "POST", path: "/submit" }]);
    result.formText = await panel.innerText();
    await screenshot("form-not-resent");

    // Going somewhere else drops the waiting try: the failed page is not pulled back.
    await failNext("/moved", 1);
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/moved` });
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/landing` });
    await call("browser_wait", { browserId, text: LANDING_TITLE });
    await page.waitForTimeout(3_000);
    result.movedHits = await hitsFor("/moved");
    expect(result.movedHits).toEqual([{ method: "GET", path: "/moved" }]);
    expect(await guestTitle(browserId)).toBe(LANDING_TITLE);
    await expect(panel).toBeHidden();
    return result;
  } catch (error) {
    await screenshot("failure").catch(() => undefined);
    throw error;
  } finally {
    await evaluateMain(removeInterceptor).catch(() => undefined);
    await call("browser_close_tab", { browserId }).catch(() => undefined);
    await closeServer(server);
  }
}
