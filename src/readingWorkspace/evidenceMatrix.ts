import { createFinalizedZoteroNote, renderRawNoteHtml } from "./host/noteHost";
import { runIsolatedTask } from "./agentBridge";
import { fingerprint } from "./document";
import {
  formatSampledExcerpts,
  isExcludedSectionHeading,
  sampleDocumentExcerpts,
  type BucketWeights,
  type SampledExcerpt,
} from "./documentSampling";
import { html } from "./dom";
import { openNote } from "./notes";
import {
  buildEvidenceMatrixCellPrompt,
  buildEvidenceMatrixRowPrompt,
} from "./prompts";
import { readJSON, resolvePaper, writeJSON } from "./store";
import type { PaperRef, ProjectState, ReadingDocument } from "./types";

export interface MatrixColumn {
  id: string;
  label: string;
  promptHint: string;
}

export interface MatrixCell {
  value: string;
  pageAnchors: number[];
  docRevision: string;
  source: "local" | "ai" | "manual";
  updatedAt: string;
}

export interface EvidenceMatrixState {
  schema: 1;
  projectId: string;
  presetId: string;
  columns: MatrixColumn[];
  /** Keyed by `${paperKey}::${columnId}` */
  cells: Record<string, MatrixCell>;
}

export interface MatrixPreset {
  id: string;
  label: string;
  columns: MatrixColumn[];
}

export const MATRIX_PRESETS: readonly MatrixPreset[] = [
  {
    id: "robotics_rl",
    label: "具身 / 机器人控制与强化学习",
    columns: [
      {
        id: "task",
        label: "任务/场景",
        promptHint: "robot morphology and benchmark tasks",
      },
      {
        id: "state_action",
        label: "状态/动作空间",
        promptHint: "state observations, proprioception, and action space",
      },
      {
        id: "algo",
        label: "核心算法/控制器",
        promptHint:
          "control architecture, policy learning or optimization method",
      },
      {
        id: "sim2real",
        label: "Sim-to-Real / 硬件验证",
        promptHint:
          "real-world hardware deployment, domain randomization, latency",
      },
      {
        id: "metrics",
        label: "关键指标提升",
        promptHint: "quantitative metrics vs baselines",
      },
      {
        id: "limits",
        label: "局限与失效模式",
        promptHint: "limitations, assumptions, failure cases",
      },
    ],
  },
  {
    id: "general_ml",
    label: "通用机器学习 / 多模态研究",
    columns: [
      {
        id: "problem",
        label: "研究问题",
        promptHint: "core problem and bottleneck",
      },
      {
        id: "method",
        label: "核心方案",
        promptHint: "architecture and training objective",
      },
      {
        id: "data",
        label: "数据集与规模",
        promptHint: "datasets and benchmarks evaluated",
      },
      {
        id: "results",
        label: "主要实验结论",
        promptHint: "key numerical gains and ablations",
      },
      {
        id: "limits",
        label: "局限性",
        promptHint: "stated limitations and compute constraints",
      },
    ],
  },
  {
    id: "systems",
    label: "系统 / 硬件协同优化",
    columns: [
      {
        id: "workload",
        label: "负载与平台",
        promptHint: "target workload and hardware testbed",
      },
      {
        id: "bottleneck",
        label: "系统瓶颈",
        promptHint: "memory, bandwidth, scheduling, or latency bottleneck",
      },
      {
        id: "design",
        label: "关键系统设计",
        promptHint: "key algorithmic or systems mechanisms",
      },
      {
        id: "speedup",
        label: "吞吐/延迟收益",
        promptHint: "speedup, memory reduction, energy efficiency",
      },
    ],
  },
];

export function cellKey(paperKey: string, colId: string): string {
  return `${paperKey}::${colId}`;
}

function matrixFile(projectId: string): string {
  return `matrix-${fingerprint(projectId)}.json`;
}

