import { getEffectiveCodexAppServerBinaryPath } from "../codexAppServer/binaryPath";
import { getAntigravityBinaryPathPref } from "../antigravity/prefs";
import {
  getClaudeBridgeMode,
  getClaudeBridgeNodePathPref,
  getClaudeBridgeUrl,
  getClaudeCliPathPref,
} from "../claudeCode/prefs";
import { readRuntimeEnvValue } from "../utils/childProcessEnvironment";
import { getIOUtils, pathExists } from "../utils/geckoFs";
import {
  getRuntimePlatformInfo,
  type RuntimePlatform,
} from "../utils/runtimePlatform";
import { getReadingAgentSystem, type ReadingAgentSystem } from "./featureFlags";
import {
  activePDF2zhAI,
  pdf2zhPreference as readPdf2zhSetting,
} from "./peerConfig";
import { getSetting } from "./providers";

export type EnvDiagnosticStatus = "ready" | "missing" | "optional";

export type EnvDiagnosticId =
  | "codex"
  | "antigravity"
  | "claude"
  | "pandoc"
  | "python"
  | "browser"
  | "pdf2zh";

export interface EnvDiagnosticItem {
  id: EnvDiagnosticId;
  label: string;
  status: EnvDiagnosticStatus;
  detail: string;
  hint: string;
}

export interface LoopbackProbeResult {
  ok: boolean;
  status?: number;
  error?: string;
}

export interface EnvDiagnosticsDeps {
  platform: RuntimePlatform;
  env: (key: string) => string | undefined;
  pathExists: (path: string) => Promise<boolean>;
  listChildren: (dir: string) => Promise<string[]>;
  readSetting: (key: string, fallback?: string) => string;
  readPdf2zh: (key: string, fallback?: unknown) => unknown;
  hasActivePdf2zhAI: () => boolean;
  activeAgentSystem: () => ReadingAgentSystem;
  codexConfiguredPath: () => string;
  antigravityConfiguredPath: () => string;
  claudeBridgeMode: () => "managed" | "custom";
  claudeBridgeUrl: () => string;
  claudeCliPath: () => string;
  claudeNodePath: () => string;
  probeLoopbackHealth: (
    url: string,
    timeoutMs: number,
  ) => Promise<LoopbackProbeResult>;
}

export interface EnvDiagnosticsOptions {
  probeNetwork?: boolean;
  deps?: Partial<EnvDiagnosticsDeps>;
}

const LOOPBACK_URL_RE =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/[a-z0-9_./-]*)?$/i;
const PDF2ZH_HEALTH_TIMEOUT_MS = 1500;

function hasZoteroPrefs(): boolean {
  return Boolean(
    (globalThis as { Zotero?: { Prefs?: { get?: unknown } } }).Zotero?.Prefs
      ?.get,
  );
}

