import { emptyState, html } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { openNote } from "./notes";
import {
  matchReferencesInLibrary,
  parseDocumentReferences,
  type ParsedReference,
} from "./referenceParser";
import {
  incomingRelations,
  loadRelationIndex,
  rebuildRelationIndex,
  type LibraryRelationIndex,
} from "./relationIndex";
import {
  createProject,
  deleteProject,
  renameProject,
  saveProjects,
} from "./store";
import { loadReadingQueue, summarizeQueueStages } from "./readingQueue";
import type { PaperRef, ProjectState, ReadingDocument } from "./types";

export interface ProjectViewContext {
  doc: Document;
  content: HTMLElement;
  attachment: Zotero.Item;
  paper?: PaperRef;
  document?: ReadingDocument;
  note?: Zotero.Item;
  projects: ProjectState[];
  projectID: string;
  closed: () => boolean;
  say: (message: string, error?: boolean) => void;
  button: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement;
  run: (
    title: string,
    work: (signal: AbortSignal) => Promise<void>,
  ) => Promise<void>;
  setProjects: (projects: ProjectState[], projectID?: string) => void;
  openNoteInTab: (note: Zotero.Item) => void;
  remember: () => Promise<void>;
  render: () => void;
  renderCodeLinksSection?: (
    container: HTMLElement,
    project: ProjectState,
  ) => void;
  renderEvidenceMatrixSection?: (
    container: HTMLElement,
    project: ProjectState,
  ) => void;
  renderPaperStageBadge?: (ref: {
    libraryURI: string;
    itemKey: string;
  }) => string;
  matchedReferences?: ParsedReference[];
  startCrossPaperChat?: () => Promise<void>;
}

