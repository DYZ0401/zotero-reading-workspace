import { config } from "../../package.json";
import {
  getAntigravityBinaryPathPref,
  getAntigravityRuntimeModelPref,
  getAntigravityThoughtLevelPref,
  getClaudeRuntimeModelPref,
  getCodexRuntimeModelPref,
  getOrStartAgyClient,
  setAntigravityBinaryPathPref,
  setAntigravityRuntimeModelPref,
  setAntigravityThoughtLevelPref,
  setClaudeRuntimeModelPref,
  setCodexRuntimeModelPref,
} from "./host/agentHost";
import {
  loadAntigravityPickerModelCatalog,
  loadCodexAppServerModelCatalog,
  prepareAgyPickerLaunchOptions,
} from "./host/panelHost";
import { formatReadingAgentError } from "./agentBridge";
import {
  getIOUtils,
  isAbsoluteLocalPath,
  openPluginPreferencesTab,
} from "./host/fsHost";
import { html, kbdHint } from "./dom";
import {
  collectEnvironmentDiagnostics,
  type EnvDiagnosticItem,
} from "./envDiagnostics";
import {
  READING_FEATURE_DEFS,
  READING_FEATURE_GROUPS,
  applyFeaturePreset,
  getAllFeatureFlags,
  getReadingAgentSystem,
  setFeatureEnabled,
  setReadingAgentSystem,
  type ReadingAgentSystem,
} from "./featureFlags";
import { activePDF2zhAI } from "./peerConfig";
import { getSetting, setSetting } from "./providers";
import { articleEngineLabel } from "./readingTranslation";
import { cleanWorkspaceCache, inspectWorkspaceCache } from "./store";

