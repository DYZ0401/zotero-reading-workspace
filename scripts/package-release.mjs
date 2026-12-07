import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { zipSync, unzipSync } from "fflate";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const version = String(pkg.version);
const addonDir = ".scaffold/build/addon";
const releaseDir = "releases";

function runStep(label, cmd, args) {
  console.log(`\n[package-release] ${label}...`);
  const res = spawnSync(cmd, args, { stdio: "inherit" });
  if ((res.status ?? 1) !== 0) {
    throw new Error(`${label} failed with exit code ${res.status ?? 1}`);
  }
}

function walkFiles(dir, root = dir, out = {}) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) {
      walkFiles(full, root, out);
    } else if (st.isFile()) {
      const rel = relative(root, full).replace(/\\/g, "/");
      out[rel] = new Uint8Array(readFileSync(full));
    }
  }
  return out;
}

const skipChecks = process.argv.includes("--skip-checks");
if (!skipChecks) {
  runStep("TypeScript check", "npm", ["run", "typecheck"]);
  runStep("Architecture check", "npm", ["run", "check:architecture"]);
  runStep("Import cycles check", "npm", ["run", "check:cycles"]);
}
runStep("Build addon bundle", "npm", ["run", "build"]);

const files = walkFiles(addonDir);
const entries = Object.keys(files).sort();

const required = [
  "manifest.json",
  "prefs.js",
  "content/preferences.xhtml",
  `content/scripts/${pkg.config.addonRef}.js`,
  "content/scripts/pdfSplitterWorker.js",
];
for (const req of required) {
  if (!files[req]) {
    throw new Error(`XPI audit failed: missing required entry "${req}"`);
  }
}

const forbidden = entries.filter(
  (name) =>
    name.endsWith(".map") ||
    name.includes(".env") ||
    name.includes("__pycache__") ||
    /(?:^|\/)\.git(?:\/|$)/.test(name),
);
if (forbidden.length) {
  throw new Error(
    `XPI audit failed: forbidden files present: ${forbidden.join(", ")}`,
  );
}

mkdirSync(releaseDir, { recursive: true });
const xpiName = `zotero-reading-workspace-${version}.xpi`;
const xpiPath = join(releaseDir, xpiName);
const zipped = zipSync(files, { level: 6 });
writeFileSync(xpiPath, zipped);

// Verify integrity by re-reading zip central directory
const verifiedEntries = Object.keys(unzipSync(readFileSync(xpiPath)));
if (verifiedEntries.length !== entries.length) {
  throw new Error("XPI zip verification mismatch.");
}

const sha256 = createHash("sha256").update(zipped).digest("hex");
writeFileSync(`${xpiPath}.sha256`, `${sha256}  ${xpiName}\n`, "utf8");
writeFileSync(
  join(releaseDir, `release-${version}.json`),
  JSON.stringify(
    {
      name: pkg.name,
      version,
      addonID: pkg.config.addonID,
      xpi: xpiName,
      sizeBytes: zipped.byteLength,
      sha256,
      entryCount: entries.length,
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  ) + "\n",
  "utf8",
);

console.log(
  `\n[package-release] OK: ${xpiPath} (${zipped.byteLength} bytes, ${entries.length} entries, sha256=${sha256})`,
);
