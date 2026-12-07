import { getZoteroPrefs, prefKey } from "../utils/pluginPrefs";

export type ReadingFeatureGroup =
  | "reading"
  | "research"
  | "notes"
  | "relations";

export const READING_FEATURE_KEYS = [
  "bilingualReading",
  "originalLayoutPdf",
  "linkedAnnotations",
  "quickWordTranslate",
  "hoverReferencePreview",
  "symbolGlossary",
  "regionCaptureAsk",
  "skimTriage",
  "evidenceMatrix",
  "paperToCode",
  "claimVerification",
  "meetingOutline",
  "phrasebank",
  "readingQueue",
  "autoRelationIndex",
  "liveMarkdownMath",
] as const;

export type ReadingFeatureKey = (typeof READING_FEATURE_KEYS)[number];

export interface ReadingFeatureDef {
  key: ReadingFeatureKey;
  group: ReadingFeatureGroup;
  label: string;
  description: string;
  defaultValue: boolean;
  core: boolean;
}

export const READING_FEATURE_GROUPS: ReadonlyArray<{
  id: ReadingFeatureGroup;
  label: string;
}> = [
  { id: "reading", label: "双语阅读与交互" },
  { id: "research", label: "科研提效与复现" },
  { id: "notes", label: "笔记与写作辅助" },
  { id: "relations", label: "文献与索引" },
];

export const READING_FEATURE_DEFS: readonly ReadingFeatureDef[] = [
  {
    key: "bilingualReading",
    group: "reading",
    label: "双语对照阅读排版与同步",
    description: "右侧连续图文译文、双向选段高亮定位与段落锚点同步滚动。",
    defaultValue: true,
    core: true,
  },
  {
    key: "originalLayoutPdf",
    group: "reading",
    label: "按原文排版（PDF2zh）视图",
    description: "在译文区切换为保留原 PDF 版式的单语译文 PDF。",
    defaultValue: true,
    core: true,
  },
  {
    key: "linkedAnnotations",
    group: "reading",
    label: "译文双向标注与批注同步",
    description: "在译文浮条直接创建/取消高亮与下划线，同步并查看原文批注。",
    defaultValue: true,
    core: true,
  },
  {
    key: "quickWordTranslate",
    group: "reading",
    label: "词/短语即时悬浮翻译",
    description: "划选单词或短语时弹出即时释义，并支持一键加入项目术语表。",
    defaultValue: true,
    core: true,
  },
  {
    key: "hoverReferencePreview",
    group: "reading",
    label: "图表/公式/引文悬浮预览与钉住",
    description: "悬停文内 Fig/Table/Eq/[N] 原地查看浮窗，支持画中画钉住。",
    defaultValue: true,
    core: false,
  },
  {
    key: "symbolGlossary",
    group: "reading",
    label: "数学符号表提取与悬浮释义",
    description: "提取本篇核心数学符号定义，悬停行内公式即时显示物理含义。",
    defaultValue: true,
    core: false,
  },
  {
    key: "regionCaptureAsk",
    group: "reading",
    label: "PDF 区域框选读图与公式提取",
    description:
      "框选控制框图或复杂公式，直接发给本机 Agent、转 LaTeX 或入笔记。",
    defaultValue: true,
    core: false,
  },
  {
    key: "skimTriage",
    group: "research",
    label: "30 秒速览筛选（Triage）",
    description:
      "不触发全文翻译快速提炼要点，并在原文分色标记与一键打分流标签。",
    defaultValue: true,
    core: false,
  },
  {
    key: "evidenceMatrix",
    group: "research",
    label: "跨论文结构化对比矩阵",
    description:
      "在项目内勾选多篇论文批量提取对比表，附原文页码锚点并支持导出。",
    defaultValue: true,
    core: false,
  },
  {
    key: "paperToCode",
    group: "research",
    label: "论文与开源/本机代码联动",
    description:
      "自动识别代码链接并绑定本机仿真/控制工程目录，问答时联动核对。",
    defaultValue: true,
    core: false,
  },
  {
    key: "claimVerification",
    group: "notes",
    label: "笔记结论原文证据核查",
    description: "选中笔记陈述一键回查原文核验是否严谨，并自动补全动态引文。",
    defaultValue: true,
    core: false,
  },
  {
    key: "meetingOutline",
    group: "notes",
    label: "组会汇报大纲生成",
    description: "按组会汇报结构整理论文脉络与关键原图，可预览后入笔记或导出。",
    defaultValue: true,
    core: false,
  },
  {
    key: "phrasebank",
    group: "notes",
    label: "学术句式与语料收藏库",
    description: "收藏高价值英文学术表达，支持分类检索、复制与插入笔记。",
    defaultValue: true,
    core: false,
  },
  {
    key: "liveMarkdownMath",
    group: "notes",
    label: "类飞书 Markdown 与实时公式",
    description: "在原生笔记中输入 Markdown 快捷语法及 LaTeX 公式即时排版。",
    defaultValue: true,
    core: true,
  },
  {
    key: "readingQueue",
    group: "relations",
    label: "阅读进度与待读队列切换",
    description:
      "记录单篇阅读阶段与进度，工作区内一键切换项目或待读列表上下篇。",
    defaultValue: true,
    core: false,
  },
  {
    key: "autoRelationIndex",
    group: "relations",
    label: "自动反向索引与参考文献匹配",
    description:
      "增量维护笔记双向链接索引，并自动解析文末参考文献匹配库内条目。",
    defaultValue: true,
    core: false,
  },
];