function formatBytesMB(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function collectActiveItemKeys(libraryID: number): Promise<Set<string>> {
  const keys = new Set<string>();
  try {
    const items = (await Zotero.Items.getAll(
      libraryID,
      false,
      false,
      false,
    )) as Zotero.Item[];
    for (const item of items) {
      if (!item.deleted && item.key) keys.add(item.key);
    }
  } catch {
    /* ignore */
  }
  return keys;
}

export interface SettingsViewContext {
  doc: Document;
  content: HTMLElement;
  attachment: Zotero.Item;
  closed: () => boolean;
  say: (message: string, error?: boolean) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
  reloadDocument: (forceMineru: boolean) => Promise<void>;
  applyCodexDefaults: () => void;
  switchAgentSystem: (system: ReadingAgentSystem) => Promise<void>;
  exportPortable?: () => Promise<void>;
  importPortable?: () => Promise<void>;
  refreshWorkspace: () => void;
}

export function renderSettingsView(ctx: SettingsViewContext): void {
  const { doc, content, attachment } = ctx;
  const form = html(doc, "div", undefined, "rw-form");

  // 0. Local Environment Diagnostics Strip (read-only, zero network on open)
  const envSection = html(doc, "section", undefined, "rw-env-bar");
  const envHead = html(doc, "div", undefined, "rw-env-bar-head");
  const envTitle = html(doc, "strong", "本机环境自检");
  const envSummary = html(doc, "span", "检测中…", "rw-env-bar-summary");
  const envChips = html(doc, "div", undefined, "rw-env-chips");
  let envCheckSeq = 0;

  const renderEnvItems = (
    items: readonly EnvDiagnosticItem[],
    probedNetwork: boolean,
  ) => {
    envChips.replaceChildren();
    let readyCount = 0;
    let missingCount = 0;
    for (const item of items) {
      if (item.status === "ready") readyCount++;
      else if (item.status === "missing") missingCount++;
      const chip = html(doc, "span", undefined, "rw-env-chip");
      chip.dataset.envId = item.id;
      chip.dataset.envStatus = item.status;
      chip.title = `${item.label}：${item.detail}\n建议：${item.hint}`;
      const dot = html(doc, "span", undefined, "rw-env-dot");
      dot.setAttribute("aria-hidden", "true");
      chip.append(dot, html(doc, "span", item.label, "rw-env-chip-label"));
      chip.addEventListener("click", () => {
        ctx.say(
          `${item.label}：${item.detail}（${item.hint}）`,
          item.status === "missing",
        );
      });
      envChips.append(chip);
    }
    const parts = [`就绪 ${readyCount}/${items.length}`];
    if (missingCount > 0) parts.push(`缺失 ${missingCount}`);
    if (probedNetwork) parts.push("已探测本机服务");
    envSummary.textContent = parts.join(" · ");
  };

  const recheckBtn = ctx.button("重新检测", () => runEnvDiagnostics(true));
  recheckBtn.className = "rw-env-recheck";
  recheckBtn.title = "重新检查本机工具路径，并探测本机 PDF2zh 回环服务状态";

  const runEnvDiagnostics = async (probeNetwork: boolean) => {
    const seq = ++envCheckSeq;
    recheckBtn.disabled = true;
    envSummary.textContent = probeNetwork ? "正在检测与探测…" : "检测中…";
    try {
      const items = await collectEnvironmentDiagnostics({ probeNetwork });
      if (seq !== envCheckSeq || ctx.closed() || !envSection.isConnected) {
        return;
      }
      renderEnvItems(items, probeNetwork);
    } catch {
      if (seq === envCheckSeq && !ctx.closed() && envSection.isConnected) {
        envSummary.textContent = "自检失败";
      }
    } finally {
      if (seq === envCheckSeq && envSection.isConnected) {
        recheckBtn.disabled = false;
      }
    }
  };

  envHead.append(envTitle, envSummary, recheckBtn);
  const cacheDetails = html(doc, "details", undefined, "rw-cache-ops");
  const cacheSummary = html(doc, "summary", "本地缓存统计与清理");
  const cacheStatsText = html(doc, "p", "展开后计算本地工作区缓存占用。");
  const cacheActions = html(doc, "div", undefined, "rw-actions");
  const currentLibraryURI = () =>
    (Zotero.URI as any)?.getLibraryURI?.(attachment.libraryID) as
      | string
      | undefined;
  const refreshCacheStats = async () => {
    const keys = await collectActiveItemKeys(attachment.libraryID);
    const stats = await inspectWorkspaceCache(
      keys,
      undefined,
      currentLibraryURI(),
    );
    if (ctx.closed() || !cacheStatsText.isConnected) return;
    cacheStatsText.textContent = `共 ${stats.totalFiles} 个文件（${formatBytesMB(stats.totalBytes)}）· 临时导出 ${stats.exportFiles} 个（${formatBytesMB(stats.exportBytes)}）· 可清理孤立缓存 ${stats.orphanFiles} 个（${formatBytesMB(stats.orphanBytes)}）`;
  };
  cacheActions.append(
    ctx.button("清理临时导出", async () => {
      const res = await cleanWorkspaceCache("exports");
      await refreshCacheStats();
      ctx.say(
        `已清理 ${res.removedFiles} 个临时导出文件，释放 ${formatBytesMB(res.freedBytes)}。`,
      );
    }),
    ctx.button("清理孤立缓存", async () => {
      const keys = await collectActiveItemKeys(attachment.libraryID);
      const res = await cleanWorkspaceCache(
        "orphans",
        keys,
        undefined,
        currentLibraryURI(),
      );
      await refreshCacheStats();
      ctx.say(
        `已清理 ${res.removedFiles} 个孤立缓存文件，释放 ${formatBytesMB(res.freedBytes)}。`,
      );
    }),
  );
  cacheDetails.append(cacheSummary, cacheStatsText, cacheActions);
  cacheDetails.addEventListener("toggle", () => {
    if (cacheDetails.open) void refreshCacheStats();
  });
  envSection.append(envHead, envChips, cacheDetails);
  form.append(envSection);

  // 1. Feature Switches (all default true, live update)
  const flagsBox = html(doc, "section", undefined, "rw-form rw-feature-flags");
  flagsBox.append(html(doc, "h3", "阅读工作区功能开关（默认全开）"));
  const presetRow = html(doc, "div", undefined, "rw-actions");
  presetRow.append(
    ctx.button("全部开启（默认）", () => {
      applyFeaturePreset("all");
      ctx.say("已恢复全部功能开启。");
      ctx.refreshWorkspace();
    }),
    ctx.button("仅保留核心功能", () => {
      applyFeaturePreset("core");
      ctx.say("已切换为仅核心双语与标注模式。");
      ctx.refreshWorkspace();
    }),
    ctx.button("在 Zotero 首选项中打开", () => {
      openPluginPreferencesTab(
        `${config.addonRef}-preferences`,
        "reading-workspace",
      );
    }),
  );
  flagsBox.append(presetRow);

  const currentFlags = getAllFeatureFlags();
  for (const group of READING_FEATURE_GROUPS) {
    const details = html(doc, "details", undefined, "rw-feature-group");
    details.open = group.id === "reading" || group.id === "research";
    details.append(html(doc, "summary", group.label));
    for (const def of READING_FEATURE_DEFS.filter(
      (d) => d.group === group.id,
    )) {
      const row = html(doc, "label", undefined, "rw-feature-toggle");
      row.title = def.description;
      const checkbox = html(doc, "input") as HTMLInputElement;
      checkbox.type = "checkbox";
      checkbox.checked = currentFlags[def.key];
      checkbox.dataset.featureKey = def.key;
      checkbox.addEventListener("change", () => {
        setFeatureEnabled(def.key, checkbox.checked);
        ctx.say(`${def.label} 已${checkbox.checked ? "开启" : "关闭"}`);
      });
      const textWrap = html(doc, "span", undefined, "rw-feature-toggle-text");
      textWrap.append(
        html(doc, "strong", def.label),
        html(doc, "small", def.description),
      );
      row.append(checkbox, textWrap);
      details.append(row);
    }
    flagsBox.append(details);
  }
  form.append(flagsBox);

  // 2. AI Agent Runtime & Defaults
  const readModelFor = (system: ReadingAgentSystem): string => {
    if (system === "antigravity") return getAntigravityRuntimeModelPref();
    if (system === "claude") return getClaudeRuntimeModelPref();
    return getCodexRuntimeModelPref();
  };
  const writeModelFor = (system: ReadingAgentSystem, value: string): void => {
    if (system === "antigravity") setAntigravityRuntimeModelPref(value);
    else if (system === "claude") setClaudeRuntimeModelPref(value);
    else setCodexRuntimeModelPref(value);
  };

  const ai = html(doc, "section", undefined, "rw-form rw-ai-defaults");
  ai.append(html(doc, "h3", "AI 问答默认设置"));
  const runtimeLabel = html(doc, "label", "工作区 Agent 运行时");
  const runtimeSelect = html(doc, "select") as HTMLSelectElement;
  for (const [value, label] of [
    ["codex", "Codex（本机 App Server）"],
    ["antigravity", "Antigravity（本机 ACP）"],
    ["claude", "Claude Code（本机桥接）"],
  ] as const) {
    const opt = html(doc, "option", label);
    opt.value = value;
    runtimeSelect.append(opt);
  }
  runtimeSelect.value = getReadingAgentSystem();
  runtimeLabel.append(runtimeSelect);

  const projectLabel = html(doc, "label", "默认项目目录（Agent 工作目录）");
  const project = html(doc, "input");
  project.id = "rw-agent-project";
  project.value = getSetting("agentProjectRoot", getSetting("vaultRoot"));
  project.autocomplete = "off";
  projectLabel.append(project);

  const modelLabel = html(doc, "label", "默认问答模型");
  const model = html(doc, "input");
  model.id = "rw-agent-model";
  model.value = readModelFor(runtimeSelect.value as ReadingAgentSystem);
  model.placeholder = "留空使用已登录 Agent 的默认模型";
  const choicesID = `rw-agent-model-options-${attachment.libraryID}-${attachment.key}`;
  model.setAttribute("list", choicesID);
  const choices = html(doc, "datalist");
  choices.id = choicesID;
  modelLabel.append(model);

  const antigravityBox = html(doc, "div", undefined, "rw-antigravity-config");
  const agyPathLabel = html(
    doc,
    "label",
    "Antigravity CLI（agy）路径（留空自动探测）",
  );
  const agyPathInput = html(doc, "input");
  agyPathInput.id = "rw-antigravity-path";
  agyPathInput.value = getAntigravityBinaryPathPref();
  agyPathInput.placeholder = "~/.local/bin/agy";
  agyPathInput.autocomplete = "off";
  agyPathLabel.append(agyPathInput);

  const thoughtLabel = html(doc, "label", "Antigravity 思考强度");
  const thoughtSelect = html(doc, "select") as HTMLSelectElement;
  thoughtSelect.id = "rw-antigravity-thought";
  for (const [value, label] of [
    ["", "默认（跟随 agy 设置）"],
    ["low", "低（Low，快速响应）"],
    ["medium", "中（Medium）"],
    ["high", "高（High）"],
  ] as const) {
    const opt = html(doc, "option", label);
    opt.value = value;
    thoughtSelect.append(opt);
  }
  thoughtSelect.value = getAntigravityThoughtLevelPref();
  thoughtLabel.append(thoughtSelect);
  antigravityBox.append(
    agyPathLabel,
    thoughtLabel,
    html(
      doc,
      "p",
      "Antigravity ACP 需要独立的命令行工具 agy（桌面版 Antigravity 不含 agy CLI；Linux 可在终端运行 curl -fsSL https://antigravity.google/cli/install.sh | bash 安装）。",
    ),
  );
  const syncRuntimeUi = () => {
    antigravityBox.style.display =
      runtimeSelect.value === "antigravity" ? "" : "none";
  };
  syncRuntimeUi();

  runtimeSelect.addEventListener("change", () => {
    const next = runtimeSelect.value as ReadingAgentSystem;
    setReadingAgentSystem(next);
    model.value = readModelFor(next);
    choices.replaceChildren();
    syncRuntimeUi();
    void ctx
      .switchAgentSystem(next)
      .catch((err) =>
        ctx.say(formatReadingAgentError(err, next).message, true),
      );
  });

  const aiActions = html(doc, "div", undefined, "rw-actions");
  aiActions.append(
    ctx.button("读取可用模型", async () => {
      const sys = runtimeSelect.value as ReadingAgentSystem;
      if (sys === "antigravity") {
        setAntigravityBinaryPathPref(agyPathInput.value.trim());
        ctx.say("正在读取本机 Antigravity (agy) 的模型列表…");
        try {
          const catalog = await loadAntigravityPickerModelCatalog(true);
          if (!model.isConnected || ctx.closed()) return;
          choices.replaceChildren(
            ...catalog.models.map((entry) => {
              const option = html(
                doc,
                "option",
                entry.name +
                  (entry.id === catalog.defaultModel
                    ? "（Antigravity 默认）"
                    : ""),
              );
              option.value = entry.id;
              return option;
            }),
          );
          ctx.say(
            `已读取 ${catalog.models.length} 个 Antigravity 可用模型，可在默认问答模型中选择。`,
          );
        } catch (error) {
          throw formatReadingAgentError(error, "antigravity");
        }
        return;
      }
      if (sys === "claude") {
        ctx.say("Claude Code 可留空使用默认模型，或直接输入模型 ID。");
        return;
      }
      ctx.say("正在读取本机 Codex 的模型列表…");
      const catalog = await loadCodexAppServerModelCatalog({});
      if (!model.isConnected || ctx.closed()) return;
      choices.replaceChildren(
        ...catalog.models.map((entry) => {
          const option = html(
            doc,
            "option",
            entry.displayName + (entry.isDefault ? "（Codex 默认）" : ""),
          );
          option.value = entry.model;
          return option;
        }),
      );
      ctx.say(
        `已读取 ${catalog.models.length} 个可用模型，可在默认问答模型中选择。`,
      );
    }),
    ctx.button("测试 Agent 连接", async () => {
      const sys = runtimeSelect.value as ReadingAgentSystem;
      if (sys === "antigravity") {
        const agyPath = agyPathInput.value.trim();
        if (agyPath) {
          if (!isAbsoluteLocalPath(agyPath))
            throw new Error("Antigravity CLI (agy) 路径请填写完整绝对路径。");
          const stat = await getIOUtils()?.stat?.(agyPath);
          if (!stat || stat.type === "directory")
            throw new Error("指定的 agy 可执行文件不存在。");
        }
        setAntigravityBinaryPathPref(agyPath);
        ctx.say("正在测试 Antigravity (agy acp) 连接…");
        try {
          const launch = await prepareAgyPickerLaunchOptions();
          const client = await getOrStartAgyClient(launch);
          const version = client.getInitializeResult().agentInfo?.version;
          const catalog = await loadAntigravityPickerModelCatalog(true);
          ctx.say(
            `Antigravity 已连接并已登录（agy ${version || "unknown"}，${catalog.models.length} 个可用模型）。`,
          );
        } catch (error) {
          throw formatReadingAgentError(error, "antigravity");
        }
        return;
      }
      if (sys === "claude") {
        ctx.say(
          "Claude Code 运行时与路径可在 Zotero 首选项 -> LLM for Zotero 中测试与配置。",
        );
        return;
      }
      ctx.say("正在测试 Codex App Server 连接…");
      const catalog = await loadCodexAppServerModelCatalog({});
      ctx.say(`Codex 已连接（${catalog.models.length} 个可用模型）。`);
    }),
    ctx.button("保存问答默认设置", async () => {
      const sys = runtimeSelect.value as ReadingAgentSystem;
      const path = project.value.trim();
      if (path) {
        if (!isAbsoluteLocalPath(path))
          throw new Error("项目目录请填写完整路径。");
        const stat = await getIOUtils()?.stat?.(path);
        if (stat?.type !== "directory")
          throw new Error("项目目录不存在或不是文件夹，请重新选择。");
      }
      if (sys === "antigravity") {
        const agyPath = agyPathInput.value.trim();
        if (agyPath) {
          if (!isAbsoluteLocalPath(agyPath))
            throw new Error("Antigravity CLI (agy) 路径请填写完整绝对路径。");
          const stat = await getIOUtils()?.stat?.(agyPath);
          if (!stat || stat.type === "directory")
            throw new Error("指定的 agy 可执行文件不存在。");
        }
        setAntigravityBinaryPathPref(agyPath);
        setAntigravityThoughtLevelPref(thoughtSelect.value);
      }
      setSetting("agentProjectRoot", path);
      writeModelFor(sys, model.value.trim());
      ctx.applyCodexDefaults();
      ctx.say("问答默认设置已保存，从下一轮起生效。");
    }),
  );

  ai.append(
    runtimeLabel,
    projectLabel,
    modelLabel,
    choices,
    antigravityBox,
    html(
      doc,
      "p",
      "默认项目和模型从下一轮问答起生效；侧栏问答与「生成精读草稿」运行在当前论文会话（保留原图提取能力），速览、符号表、对比矩阵、论断核验与精译在独立只读临时任务中运行，不污染对话记录。",
    ),
    aiActions,
  );

  // 3. Translation & Export Settings
  form.append(ai, html(doc, "h3", "翻译与导出设置"));
  const provider = html(doc, "select");
  for (const [id, label] of [
    ["inherit", "跟随 PDF2zh"],
    ["google", "Google"],
    ["bing", "Bing"],
    ["deepseek", "DeepSeek"],
    ["custom", "OpenAI 兼容服务"],
  ]) {
    const option = html(doc, "option", label);
    option.value = id;
    provider.append(option);
  }
  provider.value = getSetting("translationService", "inherit");
  form.append(
    html(doc, "label", "翻译服务"),
    provider,
    html(doc, "p", `当前：${articleEngineLabel()}`),
  );
  const fields: Array<[string, string, string, string]> = [
    ["apiBase", "AI 服务地址", "https://api.deepseek.com", "url"],
    ["model", "翻译模型", "deepseek-flash", "text"],
    ["apiKey", "翻译 API Key", "", "password"],
    ["translationTokenLimit", "单篇 token 上限（0 表示不限制）", "0", "number"],
    ["pandocPath", "Pandoc 可执行文件路径", "", "text"],
    [
      "pdfPrintBrowserPath",
      "导出 PDF 无头浏览器路径（留空自动探测）",
      "",
      "text",
    ],
    [
      "selectionAskPrompt",
      "默认选文提问模板（可选，留空使用内置中文默认）",
      "",
      "text",
    ],
    [
      "draftCustomSections",
      "自定义精读栏目（可选，顿号/逗号分隔，留空沿用标准 11 栏或模板）",
      "",
      "text",
    ],
    [
      "draftExtraPrompt",
      "精读草稿附加要求（可选，留空仅用内置标准规范）",
      "",
      "text",
    ],
    [
      "wordTemplatePath",
      "Word 模板路径（可留空，复用正式笔记版式）",
      "",
      "text",
    ],
    ["wordReferenceKey", "参考 Word 附件 key（当前文库）", "", "text"],
    [
      "citationStyle",
      "Zotero 引文样式",
      "http://www.zotero.org/styles/ieee",
      "text",
    ],
    [
      "pythonPath",
      "Python 可执行文件路径",
      Zotero.isWin ? "python.exe" : "/usr/bin/python3",
      "text",
    ],
  ];
  const inputs = new Map<string, HTMLInputElement>();
  for (const [key, label, fallback, type] of fields) {
    const l = html(doc, "label", label);
    const input = html(doc, "input");
    input.type = type;
    input.value = getSetting(key, fallback);
    input.autocomplete = "off";
    l.append(input);
    form.append(l);
    inputs.set(key, input);
  }

  const tools = html(doc, "details");
  const summary = html(doc, "summary", "图文内容");
  tools.append(
    summary,
    ctx.button("重新读取正文", () => ctx.reloadDocument(false)),
    ctx.button("使用 MinerU 解析", () => ctx.reloadDocument(true)),
  );
  form.append(tools);
  form.append(
    ctx.button("沿用 PDF2zh 的 AI 配置", () => {
      const current = activePDF2zhAI();
      if (!current) {
        ctx.say("PDF2zh 中没有已启用的 AI 服务配置。", true);
        return;
      }
      provider.value = "custom";
      inputs.get("apiBase")!.value = current.apiBase;
      inputs.get("model")!.value = current.model;
      inputs.get("apiKey")!.value = current.apiKey;
      ctx.say("已填入现有配置，保存后用于段落和划词翻译。");
    }),
    ctx.button("保存设置", () => {
      setSetting("translationService", provider.value);
      for (const [key, input] of inputs) setSetting(key, input.value.trim());
      ctx.say("设置已保存。切换 Agent 运行时或功能开关立即生效。");
    }),
  );

  // 4. Portable Config Export / Import
  if (ctx.exportPortable || ctx.importPortable) {
    const portBox = html(doc, "section", undefined, "rw-form");
    portBox.append(html(doc, "h3", "迁移与备份（不含密钥）"));
    const portActions = html(doc, "div", undefined, "rw-actions");
    if (ctx.exportPortable) {
      portActions.append(ctx.button("导出便携配置 JSON", ctx.exportPortable));
    }
    if (ctx.importPortable) {
      portActions.append(ctx.button("导入便携配置 JSON", ctx.importPortable));
    }
    portBox.append(portActions);
    form.append(portBox);
  }

  const shortcutBox = html(doc, "details", undefined, "rw-feature-group");
  shortcutBox.append(html(doc, "summary", "快捷键速查"));
  const shortcuts: ReadonlyArray<[string, string]> = [
    ["Ctrl/Cmd+Shift+F", "在译文与原文中查找"],
    ["Alt+S", "打开/关闭公式符号表"],
    ["Alt+C", "开启/取消 PDF 区域框选提问"],
    ["Alt+← / Alt+→", "在长文跳转历史中返回 / 前进"],
    ["Alt+[ / Alt+]", "切换项目阅读队列上一篇 / 下一篇"],
    ["Esc", "关闭当前菜单、查找栏、速览栏或抽屉"],
  ];
  for (const [keys, desc] of shortcuts) {
    const row = html(doc, "p");
    row.append(kbdHint(doc, keys), doc.createTextNode(` ${desc}`));
    shortcutBox.append(row);
  }
  form.append(shortcutBox);

  form.append(
    html(
      doc,
      "p",
      "图文翻译跟随所选服务；切换服务只影响后续任务。版式译文 PDF 在“更多”中单独生成。",
    ),
  );
  content.append(form);
  void runEnvDiagnostics(false);
}
