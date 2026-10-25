#!/usr/bin/env node
import { appendFile, readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const LOCAL_ORIGIN = "https://bundle.local";
const ASSET_EXTENSIONS = new Set([".js", ".css"]);

function parseAttributes(tag) {
  const attributes = new Map();
  const pattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  for (const match of tag.matchAll(pattern)) {
    const name = match[1].toLowerCase();
    if (name === "script" || name === "link") continue;
    const value = match[2] ?? match[3] ?? match[4] ?? "";
    attributes.set(name, value);
  }
  return attributes;
}

function referencedAssets(html) {
  const references = new Set();

  for (const match of html.matchAll(/<script\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    if (attributes.get("type")?.toLowerCase() === "module" && attributes.has("src")) {
      references.add(attributes.get("src"));
    }
  }

  for (const match of html.matchAll(/<link\b[^>]*>/gi)) {
    const attributes = parseAttributes(match[0]);
    const rel = (attributes.get("rel") ?? "").toLowerCase().split(/\s+/);
    if (
      attributes.has("href") &&
      (rel.includes("modulepreload") || rel.includes("stylesheet"))
    ) {
      references.add(attributes.get("href"));
    }
  }

  return [...references];
}

function resolveLocalAsset(reference, distDir) {
  let url;
  try {
    url = new URL(reference, LOCAL_ORIGIN);
  } catch {
    return null;
  }

  // Assets served by a separate origin (for example, a hosted font) are outside this build.
  if (url.origin !== LOCAL_ORIGIN) return null;

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(url.pathname);
  } catch {
    throw new Error(`Invalid percent-encoding in asset reference: ${reference}`);
  }

  if (!ASSET_EXTENSIONS.has(path.extname(decodedPath).toLowerCase())) return null;

  const absolutePath = path.resolve(distDir, `.${decodedPath}`);
  const relativePath = path.relative(distDir, absolutePath);
  if (
    relativePath === ".." ||
    relativePath.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(`Asset reference escapes the build directory: ${reference}`);
  }

  return {
    absolutePath,
    relativePath: relativePath.split(path.sep).join("/"),
  };
}

async function collectAssetFiles(directory, root = directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];

  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectAssetFiles(absolutePath, root)));
    } else if (entry.isFile() && ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push({
        absolutePath,
        relativePath: path.relative(root, absolutePath).split(path.sep).join("/"),
      });
    }
  }

  return files;
}

function measureBuffer(buffer) {
  return {
    raw: buffer.byteLength,
    gzip: gzipSync(buffer, { level: 9 }).byteLength,
    brotli: brotliCompressSync(buffer).byteLength,
  };
}

function totalSizes(assets) {
  return assets.reduce(
    (total, asset) => ({
      raw: total.raw + asset.raw,
      gzip: total.gzip + asset.gzip,
      brotli: total.brotli + asset.brotli,
    }),
    { raw: 0, gzip: 0, brotli: 0 },
  );
}