function uniqueStrings(values: Array<string | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    const trimmed = String(raw || "").trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function stripQuotes(raw: string): string {
  const trimmed = raw.trim();
  const quoted = trimmed.match(/^(['"])(.*)\1$/);
  return (quoted ? quoted[2] : trimmed).trim();
}

function joinPlatformPath(
  platform: RuntimePlatform,
  ...parts: string[]
): string {
  const sep = platform === "windows" ? "\\" : "/";
  const filtered = parts.filter(Boolean);
  if (!filtered.length) return "";
  return filtered
    .map((part, index) =>
      index === 0
        ? part.replace(/[\\/]+$/, "")
        : part.replace(/^[\\/]+|[\\/]+$/g, ""),
    )
    .join(sep);
}

function splitPathDirs(
  env: (key: string) => string | undefined,
  platform: RuntimePlatform,
): string[] {
  const raw = env("PATH") || env("Path") || "";
  if (!raw) return [];
  const delimiter = platform === "windows" ? ";" : ":";
  return uniqueStrings(raw.split(delimiter).map((p) => stripQuotes(p)));
}

function homeDirFromEnv(
  env: (key: string) => string | undefined,
  platform: RuntimePlatform,
): string {
  if (platform === "windows") {
    return (env("USERPROFILE") || env("HOME") || "").trim();
  }
  return (env("HOME") || env("USERPROFILE") || "").trim();
}

async function listNvmBinDirs(
  deps: EnvDiagnosticsDeps,
  home: string,
): Promise<string[]> {
  if (deps.platform === "windows") return [];
  const root =
    deps.env("NVM_DIR")?.trim() ||
    (home ? joinPlatformPath("linux", home, ".nvm") : "");
  if (!root) return [];
  const versionsDir = joinPlatformPath("linux", root, "versions", "node");
  const children = await deps.listChildren(versionsDir).catch(() => []);
  return children
    .map((child) =>
      child.includes("/")
        ? child
        : joinPlatformPath("linux", versionsDir, child),
    )
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
    .map((versionDir) => joinPlatformPath("linux", versionDir, "bin"));
}

async function findFirstExisting(
  candidates: readonly string[],
  exists: (path: string) => Promise<boolean>,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      if (await exists(candidate)) return candidate;
    } catch {
      /* Continue probing remaining candidates. */
    }
  }
  return undefined;
}

function buildPathBinaryCandidates(
  dirs: readonly string[],
  names: readonly string[],
  platform: RuntimePlatform,
): string[] {
  const out: string[] = [];
  for (const dir of dirs) {
    for (const name of names) {
      out.push(joinPlatformPath(platform, dir, name));
    }
  }
  return out;
}

async function defaultListChildren(dir: string): Promise<string[]> {
  const io = getIOUtils();
  if (!io?.getChildren) return [];
  try {
    const entries = await io.getChildren(dir);
    return Array.isArray(entries)
      ? entries.filter((e): e is string => typeof e === "string")
      : [];
  } catch {
    return [];
  }
}

async function defaultProbeLoopbackHealth(
  url: string,
  timeoutMs: number,
): Promise<LoopbackProbeResult> {
  if (!LOOPBACK_URL_RE.test(url)) {
    return { ok: false, error: "仅允许探测本机回环地址" };
  }
  const win = (
    globalThis as {
      Zotero?: { getMainWindow?: () => any };
      fetch?: typeof fetch;
      AbortController?: typeof AbortController;
      setTimeout?: typeof setTimeout;
      clearTimeout?: typeof clearTimeout;
    }
  ).Zotero?.getMainWindow?.();
  const fetcher: typeof fetch | undefined =
    win?.fetch?.bind(win) || (globalThis as { fetch?: typeof fetch }).fetch;
  const AbortCtor: typeof AbortController | undefined =
    win?.AbortController ||
    (globalThis as { AbortController?: typeof AbortController })
      .AbortController;
  if (typeof fetcher !== "function") {
    return { ok: false, error: "当前环境不支持网络探测" };
  }
  const controller = AbortCtor ? new AbortCtor() : undefined;
  const setTimer = win?.setTimeout?.bind(win) || globalThis.setTimeout;
  const clearTimer = win?.clearTimeout?.bind(win) || globalThis.clearTimeout;
  const timer = controller
    ? setTimer(() => controller.abort(), timeoutMs)
    : undefined;
  try {
    const res = await fetcher(url, {
      method: "GET",
      headers: { "X-PDF2zh-Protocol": "accepted" },
      cache: "no-store",
      ...(controller ? { signal: controller.signal } : {}),
    });
    return { ok: Boolean(res.ok), status: res.status };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timer !== undefined) clearTimer(timer);
  }
}

function createDefaultDeps(): EnvDiagnosticsDeps {
  return {
    platform: getRuntimePlatformInfo().platform,
    env: readRuntimeEnvValue,
    pathExists,
    listChildren: defaultListChildren,
    readSetting: (key, fallback = "") =>
      hasZoteroPrefs() ? getSetting(key, fallback) : fallback,
    readPdf2zh: (key, fallback = "") =>
      hasZoteroPrefs() ? readPdf2zhSetting(key, fallback) : fallback,
    hasActivePdf2zhAI: () =>
      hasZoteroPrefs() ? Boolean(activePDF2zhAI()) : false,
    activeAgentSystem: () => getReadingAgentSystem(),
    codexConfiguredPath: () => {
      try {
        return hasZoteroPrefs() ? getEffectiveCodexAppServerBinaryPath() : "";
      } catch {
        return "";
      }
    },
    antigravityConfiguredPath: () =>
      hasZoteroPrefs() ? getAntigravityBinaryPathPref() : "",
    claudeBridgeMode: () =>
      hasZoteroPrefs() ? getClaudeBridgeMode() : "managed",
    claudeBridgeUrl: () =>
      hasZoteroPrefs() ? getClaudeBridgeUrl() : "http://127.0.0.1:19787",
    claudeCliPath: () => (hasZoteroPrefs() ? getClaudeCliPathPref() : ""),
    claudeNodePath: () =>
      hasZoteroPrefs() ? getClaudeBridgeNodePathPref() : "",
    probeLoopbackHealth: defaultProbeLoopbackHealth,
  };
}

/** Candidate headless browser paths matching localPdfPrinter.ts exactly. */
function buildHeadlessBrowserCandidates(
  platform: RuntimePlatform,
  configured: string,
  env: (key: string) => string | undefined,
): string[] {
  const localAppData = (env("LOCALAPPDATA") || "").trim();
  const defaults =
    platform === "windows"
      ? [
          "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
          "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
          "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
          ...(localAppData
            ? [
                `${localAppData}\\Google\\Chrome\\Application\\chrome.exe`,
                `${localAppData}\\Microsoft\\Edge\\Application\\msedge.exe`,
              ]
            : []),
        ]
      : platform === "macos"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
          ]
        : [
            "/usr/bin/google-chrome",
            "/usr/bin/google-chrome-stable",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/snap/bin/chromium",
            "/usr/bin/microsoft-edge",
            "/usr/bin/brave-browser",
          ];
  return uniqueStrings([configured, ...defaults]);
}

