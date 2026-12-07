import { mkdirSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { spawnSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const cache = resolve(".cache");
const notifier = join(cache, "tiny-update-notifier");
mkdirSync(notifier, { recursive: true });
writeFileSync(join(notifier, "zotero-plugin-scaffold"), String(Date.now()));
const env = { ...process.env, XDG_CACHE_HOME: cache, MOZ_NO_REMOTE: "1" };
const mode = process.argv[2] || "build";
function cleanupTestProcesses() {
  if (mode !== "native" || process.platform !== "linux") return;
  const profile = resolve(".scaffold/test/profile");
  for (const pid of readdirSync("/proc")) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const args = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
      const at = args.indexOf("-profile");
      if (at >= 0 && args[at + 1] === profile)
        process.kill(Number(pid), "SIGTERM");
    } catch {
      /* Finished or inaccessible process; never use a global Zotero kill. */
    }
  }
}
cleanupTestProcesses();
if (mode === "native") await delay(700);
const args =
  mode === "native"
    ? [
        "scripts/run-workflow-tests.mjs",
        "test-workflows/readingWorkspace.workflow.test.ts",
        ...process.argv.slice(3),
      ]
    : [
        "node_modules/zotero-plugin-scaffold/bin/zotero-plugin.mjs",
        mode,
        ...process.argv.slice(3),
      ];
const result = spawnSync(process.execPath, args, { stdio: "inherit", env });
cleanupTestProcesses();
process.exit(result.status ?? 1);