function sumByExtension(assets, extension) {
  return totalSizes(assets.filter((asset) => path.extname(asset.path).toLowerCase() === extension));
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(2)} KiB`;
}

function formatSizeCells(sizes) {
  return `| ${formatBytes(sizes.raw)} | ${formatBytes(sizes.gzip)} | ${formatBytes(
    sizes.brotli,
  )} |`;
}

export async function analyzeBundle(distDirectory = path.resolve(process.cwd(), "dist")) {
  const distDir = path.resolve(distDirectory);
  const indexPath = path.join(distDir, "index.html");
  const html = await readFile(indexPath, "utf8");
  const references = referencedAssets(html);
  const initialByPath = new Map();

  for (const reference of references) {
    const resolved = resolveLocalAsset(reference, distDir);
    if (!resolved) continue;

    let fileStat;
    try {
      fileStat = await stat(resolved.absolutePath);
    } catch (error) {
      if (error?.code === "ENOENT") {
        throw new Error(
          `Local asset referenced by dist/index.html is missing: ${resolved.relativePath}`,
        );
      }
      throw error;
    }
    if (!fileStat.isFile()) {
      throw new Error(
        `Local asset referenced by dist/index.html is not a file: ${resolved.relativePath}`,
      );
    }

    const buffer = await readFile(resolved.absolutePath);
    initialByPath.set(resolved.relativePath, {
      path: resolved.relativePath,
      ...measureBuffer(buffer),
    });
  }

  const initialAssets = [...initialByPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  if (!initialAssets.some((asset) => path.extname(asset.path).toLowerCase() === ".js")) {
    throw new Error("No local JavaScript entry asset was discovered in dist/index.html.");
  }

  const allFiles = await collectAssetFiles(distDir);
  const allAssets = [];
  for (const file of allFiles) {
    const buffer = await readFile(file.absolutePath);
    allAssets.push({
      path: file.relativePath,
      ...measureBuffer(buffer),
    });
  }
  allAssets.sort((a, b) => a.path.localeCompare(b.path));

  const initialPaths = new Set(initialAssets.map((asset) => asset.path));
  const deferredAssets = allAssets.filter((asset) => !initialPaths.has(asset.path));

  return {
    distDir,
    initialAssets,
    allAssets,
    deferredAssets,
    initialTotals: totalSizes(initialAssets),
    initialJsTotals: sumByExtension(initialAssets, ".js"),
    initialCssTotals: sumByExtension(initialAssets, ".css"),
    allJsTotals: sumByExtension(allAssets, ".js"),
    allCssTotals: sumByExtension(allAssets, ".css"),
    deferredJsTotals: sumByExtension(deferredAssets, ".js"),
    deferredCssTotals: sumByExtension(deferredAssets, ".css"),
  };
}

export function formatBundleReport(result) {
  const rows = [
    ["Initial-load JavaScript", result.initialJsTotals],
    ["Initial-load CSS", result.initialCssTotals],
    ["Combined initial-load assets", result.initialTotals],
    ["All production JavaScript", result.allJsTotals],
    ["All production CSS", result.allCssTotals],
    ["Deferred JavaScript assets", result.deferredJsTotals],
    ["Deferred CSS assets", result.deferredCssTotals],
  ];

  const largestAssets = [...result.allAssets]
    .sort((a, b) => b.raw - a.raw || a.path.localeCompare(b.path))
    .slice(0, 12);
  const initialPaths = new Set(result.initialAssets.map((asset) => asset.path));

  return [
    "## Studio Web production bundle",
    "",
    "Sizes are computed from the generated production files. Initial-load assets are the local JavaScript entry, modulepreloads, and stylesheets referenced by `dist/index.html`; other emitted JS/CSS files are reported as deferred.",
    "",
    "This report is informational only. No size budget is enforced until the baseline has been reviewed.",
    "",
    "| Metric | Raw | gzip | Brotli |",
    "| --- | ---: | ---: | ---: |",
    ...rows.map(([label, sizes]) => `| ${label} ${formatSizeCells(sizes)}`),
    "",
    `Initial files: ${result.initialAssets.length}; all JS/CSS files: ${result.allAssets.length}.`,
    "",
    "### Largest emitted JS/CSS files",
    "",
    "| Load group | Asset | Raw | gzip | Brotli |",
    "| --- | --- | ---: | ---: | ---: |",
    ...largestAssets.map((asset) => {
      const group = initialPaths.has(asset.path) ? "Initial" : "Deferred";
      return `| ${group} | \`${asset.path}\` ${formatSizeCells(asset)}`;
    }),
    "",
  ].join("\n");
}

export async function main(args = process.argv.slice(2), env = process.env) {
  let distDir = path.resolve(process.cwd(), "dist");
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--dir") {
      throw new Error(`Unknown argument: ${args[index]}`);
    }
    const value = args[index + 1];
    if (!value || value.startsWith("--")) {
      throw new Error("--dir requires a directory path.");
    }
    distDir = path.resolve(value);
    index += 1;
  }

  const result = await analyzeBundle(distDir);
  const report = formatBundleReport(result);
  console.log(report);
  if (env.GITHUB_STEP_SUMMARY) {
    await appendFile(env.GITHUB_STEP_SUMMARY, `${report}\n`, "utf8");
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Bundle report failed: ${error.message}`);
    process.exitCode = 1;
  });
}