async function checkCodex(
  deps: EnvDiagnosticsDeps,
  activeSystem: ReadingAgentSystem,
  pathDirs: readonly string[],
  nvmDirs: readonly string[],
): Promise<EnvDiagnosticItem> {
  const isActive = activeSystem === "codex";
  const configured = stripQuotes(deps.codexConfiguredPath());
  if (configured) {
    if (await deps.pathExists(configured)) {
      return {
        id: "codex",
        label: "Codex",
        status: "ready",
        detail: `已配置（${configured}）`,
        hint: "Codex App Server 就绪，可用于侧栏问答与精读草稿。",
      };
    }
    return {
      id: "codex",
      label: "Codex",
      status: "missing",
      detail: `配置路径不存在（${configured}）`,
      hint: "请检查 Zotero 首选项中的 Codex CLI 路径，或清空以自动探测。",
    };
  }

  const envCodex = stripQuotes(deps.env("CODEX_PATH") || "");
  if (envCodex && (await deps.pathExists(envCodex))) {
    return {
      id: "codex",
      label: "Codex",
      status: "ready",
      detail: `已通过 CODEX_PATH 检测到（${envCodex}）`,
      hint: "Codex App Server 就绪，可用于侧栏问答与精读草稿。",
    };
  }

  const home = homeDirFromEnv(deps.env, deps.platform);
  const prefixes = uniqueStrings([
    deps.env("NPM_CONFIG_PREFIX"),
    deps.env("npm_config_prefix"),
    deps.env("PREFIX"),
  ]);
  const candidates: string[] = [];
  if (deps.platform === "windows") {
    const names = ["codex.cmd", "codex.exe", "codex"];
    candidates.push(...buildPathBinaryCandidates(pathDirs, names, "windows"));
    for (const prefix of prefixes) {
      for (const name of names) {
        candidates.push(joinPlatformPath("windows", prefix, name));
      }
    }
    const appData =
      deps.env("APPDATA") ||
      (home ? joinPlatformPath("windows", home, "AppData", "Roaming") : "");
    const nvmSymlink = deps.env("NVM_SYMLINK") || "";
    const nvmHome = deps.env("NVM_HOME") || "";
    candidates.push(
      appData ? joinPlatformPath("windows", appData, "npm", "codex.cmd") : "",
      appData ? joinPlatformPath("windows", appData, "npm", "codex.exe") : "",
      home
        ? joinPlatformPath("windows", home, ".cargo", "bin", "codex.exe")
        : "",
      home
        ? joinPlatformPath("windows", home, ".local", "bin", "codex.exe")
        : "",
      nvmSymlink ? joinPlatformPath("windows", nvmSymlink, "codex.cmd") : "",
      nvmSymlink ? joinPlatformPath("windows", nvmSymlink, "codex.exe") : "",
      nvmHome ? joinPlatformPath("windows", nvmHome, "codex.cmd") : "",
      "C:\\Program Files\\codex\\codex.exe",
      "C:\\Program Files\\WinGet\\Links\\codex.exe",
    );
  } else {
    candidates.push(
      ...buildPathBinaryCandidates(pathDirs, ["codex"], deps.platform),
    );
    for (const prefix of prefixes) {
      candidates.push(joinPlatformPath(deps.platform, prefix, "bin", "codex"));
    }
    candidates.push(
      home
        ? joinPlatformPath(deps.platform, home, ".cargo", "bin", "codex")
        : "",
      home
        ? joinPlatformPath(deps.platform, home, ".npm-global", "bin", "codex")
        : "",
      home
        ? joinPlatformPath(deps.platform, home, ".local", "bin", "codex")
        : "",
      home
        ? joinPlatformPath(deps.platform, home, ".volta", "bin", "codex")
        : "",
      home
        ? joinPlatformPath(deps.platform, home, ".asdf", "shims", "codex")
        : "",
      ...(deps.platform === "macos" ? ["/opt/homebrew/bin/codex"] : []),
      "/usr/local/bin/codex",
      "/usr/bin/codex",
      ...buildPathBinaryCandidates(nvmDirs, ["codex"], deps.platform),
    );
  }

  const found = await findFirstExisting(
    uniqueStrings(candidates),
    deps.pathExists,
  );
  if (found) {
    return {
      id: "codex",
      label: "Codex",
      status: "ready",
      detail: `已检测到（${found}）`,
      hint: "Codex App Server 就绪，可用于侧栏问答与精读草稿。",
    };
  }
  return {
    id: "codex",
    label: "Codex",
    status: isActive ? "missing" : "optional",
    detail: "未检测到 codex 可执行文件",
    hint: isActive
      ? "当前已选 Codex：请安装 Codex CLI 或在 Zotero 首选项中指定绝对路径。"
      : "未启用 Codex，可按需安装 Codex CLI（npm i -g @openai/codex）。",
  };
}