export type ReadingAgentSystem = "codex" | "antigravity" | "claude";

const FEATURE_PREFIX = "readingWorkspace.feature.";

export function featurePrefSubkey(key: ReadingFeatureKey): string {
  return `${FEATURE_PREFIX}${key}`;
}

export function isFeatureEnabled(key: ReadingFeatureKey): boolean {
  const def = READING_FEATURE_DEFS.find((d) => d.key === key);
  const fallback = def ? def.defaultValue : true;
  const raw = getZoteroPrefs()?.get?.(prefKey(featurePrefSubkey(key)), true);
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "string") {
    if (raw === "false" || raw === "0") return false;
    if (raw === "true" || raw === "1") return true;
  }
  return fallback;
}

export function setFeatureEnabled(
  key: ReadingFeatureKey,
  enabled: boolean,
): void {
  getZoteroPrefs()?.set?.(
    prefKey(featurePrefSubkey(key)),
    Boolean(enabled),
    true,
  );
  notifyLocalFeatureSubscribers();
}

export function getAllFeatureFlags(): Record<ReadingFeatureKey, boolean> {
  const out = {} as Record<ReadingFeatureKey, boolean>;
  for (const key of READING_FEATURE_KEYS) out[key] = isFeatureEnabled(key);
  return out;
}

export function setAllFeatureFlags(enabled: boolean): void {
  const prefs = getZoteroPrefs();
  for (const key of READING_FEATURE_KEYS) {
    prefs?.set?.(prefKey(featurePrefSubkey(key)), Boolean(enabled), true);
  }
  notifyLocalFeatureSubscribers();
}

export function applyFeaturePreset(preset: "all" | "core"): void {
  const prefs = getZoteroPrefs();
  for (const def of READING_FEATURE_DEFS) {
    const enabled = preset === "all" ? true : def.core;
    prefs?.set?.(prefKey(featurePrefSubkey(def.key)), enabled, true);
  }
  notifyLocalFeatureSubscribers();
}

export function getReadingAgentSystem(): ReadingAgentSystem {
  const raw = String(
    getZoteroPrefs()?.get?.(prefKey("readingWorkspace.agentSystem"), true) ||
      "codex",
  ).trim();
  if (raw === "antigravity" || raw === "claude") return raw;
  return "codex";
}

export function setReadingAgentSystem(system: ReadingAgentSystem): void {
  getZoteroPrefs()?.set?.(
    prefKey("readingWorkspace.agentSystem"),
    system,
    true,
  );
  notifyLocalFeatureSubscribers();
}

const localListeners = new Set<
  (flags: Record<ReadingFeatureKey, boolean>) => void
>();

