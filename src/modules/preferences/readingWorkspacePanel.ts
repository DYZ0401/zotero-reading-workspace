import { config } from "../../../package.json";
import {
  READING_FEATURE_DEFS,
  READING_FEATURE_GROUPS,
  applyFeaturePreset,
  exportPortablePreferences,
  getAllFeatureFlags,
  getReadingAgentSystem,
  importPortablePreferences,
  setFeatureEnabled,
  setReadingAgentSystem,
  subscribeFeatureFlags,
  type ReadingAgentSystem,
  type ReadingFeatureKey,
} from "../../shared/readingWorkspaceFeatures";
import { HTML_NS } from "../../utils/domHelpers";
import { getZoteroPrefs, prefKey } from "../../utils/pluginPrefs";

function h<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text?: string,
  style?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElementNS(HTML_NS, tag) as HTMLElementTagNameMap[K];
  if (text !== undefined) node.textContent = text;
  if (style) node.setAttribute("style", style);
  return node;
}

function readRwPref(subkey: string, fallback = ""): string {
  const val = getZoteroPrefs()?.get?.(
    prefKey(`readingWorkspace.${subkey}`),
    true,
  );
  return val === undefined || val === null || val === ""
    ? fallback
    : String(val);
}

function writeRwPref(subkey: string, value: string): void {
  getZoteroPrefs()?.set?.(prefKey(`readingWorkspace.${subkey}`), value, true);
}

