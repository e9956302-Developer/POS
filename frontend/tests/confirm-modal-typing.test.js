import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { after, before, test } from "node:test";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import react from "@vitejs/plugin-react";
import { createServer as createViteServer } from "vite";

// Regression: typing in a ConfirmModal Reason field used to move focus to
// the confirm button after the first character. The parent rerender created
// a new inline onCancel, which reran ConfirmModal's focus effect. Focus is
// now chosen only when the popup opens, with an editable field first.

const testDir = dirname(fileURLToPath(import.meta.url));
const frontendRoot = resolve(testDir, "..");

function playwrightBrowserPaths() {
  const cacheRoot = resolve(os.homedir(), ".cache/ms-playwright");
  if (!fs.existsSync(cacheRoot)) return [];

  return fs.readdirSync(cacheRoot)
    .sort()
    .reverse()
    .flatMap((entry) => [
      resolve(cacheRoot, entry, "chrome-headless-shell-linux64/chrome-headless-shell"),
      resolve(cacheRoot, entry, "chrome-linux/chrome"),
      resolve(cacheRoot, entry, "chrome-linux64/chrome")
    ]);
}

const CHROME_PATHS = [
  process.env.CHROME_PATH,
  ...playwrightBrowserPaths(),
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  "/opt/meta-chromium/chrome"
].filter(Boolean);

function findBrowserPath() {
  return CHROME_PATHS.find((candidate) => fs.existsSync(candidate)) || null;
}

const harnessSource = `
import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { ConfirmModal } from "/src/components/ConfirmModal.jsx";

const h = React.createElement;

function Harness() {
  const [mode, setMode] = useState(null);
  const [legacyReason, setLegacyReason] = useState("");
  const [repairReason, setRepairReason] = useState("");
  const [allowCancel, setAllowCancel] = useState(true);
  const [cancelCount, setCancelCount] = useState(0);

  const close = () => {
    setCancelCount((count) => count + 1);
    setMode(null);
    setLegacyReason("");
    setRepairReason("");
  };
  const openButton = (id, nextMode, label) => h(
    "button",
    { id, type: "button", onClick: () => setMode(nextMode) },
    label
  );
  const reasonField = (id, label, value, setValue) => h(
    "label",
    null,
    label,
    h("input", {
      id,
      type: "text",
      value,
      onChange: (event) => setValue(event.target.value)
    })
  );

  return h(
    "main",
    null,
    openButton("open-legacy", "legacy", "Open legacy"),
    openButton("open-repair", "repair", "Open repair"),
    openButton("open-plain", "plain", "Open plain"),
    openButton("open-disabled", "disabled", "Open disabled"),
    h(
      "button",
      {
        id: "toggle-cancel-guard",
        type: "button",
        onClick: () => setAllowCancel((value) => !value)
      },
      "Toggle cancel guard"
    ),
    h("output", { id: "cancel-count" }, cancelCount),
    h("output", { id: "allow-cancel" }, String(allowCancel)),
    h(
      ConfirmModal,
      {
        isOpen: mode === "legacy",
        title: "Reverse legacy payout",
        message: "Reverse voucher?",
        confirmText: "Reverse payout",
        confirmDisabled: !legacyReason.trim(),
        onConfirm: () => {},
        onCancel: () => { if (allowCancel) close(); }
      },
      reasonField("legacy-reason", "Reason *", legacyReason, setLegacyReason)
    ),
    h(
      ConfirmModal,
      {
        isOpen: mode === "repair",
        title: "Cancel Repair Ticket",
        message: "Cancel ticket?",
        confirmText: "Cancel Ticket",
        confirmDisabled: !repairReason.trim(),
        onConfirm: () => {},
        onCancel: () => { setMode(null); setRepairReason(""); }
      },
      reasonField("repair-reason", "Reason (required)", repairReason, setRepairReason)
    ),
    h(ConfirmModal, {
      isOpen: mode === "plain",
      title: "Plain confirmation",
      message: "Continue?",
      confirmText: "Confirm plain",
      onConfirm: () => {},
      onCancel: close
    }),
    h(ConfirmModal, {
      isOpen: mode === "disabled",
      title: "Disabled confirmation",
      message: "Cannot confirm yet",
      confirmText: "Confirm disabled",
      confirmDisabled: true,
      onConfirm: () => {},
      onCancel: close
    })
  );
}

createRoot(document.getElementById("root")).render(h(Harness));
`;

let viteServer;
let browser;
let page;
let origin;
let browserLaunchError = null;

