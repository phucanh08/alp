import http from "node:http";
import path from "node:path";
import { expect } from "@playwright/test";

const PAGE_TITLE = "Network fixture";
const LANDING_TITLE = "Landing fixture";
const FORM_TITLE = "Form fixture";
const LOGIN_TITLE = "Login fixture";
const RESEND_TITLE = "Resend fixture";
const PAM_TITLE = "PAM fixture";
const SLOW_TITLE = "Slow fixture";
// One title per sign-on page, so a wait never matches the page the tab is leaving.
const SSO_TITLES = {
  "/sso": "SSO fixture",
  "/after-login": "Signed in fixture",
  "/js-target": "Script target fixture",
};
// The slow page answers well after the first automatic try would fire.
const SLOW_RESPONSE_MS = 2_500;
const LOAD_FAILURE_CHANNEL = "alp:browser:get-load-failure";
const NOT_RELOADED_TEXT = "couldn't load this page again";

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
 * Installs an interceptor on the session of the tab showing `origin` that fails chosen paths of
 * the fixtures with ERR_NETWORK_CHANGED (-21), as a VPN or Wi-Fi switch does mid-load, and passes
 * every other request through. It records each request it sees, so the test can tell a reload
 * from a resent form, and what the guest says about each failed load. The app's own window keeps
 * its session: the interceptor refuses to touch it.
 */
const installInterceptor = ({ origin, ports }) => `
  const { BrowserWindow, webContents } = process.mainModule.require("electron");
  const http = process.mainModule.require("node:http");
  const ports = new Set(${JSON.stringify(ports.map(String))});
  const state = (globalThis.__alpNetworkChange ??= {
    fail: {},
    hits: [],
    events: [],
    sessions: new Set(),
    guests: new Set(),
  });
  const hostSessions = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.session));
  const guests = webContents
    .getAllWebContents()
    .filter((c) => c.getType() === "webview" && c.getURL().startsWith(${JSON.stringify(origin)}));
  if (guests.length === 0) throw new Error("no browser guest shows the fixture");
  for (const guest of guests) {
    if (!state.guests.has(guest.id)) {
      state.guests.add(guest.id);
      guest.on("did-redirect-navigation", (details) => {
        if (details.isMainFrame) state.events.push({ event: "redirect", url: details.url });
      });
      guest.on("did-fail-load", (_event, code, _description, validatedURL, isMainFrame) => {
        if (isMainFrame) state.events.push({ event: "fail", code, validatedURL, getURL: guest.getURL() });
      });
      guest.on("did-stop-loading", () => state.events.push({ event: "stop", getURL: guest.getURL() }));
    }
    const ses = guest.session;
    if (hostSessions.has(ses)) throw new Error("the browser guest shares the app window's session");
    if (state.sessions.has(ses)) continue;
    state.sessions.add(ses);
    ses.protocol.interceptStreamProtocol("http", (request, callback) => {
      const url = new URL(request.url);
      const fixture = ports.has(url.port);
      if (fixture) {
        state.hits.push({ method: request.method, host: url.host, path: url.pathname });
        if ((state.fail[url.pathname] ?? 0) > 0) {
          state.fail[url.pathname] -= 1;
          callback({ error: -21 });
          return;
        }
      }
      // The fixtures listen on 127.0.0.1, whatever host name the page used.
      const upstream = http.request(
        {
          host: fixture ? "127.0.0.1" : url.hostname,
          port: url.port || 80,
          path: url.pathname + url.search,
          method: request.method,
          headers: request.headers,
        },
        (res) => callback({ statusCode: res.statusCode, headers: res.headers, data: res }),
      );
      upstream.on("error", () => callback({ error: -2 }));
      for (const part of request.uploadData ?? []) if (part.bytes) upstream.write(part.bytes);
      upstream.end();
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

// Main answers "I cannot say" for every failed load, as a desktop build without the record does.
const hideLoadFailures = `
  const { ipcMain } = process.mainModule.require("electron");
  const handlers = ipcMain._invokeHandlers;
  if (!(handlers instanceof Map) || !handlers.has(${JSON.stringify(LOAD_FAILURE_CHANNEL)})) {
    throw new Error("cannot find main's load failure handler");
  }
  globalThis.__alpLoadFailureHandler = handlers.get(${JSON.stringify(LOAD_FAILURE_CHANNEL)});
  ipcMain.removeHandler(${JSON.stringify(LOAD_FAILURE_CHANNEL)});
  ipcMain.handle(${JSON.stringify(LOAD_FAILURE_CHANNEL)}, () => null);
  return true;