export async function loadEvidenceMatrix(
  projectId: string,
  presetId = "general_ml",
): Promise<EvidenceMatrixState> {
  const saved = await readJSON<EvidenceMatrixState>(matrixFile(projectId));
  if (saved?.schema === 1 && Array.isArray(saved.columns)) return saved;
  const preset =
    MATRIX_PRESETS.find((p) => p.id === presetId) || MATRIX_PRESETS[0];
  return {
    schema: 1,
    projectId,
    presetId: preset.id,
    columns: preset.columns.map((c) => ({ ...c })),
    cells: {},
  };
}

export async function saveEvidenceMatrix(
  state: EvidenceMatrixState,
): Promise<void> {
  await writeJSON(matrixFile(state.projectId), state);
}

const COLUMN_KEYWORDS: Record<string, RegExp> = {
  task: /\b(?:locomotion|manipulation|navigation|benchmark|task|environment|terrain)\b/i,
  state_action:
    /\b(?:observation|propriocep|joint angle|torque|velocity|action space|state space)\b/i,
  algo: /\b(?:propose|framework|controller|MPC|reinforcement learning|PPO|SAC|policy|transformer|diffusion)\b/i,
  sim2real:
    /\b(?:sim-?to-?real|hardware|real robot|deployment|Isaac|MuJoCo|zero-shot)\b/i,
  metrics:
    /\b(?:outperform|achieve|accuracy|success rate|tracking error|%|\bx\b)\b/i,
  limits: /\b(?:limitation|future work|assume|however|failure|constraint)\b/i,
  problem: /\b(?:problem|challenge|bottleneck|address|motivation)\b/i,
  method: /\b(?:propose|architecture|module|objective|loss|training)\b/i,
  data: /\b(?:dataset|benchmark|ImageNet|COCO|train|split)\b/i,
  results: /\b(?:Table\s+\d+|ablation|outperform|SOTA|score)\b/i,
  workload: /\b(?:workload|cluster|GPU|FPGA|throughput)\b/i,
  bottleneck: /\b(?:latency|bandwidth|memory|overhead|bottleneck)\b/i,
  design: /\b(?:pipeline|cache|scheduler|kernel|design)\b/i,
  speedup: /\b(?:speedup|throughput|latency reduction|energy)\b/i,
};

const COLUMN_BUCKET_WEIGHTS: Record<string, BucketWeights> = {
  task: { intro: 0.35, method: 0.2, experiments: 0.35, conclusion: 0.1 },
  state_action: {
    intro: 0.1,
    method: 0.55,
    experiments: 0.25,
    conclusion: 0.1,
  },
  algo: { intro: 0.15, method: 0.5, experiments: 0.25, conclusion: 0.1 },
  sim2real: { intro: 0.1, method: 0.2, experiments: 0.55, conclusion: 0.15 },
  metrics: { intro: 0.1, method: 0.15, experiments: 0.55, conclusion: 0.2 },
  limits: { intro: 0.1, method: 0.15, experiments: 0.35, conclusion: 0.4 },
  problem: { intro: 0.5, method: 0.25, experiments: 0.15, conclusion: 0.1 },
  method: { intro: 0.15, method: 0.5, experiments: 0.25, conclusion: 0.1 },
  data: { intro: 0.15, method: 0.2, experiments: 0.55, conclusion: 0.1 },
  results: { intro: 0.1, method: 0.15, experiments: 0.55, conclusion: 0.2 },
  workload: { intro: 0.25, method: 0.2, experiments: 0.45, conclusion: 0.1 },
  bottleneck: { intro: 0.35, method: 0.3, experiments: 0.25, conclusion: 0.1 },
  design: { intro: 0.15, method: 0.5, experiments: 0.25, conclusion: 0.1 },
  speedup: { intro: 0.1, method: 0.15, experiments: 0.55, conclusion: 0.2 },
};