export function renderProjectView(ctx: ProjectViewContext): void {
  const { doc, content, attachment, paper } = ctx;
  if (!paper) {
    content.append(html(doc, "p", "正在打开论文…", "rw-empty"));
    return;
  }

  // Project Selector + CRUD
  const projectBar = html(doc, "div", undefined, "rw-project-bar");
  const picker = html(doc, "select");
  picker.setAttribute("aria-label", "当前研究项目");
  for (const project of ctx.projects) {
    const o = html(doc, "option", project.title);
    o.value = project.id;
    picker.append(o);
  }
  picker.value = ctx.projectID;
  picker.addEventListener("change", () => {
    ctx.setProjects(ctx.projects, picker.value);
    void ctx.remember();
    ctx.render();
  });
  projectBar.append(picker);

  const crudRow = html(doc, "div", undefined, "rw-actions");
  const inlineFormHost = html(doc, "div", undefined, "rw-inline-form-host");
  const openInlineProjectForm = (
    placeholder: string,
    initialValue: string,
    onSubmit: (value: string) => Promise<void>,
  ) => {
    inlineFormHost.replaceChildren();
    const wrap = html(doc, "div", undefined, "rw-inline-editor");
    const input = html(doc, "input") as HTMLInputElement;
    input.type = "text";
    input.placeholder = placeholder;
    input.value = initialValue;
    const row = html(doc, "div", undefined, "rw-actions");
    const okBtn = ctx.button("确定", async () => {
      const value = input.value.trim();
      if (!value) return;
      await onSubmit(value);
    });
    const cancelBtn = ctx.button("取消", () => {
      inlineFormHost.replaceChildren();
    });
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" && !ev.isComposing) {
        ev.preventDefault();
        okBtn.click();
      } else if (ev.key === "Escape") {
        inlineFormHost.replaceChildren();
      }
    });
    row.append(okBtn, cancelBtn);
    wrap.append(input, row);
    inlineFormHost.append(wrap);
    input.focus();
    input.select();
  };
  const win = doc.defaultView;
  crudRow.append(
    ctx.button("新建项目", () => {
      openInlineProjectForm("输入新研究项目名称…", "", async (title) => {
        const { projects, created } = await createProject(
          paper.libraryURI,
          title,
        );
        ctx.setProjects(projects, created.id);
        await ctx.remember();
        ctx.render();
        ctx.say(`已创建项目「${created.title}」`);
      });
    }),
    ctx.button("重命名", () => {
      const current = ctx.projects.find((p) => p.id === ctx.projectID);
      if (!current) return;
      openInlineProjectForm("输入新项目名称…", current.title, async (title) => {
        if (title === current.title) {
          inlineFormHost.replaceChildren();
          return;
        }
        const projects = await renameProject(
          paper.libraryURI,
          current.id,
          title,
        );
        ctx.setProjects(projects, current.id);
        ctx.render();
        ctx.say(`项目已重命名为「${title}」`);
      });
    }),
    ctx.button("删除", async () => {
      if (ctx.projects.length <= 1) {
        ctx.say("至少保留一个研究项目。", true);
        return;
      }
      const current = ctx.projects.find((p) => p.id === ctx.projectID);
      if (!current) return;
      if (win?.confirm && !win.confirm(`确定删除项目「${current.title}」？`))
        return;
      const next = await deleteProject(paper.libraryURI, current.id);
      ctx.setProjects(next, next[0]?.id);
      await ctx.remember();
      ctx.render();
      ctx.say(`已删除项目「${current.title}」`);
    }),
  );
  content.append(projectBar, crudRow, inlineFormHost);

  const project =
    ctx.projects.find((p) => p.id === ctx.projectID) || ctx.projects[0];
  if (!project) return;

  content.append(
    ctx.button("将当前论文固定到项目", async () => {
      if (
        !project.papers.some(
          (p) =>
            p.itemKey === paper.itemKey && p.libraryURI === paper.libraryURI,
        )
      ) {
        project.papers.push({
          libraryURI: paper.libraryURI,
          itemKey: paper.itemKey,
        });
        await saveProjects(paper.libraryURI, ctx.projects);
      }
      ctx.render();
    }),
  );

  const progressLine = html(doc, "p", "", "rw-project-progress");
  if (isFeatureEnabled("readingQueue") && project.papers.length) {
    void loadReadingQueue(paper.libraryURI).then((queue) => {
      if (ctx.closed() || !progressLine.isConnected) return;
      const stats = summarizeQueueStages(
        project.papers.map((p) => p.itemKey),
        queue,
      );
      progressLine.textContent = `队列进度：共 ${stats.total} 篇 · 未读 ${stats.unread} · 速览 ${stats.skimming} · 精读中 ${stats.deepReading} · 已批注/入库 ${stats.annotated + stats.synthesized}`;
    });
  }
  content.append(progressLine);

  const list = html(doc, "ul");
  for (const ref of project.papers) {
    const item = Zotero.Items.getByLibraryAndKey(
      attachment.libraryID,
      ref.itemKey,
    );
    const stageText = ctx.renderPaperStageBadge?.(ref);
    const label = item
      ? `${String(item.getField("title"))}${stageText ? ` [${stageText}]` : ""}`
      : `论文 ${ref.itemKey}（尚未同步到本机）`;
    const li = html(doc, "li");
    if (item && !item.deleted && ref.itemKey !== paper.itemKey) {
      li.append(
        ctx.button(label, () =>
          (Zotero.getActiveZoteroPane() as any).selectItem(item.id),
        ),
      );
    } else {
      li.textContent = label;
    }
    list.append(li);
  }
  content.append(list);

  if (ctx.startCrossPaperChat && project.papers.length >= 2) {
    content.append(
      ctx.button("基于本项目发起跨论文问答", () => ctx.startCrossPaperChat!()),
    );
  }

  // Paper-to-Code linkage slot (Feature 6)
  if (isFeatureEnabled("paperToCode") && ctx.renderCodeLinksSection) {
    ctx.renderCodeLinksSection(content, project);
  }

  // Evidence Matrix slot (Feature 5)
  if (isFeatureEnabled("evidenceMatrix") && ctx.renderEvidenceMatrixSection) {
    ctx.renderEvidenceMatrixSection(content, project);
  }

  // Native Zotero related items
  const parent = attachment.parentItem || attachment;
  if (parent.isRegularItem()) {
    content.append(html(doc, "h3", "用户确认的相关论文"));
    for (const key of parent.relatedItems || []) {
      const item = Zotero.Items.getByLibraryAndKey(parent.libraryID, key);
      if (item && !item.deleted)
        content.append(
          ctx.button(String(item.getField("title")), () =>
            (Zotero.getActiveZoteroPane() as any).selectItem(item.id),
          ),
        );
    }
    const related = html(doc, "select");
    related.setAttribute("aria-label", "关联项目内论文");
    for (const ref of project.papers.filter((p) => p.itemKey !== parent.key)) {
      const item = Zotero.Items.getByLibraryAndKey(
        parent.libraryID,
        ref.itemKey,
      );
      if (!item || item.deleted) continue;
      const option = html(doc, "option", String(item.getField("title")));
      option.value = item.key;
      related.append(option);
    }
    content.append(
      related,
      ctx.button("建立原生双向关联", async () => {
        const other = Zotero.Items.getByLibraryAndKey(
          parent.libraryID,
          related.value,
        );
        if (!other || !other.isRegularItem())
          throw new Error("请先将相关论文固定到本项目。");
        await Zotero.DB.executeTransaction(async () => {
          parent.addRelatedItem(other);
          other.addRelatedItem(parent);
          await parent.save();
          await other.save();
        });
        ctx.say("已保存为 Zotero 原生相关条目，可随题录同步。");
        ctx.render();
      }),
    );
  }

  // Glossary
  content.append(html(doc, "h3", "项目术语表"));
  const glossary = html(doc, "textarea");
  glossary.value = project.glossary;
  glossary.setAttribute("aria-label", "项目术语表");
  glossary.placeholder = "每行一条术语对照，例如：state space = 状态空间";
  content.append(
    glossary,
    ctx.button("保存术语表", async () => {
      project.glossary = glossary.value;
      await saveProjects(paper.libraryURI, ctx.projects);
      ctx.say("项目术语表已保存。");
    }),
  );

  if (project.noteKey) {
    content.append(
      ctx.button("打开项目笔记", () => {
        const note = Zotero.Items.getByLibraryAndKey(
          attachment.libraryID,
          project.noteKey!,
        );
        if (note && note.isNote()) ctx.openNoteInTab(note);
      }),
    );
  }

  // Incremental Relation Index
  const backlinkBox = html(doc, "div", undefined, "rw-preview");
  const backlinkHeader = html(doc, "h3", "指向当前论文的笔记链接与引文");
  const backlinkList = html(doc, "div");
  backlinkBox.append(backlinkHeader, backlinkList);
  const renderBacklinks = (index: LibraryRelationIndex | undefined) => {
    const incoming = incomingRelations(index, [
      paper.itemKey,
      paper.attachmentKey,
      ctx.note?.key || "",
    ]);
    backlinkHeader.textContent = `${incoming.length} 条指向当前论文的笔记链接与引文`;
    backlinkList.replaceChildren();
    if (!incoming.length) {
      backlinkList.append(
        emptyState(doc, {
          title: index ? "暂无反向引用" : "尚未建立关系索引",
          description: index
            ? "暂无其他笔记引用或链接到此论文。"
            : "点击下方按钮即可首次扫描并开启增量更新。",
          className: "rw-empty",
        }),
      );
      return;
    }
    for (const rel of incoming) {
      const label = `${rel.kind === "cites" ? "原生引文" : "笔记链接"}：${rel.fromTitle}${rel.parentTitle ? `（${rel.parentTitle}）` : ""}`;
      const a = html(doc, "a", label);
      a.href = rel.from;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        const key =
          rel.fromKey || rel.from.split("/").filter(Boolean).at(-1) || "";
        const source = Zotero.Items.getByLibraryAndKey(
          attachment.libraryID,
          key,
        );
        if (source && source.isNote()) openNote(source);
      });
      const p = html(doc, "p");
      p.append(a);
      backlinkList.append(p);
    }
  };
  void loadRelationIndex(paper.libraryURI).then((idx) => {
    if (!ctx.closed() && backlinkBox.isConnected) renderBacklinks(idx);
  });
  content.append(
    ctx.button("重建笔记反向索引", () =>
      ctx.run("正在索引笔记链接…", async () => {
        const { index, noteCount } = await rebuildRelationIndex(
          attachment.libraryID,
          paper.libraryURI,
        );
        if (ctx.closed()) return;
        renderBacklinks(index);
        ctx.say(
          `已索引 ${noteCount} 篇笔记，共 ${index.relations.length} 条关系。`,
        );
      }),
    ),
    backlinkBox,
  );

  // Parsed References & Local Library Matching
  if (ctx.document) {
    const refBox = html(doc, "details", undefined, "rw-preview");
    const parsed = ctx.matchedReferences?.length
      ? ctx.matchedReferences
      : parseDocumentReferences(ctx.document);
    const refSummary = html(
      doc,
      "summary",
      `参考文献列表（识别 ${parsed.length} 条）`,
    );
    const refContent = html(doc, "div");
    refBox.append(refSummary, refContent);
    let loadedMatches = Boolean(
      ctx.matchedReferences?.some((r) => r.matchedItemKey),
    );
    const renderRefs = (rows: ParsedReference[]) => {
      refContent.replaceChildren();
      if (!rows.length) {
        refContent.append(
          emptyState(doc, {
            title: "未识别出参考文献",
            description: "未能从正文末尾识别出参考文献条目。",
            className: "rw-empty",
          }),
        );
        return;
      }
      for (const r of rows.slice(0, 80)) {
        const p = html(doc, "p", `[${r.index}] ${r.raw}`);
        if (r.matchedItemKey) {
          const jump = ctx.button(
            `打开库内：${r.matchedTitle || r.matchedItemKey}`,
            () => {
              const matched = Zotero.Items.getByLibraryAndKey(
                attachment.libraryID,
                r.matchedItemKey!,
              );
              if (matched)
                (Zotero.getActiveZoteroPane() as any).selectItem(matched.id);
            },
          );
          p.append(doc.createTextNode(" "), jump);
        }
        refContent.append(p);
      }
    };
    refBox.addEventListener("toggle", () => {
      if (!refBox.open || loadedMatches) return;
      loadedMatches = true;
      void matchReferencesInLibrary(
        parsed,
        attachment.libraryID,
        parent.key,
      ).then((matched) => {
        if (!ctx.closed() && refBox.isConnected) renderRefs(matched);
      });
    });
    renderRefs(parsed);
    content.append(refBox);
  }

  // Existing Word attachments
  const words = parentWordAttachments(attachment);
  if (words.length) {
    content.append(html(doc, "h3", "已有 Word 笔记"));
    for (const word of words)
      content.append(
        ctx.button(String(word.getField("title")), () =>
          (Zotero.getActiveZoteroPane() as any).viewAttachment(word.id),
        ),
      );
  }
}

function parentWordAttachments(attachment: Zotero.Item): Zotero.Item[] {
  const parent = attachment.parentItem;
  if (!parent) return [];
  return parent
    .getAttachments()
    .map((id) => Zotero.Items.get(id))
    .filter(
      (item) =>
        item?.isAttachment() && /\.docx?$/i.test(item.attachmentFilename || ""),
    );
}
