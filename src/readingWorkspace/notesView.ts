import type { NativeAnnotationRecord } from "./annotationProjection";
import {
  chooseNoteDestination,
  noteDestinationScope,
  noteDestinationTitle,
  setDefaultNoteDestination,
  validNoteDestination,
} from "./host/noteHost";
import { emptyState, html, menuDetails, setCloseButtonIcon } from "./dom";
import { exportMarkdown, exportWord } from "./exporting";
import { isFeatureEnabled } from "./featureFlags";
import { setNativeNoteMode } from "./noteMarkdown";
import {
  appendAnswer,
  createWorkspaceNote,
  nativeNoteEditor,
  openNote,
  pdfURI,
  renameWorkspaceNote,
  toggleMarkdown,
} from "./notes";
import { saveProjects } from "./store";
import type { PaperRef, ProjectState } from "./types";

const COLOR_NAMES: Record<string, string> = {
  "#ffd400": "黄色",
  "#ff6666": "红色",
  "#5fb236": "绿色",
  "#2ea8e5": "蓝色",
  "#a28ae5": "紫色",
  "#e56eee": "粉色",
  "#f19837": "橙色",
  "#aaaaaa": "灰色",
};

function annotationPageIndex(position: unknown): number | undefined {
  try {
    const pos = typeof position === "string" ? JSON.parse(position) : position;
    const p = Number((pos as any)?.pageIndex);
    return Number.isInteger(p) && p >= 0 ? p : undefined;
  } catch {
    return undefined;
  }
}