`;

const restoreLoadFailures = `
  const { ipcMain } = process.mainModule.require("electron");
  const saved = globalThis.__alpLoadFailureHandler;
  if (!saved) return false;
  ipcMain.removeHandler(${JSON.stringify(LOAD_FAILURE_CHANNEL)});
  ipcMain._invokeHandlers.set(${JSON.stringify(LOAD_FAILURE_CHANNEL)}, saved);
  delete globalThis.__alpLoadFailureHandler;
  return true;
`;

function fixturePage(response, title, body = "") {
  // no-store keeps Back on the network, so the slow page stays slow.
  response.writeHead(200, { "content-type": "text/html", "cache-control": "no-store" });
  response.end(`<!doctype html><title>${title}</title><h1>${title}</h1>${body}`);
}

const formTo = (action) =>
  `<form method="post" action="${action}"><input name="user" value="mo"></form>`;

/**
 * ERR_NETWORK_CHANGED in the in-app browser: a page reloads by itself and loads once the network
 * settles, also after a redirect to another host, gives up after a few tries with a message that
 * names only the host, never resends a form, explains a reload Chromium refuses, and stops trying
 * when the tab goes somewhere else.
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
  let ssoOrigin = "";
  const server = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://fixture");
    request.resume();
    switch (pathname) {
      case "/form":
        return fixturePage(response, FORM_TITLE, formTo("/submit"));
      case "/login-form":
        return fixturePage(response, LOGIN_TITLE, formTo("/login"));
      case "/resend-form":
        return fixturePage(response, RESEND_TITLE, formTo("/resend"));
      case "/landing":
        return fixturePage(response, LANDING_TITLE);
      // A PAM page sends the user on to single sign-on on another host.
      case "/pam":
        response.writeHead(302, {
          location: `${ssoOrigin}/sso?SAMLRequest=pam-secret&RelayState=r`,
        });
        return response.end();
      // A sign-in form posts here; the answer is a 302, so the browser follows with GET.
      case "/login":
        response.writeHead(302, { location: `${ssoOrigin}/after-login` });
        return response.end();
      case "/pam-js":
        return fixturePage(
          response,
          PAM_TITLE,
          `<script>location.href = ${JSON.stringify(`${ssoOrigin}/js-target`)};</script>`,
        );
      case "/slow":
        setTimeout(() => fixturePage(response, SLOW_TITLE), SLOW_RESPONSE_MS);
        return undefined;
      default:
        return fixturePage(response, PAGE_TITLE);
    }
  });
  const sso = http.createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://fixture");
    fixturePage(response, SSO_TITLES[pathname] ?? PAGE_TITLE);
  });
  const port = await listen(server);
  const ssoPort = await listen(sso);
  const origin = `http://127.0.0.1:${port}`;
  const host = `127.0.0.1:${port}`;
  ssoOrigin = `http://localhost:${ssoPort}`;
  const ssoHost = `localhost:${ssoPort}`;
  const screenshot = (name) =>
    page.screenshot({ path: path.join(artifactDir, `network-change-${name}.png`) });
  const deck = page.getByTestId(`workspace-deck-entry-${serverId}:${browserWorkspaceId}`);
  const panel = page.getByTestId("browser-page-problem-network-changed");
  const retry = page.getByTestId("browser-network-changed-retry");
  const stopLoading = deck.getByLabel("Stop loading", { exact: true }).filter({ visible: true });
  const failNext = (pathname, count) =>
    evaluateMain(
      `globalThis.__alpNetworkChange.fail[${JSON.stringify(pathname)}] = ${count}; return true;`,
    );
  const trafficFor = async (pathname) =>
    JSON.parse(
      await evaluateMain(
        `return JSON.stringify(globalThis.__alpNetworkChange.hits.filter((h) => h.path === ${JSON.stringify(pathname)}));`,
      ),
    );
  const hitsFor = async (pathname) =>
    (await trafficFor(pathname)).map(({ method, path: hitPath }) => ({ method, path: hitPath }));
  const takeEvents = async () =>
    JSON.parse(
      await evaluateMain(`
        const events = globalThis.__alpNetworkChange.events;
        globalThis.__alpNetworkChange.events = [];
        return JSON.stringify(events);
      `),
    );
  // Main's record of the tab's failed load, as the pane reads it, sampled while the tries run.
  const watchLoadFailures = (browserId, ms) =>
    page.evaluate(
      async ({ id, ms: duration }) => {
        const seen = new Map();
        const end = Date.now() + duration;
        while (Date.now() < end) {
          const failure = await window.alpDesktop.browser.getLoadFailure(id);
          if (failure) seen.set(`${failure.method} ${failure.url}`, failure);
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        return [...seen.values()];
      },
      { id: browserId, ms },
    );
  const guestTitle = async (browserId) =>
    JSON.parse(
      (await call("browser_evaluate", { browserId, function: "() => document.title" })).resultJson,
    );
  const submitForm = (browserId) =>
    call("browser_evaluate", {
      browserId,
      function: "() => { setTimeout(() => document.forms[0].submit(), 0); return true; }",
    });

  await page.getByTestId(`sidebar-workspace-row-${serverId}:${browserWorkspaceId}`).click();
  await deck.waitFor({ state: "visible" });

  const { browserId } = await call("browser_new_tab", { url: `${origin}/landing` });
  const result = { host, ssoHost };
  try {
    await deck.getByTestId(`workspace-tab-browser_${browserId}`).click();
    await call("browser_wait", { browserId, text: LANDING_TITLE });
    await evaluateMain(installInterceptor({ origin, ports: [port, ssoPort] }));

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
    await submitForm(browserId);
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

    // A PAM page redirects (302) to sign-on on another host, and the network changes there.
    // Main's record, did-fail-load and the guest's URL all name the sign-on URL; the reload goes
    // there, and the PAM page is not asked again.
    const ssoUrl = `${ssoOrigin}/sso?SAMLRequest=pam-secret&RelayState=r`;
    await takeEvents();
    await failNext("/sso", 2);
    const redirectRecords = watchLoadFailures(browserId, 6_000);
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/pam` });
    await call("browser_wait", { browserId, text: SSO_TITLES["/sso"], timeoutMs: 15_000 });
    await expect(panel).toBeHidden();
    result.redirect = {
      pam: await trafficFor("/pam"),
      sso: await trafficFor("/sso"),
      records: await redirectRecords,
      events: await takeEvents(),
    };
    expect(result.redirect.pam).toEqual([{ method: "GET", host, path: "/pam" }]);
    expect(result.redirect.sso).toEqual(
      Array(3).fill({ method: "GET", host: ssoHost, path: "/sso" }),
    );
    expect(result.redirect.records).toEqual([
      { url: ssoUrl, method: "GET", error: "net::ERR_NETWORK_CHANGED" },
    ]);
    expect(result.redirect.events.filter(({ event }) => event === "fail")).toEqual(
      Array(2).fill({ event: "fail", code: -21, validatedURL: ssoUrl, getURL: ssoUrl }),
    );
    await expect(stopLoading).toHaveCount(0);

    // A sign-in form posts; the server answers 302 to another host, so the browser follows with
    // GET, and the network changes there. The GET reloads by itself; the form is never posted
    // again.
    const signedInUrl = `${ssoOrigin}/after-login`;
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/login-form` });
    await call("browser_wait", { browserId, text: LOGIN_TITLE });
    await takeEvents();
    await failNext("/after-login", 2);
    const postRedirectRecords = watchLoadFailures(browserId, 6_000);
    await submitForm(browserId);
    await call("browser_wait", {
      browserId,
      text: SSO_TITLES["/after-login"],
      timeoutMs: 15_000,
    });
    await expect(panel).toBeHidden();
    result.postRedirect = {
      login: await trafficFor("/login"),
      afterLogin: await trafficFor("/after-login"),
      records: await postRedirectRecords,
      events: await takeEvents(),
    };
    expect(result.postRedirect.login).toEqual([{ method: "POST", host, path: "/login" }]);
    expect(result.postRedirect.afterLogin).toEqual(
      Array(3).fill({ method: "GET", host: ssoHost, path: "/after-login" }),
    );
    expect(result.postRedirect.records).toEqual([
      { url: signedInUrl, method: "GET", error: "net::ERR_NETWORK_CHANGED" },
    ]);
    expect(result.postRedirect.events.filter(({ event }) => event === "fail")).toEqual(
      Array(2).fill({ event: "fail", code: -21, validatedURL: signedInUrl, getURL: signedInUrl }),
    );
    await expect(stopLoading).toHaveCount(0);

    // The PAM page sends the browser on with a script (location.href): the same as a redirect.
    const scriptUrl = `${ssoOrigin}/js-target`;
    await takeEvents();
    await failNext("/js-target", 2);
    const scriptRecords = watchLoadFailures(browserId, 6_000);
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/pam-js` });
    await call("browser_wait", {
      browserId,
      text: SSO_TITLES["/js-target"],
      timeoutMs: 15_000,
    });
    await expect(panel).toBeHidden();
    result.scriptRedirect = {
      pam: await trafficFor("/pam-js"),
      target: await trafficFor("/js-target"),
      records: await scriptRecords,
      events: await takeEvents(),
    };
    expect(result.scriptRedirect.pam).toEqual([{ method: "GET", host, path: "/pam-js" }]);
    expect(result.scriptRedirect.target).toEqual(
      Array(3).fill({ method: "GET", host: ssoHost, path: "/js-target" }),
    );
    expect(result.scriptRedirect.records).toEqual([
      { url: scriptUrl, method: "GET", error: "net::ERR_NETWORK_CHANGED" },
    ]);
    expect(result.scriptRedirect.events.filter(({ event }) => event === "fail")).toEqual(
      Array(2).fill({ event: "fail", code: -21, validatedURL: scriptUrl, getURL: scriptUrl }),
    );
    await expect(stopLoading).toHaveCount(0);
    await screenshot("script-redirect");

    // The agent goes Back while a reload waits: the reload is dropped and Back lands. The page
    // Back returns to answers slowly, so a reload that fired anyway would cancel Back.
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/slow` });
    await call("browser_wait", { browserId, text: SLOW_TITLE, timeoutMs: 10_000 });
    await failNext("/back-fail", 1);
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/back-fail` });
    await expect.poll(async () => (await hitsFor("/back-fail")).length).toBe(1);
    // Long enough for the pane to schedule its first try, well short of that try.
    await page.waitForTimeout(300);
    await rawTool(client, "browser_back", { browserId });
    await call("browser_wait", { browserId, text: SLOW_TITLE, timeoutMs: 10_000 });
    await page.waitForTimeout(1_500);
    result.backDuringRetry = {
      backFail: await hitsFor("/back-fail"),
      title: await guestTitle(browserId),
    };
    expect(result.backDuringRetry).toEqual({
      backFail: [{ method: "GET", path: "/back-fail" }],
      title: SLOW_TITLE,
    });
    await expect(panel).toBeHidden();

    // When main cannot say how a failed page was requested, the user gets Try again. For a form,
    // Chromium refuses that reload and sends nothing; the user sees why, not a blank page or a
    // spinner.
    await rawTool(client, "browser_navigate", { browserId, url: `${origin}/resend-form` });
    await call("browser_wait", { browserId, text: RESEND_TITLE });
    await evaluateMain(hideLoadFailures);
    try {
      await failNext("/resend", 1);
      await submitForm(browserId);
      await expect(panel).toBeVisible({ timeout: 10_000 });
      await expect(retry).toBeVisible();
      result.unknownText = await panel.innerText();
      await retry.click();
      await expect(panel).toContainText(NOT_RELOADED_TEXT, { timeout: 5_000 });
      await expect(retry).toBeHidden();
      await expect(stopLoading).toHaveCount(0);
      await page.waitForTimeout(2_000);
      await expect(panel).toContainText(NOT_RELOADED_TEXT);
      result.ignoredReload = {
        resend: await hitsFor("/resend"),
        text: await panel.innerText(),
      };
      expect(result.ignoredReload.resend).toEqual([{ method: "POST", path: "/resend" }]);
      await screenshot("reload-ignored");
    } finally {
      await evaluateMain(restoreLoadFailures);
    }
    return result;
  } catch (error) {
    await screenshot("failure").catch(() => undefined);
    throw error;
  } finally {
    await evaluateMain(removeInterceptor).catch(() => undefined);
    await call("browser_close_tab", { browserId }).catch(() => undefined);
    await Promise.all([closeServer(server), closeServer(sso)]);
  }
}