async function checkAntigravity(
  deps: EnvDiagnosticsDeps,
  activeSystem: ReadingAgentSystem,
  pathDirs: readonly string[],
): Promise<EnvDiagnosticItem> {
  const isActive = activeSystem === "antigravity";
  const explicit = stripQuotes(
    deps.antigravityConfiguredPath() || deps.env("AGY_PATH") || "",
  );
  if (explicit) {
    if (await deps.pathExists(explicit)) {
      return {
        id: "antigravity",
        label: "Antigravity (agy)",
        status: "ready",
        detail: `已配置（${explicit}）`,
        hint: "Antigravity ACP CLI 就绪。",
      };
    }
    return {
      id: "antigravity",
      label: "Antigravity (agy)",
      status: "missing",
      detail: `配置路径不存在（${explicit}）`,
      hint: "请更正下方 Antigravity CLI（agy）路径，或留空自动探测。",
    };
  }

  const home = homeDirFromEnv(deps.env, deps.platform);
  const binName = deps.platform === "windows" ? "agy.exe" : "agy";
  const dirs =
    deps.platform === "windows"
      ? [
          ...pathDirs,
          home ? joinPlatformPath("windows", home, ".local", "bin") : "",
          home ? joinPlatformPath("windows", home, ".antigravity", "bin") : "",
          deps.env("LOCALAPPDATA")
            ? joinPlatformPath(
                "windows",
                deps.env("LOCALAPPDATA")!,
                "Programs",
                "agy",
              )
            : "",
        ]
      : [
          ...pathDirs,
          home ? joinPlatformPath(deps.platform, home, ".local", "bin") : "",
          home
            ? joinPlatformPath(deps.platform, home, ".antigravity", "bin")
            : "",
          home
            ? joinPlatformPath(
                deps.platform,
                home,
                ".gemini",
                "antigravity",
                "bin",
              )
            : "",
          ...(deps.platform === "macos" ? ["/opt/homebrew/bin"] : []),
          "/opt/antigravity/bin",
          "/usr/local/bin",
          "/usr/bin",
        ];

  const found = await findFirstExisting(
    uniqueStrings(buildPathBinaryCandidates(dirs, [binName], deps.platform)),
    deps.pathExists,
  );
  if (found) {
    return {
      id: "antigravity",
      label: "Antigravity (agy)",
      status: "ready",
      detail: `已检测到（${found}）`,
      hint: "Antigravity ACP CLI 就绪。",
    };
  }
  return {
    id: "antigravity",
    label: "Antigravity (agy)",
    status: isActive ? "missing" : "optional",
    detail: "未检测到 agy CLI",
    hint: isActive
      ? "当前已选 Antigravity：请安装独立 agy CLI 并在设置中确认路径（桌面端不含 CLI）。"
      : "可选运行时；如需使用 Antigravity ACP，请安装独立 agy CLI。",
  };
}

