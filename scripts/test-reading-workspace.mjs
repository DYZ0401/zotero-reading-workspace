import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";

mkdirSync(".test-results", { recursive: true });

const files = readdirSync("test-node")
  .filter((name) => name.endsWith(".test.ts"))
  .sort();

if (!files.length) {
  console.error("No .test.ts files found in test-node/");
  process.exit(1);
}

let failures = 0;
for (const file of files) {
  const stem = basename(file, ".ts");
  const out = join(".test-results", `${stem}.mjs`);
  await build({
    entryPoints: [join("test-node", file)],
    bundle: true,
    platform: "node",
    format: "esm",
    loader: { ".md": "text", ".css": "text" },
    outfile: out,
  });
  console.log(`\n=== Running test-node/${file} ===`);
  const result = spawnSync(process.execPath, [out], { stdio: "inherit" });
  if ((result.status ?? 1) !== 0) {
    failures++;
  }
}

if (failures > 0) {
  console.error(`\n${failures} test file(s) failed.`);
  process.exit(1);
}