export function registerReadingWorkspacePreferencePanel(win: Window): void {
  const doc = win.document;
  const root = doc.querySelector(
    `#${config.addonRef}-reading-workspace-root`,
  ) as HTMLElement | null;
  if (!root) return;

  let disposed = false;
  const checkboxes = new Map<ReadingFeatureKey, HTMLInputElement>();
  const textInputs = new Map<string, HTMLInputElement>();
  let statusNode: HTMLElement | null = null;
  let agentSelect: HTMLSelectElement | null = null;

  const setStatus = (msg: string, isError = false) => {
    if (!statusNode) return;
    statusNode.textContent = msg;
    statusNode.style.color = isError ? "#dc2626" : "var(--fill-secondary,#666)";
  };

  const syncFromPrefs = () => {
    if (disposed) return;
    const flags = getAllFeatureFlags();
    for (const [key, input] of checkboxes) {
      input.checked = Boolean(flags[key]);
    }
    if (agentSelect) agentSelect.value = getReadingAgentSystem();
    for (const [subkey, input] of textInputs) {
      input.value = readRwPref(subkey);
    }
  };

  const render = () => {
    root.replaceChildren();
    checkboxes.clear();
    textInputs.clear();

    const header = h(
      doc,
      "div",
      undefined,
      "display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:1px solid var(--fill-quinary,#d4d8dd);border-radius:8px;background:color-mix(in srgb,currentColor 3%,Field)",
    );
    header.append(
      h(
        doc,
        "div",
        "阅读工作区功能模块开关（默认全开）",
        "font-size:13px;font-weight:700",
      ),
      h(
        doc,
        "div",
        "可按需手动开启或关闭任意模块，修改会立即同步到已打开或新建的阅读工作区。",
        "font-size:11.5px;color:var(--fill-secondary,#666)",
      ),
    );

    const actions = h(
      doc,
      "div",
      undefined,
      "display:flex;flex-wrap:wrap;gap:8px;margin-top:4px;align-items:center",
    );
    const makeBtn = (label: string, onClick: () => void | Promise<void>) => {
      const btn = h(
        doc,
        "button",
        label,
        "padding:4px 10px;font-size:11.5px;border-radius:6px;border:1px solid var(--fill-quinary,#c8ccd2);background:Field;color:FieldText;cursor:pointer",
      );
      btn.type = "button";
      btn.addEventListener("click", () => {
        Promise.resolve(onClick()).catch((err) =>
          setStatus(err instanceof Error ? err.message : String(err), true),
        );
      });
      return btn;
    };

    actions.append(
      makeBtn("全部开启（默认）", () => {
        applyFeaturePreset("all");
        syncFromPrefs();
        setStatus("已启用全部 16 个工作区功能模块。");
      }),
      makeBtn("仅保留核心阅读", () => {
        applyFeaturePreset("core");
        syncFromPrefs();
        setStatus(
          "已切换为精简核心模式（双语阅读/原文PDF/联动标注/即时翻译/Markdown公式）。",
        );
      }),
      makeBtn("导出配置包", async () => {
        const payload = JSON.stringify(
          {
            schema: 1,
            exportedAt: new Date().toISOString(),
            ...exportPortablePreferences(),
          },
          null,
          2,
        );
        const fp = new (win as any).Zotero.FilePicker() as any;
        fp.init(win, "导出阅读工作区配置", fp.modeSave);
        fp.appendFilter("JSON", "*.json");
        fp.defaultString = "reading-workspace-config.json";
        const rv = await fp.show();
        if (rv === fp.returnOK || rv === fp.returnReplace) {
          await (win as any).Zotero.File.putContentsAsync(fp.file, payload);
          setStatus(`已导出便携配置到 ${fp.file}`);
        }
      }),
      makeBtn("导入配置包", async () => {
        const fp = new (win as any).Zotero.FilePicker() as any;
        fp.init(win, "导入阅读工作区配置", fp.modeOpen);
        fp.appendFilter("JSON", "*.json");
        const rv = await fp.show();
        if (rv === fp.returnOK) {
          const text = await (win as any).Zotero.File.getContentsAsync(fp.file);
          const parsed = JSON.parse(String(text || "{}"));
          const res = importPortablePreferences(parsed);
          render();
          setStatus(
            `已导入 ${res.appliedFeatures} 个功能开关与 ${res.appliedSettings} 项偏好设置。`,
          );
        }
      }),
    );
    statusNode = h(doc, "div", "", "font-size:11.5px;min-height:16px");
    header.append(actions, statusNode);
    root.append(header);

    // Feature groups
    for (const group of READING_FEATURE_GROUPS) {
      const box = h(
        doc,
        "div",
        undefined,
        "display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--fill-quinary,#d4d8dd);border-radius:8px",
      );
      box.append(
        h(
          doc,
          "div",
          group.label,
          "font-size:12px;font-weight:700;color:var(--fill-secondary,#555)",
        ),
      );
      const defs = READING_FEATURE_DEFS.filter((d) => d.group === group.id);
      for (const def of defs) {
        const row = h(
          doc,
          "label",
          undefined,
          "display:flex;align-items:flex-start;gap:8px;cursor:pointer;padding:4px 2px",
        );
        const input = h(
          doc,
          "input",
          undefined,
          "margin-top:2px;flex:0 0 auto",
        );
        input.type = "checkbox";
        input.dataset.rwFeature = def.key;
        input.checked = Boolean(getAllFeatureFlags()[def.key]);
        input.addEventListener("change", () => {
          setFeatureEnabled(def.key, input.checked);
          setStatus(`已${input.checked ? "开启" : "关闭"}「${def.label}」。`);
        });
        checkboxes.set(def.key, input);
        const meta = h(
          doc,
          "div",
          undefined,
          "display:flex;flex-direction:column;gap:2px",
        );
        meta.append(
          h(doc, "span", def.label, "font-size:12px;font-weight:600"),
          h(
            doc,
            "span",
            def.description,
            "font-size:11px;color:var(--fill-secondary,#666)",
          ),
        );
        row.append(input, meta);
        box.append(row);
      }
      root.append(box);
    }

    // Runtime & Paths card
    const runtimeBox = h(
      doc,
      "div",
      undefined,
      "display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--fill-quinary,#d4d8dd);border-radius:8px",
    );
    runtimeBox.append(
      h(
        doc,
        "div",
        "默认问答 Agent 与跨平台工具路径",
        "font-size:12px;font-weight:700;color:var(--fill-secondary,#555)",
      ),
    );
    const agentRow = h(
      doc,
      "div",
      undefined,
      "display:flex;align-items:center;gap:10px",
    );
    agentRow.append(
      h(doc, "span", "默认本机 Agent：", "font-size:12px;min-width:130px"),
    );
    agentSelect = h(
      doc,
      "select",
      undefined,
      "padding:4px 8px;font-size:12px;border-radius:6px;flex:1",
    );
    agentSelect.setAttribute("data-rw-pref-agent-system", "true");
    for (const [id, text] of [
      ["codex", "Codex App Server（默认）"],
      ["antigravity", "Antigravity (agy ACP)"],
      ["claude", "Claude Code"],
    ] as const) {
      const opt = h(doc, "option", text);
      opt.value = id;
      agentSelect.append(opt);
    }
    agentSelect.value = getReadingAgentSystem();
    agentSelect.addEventListener("change", () => {
      setReadingAgentSystem(agentSelect!.value as ReadingAgentSystem);
      setStatus(`已将默认工作区 Agent 切换为 ${agentSelect!.value}。`);
    });
    agentRow.append(agentSelect);
    runtimeBox.append(agentRow);

    const appendPrefFields = (
      container: HTMLElement,
      fields: Array<[string, string, string]>,
    ) => {
      for (const [subkey, label, placeholder] of fields) {
        const r = h(
          doc,
          "div",
          undefined,
          "display:flex;align-items:center;gap:10px",
        );
        r.append(h(doc, "span", label, "font-size:12px;min-width:130px"));
        const inp = h(
          doc,
          "input",
          undefined,
          "flex:1;padding:4px 8px;font-size:12px;border-radius:6px;border:1px solid var(--fill-quinary,#c8ccd2)",
        );
        inp.type = "text";
        inp.dataset.rwPrefKey = subkey;
        inp.placeholder = placeholder;
        inp.value = readRwPref(subkey);
        inp.addEventListener("change", () => {
          writeRwPref(subkey, inp.value.trim());
          setStatus(`已保存 ${label}。`);
        });
        textInputs.set(subkey, inp);
        r.append(inp);
        container.append(r);
      }
    };

    const pathFields: Array<[string, string, string]> = [
      ["agentProjectRoot", "Agent 项目目录", "例如 /home/user/Research"],
      ["pandocPath", "Pandoc 路径", "用于导出带公式 Word"],
      ["pythonPath", "Python 路径", "例如 /usr/bin/python3 或 python.exe"],
      [
        "pdfPrintBrowserPath",
        "PDF 导出浏览器路径（可选）",
        "留空自动探测 Chrome/Chromium/Edge",
      ],
    ];
    appendPrefFields(runtimeBox, pathFields);
    root.append(runtimeBox);

    const promptBox = h(
      doc,
      "div",
      undefined,
      "display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid var(--fill-quinary,#d4d8dd);border-radius:8px",
    );
    promptBox.append(
      h(
        doc,
        "div",
        "提示词与精读模板定制（可选，留空沿用内置中文默认）",
        "font-size:12px;font-weight:700;color:var(--fill-secondary,#555)",
      ),
    );
    const promptFields: Array<[string, string, string]> = [
      ["selectionAskPrompt", "默认选文提问模板", "留空使用内置中文默认"],
      [
        "draftCustomSections",
        "自定义精读栏目",
        "顿号/逗号分隔，留空沿用标准 11 栏或模板",
      ],
      ["draftExtraPrompt", "精读草稿附加要求", "留空仅用内置标准规范"],
    ];
    appendPrefFields(promptBox, promptFields);
    root.append(promptBox);
  };

  const unsubscribe = subscribeFeatureFlags(() => syncFromPrefs());
  win.addEventListener(
    "unload",
    () => {
      disposed = true;
      unsubscribe();
    },
    { once: true },
  );
  render();
}