async function checkClaudeCode(
  deps: EnvDiagnosticsDeps,
  activeSystem: ReadingAgentSystem,
  pathDirs: readonly string[],
  nvmDirs: readonly string[],
): Promise<EnvDiagnosticItem> {
  const isActive = activeSystem === "claude";
  const mode = deps.claudeBridgeMode();
  if (mode === "custom") {
    const url = deps.claudeBridgeUrl().trim();
    if (/^https?:\/\//i.test(url)) {
      return {
        id: "claude",
        label: "Claude Code",
        status: "ready",
        detail: `自定义桥接（${url}）`,
        hint: "已配置自定义 Claude Code Bridge；使用时请确认该桥接服务在线。",
      };
    }
    return {
      id: "claude",
      label: "Claude Code",
      status: isActive ? "missing" : "optional",
      detail: "自定义桥接地址未配置或格式无效",
      hint: "请在 Zotero 首选项 -> Claude Code 中填写有效的 HTTP/HTTPS 桥接地址。",
    };
  }

  const home = homeDirFromEnv(deps.env, deps.platform);
  const toolDirs =
    deps.platform === "windows"
      ? uniqueStrings([
          ...pathDirs,
          home ? joinPlatformPath("windows", home, ".local", "bin") : "",
          deps.env("APPDATA")
            ? joinPlatformPath("windows", deps.env("APPDATA")!, "npm")
            : home
              ? joinPlatformPath("windows", home, "AppData", "Roaming", "npm")
              : "",
          deps.env("NVM_SYMLINK"),
          deps.env("VOLTA_HOME")
            ? joinPlatformPath("windows", deps.env("VOLTA_HOME")!, "bin")
            : "",
          deps.env("LOCALAPPDATA")
            ? joinPlatformPath(
                "windows",
                deps.env("LOCALAPPDATA")!,
                "Volta",
                "bin",
              )
            : "",
          joinPlatformPath(
            "windows",
            deps.env("ProgramFiles") || "C:\\Program Files",
            "nodejs",
          ),
        ])
      : uniqueStrings([
          ...pathDirs,
          home ? joinPlatformPath(deps.platform, home, ".local", "bin") : "",
          home ? joinPlatformPath(deps.platform, home, ".claude", "local") : "",
          ...uniqueStrings([
            deps.env("NPM_CONFIG_PREFIX"),
            deps.env("npm_config_prefix"),
          ]).map((prefix) => joinPlatformPath(deps.platform, prefix, "bin")),
          ...nvmDirs,
          deps.env("VOLTA_HOME")
            ? joinPlatformPath(deps.platform, deps.env("VOLTA_HOME")!, "bin")
            : "",
          home ? joinPlatformPath(deps.platform, home, ".volta", "bin") : "",
          home ? joinPlatformPath(deps.platform, home, ".asdf", "shims") : "",
          home
            ? joinPlatformPath(deps.platform, home, ".npm-global", "bin")
            : "",
          ...(deps.platform === "macos" ? ["/opt/homebrew/bin"] : []),
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
        ]);

  const cliExplicit = stripQuotes(deps.claudeCliPath());
  const nodeExplicit = stripQuotes(deps.claudeNodePath());
  const cliNames =
    deps.platform === "windows" ? ["claude.exe", "claude.cmd"] : ["claude"];
  const nodeNames = deps.platform === "windows" ? ["node.exe"] : ["node"];

  const cliFound = cliExplicit
    ? (await deps.pathExists(cliExplicit))
      ? cliExplicit
      : undefined
    : await findFirstExisting(
        uniqueStrings(
          buildPathBinaryCandidates(toolDirs, cliNames, deps.platform),
        ),
        deps.pathExists,
      );

  const nodeFound = nodeExplicit
    ? (await deps.pathExists(nodeExplicit))
      ? nodeExplicit
      : undefined
    : await findFirstExisting(
        uniqueStrings(
          buildPathBinaryCandidates(toolDirs, nodeNames, deps.platform),
        ),
        deps.pathExists,
      );

  if (cliFound && nodeFound) {
    return {
      id: "claude",
      label: "Claude Code",
      status: "ready",
      detail: `已检测到 CLI（${cliFound}）与 Node（${nodeFound}）`,
      hint: "托管 Claude Code Bridge 依赖齐备。",
    };
  }

  const brokenExplicit = Boolean(
    (cliExplicit && !cliFound) || (nodeExplicit && !nodeFound),
  );
  const missingParts: string[] = [];
  if (!cliFound) {
    missingParts.push(
      cliExplicit ? `CLI 路径不存在（${cliExplicit}）` : "缺少 claude CLI",
    );
  }
  if (!nodeFound) {
    missingParts.push(
      nodeExplicit ? `Node 路径不存在（${nodeExplicit}）` : "缺少 Node.js",
    );
  }
  return {
    id: "claude",
    label: "Claude Code",
    status: isActive || brokenExplicit ? "missing" : "optional",
    detail: missingParts.join("；"),
    hint:
      isActive || brokenExplicit
        ? "请安装 Node.js 18+ 与 Claude Code CLI，或在 Zotero 首选项 -> Claude Code 中修正路径/切换自定义桥接。"
        : "可选运行时；如需使用 Claude Code，请安装 Claude CLI 与 Node.js 18+。",
  };
}

