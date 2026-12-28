import test from "node:test";
import assert from "node:assert/strict";
import {
  collectEnvironmentDiagnostics,
  type EnvDiagnosticItem,
  type EnvDiagnosticsDeps,
} from "../src/readingWorkspace/envDiagnostics";

function createMockDeps(
  overrides: Partial<EnvDiagnosticsDeps> & {
    files?: string[];
    children?: Record<string, string[]>;
    envMap?: Record<string, string>;
    settings?: Record<string, string>;
    pdf2zhPrefs?: Record<string, unknown>;
  } = {},
): {
  deps: EnvDiagnosticsDeps;
  probeCalls: Array<{ url: string; timeoutMs: number }>;
} {
  const files = new Set(overrides.files || []);
  const children = overrides.children || {};
  const envMap = overrides.envMap || {};
  const settings = overrides.settings || {};
  const pdf2zhPrefs = overrides.pdf2zhPrefs || {};
  const probeCalls: Array<{ url: string; timeoutMs: number }> = [];

  const deps: EnvDiagnosticsDeps = {
    platform: overrides.platform || "linux",
    env: overrides.env || ((key) => envMap[key]),
    pathExists: overrides.pathExists || (async (target) => files.has(target)),
    listChildren:
      overrides.listChildren || (async (dir) => children[dir] || []),
    readSetting:
      overrides.readSetting ||
      ((key, fallback = "") => settings[key] ?? fallback),
    readPdf2zh:
      overrides.readPdf2zh ||
      ((key, fallback = "") =>
        key in pdf2zhPrefs ? pdf2zhPrefs[key] : fallback),
    hasActivePdf2zhAI: overrides.hasActivePdf2zhAI || (() => false),
    activeAgentSystem: overrides.activeAgentSystem || (() => "codex"),
    codexConfiguredPath: overrides.codexConfiguredPath || (() => ""),
    antigravityConfiguredPath:
      overrides.antigravityConfiguredPath || (() => ""),
    claudeBridgeMode: overrides.claudeBridgeMode || (() => "managed"),
    claudeBridgeUrl:
      overrides.claudeBridgeUrl || (() => "http://127.0.0.1:19787"),
    claudeCliPath: overrides.claudeCliPath || (() => ""),
    claudeNodePath: overrides.claudeNodePath || (() => ""),
    probeLoopbackHealth:
      overrides.probeLoopbackHealth ||
      (async (url, timeoutMs) => {
        probeCalls.push({ url, timeoutMs });
        return { ok: true, status: 200 };
      }),
  };
  return { deps, probeCalls };
}

function byId(
  items: readonly EnvDiagnosticItem[],
): Record<string, EnvDiagnosticItem> {
  return Object.fromEntries(items.map((item) => [item.id, item]));
}

test("default diagnostics perform zero network calls and detect installed Linux tools", async () => {
  const { deps, probeCalls } = createMockDeps({
    platform: "linux",
    envMap: {
      HOME: "/home/alice",
      PATH: "/usr/local/bin:/usr/bin",
    },
    files: [
      "/home/alice/.nvm/versions/node/v22.5.0/bin/codex",
      "/home/alice/.local/bin/agy",
      "/home/alice/.local/bin/claude",
      "/usr/bin/node",
      "/usr/bin/pandoc",
      "/usr/bin/python3",
      "/usr/bin/chromium",
    ],
    children: {
      "/home/alice/.nvm/versions/node": ["v20.11.0", "v22.5.0"],
    },
    settings: {
      pandocPath: "/usr/bin/pandoc",
    },
    pdf2zhPrefs: {
      new_serverip: "http://127.0.0.1:8890",
      next_service: "deepseek",
    },
  });

  const items = await collectEnvironmentDiagnostics({ deps });
  assert.equal(items.length, 7);
  assert.equal(
    probeCalls.length,
    0,
    "default probeNetwork=false must never perform network calls",
  );

  const map = byId(items);
  assert.equal(map.codex.status, "ready");
  assert.match(map.codex.detail, /v22\.5\.0\/bin\/codex/);
  assert.equal(map.antigravity.status, "ready");
  assert.match(map.antigravity.detail, /\/home\/alice\/\.local\/bin\/agy/);
  assert.equal(map.claude.status, "ready");
  assert.equal(map.pandoc.status, "ready");
  assert.equal(map.python.status, "ready");
  assert.equal(map.browser.status, "ready");
  assert.match(map.browser.detail, /\/usr\/bin\/chromium/);
  assert.equal(map.pdf2zh.status, "optional");
  assert.match(map.pdf2zh.detail, /未探测连接/);
});