export function resolveMatrixColumnWeights(
  column: MatrixColumn,
): BucketWeights {
  if (COLUMN_BUCKET_WEIGHTS[column.id]) {
    return COLUMN_BUCKET_WEIGHTS[column.id];
  }
  const cue = `${column.label} ${column.promptHint}`;
  if (
    /\b(?:limit|drawback|failure|assumption|risk|future)\b|局限|不足|失效|风险/i.test(
      cue,
    )
  ) {
    return { intro: 0.1, method: 0.15, experiments: 0.35, conclusion: 0.4 };
  }
  if (
    /\b(?:metric|result|ablation|benchmark|speedup|sim-?to-?real|hardware|eval|dataset)\b|实验|指标|结果|消融|硬件|数据集|收益/i.test(
      cue,
    )
  ) {
    return { intro: 0.1, method: 0.15, experiments: 0.55, conclusion: 0.2 };
  }
  if (
    /\b(?:method|algo|arch|model|design|formulat|loss|control|state|action)\b|方法|算法|模型|架构|设计|控制/i.test(
      cue,
    )
  ) {
    return { intro: 0.15, method: 0.5, experiments: 0.25, conclusion: 0.1 };
  }
  if (
    /\b(?:problem|motivation|background|task|bottleneck)\b|问题|背景|动机|场景|瓶颈/i.test(
      cue,
    )
  ) {
    return { intro: 0.45, method: 0.25, experiments: 0.2, conclusion: 0.1 };
  }
  return { intro: 0.2, method: 0.3, experiments: 0.35, conclusion: 0.15 };
}

function columnKeywordRegex(column: MatrixColumn): RegExp {
  if (COLUMN_KEYWORDS[column.id]) return COLUMN_KEYWORDS[column.id];
  const terms = column.label
    .split(/[^\w\u4e00-\u9fa5]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return new RegExp(terms.join("|") || ".*", "i");
}

function findLocalMatrixHits(
  doc: ReadingDocument,
  column: MatrixColumn,
  maxHits: number,
): Array<{ blockId: string; text: string; page: number }> {
  const rx = columnKeywordRegex(column);
  const hits: Array<{ blockId: string; text: string; page: number }> = [];
  let inExcluded = false;
  for (const b of doc.blocks) {
    if (b.kind === "heading") {
      inExcluded = isExcludedSectionHeading(b.quote.trim());
      continue;
    }
    if (inExcluded) continue;
    const raw =
      b.kind === "table"
        ? [b.caption, b.markdown, b.quote].filter(Boolean).join(" ")
        : b.quote;
    const text = raw.replace(/\s+/g, " ").trim();
    if (b.kind !== "table" && text.length < 20) continue;
    if (rx.test(text)) {
      hits.push({
        blockId: b.blockId,
        text: text.slice(0, 140),
        page: (b.locations[0]?.pageIndex ?? 0) + 1,
      });
      if (hits.length >= maxHits) break;
    }
  }
  return hits;
}

/** Deterministic cue extraction per paper & matrix column with page anchors. */
export function extractLocalMatrixCell(
  doc: ReadingDocument,
  column: MatrixColumn,
): MatrixCell {
  const hits = findLocalMatrixHits(doc, column, 2);
  const pages = [...new Set(hits.map((h) => h.page))];
  return {
    value: hits.length
      ? hits.map((h) => `[p.${h.page}] ${h.text}`).join("；")
      : "—（待 AI 或人工补充）",
    pageAnchors: pages,
    docRevision: doc.revision,
    source: "local",
    updatedAt: new Date().toISOString(),
  };
}

/** Build column-aware sampled excerpts seeded with top local keyword hits. */
export function sampleMatrixColumnExcerpts(
  doc: ReadingDocument,
  column: MatrixColumn,
  weights?: BucketWeights,
  maxBlocks = 48,
): SampledExcerpt[] {
  const seedBlockIds = findLocalMatrixHits(doc, column, 6).map(
    (h) => h.blockId,
  );
  return sampleDocumentExcerpts(doc, {
    maxBlocks,
    maxCharsPerBlock: 300,
    minBlockChars: 17,
    weights: weights ?? resolveMatrixColumnWeights(column),
    seedBlockIds,
  });
}

function extractPageAnchors(text: string): number[] {
  return [
    ...new Set(Array.from(text.matchAll(/\[p\.(\d+)\]/g), (m) => Number(m[1]))),
  ];
}

/** Return only blank or locally-extracted columns; never overwrite manual or existing AI entries. */
export function pendingMatrixColumns(
  columns: readonly MatrixColumn[],
  cells: Readonly<Record<string, MatrixCell>>,
  paperKey: string,
): MatrixColumn[] {
  return columns.filter((col) => {
    const existing = cells[cellKey(paperKey, col.id)];
    return !existing || existing.source === "local";
  });
}

export async function fillMatrixCellWithAI(
  doc: ReadingDocument,
  column: MatrixColumn,
  signal: AbortSignal,
  weights?: BucketWeights,
  runner?: (prompt: string, signal: AbortSignal) => Promise<string>,
): Promise<MatrixCell> {
  const excerpts = formatSampledExcerpts(
    sampleMatrixColumnExcerpts(doc, column, weights),
  );
  const prompt = buildEvidenceMatrixCellPrompt(
    column.label,
    column.promptHint,
    excerpts,
  );
  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 90000,
    runner,
  });
  const value = res.text.trim();
  return {
    value,
    pageAnchors: extractPageAnchors(value),
    docRevision: doc.revision,
    source: "ai",
    updatedAt: new Date().toISOString(),
  };
}

