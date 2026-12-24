// Shared by all browser tests: real backend (throwaway data folder, never your keychain), real extension, local fixture pages.
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const here = path.dirname(fileURLToPath(import.meta.url));
export const backendDir = path.resolve(here, "../../backend");
export const py = process.env.PYTHON ?? path.join(backendDir, ".venv/bin/python");
const require = createRequire(import.meta.url);
let playwright;
try {
  playwright = require("playwright");
} catch {
  playwright = require("/opt/node-tools/node_modules/playwright");
}

export const freePort = () =>
  new Promise((res) => {
    const s = net.createServer().listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => res(p));
    });
  });

export async function serve(handler) {
  const s = http.createServer(handler);
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${s.address().port}`, close: () => (s.closeAllConnections(), s.close()) };
}

export function checker() {
  let passed = 0;
  let failed = 0;
  const check = (name, actual, expected) => {
    const ok = JSON.stringify(actual) === JSON.stringify(expected);
    ok ? passed++ : failed++;
    console.log(`${ok ? "  ok  " : " FAIL "} ${name}${ok ? "" : `\n         expected ${JSON.stringify(expected)}\n         got      ${JSON.stringify(actual)}`}`);
  };
  const finish = () => {
    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed ? 1 : 0);
  };
  return { check, finish };
}

/** Starts everything. `prepare(home)` runs before the backend does; `connect: false` leaves the extension unconfigured. */
export async function start({ profile, resume, settings = {}, env = {}, prepare, connect = true, browser = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "jp-e2e-"));
  const token = "e2e-token-" + Math.random().toString(36).slice(2);
  fs.writeFileSync(path.join(home, "token"), token);
  prepare?.(home);
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let proc;
  const startBackend = async () => {
    proc = spawn(py, ["-m", "app"], { cwd: backendDir, env: { ...process.env, JOBPILOT_HOME: home, JOBPILOT_PORT: String(port), JOBPILOT_KEY_STORE: "file", ...env }, stdio: "ignore" });
    for (let i = 0; i < 100; i++) {
      try {
        if ((await fetch(url + "/health")).ok) return;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error("backend did not start");
  };
  const stopBackend = () => new Promise((r) => (proc.once("exit", r), proc.kill()));
  const api = async (method, p, body) => {
    const r = await fetch(url + p, { method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${await r.text()}`);
    return r.json();
  };
  const fixtures = await serve((req, res) => {
    const f = path.join(here, "fixtures", path.basename(req.url.split("?")[0]));
    if (!fs.existsSync(f)) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/html" });
    res.end(fs.readFileSync(f));
  });
  await startBackend();
  if (profile) await api("PUT", "/profile", { profile });
  if (resume) await api("PUT", "/resume", resume);

  const dist = path.resolve(here, "../dist");
  const context = await playwright.chromium.launchPersistentContext(path.join(home, "chrome"), {
    channel: "chromium",
    headless: true,
    ...browser,
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  const sw = context.serviceWorkers()[0] ?? (await context.waitForEvent("serviceworker", { timeout: 15000 }));
  // First install opens the Options page and may reuse a blank tab: let that happen before we open ours.
  for (let i = 0; i < 100 && !context.pages().some((p) => p.url().includes("options.html")); i++) await new Promise((r) => setTimeout(r, 50));
  const configure = (extra = {}) => sw.evaluate((s) => chrome.storage.local.set({ settings: s }), { autofillOnOpen: true, backendUrl: url, backendToken: token, ...settings, ...extra });
  if (connect) await configure();

  return {
    context, sw, api, home, url, token, configure, startBackend, stopBackend,
    base: fixtures.url,
    extension: `chrome-extension://${new URL(sw.url()).host}`,
    async close() {
      await context.close();
      fixtures.close();
      proc.kill();
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

export const panelText = (page) => page.evaluate(() => document.querySelector("[data-jobpilot-ui]")?.shadowRoot.textContent.replace(/\s+/g, " ") ?? "");
export const panelSays = (page, re, timeout = 15000) => page.waitForFunction((s) => new RegExp(s, "i").test(document.querySelector("[data-jobpilot-ui]")?.shadowRoot.textContent ?? ""), re.source, { timeout });
export const val = (page, sel) => page.$eval(sel, (e) => e.value);
export const tone = (page, sel) => page.$eval(sel, (e) => e.dataset.jpTone ?? null);