async function checkPandoc(
  deps: EnvDiagnosticsDeps,
  pathDirs: readonly string[],
): Promise<EnvDiagnosticItem> {
  const configured = stripQuotes(deps.readSetting("pandocPath", ""));
  if (configured) {
    if (await deps.pathExists(configured)) {
      return {
        id: "pandoc",
        label: "Pandoc",
        status: "ready",
        detail: `已配置（${configured}）`,
        hint: "支持导出含公式与动态引文的 Word 精读文档。",
      };
    }
    return {
      id: "pandoc",
      label: "Pandoc",
      status: "missing",
      detail: `配置路径不存在（${configured}）`,
      hint: "请更正下方「Pandoc 可执行文件路径」，否则无法导出 Word。",
    };
  }

  const home = homeDirFromEnv(deps.env, deps.platform);
  const names = deps.platform === "windows" ? ["pandoc.exe"] : ["pandoc"];
  const candidates = uniqueStrings([
    ...buildPathBinaryCandidates(pathDirs, names, deps.platform),
    ...(deps.platform === "windows"
      ? [
          "C:\\Program Files\\Pandoc\\pandoc.exe",
          deps.env("LOCALAPPDATA")
            ? joinPlatformPath(
                "windows",
                deps.env("LOCALAPPDATA")!,
                "Pandoc",
                "pandoc.exe",
              )
            : "",
          home
            ? joinPlatformPath(
                "windows",
                home,
                "AppData",
                "Local",
                "Pandoc",
                "pandoc.exe",
              )
            : "",
        ]
      : [
          ...(deps.platform === "macos" ? ["/opt/homebrew/bin/pandoc"] : []),
          "/usr/local/bin/pandoc",
          "/usr/bin/pandoc",
          home
            ? joinPlatformPath(deps.platform, home, ".local", "bin", "pandoc")
            : "",
          home
            ? joinPlatformPath(deps.platform, home, ".cabal", "bin", "pandoc")
            : "",
        ]),
  ]);

  const found = await findFirstExisting(candidates, deps.pathExists);
  if (found) {
    return {
      id: "pandoc",
      label: "Pandoc",
      status: "optional",
      detail: `检测到本机安装（${found}），但设置未填写`,
      hint: `Word 导出需在下方「Pandoc 可执行文件路径」填入 ${found} 并保存。`,
    };
  }
  return {
    id: "pandoc",
    label: "Pandoc",
    status: "missing",
    detail: "未检测到 Pandoc",
    hint: "如需导出带公式 Word 精读文档，请安装 Pandoc 并在设置中填入路径。",
  };
}