/** Fill multiple blank/local matrix columns in a single structured JSON call, falling back per column if needed. */
export async function fillMatrixRowWithAI(
  doc: ReadingDocument,
  columns: readonly MatrixColumn[],
  signal: AbortSignal,
  runner?: (prompt: string, signal: AbortSignal) => Promise<string>,
): Promise<Record<string, MatrixCell>> {
  const result: Record<string, MatrixCell> = {};
  if (!columns.length) return result;
  if (columns.length === 1) {
    result[columns[0].id] = await fillMatrixCellWithAI(
      doc,
      columns[0],
      signal,
      undefined,
      runner,
    );
    return result;
  }
  const seedIds = new Set<string>();
  for (const col of columns) {
    for (const hit of findLocalMatrixHits(doc, col, 3)) {
      seedIds.add(hit.blockId);
    }
  }
  const excerpts = formatSampledExcerpts(
    sampleDocumentExcerpts(doc, {
      maxBlocks: 56,
      maxCharsPerBlock: 300,
      minBlockChars: 17,
      seedBlockIds: [...seedIds],
    }),
  );
  const prompt = buildEvidenceMatrixRowPrompt(columns, excerpts);
  let parsed: Record<string, unknown> | undefined;
  try {
    const res = await runIsolatedTask({
      prompt,
      signal,
      allowTools: false,
      timeoutMs: 120000,
      runner,
    });
    const match = res.text.match(/\{[\s\S]*\}/);
    if (match) {
      const candidate = JSON.parse(match[0]);
      if (
        candidate &&
        typeof candidate === "object" &&
        !Array.isArray(candidate)
      ) {
        parsed = candidate as Record<string, unknown>;
      }
    }
  } catch {
    if (signal.aborted) throw new Error("已取消任务");
  }
  const now = new Date().toISOString();
  for (const col of columns) {
    if (signal.aborted) break;
    const raw = parsed?.[col.id];
    if (typeof raw === "string" && raw.trim()) {
      const value = raw.trim();
      result[col.id] = {
        value,
        pageAnchors: extractPageAnchors(value),
        docRevision: doc.revision,
        source: "ai",
        updatedAt: now,
      };
    } else {
      result[col.id] = await fillMatrixCellWithAI(
        doc,
        col,
        signal,
        undefined,
        runner,
      );
    }
  }
  return result;
}

