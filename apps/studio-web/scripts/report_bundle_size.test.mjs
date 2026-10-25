import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { analyzeBundle, formatBundleReport } from "./report_bundle_size.mjs";

const temporaryDirectories = [];

async function makeDist(html, assets = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "muse-bundle-report-"));
  temporaryDirectories.push(directory);
  await mkdir(path.join(directory, "assets"), { recursive: true });
  await writeFile(path.join(directory, "index.html"), html, "utf8");

  for (const [name, content] of Object.entries(assets)) {
    await writeFile(path.join(directory, "assets", name), content);
  }

  return directory;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories
      .splice(0)
      .map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

describe("production bundle report", () => {
  it(
    "counts only index-linked local JS/CSS as initial assets and deduplicates preloads",
    async () => {
    const directory = await makeDist(
      `<!doctype html>
      <head>
        <link rel="modulepreload" crossorigin href="/assets/vendor.js">
        <link href="/assets/index.css" rel="stylesheet">
        <link rel="modulepreload" href="/assets/vendor.js">
        <link rel="preconnect" href="https://cdn.example.test">
      </head>
      <body>
        <script type="module" crossorigin src="/assets/index.js"></script>
        <script type="module" src="https://cdn.example.test/external.js"></script>
      </body>`,
      {
        "index.js": "console.log('entry');",
        "vendor.js": "export const shared = true;",
        "index.css": "body { margin: 0; }",
        "lazy-route.js": "console.log('loaded on demand');",
        "lazy-route.css": ".route { display: block; }",
      },
    );

    const result = await analyzeBundle(directory);

    assert.deepEqual(
      result.initialAssets.map((asset) => asset.path),
      ["assets/index.css", "assets/index.js", "assets/vendor.js"],
    );
    assert.equal(result.allAssets.length, 5);
    assert.deepEqual(
      result.deferredAssets.map((asset) => asset.path),
      ["assets/lazy-route.css", "assets/lazy-route.js"],
    );
    assert.equal(
      result.initialTotals.raw,
      Buffer.byteLength("body { margin: 0; }") +
        Buffer.byteLength("console.log('entry');") +
        Buffer.byteLength("export const shared = true;"),
    );

    const report = formatBundleReport(result);
    assert.match(report, /Initial-load JavaScript/);
    assert.match(report, /Deferred JavaScript assets/);
    assert.match(report, /assets\/lazy-route\.js/);
    assert.match(report, /No size budget is enforced/);
  });

  it("fails clearly when index.html references a missing local JS/CSS asset", async () => {
    const directory = await makeDist(
      '<script type="module" src="/assets/missing.js"></script>',
    );

    await assert.rejects(
      analyzeBundle(directory),
      /Local asset referenced by dist\/index\.html is missing: assets\/missing\.js/,
    );
  });

  it("fails clearly when no local JavaScript entry is referenced", async () => {
    const directory = await makeDist(
      '<link rel="stylesheet" href="/assets/index.css">',
      { "index.css": "body { color: black; }" },
    );

    await assert.rejects(analyzeBundle(directory), /No local JavaScript entry asset/);
  });

  it("rejects unsupported command-line arguments and malformed --dir usage", async () => {
    const { main } = await import("./report_bundle_size.mjs");
    await assert.rejects(main(["--unknown"]), /Unknown argument: --unknown/);
    await assert.rejects(main(["--dir"]), /--dir requires a directory path/);
  });
});