before(async () => {
  const executablePath = findBrowserPath();
  if (!executablePath) return;

  viteServer = await createViteServer({
    root: frontendRoot,
    configFile: false,
    logLevel: "error",
    resolve: { dedupe: ["react", "react-dom"] },
    server: { host: "127.0.0.1", port: 0 },
    plugins: [
      react(),
      {
        name: "confirm-modal-typing-harness",
        resolveId(source) {
          if (source === "/__confirm-modal-harness.jsx") {
            return "\0confirm-modal-harness.jsx";
          }
          return null;
        },
        load(id) {
          if (id === "\0confirm-modal-harness.jsx") return harnessSource;
          return null;
        },
        configureServer(server) {
          server.middlewares.use("/__confirm-modal-test.html", async (req, res) => {
            const html = await server.transformIndexHtml(
              req.originalUrl,
              `<!doctype html><html><body><div id="root"></div><script type="module" src="/__confirm-modal-harness.jsx"></script></body></html>`
            );
            res.setHeader("Content-Type", "text/html");
            res.end(html);
          });
        }
      }
    ]
  });
  await viteServer.listen();
  origin = `http://127.0.0.1:${viteServer.httpServer.address().port}`;

  try {
    browser = await puppeteer.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox"]
    });
    page = await browser.newPage();
    await page.goto(`${origin}/__confirm-modal-test.html`, { waitUntil: "networkidle0" });
    await page.waitForSelector("#open-legacy", { timeout: 5000 });
  } catch (error) {
    browserLaunchError = error;
    page = null;
  }
});

after(async () => {
  if (browser) await browser.close();
  if (viteServer) await viteServer.close();
});

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function activeElement() {
  return page.evaluate(() => ({
    id: document.activeElement?.id || "",
    tagName: document.activeElement?.tagName || "",
    text: document.activeElement?.textContent?.trim() || "",
    value: document.activeElement?.value || ""
  }));
}

test("source: initial focus does not depend on inline onCancel identity", () => {
  const confirm = fs.readFileSync(resolve(frontendRoot, "src/components/ConfirmModal.jsx"), "utf8");
  assert.match(confirm, /onCancelRef\.current = onCancel/);
  assert.match(confirm, /onCancelRef\.current\?\.\(\)/);
  assert.doesNotMatch(confirm, /\}, \[isOpen, onCancel\]\)/);
  assert.match(confirm, /editableField\.focus\(\)/);
});

test("Legacy Reverse: Reason keeps focus and full text while typing", async (t) => {
  if (!page) return t.skip(`No usable Chromium/Chrome executable: ${browserLaunchError?.message?.split("\n")[0] || "not found"}`);

  await page.click("#open-legacy");
  await page.waitForSelector("#legacy-reason");
  await sleep(100);
  assert.equal((await activeElement()).id, "legacy-reason");

  // Delay exceeds the old 40 ms refocus timer on every keystroke.
  await page.keyboard.type("Entered wrongly", { delay: 60 });
  await sleep(100);

  const active = await activeElement();
  assert.equal(active.id, "legacy-reason");
  assert.equal(active.value, "Entered wrongly");

  // Escape must use the latest inline onCancel, including its busy guard.
  await page.evaluate(() => document.querySelector("#toggle-cancel-guard").click());
  await page.keyboard.press("Escape");
  await sleep(50);
  assert.ok(await page.$("#legacy-reason"), "guarded latest onCancel keeps popup open");

  await page.evaluate(() => document.querySelector("#toggle-cancel-guard").click());
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#legacy-reason"));
  assert.equal(await page.$eval("#cancel-count", (el) => el.textContent), "1");

  // Reopening focuses the Reason field again.
  await page.click("#open-legacy");
  await page.waitForSelector("#legacy-reason");
  await sleep(100);
  assert.equal((await activeElement()).id, "legacy-reason");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#legacy-reason"));
});

test("Repairs Cancel Ticket: Reason keeps focus and full text while typing", async (t) => {
  if (!page) return t.skip(`No usable Chromium/Chrome executable: ${browserLaunchError?.message?.split("\n")[0] || "not found"}`);

  await page.click("#open-repair");
  await page.waitForSelector("#repair-reason");
  await sleep(100);
  assert.equal((await activeElement()).id, "repair-reason");

  await page.keyboard.type("Customer cancelled", { delay: 60 });
  await sleep(100);

  const active = await activeElement();
  assert.equal(active.id, "repair-reason");
  assert.equal(active.value, "Customer cancelled");

  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector("#repair-reason"));
});

test("no-input confirmation focuses Confirm; disabled Confirm focuses Cancel", async (t) => {
  if (!page) return t.skip(`No usable Chromium/Chrome executable: ${browserLaunchError?.message?.split("\n")[0] || "not found"}`);

  await page.click("#open-plain");
  await sleep(100);
  assert.equal((await activeElement()).text, "Confirm plain");
  await page.keyboard.press("Escape");
  await sleep(50);

  await page.click("#open-disabled");
  await sleep(100);
  assert.equal((await activeElement()).text, "Cancel");
  await page.keyboard.press("Escape");
});
