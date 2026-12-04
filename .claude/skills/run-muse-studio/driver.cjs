#!/usr/bin/env node
// Drives the running Studio Web (see stack.sh) in headless Chromium, one step per argument.
// Every non-GET /api request is aborted unless MUSE_ALLOW_WRITES=1; requests that would spend
// provider credits (sheets, first frames, reference images, takes, batch launch) are aborted always.
//
//   node .agents/skills/run-muse-studio/driver.cjs goto:/projects/<id>/character-dna shot:dna
//
// Steps:
//   goto:<path>        open BASE+path and wait for the network to settle
//   click:<testid>     click [data-testid=<testid>]
//   button:<regex>     click the first button whose accessible name matches (case-insensitive)
//   link:<regex>       click the first link whose accessible name matches
//   fill:<css>=<text>  fill an input            select:<css>=<value>  pick an <option>
//   press:<key>        keyboard key (Escape, Enter, ...)
//   waitfor:<testid>   wait until [data-testid] is visible (15 s)
//   wait:<ms>          sleep
//   shot:<name>        viewport screenshot -> $MUSE_SHOTS_DIR/<name>.png
//   text:<testid>      print the element's innerText      url  print the current URL
// Exit code 1 when a step fails or the page throws; the report lists console errors, HTTP >= 400
// and blocked requests.
const path = require("node:path");
const fs = require("node:fs");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const { chromium } = require(
  require.resolve("playwright", { paths: [path.join(ROOT, "apps", "studio-web")] }),
);

const BASE = process.env.MUSE_BASE_URL || `http://127.0.0.1:${process.env.MUSE_WEB_PORT || 5174}`;
const SHOTS = process.env.MUSE_SHOTS_DIR || path.join(require("node:os").tmpdir(), "muse-studio-shots");
const ALLOW_WRITES = process.env.MUSE_ALLOW_WRITES === "1";
const SPEND =
  /\/(sheets|first-frame-images|first-frame-image|reference-images|takes|enqueue|batch\/launch|batch\/retry-failed|generate)(\/|$)/;

function split(arg) {
  const i = arg.indexOf(":");
  return i < 0 ? [arg, ""] : [arg.slice(0, i), arg.slice(i + 1)];
}

(async () => {
  const steps = process.argv.slice(2);
  if (steps.length === 0) {
    console.error("usage: driver.cjs <step> [<step> ...]  (see the header of this file)");
    process.exit(2);
  }
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const report = [];
  let failed = false;
  page.on("console", (m) => m.type() === "error" && report.push(`[console.error] ${m.text()}`));
  page.on("pageerror", (e) => {
    failed = true;
    report.push(`[pageerror] ${e.message}`);
  });
  page.on("response", (r) => {
    if (r.url().includes("/api/") && r.status() >= 400) {
      report.push(`[http ${r.status()}] ${r.request().method()} ${r.url()}`);
    }
  });
  await page.route("**/api/**", (route) => {
    const req = route.request();
    const spend = SPEND.test(new URL(req.url()).pathname);
    if (req.method() !== "GET" && (spend || !ALLOW_WRITES)) {
      report.push(`[blocked] ${req.method()} ${req.url()}`);
      return route.abort();
    }
    return route.continue();
  });

  for (const step of steps) {
    const [op, arg] = split(step);
    try {
      switch (op) {
        case "goto":
          await page.goto(BASE + arg);
          await page.waitForLoadState("networkidle");
          break;
        case "click":
          await page.getByTestId(arg).first().click({ timeout: 10000 });
          await page.waitForLoadState("networkidle");
          break;
        case "button":
          await page.getByRole("button", { name: new RegExp(arg, "i") }).first().click({ timeout: 10000 });
          break;
        case "link":
          await page.getByRole("link", { name: new RegExp(arg, "i") }).first().click({ timeout: 10000 });
          break;
        case "fill": {
          const [css, ...rest] = arg.split("=");
          await page.locator(css).first().fill(rest.join("="));
          break;
        }
        case "select": {
          const [css, ...rest] = arg.split("=");
          await page.locator(css).first().selectOption(rest.join("="));
          break;
        }
        case "press":
          await page.keyboard.press(arg);
          break;
        case "waitfor":
          await page.getByTestId(arg).first().waitFor({ timeout: 15000 });
          break;
        case "wait":
          await page.waitForTimeout(Number(arg) || 500);
          break;
        case "shot": {
          await page.waitForTimeout(500); // let images and transitions settle
          const file = path.join(SHOTS, `${arg || "shot"}.png`);
          await page.screenshot({ path: file });
          console.log(`shot ${file}`);
          break;
        }
        case "text":
          console.log(`text ${arg}: ${(await page.getByTestId(arg).first().innerText()).replace(/\s+/g, " ")}`);
          break;
        case "url":
          console.log(`url ${page.url()}`);
          break;
        default:
          throw new Error(`unknown step '${op}'`);
      }
    } catch (error) {
      failed = true;
      report.push(`[step failed] ${step}: ${String(error.message).split("\n")[0]}`);
      await page.screenshot({ path: path.join(SHOTS, "FAILED.png") }).catch(() => {});
      break;
    }
  }

  console.log(report.length ? report.join("\n") : "report: no console errors, no HTTP errors, nothing blocked");
  await browser.close();
  process.exit(failed ? 1 : 0);
})();
