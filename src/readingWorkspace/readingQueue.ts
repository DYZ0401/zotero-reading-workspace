import { fingerprint } from "./document";
import { html, setElementIconLabel } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { readJSON, writeJSON } from "./store";
import type { PaperRef, ProjectState } from "./types";

export type ReadingStage =
  | "unread"
  | "skimming"
  | "deep-reading"
  | "annotated"
  | "synthesized";

export const READING_STAGES: ReadonlyArray<{
  id: ReadingStage;
  label: string;
}> = [
  { id: "unread", label: "未读" },
  { id: "skimming", label: "速览分诊" },
  { id: "deep-reading", label: "精读中" },
  { id: "annotated", label: "已批注" },
  { id: "synthesized", label: "已入对比库" },
];

export interface ReadingQueueState {
  schema: 1;
  libraryURI: string;
  stages: Record<string, ReadingStage>;
  updatedAt: string;
}

function queueFile(libraryURI: string): string {
  return `reading-queue-${fingerprint(libraryURI)}.json`;
}

export async function loadReadingQueue(
  libraryURI: string,
): Promise<ReadingQueueState> {
  const saved = await readJSON<ReadingQueueState>(queueFile(libraryURI));
  if (saved?.schema === 1 && saved.stages) return saved;
  return {
    schema: 1,
    libraryURI,
    stages: {},
    updatedAt: new Date().toISOString(),
  };
}

export async function setPaperReadingStage(
  libraryURI: string,
  itemKey: string,
  stage: ReadingStage,
): Promise<ReadingQueueState> {
  const queue = await loadReadingQueue(libraryURI);
  queue.stages[itemKey] = stage;
  queue.updatedAt = new Date().toISOString();
  await writeJSON(queueFile(libraryURI), queue);
  return queue;
}

export function getPaperReadingStage(
  queue: ReadingQueueState | undefined,
  itemKey: string,
): ReadingStage {
  return queue?.stages[itemKey] || "unread";
}

export function stageLabel(stage: ReadingStage): string {
  return READING_STAGES.find((s) => s.id === stage)?.label || stage;
}

/** Pure queue prev/next resolver over project items. */
export function computeQueueNavigation<T extends { itemKey: string }>(
  items: readonly T[],
  currentItemKey: string,
): { index: number; total: number; prev?: T; next?: T } {
  if (!items.length) return { index: -1, total: 0 };
  const idx = items.findIndex((i) => i.itemKey === currentItemKey);
  if (idx < 0) {
    return { index: -1, total: items.length, prev: undefined, next: items[0] };
  }
  return {
    index: idx,
    total: items.length,
    prev: idx > 0 ? items[idx - 1] : undefined,
    next: idx + 1 < items.length ? items[idx + 1] : undefined,
  };
}

export function summarizeQueueStages(
  itemKeys: readonly string[],
  queue: ReadingQueueState | undefined,
): {
  total: number;
  unread: number;
  skimming: number;
  deepReading: number;
  annotated: number;
  synthesized: number;
} {
  const counts = {
    total: itemKeys.length,
    unread: 0,
    skimming: 0,
    deepReading: 0,
    annotated: 0,
    synthesized: 0,
  };
  for (const key of itemKeys) {
    const stage = getPaperReadingStage(queue, key);
    if (stage === "skimming") counts.skimming++;
    else if (stage === "deep-reading") counts.deepReading++;
    else if (stage === "annotated") counts.annotated++;
    else if (stage === "synthesized") counts.synthesized++;
    else counts.unread++;
  }
  return counts;
}

export interface QueueSwitcherContext {
  doc: Document;
  host: HTMLElement;
  attachment: Zotero.Item;
  paper?: PaperRef;
  project?: ProjectState;
  queue?: ReadingQueueState;
  onStageChange: (stage: ReadingStage) => Promise<void>;
  onOpenItemKey: (itemKey: string) => Promise<void>;
  onAddCurrentPaper?: () => Promise<void>;
}

export function renderReadingQueueControl(
  ctx: QueueSwitcherContext,
): HTMLElement {
  const { doc, paper, project, attachment, queue } = ctx;
  const wrap = html(doc, "div", undefined, "rw-queue-bar");
  wrap.hidden = !isFeatureEnabled("readingQueue");
  if (!paper || !isFeatureEnabled("readingQueue")) return wrap;

  const papers = project?.papers || [];
  const nav = computeQueueNavigation(papers, paper.itemKey);

  const stageSelect = html(doc, "select") as HTMLSelectElement;
  stageSelect.setAttribute("aria-label", "阅读阶段");
  stageSelect.title = "设置当前论文阅读进度状态";
  for (const s of READING_STAGES) {
    const opt = html(doc, "option", s.label);
    opt.value = s.id;
    stageSelect.append(opt);
  }
  stageSelect.value = getPaperReadingStage(queue, paper.itemKey);
  stageSelect.addEventListener("change", () => {
    void ctx.onStageChange(stageSelect.value as ReadingStage);
  });

  const prevBtn = setElementIconLabel(
    html(doc, "button"),
    doc,
    "arrowLeft",
    "上一篇",
    12,
  );
  prevBtn.type = "button";
  prevBtn.disabled = !nav.prev;
  prevBtn.title = nav.prev ? "切换到上一篇论文（Alt+[）" : "已是队列第一篇";
  prevBtn.addEventListener("click", () => {
    if (nav.prev) void ctx.onOpenItemKey(nav.prev.itemKey);
  });

  const nextBtn = setElementIconLabel(
    html(doc, "button"),
    doc,
    "arrowRight",
    "下一篇",
    12,
  );
  nextBtn.type = "button";
  nextBtn.disabled = !nav.next;
  nextBtn.title = nav.next ? "切换到下一篇论文（Alt+]）" : "已是队列最后一篇";
  nextBtn.addEventListener("click", () => {
    if (nav.next) void ctx.onOpenItemKey(nav.next.itemKey);
  });

  const queueSelect = html(doc, "select") as HTMLSelectElement;
  queueSelect.setAttribute("aria-label", "项目阅读队列");
  const countLabel =
    nav.total > 0
      ? `队列 (${nav.index >= 0 ? nav.index + 1 : 0}/${nav.total})`
      : "未加入项目队列";
  const headOpt = html(doc, "option", countLabel);
  headOpt.value = "";
  queueSelect.append(headOpt);

  for (const p of papers) {
    const item = Zotero.Items.getByLibraryAndKey(
      attachment.libraryID,
      p.itemKey,
    );
    const title = item ? String(item.getField("title")) : p.itemKey;
    const st = stageLabel(getPaperReadingStage(queue, p.itemKey));
    const opt = html(doc, "option", `[${st}] ${title.slice(0, 42)}`);
    opt.value = p.itemKey;
    if (p.itemKey === paper.itemKey) opt.selected = true;
    queueSelect.append(opt);
  }
  queueSelect.addEventListener("change", () => {
    const target = queueSelect.value;
    if (target && target !== paper.itemKey) {
      void ctx.onOpenItemKey(target);
    }
  });

  wrap.append(stageSelect, prevBtn, nextBtn, queueSelect);
  if (nav.index < 0 && ctx.onAddCurrentPaper) {
    const joinBtn = html(
      doc,
      "button",
      "+ 入队",
      "rw-queue-join",
    ) as HTMLButtonElement;
    joinBtn.type = "button";
    joinBtn.title = `将当前论文加入「${project?.title || "当前项目"}」阅读队列`;
    joinBtn.addEventListener("click", () => {
      void ctx.onAddCurrentPaper?.();
    });
    wrap.append(joinBtn);
  }
  return wrap;
}
