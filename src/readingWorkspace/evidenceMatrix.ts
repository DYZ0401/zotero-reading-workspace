import { createFinalizedZoteroNote } from "../services/notePersistence";
import { renderRawNoteHtml } from "../services/notes/noteRendering";
import { runIsolatedTask } from "./agentBridge";
import { fingerprint } from "./document";
import { html } from "./dom";
import { openNote } from "./notes";
import { readJSON, writeJSON } from "./store";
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
  presetId = "robotics_rl",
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

/** Deterministic cue extraction per paper & matrix column with page anchors. */
export function extractLocalMatrixCell(
  doc: ReadingDocument,
  column: MatrixColumn,
): MatrixCell {
  const rx =
    COLUMN_KEYWORDS[column.id] ||
    new RegExp(column.label.replace(/[^\w\u4e00-\u9fa5]+/g, "|") || ".*", "i");
  const hits: Array<{ text: string; page: number }> = [];
  for (const b of doc.blocks) {
    if (b.kind === "heading") continue;
    const text = b.quote.trim();
    if (text.length < 20) continue;
    if (rx.test(text)) {
      hits.push({
        text: text.slice(0, 140),
        page: (b.locations[0]?.pageIndex ?? 0) + 1,
      });
      if (hits.length >= 2) break;
    }
  }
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

export async function fillMatrixCellWithAI(
  doc: ReadingDocument,
  column: MatrixColumn,
  signal: AbortSignal,
): Promise<MatrixCell> {
  const excerpts = doc.blocks
    .filter((b) => b.quote.trim().length > 16)
    .slice(0, 50)
    .map(
      (b) =>
        `[p.${(b.locations[0]?.pageIndex ?? 0) + 1}] ${b.quote.slice(0, 300)}`,
    )
    .join("\n");
  const prompt = [
    `Fill ONE evidence matrix cell in concise Chinese (<= 80 words) for dimension: "${column.label}" (${column.promptHint}).`,
    "Include exact page anchors like [p.3] in the answer. If not mentioned, reply '原文未报告'.",
    "",
    excerpts,
  ].join("\n");
  const res = await runIsolatedTask({
    prompt,
    signal,
    allowTools: false,
    timeoutMs: 90000,
  });
  const pages = Array.from(res.text.matchAll(/\[p\.(\d+)\]/g), (m) =>
    Number(m[1]),
  );
  return {
    value: res.text.trim(),
    pageAnchors: [...new Set(pages)],
    docRevision: doc.revision,
    source: "ai",
    updatedAt: new Date().toISOString(),
  };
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
          for (const col of curState.columns) {
            if (signal.aborted) break;
            const k = cellKey(paper.itemKey, col.id);
            if (!curState.cells[k] || curState.cells[k].source !== "ai") {
              curState.cells[k] = await fillMatrixCellWithAI(
                readingDoc,
                col,
                signal,
              );
              await saveEvidenceMatrix(curState);
              renderInner();
            }
          }
          ctx.say("AI 对比矩阵补全完成。");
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
        const td = html(doc, "td", curState.cells[k]?.value || "—");
        td.title = "点击编辑此单元格";
        td.addEventListener("click", () => {
          const next = doc.defaultView?.prompt?.(
            `${p.title} - ${col.label}`,
            curState.cells[k]?.value || "",
          );
          if (next === null || next === undefined) return;
          curState.cells[k] = {
            value: next,
            pageAnchors: [],
            docRevision: readingDoc?.revision || "",
            source: "manual",
            updatedAt: new Date().toISOString(),
          };
          void saveEvidenceMatrix(curState).then(renderInner);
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