async function checkPython(
  deps: EnvDiagnosticsDeps,
  pathDirs: readonly string[],
): Promise<EnvDiagnosticItem> {
  const configured = stripQuotes(deps.readSetting("pythonPath", ""));
  const hasPathSep = (value: string) =>
    value.includes("/") || value.includes("\\");

  if (configured) {
    if (hasPathSep(configured)) {
      if (await deps.pathExists(configured)) {
        return {
          id: "python",
          label: "Python 3",
          status: "ready",
          detail: `已配置（${configured}）`,
          hint: "Word 导出脚本运行环境就绪。",
        };
      }
      return {
        id: "python",
        label: "Python 3",
        status: "missing",
        detail: `配置路径不存在（${configured}）`,
        hint: "请更正下方「Python 可执行文件路径」，否则无法导出 Word。",
      };
    }
    const resolved = await findFirstExisting(
      uniqueStrings(
        buildPathBinaryCandidates(pathDirs, [configured], deps.platform),
      ),
      deps.pathExists,
    );
    if (resolved) {
      return {
        id: "python",
        label: "Python 3",
        status: "ready",
        detail: `已通过 PATH 检测到（${resolved}）`,
        hint: "Word 导出脚本运行环境就绪。",
      };
    }
    return {
      id: "python",
      label: "Python 3",
      status: "missing",
      detail: `未在 PATH 找到 ${configured}`,
      hint: "请在下方「Python 可执行文件路径」填写完整绝对路径。",
    };
  }

  const names =
    deps.platform === "windows"
      ? ["python.exe", "python3.exe"]
      : ["python3", "python"];
  const localAppData = (deps.env("LOCALAPPDATA") || "").trim();
  const candidates = uniqueStrings([
    ...(deps.platform === "windows" ? [] : ["/usr/bin/python3"]),
    ...buildPathBinaryCandidates(pathDirs, names, deps.platform),
    ...(deps.platform === "windows"
      ? [
          localAppData
            ? joinPlatformPath(
                "windows",
                localAppData,
                "Microsoft",
                "WindowsApps",
                "python.exe",
              )
            : "",
          "C:\\Python312\\python.exe",
          "C:\\Python311\\python.exe",
        ]
      : [
          ...(deps.platform === "macos" ? ["/opt/homebrew/bin/python3"] : []),
          "/usr/local/bin/python3",
        ]),
  ]);

  const found = await findFirstExisting(candidates, deps.pathExists);
  if (found) {
    return {
      id: "python",
      label: "Python 3",
      status: "ready",
      detail: `已检测到（${found}）`,
      hint: "Word 导出脚本运行环境就绪。",
    };
  }
  return {
    id: "python",
    label: "Python 3",
    status: "missing",
    detail: "未检测到 Python 3",
    hint: "如需导出 Word 精读文档，请安装 Python 3 并在设置中指定可执行文件路径。",
  };
}

async function checkHeadlessBrowser(
  deps: EnvDiagnosticsDeps,
): Promise<EnvDiagnosticItem> {
  const configured = stripQuotes(deps.readSetting("pdfPrintBrowserPath", ""));
  if (configured) {
    if (await deps.pathExists(configured)) {
      return {
        id: "browser",
        label: "无头浏览器",
        status: "ready",
        detail: `已配置（${configured}）`,
        hint: "可导出阅读排版译文 PDF。",
      };
    }
    return {
      id: "browser",
      label: "无头浏览器",
      status: "missing",
      detail: `配置路径不存在（${configured}）`,
      hint: "请修正「导出 PDF 无头浏览器路径」，或留空自动探测 Chrome/Edge/Chromium。",
    };
  }

  const candidates = buildHeadlessBrowserCandidates(
    deps.platform,
    "",
    deps.env,
  );
  const found = await findFirstExisting(candidates, deps.pathExists);
  if (found) {
    return {
      id: "browser",
      label: "无头浏览器",
      status: "ready",
      detail: `已检测到（${found}）`,
      hint: "可导出阅读排版译文 PDF。",
    };
  }
  return {
    id: "browser",
    label: "无头浏览器",
    status: "missing",
    detail: "未检测到 Chrome / Edge / Chromium",
    hint: "如需导出阅读版译文 PDF，请安装 Chrome/Chromium/Edge 或在设置中指定路径。",
  };
}

