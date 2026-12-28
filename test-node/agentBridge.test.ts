import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AgyNotFoundError } from "../src/antigravity/agyProcess";
import {
  formatReadingAgentError,
  runIsolatedTask,
} from "../src/readingWorkspace/agentBridge";
import { codexRefinementEngine } from "../src/readingWorkspace/refinement";

test("formatReadingAgentError explains missing agy CLI for Antigravity", () => {
  const translated = formatReadingAgentError(
    new AgyNotFoundError(),
    "antigravity",
  );
  assert.match(translated.message, /未找到 Antigravity CLI（agy）/);
  assert.match(
    translated.message,
    /curl -fsSL https:\/\/antigravity\.google\/cli\/install\.sh \| bash/,
  );
  assert.match(translated.message, /Codex/);

  const generic = new Error("timeout");
  assert.equal(formatReadingAgentError(generic, "antigravity"), generic);
  assert.equal(
    formatReadingAgentError(new AgyNotFoundError(), "codex").message,
    new AgyNotFoundError().message,
  );
});

test("codexRefinementEngine and runIsolatedTask honour Antigravity selection even with allowTools=true", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "zotero-rw-agy-test-"));
  const prevZotero = (globalThis as any).Zotero;
  const prevIOUtils = (globalThis as any).IOUtils;
  const prefs = new Map<string, unknown>([
    [
      "extensions.zotero.llmforzotero.readingWorkspace.agentSystem",
      "antigravity",
    ],
    [
      "extensions.zotero.llmforzotero.antigravityBinaryPath",
      path.join(tmpDir, "missing-agy"),
    ],
    ["extensions.zotero.llmforzotero.antigravityRuntimeModel", "gemini-4-neon"],
    ["extensions.zotero.llmforzotero.codexPath", "/usr/bin/codex"],
  ]);
  (globalThis as any).IOUtils = {
    exists: async (p: string) => fs.existsSync(p),
    read: async (p: string) => new Uint8Array(await fsp.readFile(p)),
    write: async (p: string, data: Uint8Array) => {
      await fsp.mkdir(path.dirname(p), { recursive: true });
      await fsp.writeFile(p, data);
    },
    makeDirectory: async (p: string) => {
      await fsp.mkdir(p, { recursive: true });
    },
    remove: async (p: string, opts?: { recursive?: boolean }) => {
      await fsp.rm(p, { recursive: Boolean(opts?.recursive), force: true });
    },
    stat: async (p: string) => {
      const s = await fsp.stat(p);
      return {
        size: s.size,
        type: s.isDirectory() ? "directory" : "regular",
        lastModified: s.mtimeMs,
      };
    },
  };
  (globalThis as any).Zotero = {
    DataDirectory: { dir: tmpDir },
    Profile: { dir: tmpDir },
    Prefs: {
      get: (key: string) => prefs.get(key),
      set: (key: string, val: unknown) => {
        prefs.set(key, val);
      },
    },
  };
  try {
    const engine = codexRefinementEngine();
    assert.equal(engine.id, "antigravity-refine:gemini-4-neon");
    assert.equal(engine.label, "Antigravity 精译");

    prefs.set(
      "extensions.zotero.llmforzotero.readingWorkspace.agentSystem",
      "claude",
    );
    prefs.set("extensions.zotero.llmforzotero.claudeCodeModel", "sonnet");
    const claudeEngine = codexRefinementEngine();
    assert.equal(claudeEngine.id, "claude-refine:sonnet");
    assert.equal(claudeEngine.label, "Claude 精译");

    prefs.set(
      "extensions.zotero.llmforzotero.readingWorkspace.agentSystem",
      "antigravity",
    );

    await assert.rejects(
      () =>
        runIsolatedTask({
          prompt: "hello",
          system: "antigravity",
          allowTools: true,
          signal: new AbortController().signal,
        }),
      (err: unknown) =>
        err instanceof Error &&
        /未找到 Antigravity CLI（agy）/.test(err.message),
    );
  } finally {
    (globalThis as any).Zotero = prevZotero;
    (globalThis as any).IOUtils = prevIOUtils;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