test("explicit probeNetwork=true probes loopback PDF2zh /health with 1.5s timeout", async () => {
  const { deps, probeCalls } = createMockDeps({
    pdf2zhPrefs: {
      new_serverip: "http://127.0.0.1:8890/",
      next_service: "google",
    },
  });

  const online = byId(
    await collectEnvironmentDiagnostics({ probeNetwork: true, deps }),
  );
  assert.equal(probeCalls.length, 1);
  assert.equal(probeCalls[0].url, "http://127.0.0.1:8890/health");
  assert.equal(probeCalls[0].timeoutMs, 1500);
  assert.equal(online.pdf2zh.status, "ready");
  assert.match(online.pdf2zh.detail, /在线/);

  const offlineProbe = createMockDeps({
    pdf2zhPrefs: { new_serverip: "http://localhost:8890" },
    probeLoopbackHealth: async (url, timeoutMs) => {
      probeCalls.push({ url, timeoutMs });
      return { ok: false, error: "ECONNREFUSED" };
    },
  });
  const offline = byId(
    await collectEnvironmentDiagnostics({
      probeNetwork: true,
      deps: offlineProbe.deps,
    }),
  );
  assert.equal(offline.pdf2zh.status, "optional");
  assert.match(offline.pdf2zh.detail, /未响应/);
});

test("non-loopback PDF2zh server is flagged missing and never probed even with probeNetwork=true", async () => {
  const { deps, probeCalls } = createMockDeps({
    pdf2zhPrefs: { new_serverip: "https://remote.example.com:8890" },
  });
  const map = byId(
    await collectEnvironmentDiagnostics({ probeNetwork: true, deps }),
  );
  assert.equal(probeCalls.length, 0);
  assert.equal(map.pdf2zh.status, "missing");
  assert.match(map.pdf2zh.detail, /非本机回环地址/);
});

test("active vs inactive agent missing status and broken explicit paths", async () => {
  const { deps } = createMockDeps({
    activeAgentSystem: () => "antigravity",
    codexConfiguredPath: () => "/nonexistent/codex",
    antigravityConfiguredPath: () => "",
    settings: {
      pdfPrintBrowserPath: "/missing/chrome",
    },
    files: ["/usr/bin/pandoc"],
  });

  const map = byId(await collectEnvironmentDiagnostics({ deps }));
  // Broken explicit Codex path is missing even though Codex is inactive
  assert.equal(map.codex.status, "missing");
  // Active runtime Antigravity is missing when not found
  assert.equal(map.antigravity.status, "missing");
  // Inactive Claude with no broken explicit path is optional
  assert.equal(map.claude.status, "optional");
  // Auto-detected Pandoc without setting configured is optional with actionable path hint
  assert.equal(map.pandoc.status, "optional");
  assert.match(map.pandoc.hint, /\/usr\/bin\/pandoc/);
  // Broken explicit browser path is missing
  assert.equal(map.browser.status, "missing");
  // Missing Python 3 is missing
  assert.equal(map.python.status, "missing");
});

test("Claude custom bridge mode and Windows/macOS browser candidate parity", async () => {
  const win = createMockDeps({
    platform: "windows",
    envMap: {
      USERPROFILE: "C:\\Users\\bob",
      LOCALAPPDATA: "C:\\Users\\bob\\AppData\\Local",
    },
    files: [
      "C:\\Users\\bob\\AppData\\Local\\Microsoft\\Edge\\Application\\msedge.exe",
      "C:\\Program Files\\Pandoc\\pandoc.exe",
    ],
    settings: {
      pandocPath: "C:\\Program Files\\Pandoc\\pandoc.exe",
    },
    claudeBridgeMode: () => "custom",
    claudeBridgeUrl: () => "http://127.0.0.1:19787",
  });
  const winMap = byId(await collectEnvironmentDiagnostics({ deps: win.deps }));
  assert.equal(winMap.claude.status, "ready");
  assert.match(winMap.claude.detail, /自定义桥接/);
  assert.equal(winMap.browser.status, "ready");
  assert.match(winMap.browser.detail, /msedge\.exe/);
  assert.equal(winMap.pandoc.status, "ready");

  const mac = createMockDeps({
    platform: "macos",
    files: ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"],
  });
  const macMap = byId(await collectEnvironmentDiagnostics({ deps: mac.deps }));
  assert.equal(macMap.browser.status, "ready");
  assert.match(macMap.browser.detail, /Google Chrome/);
});

test("runs cleanly with default deps outside Zotero without throwing or probing network", async () => {
  const prevZotero = (globalThis as { Zotero?: unknown }).Zotero;
  delete (globalThis as { Zotero?: unknown }).Zotero;
  try {
    const items = await collectEnvironmentDiagnostics();
    assert.equal(items.length, 7);
    for (const item of items) {
      assert.ok(item.id && item.label && item.detail && item.hint);
      assert.ok(["ready", "missing", "optional"].includes(item.status));
    }
  } finally {
    if (prevZotero !== undefined) {
      (globalThis as { Zotero?: unknown }).Zotero = prevZotero;
    }
  }
});