function notifyLocalFeatureSubscribers(): void {
  if (!localListeners.size) return;
  const snapshot = getAllFeatureFlags();
  for (const listener of [...localListeners]) {
    try {
      listener(snapshot);
    } catch {
      /* Listener failures never break preference updates. */
    }
  }
}

export function subscribeFeatureFlags(
  listener: (flags: Record<ReadingFeatureKey, boolean>) => void,
): () => void {
  localListeners.add(listener);
  const prefs = getZoteroPrefs() as {
    registerObserver?: (
      key: string,
      handler: () => void,
      global?: boolean,
    ) => unknown;
    unregisterObserver?: (id: unknown) => void;
  } | null;
  const observerIds: unknown[] = [];
  const onChange = () => {
    try {
      listener(getAllFeatureFlags());
    } catch {
      /* Ignore subscriber error during Zotero shutdown. */
    }
  };
  if (prefs?.registerObserver) {
    try {
      for (const key of READING_FEATURE_KEYS) {
        observerIds.push(
          prefs.registerObserver(
            prefKey(featurePrefSubkey(key)),
            onChange,
            true,
          ),
        );
      }
      observerIds.push(
        prefs.registerObserver(
          prefKey("readingWorkspace.agentSystem"),
          onChange,
          true,
        ),
      );
    } catch {
      /* Non-Zotero test environments fall back to local notifications. */
    }
  }
  return () => {
    localListeners.delete(listener);
    if (prefs?.unregisterObserver) {
      for (const id of observerIds) {
        if (id !== undefined) {
          try {
            prefs.unregisterObserver(id);
          } catch {
            /* Ignore cleanup error on teardown. */
          }
        }
      }
    }
  };
}

export const PORTABLE_PREF_KEYS = [
  "readingWorkspace.agentSystem",
  "readingWorkspace.translationService",
  "readingWorkspace.translationModel",
  "readingWorkspace.translationApiBase",
  "readingWorkspace.model",
  "readingWorkspace.apiBase",
  "readingWorkspace.translationTokenLimit",
  "readingWorkspace.citationStyle",
  "readingWorkspace.agentProjectRoot",
  "readingWorkspace.vaultRoot",
  "readingWorkspace.skillsRoot",
  "readingWorkspace.readingWorkflowPath",
  "readingWorkspace.analyticalWriterPath",
  "readingWorkspace.wordTemplatePath",
  "readingWorkspace.wordReferenceKey",
  "readingWorkspace.pandocPath",
  "readingWorkspace.pythonPath",
  "readingWorkspace.pdfPrintBrowserPath",
  "readingWorkspace.codeBindings",
] as const;

export function exportPortablePreferences(): {
  features: Record<ReadingFeatureKey, boolean>;
  settings: Record<string, string>;
} {
  const prefs = getZoteroPrefs();
  const settings: Record<string, string> = {};
  for (const key of PORTABLE_PREF_KEYS) {
    const val = prefs?.get?.(prefKey(key), true);
    if (val !== undefined && val !== null && String(val) !== "") {
      settings[key] = String(val);
    }
  }
  return {
    features: getAllFeatureFlags(),
    settings,
  };
}

export function importPortablePreferences(bundle: {
  features?: Partial<Record<ReadingFeatureKey, boolean>>;
  settings?: Record<string, unknown>;
}): { appliedFeatures: number; appliedSettings: number } {
  const prefs = getZoteroPrefs();
  let appliedFeatures = 0;
  let appliedSettings = 0;
  if (bundle.features) {
    for (const key of READING_FEATURE_KEYS) {
      if (typeof bundle.features[key] === "boolean") {
        prefs?.set?.(
          prefKey(featurePrefSubkey(key)),
          bundle.features[key],
          true,
        );
        appliedFeatures++;
      }
    }
  }
  if (bundle.settings) {
    const allowed = new Set<string>(PORTABLE_PREF_KEYS);
    for (const [key, value] of Object.entries(bundle.settings)) {
      if (!allowed.has(key)) continue;
      if (typeof value === "string" || typeof value === "number") {
        prefs?.set?.(prefKey(key), String(value), true);
        appliedSettings++;
      }
    }
  }
  notifyLocalFeatureSubscribers();
  return { appliedFeatures, appliedSettings };
}