export function formatAnnotationsMarkdown(
  annotations: readonly NativeAnnotationRecord[],
  attachment: Zotero.Item,
  colorFilter?: string,
): string {
  const groups = new Map<string, NativeAnnotationRecord[]>();
  for (const a of annotations) {
    if (a.deleted) continue;
    const color = String(a.color || "#ffd400").toLowerCase();
    if (colorFilter && color !== colorFilter.toLowerCase()) continue;
    if (!a.text?.trim() && !a.comment?.trim() && a.type !== "image") continue;
    const list = groups.get(color) || [];
    list.push(a);
    groups.set(color, list);
  }
  if (!groups.size) return "";
  const lines: string[] = ["## PDF 标注按颜色汇总", ""];
  for (const [color, items] of groups) {
    lines.push(`### ${COLOR_NAMES[color] || color}（${items.length} 条）`);
    for (const a of items) {
      const page = annotationPageIndex(a.position);
      const link =
        page !== undefined
          ? ` ([p.${page + 1}](${pdfURI(attachment, page)}))`
          : "";
      const body = a.text?.trim()
        ? `“${a.text.replace(/\s+/g, " ").trim()}”`
        : "[区域标注]";
      lines.push(`- ${body}${link}`);
      if (a.comment?.trim()) {
        lines.push(`  - 批注：${a.comment.replace(/\s+/g, " ").trim()}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n").trim();
}

export interface NotesViewContext {
  doc: Document;
  panel: HTMLElement;
  content: HTMLElement;
  footer: HTMLElement;
  attachment: Zotero.Item;
  paper?: PaperRef;
  note?: Zotero.Item;
  project?: ProjectState;
  projects: ProjectState[];
  latestAnswer?: { text: string; question: string; runId?: string };
  closed: () => boolean;
  say: (message: string, error?: boolean) => void;
  error: (err: unknown) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
  run: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  setNote: (note: Zotero.Item | undefined) => void;
  remember: () => Promise<void>;
  render: () => void;
  generateDraft: (includeAnnotations?: boolean) => Promise<void>;
  saveLatestAnswer: () => Promise<void>;
  savedAnnotations?: readonly NativeAnnotationRecord[];
  getSavedAnnotations?: () => readonly NativeAnnotationRecord[];
  draftIncludeAnnotations?: boolean;
  setDraftIncludeAnnotations?: (value: boolean) => void;
  jumpToPage?: (pageIndex: number) => void;
  verifyClaimInNote?: (note: Zotero.Item, editor: HTMLElement) => Promise<void>;
  generateMeetingOutline?: (note?: Zotero.Item) => Promise<void>;
  openPhrasebankDrawer?: (note?: Zotero.Item, editor?: HTMLElement) => void;
}

export function syncNotesAnnotationSlot(
  container: HTMLElement,
  count: number,
): void {
  const slot = container.querySelector(
    ".rw-note-ann-slot",
  ) as HTMLElement | null;
  if (slot) {
    slot.hidden = count <= 0;
  }
  const researchBar = (slot?.closest(".rw-note-research-bar") ??
    container.querySelector(".rw-note-research-bar")) as HTMLElement | null;
  if (researchBar) {
    researchBar.hidden = !Array.from(researchBar.children).some(
      (el) => !(el as HTMLElement).hidden,
    );
  }
}

export function renderNotesView(ctx: NotesViewContext): void {
  const { doc, content, footer, attachment } = ctx;
  const root = html(doc, "div", undefined, "rw-note");
  const tools = html(doc, "div", undefined, "rw-note-toolbar");
  const select = html(doc, "select");
  select.setAttribute("aria-label", "当前研究笔记");
  const placeholder = html(doc, "option", "选择原生笔记");
  placeholder.value = "";
  select.append(placeholder);

  const parent = attachment.parentItem || attachment;
  const notes = parent.isRegularItem()
    ? parent
        .getNotes()
        .map((id) => Zotero.Items.get(id))
        .filter((n) => n?.isNote() && !n.deleted)
    : [];
  if (ctx.note && !notes.some((n) => n.id === ctx.note!.id)) {
    notes.push(ctx.note);
  }
  for (const note of notes) {
    const option = html(
      doc,
      "option",
      String(
        note.getField("title") ||
          note
            .getNote()
            .replace(/<[^>]*>/g, "")
            .slice(0, 60),
      ),
    );
    option.value = note.key;
    select.append(option);
  }
  select.value = ctx.note?.key || "";
  select.addEventListener("change", () => {
    const note = Zotero.Items.getByLibraryAndKey(
      attachment.libraryID,
      select.value,
    );
    if (validNoteDestination(note, noteDestinationScope(attachment))) {
      ctx.setNote(note);
      void ctx.remember();
      ctx.render();
    }
  });

  tools.append(
    select,
    menuDetails(
      doc,
      "新建",
      [
        [
          "精读笔记",
          async () => {
            ctx.setNote(await createWorkspaceNote(attachment));
            await ctx.remember();
            ctx.render();
          },
        ],
        [
          "专题笔记",
          async () => {
            const note = await createWorkspaceNote(
              attachment,
              ctx.project?.title || "研究专题",
            );
            ctx.setNote(note);
            if (ctx.project && ctx.paper) {
              ctx.project.noteKey = note.key;
              await saveProjects(ctx.paper.libraryURI, ctx.projects);
            }
            await ctx.remember();
            ctx.render();
          },
        ],
      ],
      ctx.button,
    ),
  );
  root.append(tools);

  let editorEl: HTMLElement | undefined;
  if (ctx.note) {
    const activeNote = ctx.note;
    const name = html(doc, "input");
    name.value = String(activeNote.getField("title"));
    name.setAttribute("aria-label", "笔记名");
    const naming = html(doc, "div", undefined, "rw-note-naming");
    name.readOnly = true;
    name.title = "点击修改笔记名称";
    name.addEventListener("click", () => {
      name.readOnly = false;
      name.select();
    });
    const saveName = async () => {
      if (name.readOnly) return;
      name.readOnly = true;
      try {
        await renameWorkspaceNote(activeNote, name.value);
        ctx.say("名称已保存");
      } catch (e) {
        name.value = String(activeNote.getField("title"));
        ctx.error(e);
      }
    };
    name.addEventListener("blur", () => void saveName());
    name.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        name.blur();
        event.preventDefault();
      }
    });
    naming.append(name);
    root.append(naming);

    const layout = html(doc, "select");
    layout.setAttribute("aria-label", "Word 排版");
    for (const [value, label] of [
      ["reading-table", "表格精读排版"],
      ["free", "自由文档排版"],
    ]) {
      const option = html(doc, "option", label);
      option.value = value;
      layout.append(option);
    }
    layout.value = activeNote.parentID ? "reading-table" : "free";
    const editor = nativeNoteEditor(doc, activeNote);
    editorEl = editor;

    const exportMenu = menuDetails(
      doc,
      "导出",
      [
        [
          "Word 并归档",
          () =>
            ctx.run("正在导出 Word…", async () => {
              await exportWord(
                activeNote,
                attachment,
                layout.value === "free" ? "free" : "reading-table",
              );
              ctx.say("Word 已保存到 Zotero");
            }),
        ],
        [
          "Markdown",
          () =>
            ctx.run("正在导出 Markdown…", async () => {
              Zotero.File.reveal(await exportMarkdown(activeNote));
              ctx.say("Markdown 已导出");
            }),
        ],
      ],
      ctx.button,
    );
    exportMenu.querySelector(".rw-menu-items")!.append(layout);

    tools.append(
      ctx.button("生成精读草稿", () =>
        ctx.generateDraft(Boolean(ctx.draftIncludeAnnotations)),
      ),
      exportMenu,
      menuDetails(
        doc,
        "更多",
        [
          [
            "设为本篇默认笔记",
            () => {
              setDefaultNoteDestination(
                noteDestinationScope(attachment),
                activeNote,
              );
              ctx.say(`默认笔记已设为「${noteDestinationTitle(activeNote)}」`);
            },
          ],
          [
            "选择其他笔记",
            async () => {
              const choice = await chooseNoteDestination({
                scope: noteDestinationScope(attachment),
                owner: doc,
                preferred: activeNote,
                forceChoose: true,
                allowCreate: false,
                anchor: ctx.panel,
              });
              if (!choice?.note || ctx.closed()) return;
              ctx.setNote(choice.note);
              if (choice.remember) {
                setDefaultNoteDestination(
                  noteDestinationScope(attachment),
                  choice.note,
                );
              }
              await ctx.remember();
              ctx.render();
            },
          ],
          ["编辑源码", () => toggleMarkdown(activeNote, editor)],
          ["切回正文", () => setNativeNoteMode(editor, false)],
          ["独立笔记窗口", () => openNote(activeNote)],
        ],
        ctx.button,
      ),
    );
    editor.classList.add("rw-note-editor");
    root.append(editor);
  } else {
    root.append(
      emptyState(doc, {
        icon: "note",
        title: "尚未选择笔记",
        description:
          "选择已有笔记，或创建精读、专题笔记。正文会随 Zotero 同步。",
        className: "rw-empty",
      }),
    );
  }

  // Writing & Verification Accelerators Bar (gated by feature flags)
  const researchBar = html(doc, "div", undefined, "rw-note-research-bar");
  let hasExtraActions = false;
  if (ctx.note && isFeatureEnabled("linkedAnnotations")) {
    hasExtraActions = true;
    const readLiveAnnotations = () =>
      (ctx.getSavedAnnotations?.() ?? ctx.savedAnnotations ?? []).filter(
        (a) => !a.deleted,
      );
    const annSlot = html(doc, "span", undefined, "rw-note-ann-slot");
    annSlot.hidden = readLiveAnnotations().length === 0;
    if (ctx.setDraftIncludeAnnotations) {
      const optLabel = html(doc, "label", undefined, "rw-inline-check");
      optLabel.title =
        "默认关闭；勾选后生成精读草稿会把当前 PDF 高亮与批注作为只读重点提示传给 Agent（不会代写个人记录）";
      const cb = html(doc, "input") as HTMLInputElement;
      cb.type = "checkbox";
      cb.checked = Boolean(ctx.draftIncludeAnnotations);
      cb.addEventListener("change", () =>
        ctx.setDraftIncludeAnnotations?.(cb.checked),
      );
      optLabel.append(cb, doc.createTextNode("草稿附带我的标注"));
      annSlot.append(optLabel);
    }
    annSlot.append(
      ctx.button("标注汇总", () => {
        const existing = content.querySelector(".rw-ann-summary");
        if (existing) {
          existing.remove();
          return;
        }
        const activeNote = ctx.note!;
        const annotations = readLiveAnnotations();
        if (!annotations.length) {
          ctx.say("暂无 PDF 标注。");
          return;
        }
        let colorFilter = "";
        const card = html(doc, "div", undefined, "rw-preview rw-ann-summary");
        const renderSummary = () => {
          card.replaceChildren();
          const head = html(doc, "div", undefined, "rw-ref-popover-head");
          head.append(
            html(doc, "strong", `按颜色标注汇总 (${annotations.length})`),
          );
          const closeBtn = setCloseButtonIcon(
            ctx.button("", () => card.remove()),
            doc,
            "关闭标注汇总",
            "关闭",
          );
          head.append(closeBtn);
          card.append(head);

          const counts = new Map<string, number>();
          for (const a of annotations) {
            const c = String(a.color || "#ffd400").toLowerCase();
            counts.set(c, (counts.get(c) || 0) + 1);
          }
          const chips = html(doc, "div", undefined, "rw-actions");
          const allBtn = ctx.button(`全部 (${annotations.length})`, () => {
            colorFilter = "";
            renderSummary();
          });
          allBtn.dataset.active = String(!colorFilter);
          chips.append(allBtn);
          for (const [color, count] of counts) {
            const b = ctx.button(
              `${COLOR_NAMES[color] || color} (${count})`,
              () => {
                colorFilter = color;
                renderSummary();
              },
            );
            b.dataset.active = String(colorFilter === color);
            b.style.borderColor = color;
            chips.append(b);
          }
          card.append(chips);

          const list = html(doc, "div", undefined, "rw-ann-summary-list");
          const visible = annotations.filter(
            (a) =>
              !colorFilter ||
              String(a.color || "#ffd400").toLowerCase() === colorFilter,
          );
          for (const a of visible) {
            const row = html(doc, "div", undefined, "rw-ann-summary-item");
            const color = String(a.color || "#ffd400").toLowerCase();
            row.style.borderLeftColor = color;
            const text = a.text?.trim()
              ? `“${a.text.replace(/\s+/g, " ").trim().slice(0, 180)}”`
              : "[区域标注]";
            const pIdx = annotationPageIndex(a.position);
            row.append(html(doc, "span", text));
            if (a.comment?.trim()) {
              row.append(html(doc, "small", `批注：${a.comment.trim()}`));
            }
            if (pIdx !== undefined && ctx.jumpToPage) {
              row.append(
                ctx.button(`p.${pIdx + 1}`, () => ctx.jumpToPage?.(pIdx)),
              );
            }
            list.append(row);
          }
          card.append(list);

          const actions = html(doc, "div", undefined, "rw-actions");
          actions.append(
            ctx.button("按颜色汇总写入笔记", async () => {
              const md = formatAnnotationsMarkdown(
                annotations,
                attachment,
                colorFilter || undefined,
              );
              if (!md) {
                ctx.say("当前筛选下没有可写入的标注。");
                return;
              }
              await appendAnswer(activeNote, md, "按颜色标注汇总");
              card.remove();
              ctx.render();
              ctx.say("已按颜色汇总标注写入当前笔记。");
            }),
          );
          card.append(actions);
        };
        renderSummary();
        content.prepend(card);
      }),
    );
    researchBar.append(annSlot);
  }
  if (
    ctx.note &&
    editorEl &&
    isFeatureEnabled("claimVerification") &&
    ctx.verifyClaimInNote
  ) {
    hasExtraActions = true;
    researchBar.append(
      ctx.button("核验论断证据", () =>
        ctx.verifyClaimInNote!(ctx.note!, editorEl!),
      ),
    );
  }
  if (isFeatureEnabled("meetingOutline") && ctx.generateMeetingOutline) {
    hasExtraActions = true;
    researchBar.append(
      ctx.button("生成组会提纲", () => ctx.generateMeetingOutline!(ctx.note)),
    );
  }
  if (isFeatureEnabled("phrasebank") && ctx.openPhrasebankDrawer) {
    hasExtraActions = true;
    researchBar.append(
      ctx.button("学术句式库", () =>
        ctx.openPhrasebankDrawer!(ctx.note, editorEl),
      ),
    );
  }
  if (hasExtraActions) {
    researchBar.hidden = !Array.from(researchBar.children).some(
      (el) => !(el as HTMLElement).hidden,
    );
    root.append(researchBar);
  }

  if (ctx.latestAnswer) {
    footer.append(
      ctx.button("保存刚才的问答", async () => {
        await ctx.saveLatestAnswer();
        ctx.render();
      }),
    );
  }
  content.append(root);
}