function escapeCsvCell(text: string): string {
  const clean = text.replace(/\r?\n/g, " ");
  if (/[",]/.test(clean)) return `"${clean.replace(/"/g, '""')}"`;
  return clean;
}

export function matrixToCSV(
  matrix: EvidenceMatrixState,
  paperRows: ReadonlyArray<{ key: string; title: string }>,
): string {
  const header = ["论文", ...matrix.columns.map((c) => c.label)]
    .map(escapeCsvCell)
    .join(",");
  const lines = [header];
  for (const paper of paperRows) {
    const row = [
      paper.title,
      ...matrix.columns.map(
        (c) => matrix.cells[cellKey(paper.key, c.id)]?.value || "",
      ),
    ];
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\n");
}

export function matrixToMarkdown(
  matrix: EvidenceMatrixState,
  paperRows: ReadonlyArray<{ key: string; title: string }>,
): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  const head = `| 论文 | ${matrix.columns.map((c) => esc(c.label)).join(" | ")} |`;
  const sep = `| --- | ${matrix.columns.map(() => "---").join(" | ")} |`;
  const body = paperRows.map((p) => {
    const cells = matrix.columns.map((c) =>
      esc(matrix.cells[cellKey(p.key, c.id)]?.value || ""),
    );
    return `| ${esc(p.title)} | ${cells.join(" | ")} |`;
  });
  return [head, sep, ...body].join("\n");
}

export interface MatrixWidgetContext {
  doc: Document;
  container: HTMLElement;
  attachment: Zotero.Item;
  paper: PaperRef;
  readingDoc?: ReadingDocument;
  project: ProjectState;
  say: (msg: string, isError?: boolean) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
  run: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  copyText: (text: string) => Promise<void>;
  onJumpToPaperPage?: (itemKey: string, pageIndex: number) => void;
}

export function renderEvidenceMatrixWidget(ctx: MatrixWidgetContext): void {
  const { doc, container, project, attachment, paper, readingDoc } = ctx;
  const details = html(doc, "details", undefined, "rw-matrix-section");
  const summary = html(doc, "summary", "跨论文对比矩阵（Evidence Matrix）");
  const body = html(doc, "div", undefined, "rw-matrix-body");
  details.append(summary, body);
  container.append(details);

  let state: EvidenceMatrixState | undefined;

  const paperRows = () => {
    const seen = new Set<string>();
    const list: Array<{ key: string; title: string }> = [];
    for (const ref of project.papers) {
      if (seen.has(ref.itemKey)) continue;
      seen.add(ref.itemKey);
      const item = Zotero.Items.getByLibraryAndKey(
        attachment.libraryID,
        ref.itemKey,
      );
      list.push({
        key: ref.itemKey,
        title: item ? String(item.getField("title")) : ref.itemKey,
      });
    }
    if (!seen.has(paper.itemKey)) {
      const cur = Zotero.Items.getByLibraryAndKey(
        attachment.libraryID,
        paper.itemKey,
      );
      list.unshift({
        key: paper.itemKey,
        title: cur ? String(cur.getField("title")) : paper.itemKey,
      });
    }
    return list;
  };

  const renderInner = () => {
    if (!state || !body.isConnected) return;
    body.replaceChildren();
    const curState = state;
    const rows = paperRows();

    const controls = html(doc, "div", undefined, "rw-actions");
    const presetSelect = html(doc, "select") as HTMLSelectElement;
    for (const p of MATRIX_PRESETS) {
      const opt = html(doc, "option", p.label);
      opt.value = p.id;
      presetSelect.append(opt);
    }
    presetSelect.value = curState.presetId;
    presetSelect.addEventListener("change", () => {
      const p =
        MATRIX_PRESETS.find((x) => x.id === presetSelect.value) ||
        MATRIX_PRESETS[0];
      curState.presetId = p.id;
      curState.columns = p.columns.map((c) => ({ ...c }));
      void saveEvidenceMatrix(curState).then(renderInner);
    });

    controls.append(
      presetSelect,
      ctx.button("+ 自定义列", async () => {
        const label = doc.defaultView
          ?.prompt?.("输入新增对比列标题：", "")
          ?.trim();
        if (!label) return;
        const id = `custom_${fingerprint(label + Date.now()).slice(0, 8)}`;
        curState.presetId = "custom";
        curState.columns.push({ id, label, promptHint: label });
        await saveEvidenceMatrix(curState);
        renderInner();
        ctx.say(`已添加对比列「${label}」`);
      }),
      ctx.button("本地填充当前论文", async () => {
        if (!readingDoc) throw new Error("当前论文正文尚未就绪。");
        for (const col of curState.columns) {
          const k = cellKey(paper.itemKey, col.id);
          if (!curState.cells[k] || curState.cells[k].source === "local") {
            curState.cells[k] = extractLocalMatrixCell(readingDoc, col);
          }
        }
        await saveEvidenceMatrix(curState);
        renderInner();
        ctx.say("已提取当前论文对比维度。");
      }),
      ctx.button("AI 补全空白格", () =>
        ctx.run("正在补全对比矩阵…", async (signal) => {
          if (!readingDoc) throw new Error("当前论文正文尚未就绪。");
          const pendingCols = pendingMatrixColumns(
            curState.columns,
            curState.cells,
            paper.itemKey,
          );
          if (!pendingCols.length) {
            ctx.say("当前论文没有待补全的空白格（已保护人工与 AI 单元格）。");
            return;
          }
          const filled = await fillMatrixRowWithAI(
            readingDoc,
            pendingCols,
            signal,
          );
          for (const [colId, cell] of Object.entries(filled)) {
            curState.cells[cellKey(paper.itemKey, colId)] = cell;
          }
          await saveEvidenceMatrix(curState);
          renderInner();
          ctx.say(
            `AI 对比矩阵补全完成（已填 ${Object.keys(filled).length} 列）。`,
          );
        }),
      ),
      ctx.button("批量补全本项目（已缓存）", () =>
        ctx.run("正在批量补全项目对比矩阵…", async (signal) => {
          let completedPapers = 0;
          let skippedPapers = 0;
          for (const p of rows) {
            if (signal.aborted) break;
            const pendingCols = pendingMatrixColumns(
              curState.columns,
              curState.cells,
              p.key,
            );
            if (!pendingCols.length) continue;
            let cachedDoc: ReadingDocument | undefined =
              p.key === paper.itemKey ? readingDoc : undefined;
            if (!cachedDoc) {
              try {
                const item = Zotero.Items.getByLibraryAndKey(
                  attachment.libraryID,
                  p.key,
                );
                if (!item || item.deleted) {
                  skippedPapers++;
                  continue;
                }
                const att = item.isAttachment?.()
                  ? item
                  : await item.getBestAttachment?.();
                if (!att || !att.isPDFAttachment?.()) {
                  skippedPapers++;
                  continue;
                }
                const paperRef = await resolvePaper(att);
                cachedDoc = await readJSON<ReadingDocument>(
                  `article-${fingerprint(JSON.stringify(paperRef))}.json`,
                );
              } catch {
                skippedPapers++;
                continue;
              }
            }
            if (!cachedDoc?.blocks?.length) {
              skippedPapers++;
              continue;
            }
            const filled = await fillMatrixRowWithAI(
              cachedDoc,
              pendingCols,
              signal,
            );
            for (const [colId, cell] of Object.entries(filled)) {
              curState.cells[cellKey(p.key, colId)] = cell;
            }
            completedPapers++;
            await saveEvidenceMatrix(curState);
            renderInner();
          }
          ctx.say(
            `已批量补全 ${completedPapers} 篇${skippedPapers ? `（跳过未缓存 ${skippedPapers} 篇）` : ""}。`,
          );
        }),
      ),
      ctx.button("复制 Markdown", async () => {
        await ctx.copyText(matrixToMarkdown(curState, rows));
        ctx.say("对比矩阵 Markdown 已复制。");
      }),
      ctx.button("复制 CSV", async () => {
        await ctx.copyText(matrixToCSV(curState, rows));
        ctx.say("对比矩阵 CSV 已复制。");
      }),
      ctx.button("导出到独立综述笔记", async () => {
        const md = `# ${project.title} — 跨论文对比矩阵\n\n${matrixToMarkdown(curState, rows)}`;
        const note = new Zotero.Item("note");
        note.libraryID = attachment.libraryID;
        await createFinalizedZoteroNote({
          note,
          initialHtml: renderRawNoteHtml(md),
        });
        openNote(note);
        ctx.say("对比矩阵已保存为独立 Zotero 笔记。");
      }),
    );
    body.append(controls);

    const wrap = html(doc, "div", undefined, "rw-table-wrap");
    const table = html(doc, "table", undefined, "rw-matrix-table");
    const thead = html(doc, "thead");
    const headTr = html(doc, "tr");
    headTr.append(html(doc, "th", "论文"));
    for (const col of curState.columns) {
      headTr.append(html(doc, "th", col.label));
    }
    thead.append(headTr);
    table.append(thead);

    const tbody = html(doc, "tbody");
    for (const p of rows) {
      const tr = html(doc, "tr");
      tr.append(html(doc, "td", p.title.slice(0, 40)));
      for (const col of curState.columns) {
        const k = cellKey(p.key, col.id);
        const rawVal = curState.cells[k]?.value || "—";
        const td = html(doc, "td");
        // Render `[p.N]` anchors as clickable page jump buttons when callback is wired.
        if (ctx.onJumpToPaperPage && /\[p\.\d+\]/.test(rawVal)) {
          const parts = rawVal.split(/(\[p\.\d+\])/g);
          for (const part of parts) {
            const pm = part.match(/^\[p\.(\d+)\]$/);
            if (pm) {
              const pageIdx = Math.max(0, Number(pm[1]) - 1);
              const link = html(doc, "button", part, "rw-matrix-page-link");
              link.type = "button";
              link.title = `跳转至第 ${pageIdx + 1} 页`;
              link.addEventListener("click", (ev) => {
                ev.stopPropagation();
                ctx.onJumpToPaperPage?.(p.key, pageIdx);
              });
              td.append(link);
            } else if (part) {
              td.append(doc.createTextNode(part));
            }
          }
        } else {
          td.textContent = rawVal;
        }
        td.title = "点击编辑此单元格";
        td.addEventListener("click", () => {
          if (td.querySelector(".rw-inline-editor")) return;
          const prevVal = curState.cells[k]?.value || "";
          const editorWrap = html(doc, "div", undefined, "rw-inline-editor");
          const textarea = html(doc, "textarea") as HTMLTextAreaElement;
          textarea.value = prevVal;
          textarea.rows = 3;
          const btnRow = html(doc, "div", undefined, "rw-actions");
          let settled = false;
          const commit = () => {
            if (settled) return;
            settled = true;
            curState.cells[k] = {
              value: textarea.value.trim(),
              pageAnchors: extractPageAnchors(textarea.value),
              docRevision: readingDoc?.revision || "",
              source: "manual",
              updatedAt: new Date().toISOString(),
            };
            void saveEvidenceMatrix(curState).then(renderInner);
          };
          const cancel = () => {
            if (settled) return;
            settled = true;
            renderInner();
          };
          const saveBtn = html(doc, "button", "保存");
          saveBtn.type = "button";
          saveBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            commit();
          });
          const cancelBtn = html(doc, "button", "取消");
          cancelBtn.type = "button";
          cancelBtn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            cancel();
          });
          textarea.addEventListener("keydown", (ev) => {
            if (ev.key === "Escape") {
              ev.stopPropagation();
              cancel();
            } else if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") {
              ev.preventDefault();
              commit();
            }
          });
          textarea.addEventListener("click", (ev) => ev.stopPropagation());
          btnRow.append(saveBtn, cancelBtn);
          editorWrap.append(textarea, btnRow);
          td.replaceChildren(editorWrap);
          textarea.focus();
        });
        tr.append(td);
      }
      tbody.append(tr);
    }
    table.append(tbody);
    wrap.append(table);
    body.append(wrap);
  };

  details.addEventListener("toggle", () => {
    if (!details.open || state) return;
    void loadEvidenceMatrix(project.id).then((loaded) => {
      state = loaded;
      renderInner();
    });
  });
}