async function checkPdf2zh(
  deps: EnvDiagnosticsDeps,
  probeNetwork: boolean,
): Promise<EnvDiagnosticItem> {
  const rawServer = String(deps.readPdf2zh("new_serverip", "") || "").trim();
  const effectiveUrl = (rawServer || "http://localhost:8890").replace(
    /\/+$/,
    "",
  );
  const engine = String(deps.readPdf2zh("engine", "pdf2zh_next") || "");
  const service = String(
    deps.readPdf2zh(engine === "pdf2zh" ? "service" : "next_service", "") || "",
  ).trim();
  const hasAI = deps.hasActivePdf2zhAI();
  const configured = Boolean(rawServer || service || hasAI);

  if (!LOOPBACK_URL_RE.test(effectiveUrl)) {
    return {
      id: "pdf2zh",
      label: "PDF2zh",
      status: "missing",
      detail: `非本机回环地址（${effectiveUrl}）`,
      hint: "工作区仅连接本机 localhost / 127.0.0.1 的 PDF2zh 服务，请调整 PDF2zh 服务地址。",
    };
  }

  if (probeNetwork) {
    const probe = await deps.probeLoopbackHealth(
      `${effectiveUrl}/health`,
      PDF2ZH_HEALTH_TIMEOUT_MS,
    );
    if (probe.ok) {
      return {
        id: "pdf2zh",
        label: "PDF2zh",
        status: "ready",
        detail: `本机服务在线（${effectiveUrl}${service ? ` · ${service}` : ""}）`,
        hint: "可直接生成按原文排版的 PDF2zh 译文 PDF。",
      };
    }
    return {
      id: "pdf2zh",
      label: "PDF2zh",
      status: "optional",
      detail: `本机服务未响应（${effectiveUrl}）`,
      hint: "仅生成「按原文排版」译文 PDF 时需要；请按需启动本机 PDF2zh 服务后再检测。",
    };
  }

  if (configured) {
    return {
      id: "pdf2zh",
      label: "PDF2zh",
      status: "optional",
      detail: `已配置（${effectiveUrl}${service ? ` · ${service}` : ""}，未探测连接）`,
      hint: "点击「重新检测」可探测本机 PDF2zh /health 状态；仅按原文排版译文 PDF 需要。",
    };
  }
  return {
    id: "pdf2zh",
    label: "PDF2zh",
    status: "optional",
    detail: "未配置（按需可选）",
    hint: "可选功能；安装并启动本机 PDF2zh 服务（默认 http://localhost:8890）后点击「重新检测」。",
  };
}

/**
 * Pure read-only local diagnostics for Reading Workspace dependencies.
 * Never triggers paid API calls and makes zero network requests unless
 * `probeNetwork: true` is explicitly passed (loopback PDF2zh `/health` only).
 */
export async function collectEnvironmentDiagnostics(
  options: EnvDiagnosticsOptions = {},
): Promise<EnvDiagnosticItem[]> {
  const deps: EnvDiagnosticsDeps = {
    ...createDefaultDeps(),
    ...options.deps,
  };
  const probeNetwork = options.probeNetwork === true;
  const activeSystem = deps.activeAgentSystem();
  const pathDirs = splitPathDirs(deps.env, deps.platform);
  const home = homeDirFromEnv(deps.env, deps.platform);
  const nvmDirs = await listNvmBinDirs(deps, home);

  return Promise.all([
    checkCodex(deps, activeSystem, pathDirs, nvmDirs),
    checkAntigravity(deps, activeSystem, pathDirs),
    checkClaudeCode(deps, activeSystem, pathDirs, nvmDirs),
    checkPandoc(deps, pathDirs),
    checkPython(deps, pathDirs),
    checkHeadlessBrowser(deps),
    checkPdf2zh(deps, probeNetwork),
  ]);
}
