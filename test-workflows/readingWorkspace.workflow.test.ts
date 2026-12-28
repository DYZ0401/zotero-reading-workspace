import { assert } from "chai";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import {
  translateArticle,
  loadArticleTranslation,
  type ArticleEngine,
  validateTranslatedUnit,
  configuredArticleEngine,
} from "../src/readingWorkspace/readingTranslation";
import { exportArticlePDF } from "../src/readingWorkspace/articleExport";
import { exportStep } from "../src/readingWorkspace/localPdfPrinter";
import { readJSON, writeJSON } from "../src/readingWorkspace/store";
import {
  createWorkspaceNote,
  applyDraft,
  appendAnswer,
  renameWorkspaceNote,
} from "../src/readingWorkspace/notes";
import { workflowPrompt } from "../src/readingWorkspace/workflow";
import {
  prepareReadingFigures,
  readingDraftPreview,
} from "../src/readingWorkspace/draftFigures";
import { formatReadingDraft } from "../src/readingWorkspace/draftPolicy";
import { renderPdfPageToDataUrl } from "../src/services/pdf/pdfPageCapture";
import {
  createAgentRun,
  appendAgentRunEvent,
} from "../src/agent/store/traceStore";
import { readNativeNoteHtml } from "../src/services/notePersistence";
import { exportWord, exportMarkdown } from "../src/readingWorkspace/exporting";
import { unzipSync, strFromU8 } from "fflate";
declare const Zotero: any;
declare const IOUtils: any;
describe("workflow: source PDF and continuous translated article", function () {
  this.timeout(240000);
  let parent: any, pdf: any, workspace: any;
  const source = "A controller minimizes tracking error under a known payload.";
  const target = "控制器在已知负载下将跟踪误差降至最小。";
  let requests = 0;
  const engine: ArticleEngine = {
    id: "fixture-ai",
    label: "测试翻译",
    ai: true,
    async translate(batch, signal) {
      assert.isFalse(signal.aborted);
      requests++;
      return {
        translations: batch.units.map((u) => ({
          id: u.id,
          text: u.text.includes("controller minimizes")
            ? target
            : "译文 " + u.text,
        })),
        glossary: "controller = 控制器\npayload = 负载",
        usage: { input: 100, output: 80, cached: 20 },
      };
    },
  };
  async function until(check: () => any, label: string) {
    const end = Date.now() + 30000;
    while (Date.now() < end) {
      if (await check()) return;
      await Zotero.Promise.delay(50);
    }
    assert.fail(label);
  }
  function button(label: string) {
    const value = [...workspace.shell.querySelectorAll("button")].find(
      (b: any) => b.textContent === label,
    );
    assert.isOk(value, label);
    return value;
  }
  async function rejects(promise: Promise<unknown>, pattern: RegExp) {
    let error: unknown;
    try {
      await promise;
    } catch (e) {
      error = e;
    }
    assert.match(String(error), pattern);
  }
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", "Source linked controller study");
    parent.setCreators([
      { firstName: "Test", lastName: "Workspace", creatorType: "author" },
    ]);
    parent.setField("date", "2026");
    await parent.saveTx();
    const file = await PDFDocument.create(),
      font = await file.embedFont(StandardFonts.Helvetica);
    for (let page = 0; page < 2; page++) {
      const p = file.addPage([612, 792]);
      p.drawText("Controller study", { x: 72, y: 740, size: 19, font });
      p.drawText(page === 0 ? "Abstract" : "1. Method", {
        x: 72,
        y: 705,
        size: 15,
        font,
      });
      p.drawText(source, { x: 72, y: 675, size: 11, font });
      p.drawText("The sampling frequency is 50 Hz and the gain is 0.5.", {
        x: 72,
        y: 650,
        size: 11,
        font,
      });
      p.drawRectangle({
        x: 72,
        y: 420,
        width: 450,
        height: 150,
        color: rgb(0.92, 0.95, 0.98),
        borderWidth: 1,
        borderColor: rgb(0.2, 0.3, 0.4),
      });
      p.drawText("Reference -> Controller -> Robot", {
        x: 100,
        y: 490,
        size: 15,
        font,
      });
      p.drawText("Figure 1. Tracking control loop.", {
        x: 72,
        y: 402,
        size: 10,
        font,
      });
    }
    const path =
      Zotero.getTempDirectory().path + "/Source linked controller study.pdf";
    await IOUtils.write(path, await file.save());
    pdf = await Zotero.Attachments.importFromFile({
      file: path,
      parentItemID: parent.id,
    });
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(pdf);
    await workspace.ready;
  });
  after(async function () {
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("uses native SDT source ranges and a real HTML translation pane", function () {
    assert.isOk(workspace.document, workspace.status.textContent);
    assert.equal(workspace.document.parser, "sdt");
    assert.isAbove(workspace.document.units.length, 0);
    assert.isOk(workspace.translatedPane.querySelector("article"));
    assert.isNotOk(workspace.translatedPane.querySelector("browser"));
    assert.isTrue(workspace.panel.hidden);
    assert.notInclude(workspace.shell.textContent, "页内近似");
    assert.notInclude(workspace.shell.textContent, "校准对应");
    assert.notInclude(workspace.shell.textContent, "对照阅读");
    assert.isNotOk(workspace.translatedPane.querySelector(".rw-card"));
  });
  it("loads real PDF figure crops without a parsing or translation request", async function () {
    const figures = workspace.document.blocks.filter(
      (b: any) => b.kind === "figure",
    );
    assert.isAbove(figures.length, 0);
    const data = await workspace.adapter.crop(figures[0]);
    assert.match(data, /^data:image\/png;base64,/);
    workspace.translatedPane
      .querySelector("figure")
      ?.scrollIntoView({ block: "center" });
    await until(
      () =>
        workspace.translatedPane.querySelector("figure img")?.naturalWidth > 20,
      "native figure crop visible",
    );
    assert.equal(requests, 0);
  });
  it("translates in batches, preserves IDs and reopens from cache without requests", async function () {
    const snapshot = workspace.articleTranslation;
    await translateArticle(workspace.document, snapshot, engine, {
      signal: new AbortController().signal,
      save: async () => {},
      progress: (s) => workspace.articleView.update(s),
    });
    assert.isAbove(requests, 0);
    const unit = workspace.document.units.find((u: any) =>
      u.quote.includes("controller minimizes"),
    );
    assert.isOk(unit);
    assert.equal(snapshot.rows[unit.blockId].text, target);
    assert.include(workspace.translatedPane.textContent, target);
    const before = requests;
    await translateArticle(workspace.document, snapshot, engine, {
      signal: new AbortController().signal,
      save: async () => {},
      progress: () => {},
    });
    assert.equal(requests, before);
    assert.isAbove(snapshot.usage.input, 0);
  });
  it("starts a real workspace translation action in the installed add-on sandbox", async function () {
    const unit = workspace.document.units.find((u: any) =>
        u.quote.includes("controller minimizes"),
      ),
      before = requests;
    await workspace.translateArticleJob([unit.blockId], true, false, engine);
    assert.equal(
      workspace.status.dataset.error,
      "false",
      workspace.status.textContent,
    );
    assert.equal(
      requests,
      before + 1,
      "the workspace action must reach its engine",
    );
    assert.equal(workspace.articleTranslation.rows[unit.blockId].text, target);
  });
  it("hints both ways without scrolling, and navigates only on explicit action", async function () {
    const unit = workspace.document.units.find((u: any) =>
      u.quote.includes("controller minimizes"),
    );
    const position = await workspace.adapter.position(unit);
    const original = workspace.adapter.pdfViewer.container,
      article = workspace.articleView.scroller;
    original.scrollTop = 150;
    article.scrollTop = 120;
    workspace.articleView.mode = "independent";
    await Zotero.Promise.delay(100);
    const before = [original.scrollTop, article.scrollTop],
      annotations = pdf.getAnnotations().length;
    await workspace.acceptSelection({ text: source, position }, "preview");
    assert.include(workspace.selectedUnitIDs, unit.blockId);
    assert.deepEqual([original.scrollTop, article.scrollTop], before);
    assert.isOk(workspace.translatedPane.querySelector(".rw-unit-hint"));
    await workspace.acceptArticleSelection([unit.blockId], target, "preview");
    assert.deepEqual([original.scrollTop, article.scrollTop], before);
    assert.isOk(
      workspace.adapter.pdfWindow.document.querySelector(".rw-source-hint"),
    );
    await workspace.acceptArticleSelection([unit.blockId], target, "locate");
    assert.equal(pdf.getAnnotations().length, annotations);
  });
  it("uses source geometry for repeated sentences across pages and rotations", async function () {
    const matching = workspace.document.units.filter((u: any) =>
      u.quote.includes("controller minimizes"),
    );
    assert.isAtLeast(matching.length, 2);
    const first = matching.find((u: any) => u.locations[0]?.pageIndex === 0),
      position = await workspace.adapter.position(first),
      a = workspace.adapter;
    workspace.articleView.mode = "independent";
    a.pdfViewer.pagesRotation = 90;
    await Zotero.Promise.delay(180);
    const before = a.pdfViewer.container.scrollTop;
    await workspace.acceptSelection({ text: source, position }, "preview");
    assert.include(workspace.selectedUnitIDs, first.blockId);
    assert.isTrue(
      workspace.selectedUnitIDs.every((id: string) =>
        workspace.document.units
          .find((u: any) => u.blockId === id)
          .locations.every((l: any) => l.pageIndex === 0),
      ),
    );
    await workspace.acceptArticleSelection([first.blockId], target, "preview");
    assert.equal(a.pdfViewer.container.scrollTop, before);
    const hint = a.pdfWindow.document.querySelector(".rw-source-hint");
    assert.isOk(hint);
    assert.isTrue(Number.isFinite(parseFloat(hint.style.left)));
    assert.isAbove(parseFloat(hint.style.height), 0);
    a.pdfViewer.pagesRotation = 0;
    await Zotero.Promise.delay(180);
  });
  it("keeps article DOM and the active selection stable when another batch completes", async function () {
    const d = workspace.shell.ownerDocument,
      span = workspace.translatedPane.querySelector("[data-unit-id]");
    const identity = span,
      selection = d.defaultView.getSelection(),
      range = d.createRange();
    range.selectNodeContents(span);
    selection.removeAllRanges();
    selection.addRange(range);
    const text = selection.toString(),
      id = span.dataset.unitId;
    const snapshot = workspace.articleTranslation;
    const old = snapshot.rows[id];
    if (old) snapshot.rows[id] = { ...old, text: "更新后的译文" };
    workspace.articleView.update(snapshot);
    assert.strictEqual(
      workspace.translatedPane.querySelector("[data-unit-id]"),
      identity,
    );
    assert.equal(selection.toString(), text);
    selection.removeAllRanges();
    await Zotero.Promise.delay(80);
    if (old) snapshot.rows[id] = old;
    workspace.articleView.update(snapshot);
  });
  it("saves bilingual evidence with real citations in a compact native editor", async function () {
    const unit = workspace.document.units.find((u: any) =>
      u.quote.includes("controller minimizes"),
    );
    workspace.note = await createWorkspaceNote(pdf);
    await workspace.acceptArticleSelection([unit.blockId], target, "bilingual");
    const html = await readNativeNoteHtml(workspace.note);
    assert.include(html, source);
    assert.include(html, target);
    assert.include(html, "data-citation=");
    assert.isNotOk(workspace.panel.querySelector(".rw-note-syntax"));
    assert.notInclude(workspace.panel.textContent, "Markdown 语法");
    assert.notInclude(workspace.panel.textContent, "H~2~O");
    const editor = workspace.panel.querySelector("note-editor");
    await until(
      () => editor.dataset.rwMarkdown === "ready",
      "native editor ready",
    );
    assert.include(workspace.panel.textContent, "生成精读草稿");
  });
  it("keeps source zoom and article anchors after divider, font and focus changes", async function () {
    workspace.togglePanel("read");
    workspace.articleView.mode = "independent";
    await Zotero.Promise.delay(600);
    const w = workspace.shell.ownerDocument.defaultView,
      a = workspace.adapter,
      v = a.pdfViewer;
    v.currentScaleValue = "1.7";
    await Zotero.Promise.delay(150);
    v.container.scrollTop = 300;
    v.container.scrollLeft = 160;
    workspace.articleView.scroller.scrollTop = 150;
    await Zotero.Promise.delay(120);
    const before = a.captureView(),
      article = workspace.articleView.savePosition();
    const divider = workspace.layout.pdfDivider,
      start = divider.getBoundingClientRect().x;
    divider.dispatchEvent(
      new w.PointerEvent("pointerdown", {
        pointerId: 91,
        button: 0,
        clientX: start,
        bubbles: true,
      }),
    );
    w.dispatchEvent(
      new w.PointerEvent("pointermove", {
        pointerId: 91,
        clientX: start + 65,
        bubbles: true,
      }),
    );
    w.dispatchEvent(
      new w.PointerEvent("pointerup", {
        pointerId: 91,
        clientX: start + 65,
        bubbles: true,
      }),
    );
    await Zotero.Promise.delay(500);
    const after = a.captureView();
    assert.closeTo(after.scale, before.scale, 0.0001);
    assert.closeTo(after.point[0], before.point[0], 2);
    assert.closeTo(after.point[1], before.point[1], 2);
    assert.equal(workspace.articleView.savePosition().id, article.id);
    await workspace.articleView.setFontSize(20);
    assert.equal(workspace.articleView.savePosition().id, article.id);
    workspace.setPDFFocus("original");
    await Zotero.Promise.delay(350);
    workspace.setPDFFocus("both");
    await Zotero.Promise.delay(500);
    assert.equal(workspace.articleView.savePosition().id, article.id);
    assert.closeTo(a.captureView().scale, before.scale, 0.0001);
    await workspace.articleView.setFontSize(16);
    await a.fitWidth();
  });
  it("retains the last article position after its surface disappears and preserves rollback view fields", async function () {
    workspace.articleView.mode = "independent";
    workspace.articleView.scroller.scrollTop = 280;
    await Zotero.Promise.delay(100);
    const position = workspace.articleView.savePosition(),
      pane = workspace.translatedPane,
      style = pane.style.display;
    pane.style.display = "none";
    try {
      assert.equal(workspace.articleView.savePosition()?.id, position.id);
      const name = workspace.viewName(),
        prior = await readJSON<any>(name);
      await writeJSON(name, { ...prior, translatedKey: "LEGACY01", offset: 3 });
      await workspace.remember();
      const saved = await readJSON<any>(name);
      assert.equal(saved.translatedKey, "LEGACY01");
      assert.equal(saved.offset, 3);
      assert.equal(saved.articlePosition.id, position.id);
    } finally {
      pane.style.display = style;
      await Zotero.Promise.delay(250);
    }
  });
  it("uses the same native annotations and saves modified comments", async function () {
    const unit = workspace.document.units.find((u: any) =>
        u.quote.includes("controller minimizes"),
      ),
      position = await workspace.adapter.position(unit);
    const result = await Zotero.Annotations.saveFromJSON(pdf, {
      key: Zotero.Utilities.generateObjectKey(),
      type: "highlight",
      color: "#ffd400",
      text: source,
      comment: "原生标注",
      pageLabel: "1",
      sortIndex: "00000|000001|00000",
      position,
    });
    assert.include(
      pdf.getAnnotations().map((a: any) => a.id),
      result.id,
    );
    result.annotationComment = "修改后的批注";
    await result.saveTx();
    assert.equal(Zotero.Items.get(result.id).annotationComment, "修改后的批注");
    await Zotero.Items.trashTx(result.id);
    assert.notInclude(
      pdf
        .getAnnotations()
        .filter((a: any) => !a.deleted)
        .map((a: any) => a.id),
      result.id,
    );
  });
  it("exports cached translated text, images, formulas and tables as a PDF attachment", async function () {
    const doc = workspace.document,
      snapshot = workspace.articleTranslation,
      figure = doc.blocks.find((b: any) => b.kind === "figure");
    const sample = {
      ...doc,
      blocks: [
        ...doc.blocks,
        {
          ...figure,
          blockId: "math-export",
          kind: "formula",
          markdown: "$$u_t = K x_t^2$$",
          unitIds: [],
        },
        {
          ...figure,
          blockId: "table-export",
          kind: "table",
          markdown: "| 指标 | 数值 |\n| --- | --- |\n| 频率 | 50 Hz |",
          unitIds: [],
        },
      ],
    };
    const before = requests;
    const result = await exportArticlePDF(
      sample,
      snapshot,
      workspace.adapter,
      pdf,
      new AbortController().signal,
    );
    const bytes = await IOUtils.read(await result.getFilePathAsync());
    assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
    assert.equal(requests, before);
    assert.equal(result.parentID, parent.id);
    assert.include(result.attachmentFilename, "中文译文");
    await IOUtils.write(
      Zotero.DataDirectory.dir.replace(
        /\.scaffold\/test\/data$/,
        ".test-results/reading9-article.pdf",
      ),
      bytes,
    );
  });
  it("exports through the actual installed add-on action and clears its task state", async function () {
    const before = parent.getAttachments().length;
    await workspace.exportTranslatedArticle();
    assert.equal(workspace.jobs.size, 0);
    assert.isNull(workspace.status.querySelector(".rw-task-cancel-chip"));
    assert.include(workspace.status.textContent, "译文 PDF 已保存到 Zotero");
    assert.equal(parent.getAttachments().length, before + 1);
    await Zotero.Reader.open(pdf.id);
  });
  it("releases a failed export task and cancels a printer that never settles", async function () {
    const sample = {
      ...workspace.document,
      blocks: workspace.document.blocks.filter((b: any) => !b.media),
    };
    const before = parent.getAttachments().length;
    await workspace.run("正在导出译文 PDF…", (signal: AbortSignal) =>
      exportArticlePDF(
        sample,
        workspace.articleTranslation,
        workspace.adapter,
        pdf,
        signal,
        {
          print: async () => {
            throw new Error("fixture failed print");
          },
        },
      ),
    );
    assert.include(workspace.status.textContent, "fixture failed print");
    assert.equal(workspace.jobs.size, 0);
    assert.isNull(workspace.status.querySelector(".rw-task-cancel-chip"));
    let printerStarted = false;
    const running = workspace.run("正在导出译文 PDF…", (signal: AbortSignal) =>
      exportArticlePDF(
        sample,
        workspace.articleTranslation,
        workspace.adapter,
        pdf,
        signal,
        {
          print: async () => {
            printerStarted = true;
            return new Promise(() => {});
          },
        },
      ),
    );
    await until(() => printerStarted, "printer started");
    const cancelBtn = workspace.status.querySelector(
      ".rw-task-cancel-chip",
    ) as HTMLButtonElement | null;
    assert.isOk(cancelBtn);
    cancelBtn!.click();
    await running;
    assert.include(workspace.status.textContent, "已取消导出");
    assert.equal(workspace.jobs.size, 0);
    assert.isNull(workspace.status.querySelector(".rw-task-cancel-chip"));
    assert.equal(
      parent.getAttachments().length,
      before,
      "failed/cancelled exports never import attachments",
    );
    let stopped = 0;
    await rejects(
      exportStep(
        new Promise(() => {}),
        new AbortController().signal,
        () => {
          stopped++;
        },
        25,
      ),
      /超时/,
    );
    assert.equal(stopped, 1);
  });
  it("exports the native note to Word and Markdown with real citation fields", async function () {
    await renameWorkspaceNote(workspace.note, "2026_Workspace_控制器研究");
    const result = await exportWord(workspace.note, pdf, "reading-table"),
      zip = unzipSync(await IOUtils.read(await result.getFilePathAsync())),
      xml = strFromU8(zip["word/document.xml"]);
    assert.include(xml, "ZOTERO_ITEM CSL_CITATION");
    assert.include(xml, parent.key);
    assert.include(xml, "ZOTERO_BIBL");
    assert.notInclude(xml, "altChunk");
    assert.include(xml, source);
    assert.include(xml, target);
    assert.include(xml, 'w:w="11906"');
    const markdown = await exportMarkdown(workspace.note);
    assert.include(
      new TextDecoder().decode(await IOUtils.read(markdown)),
      target,
    );
    const workflow = await workflowPrompt(pdf);
    assert.include(workflow.prompt, "不要给每段附本篇 PDF 页码");
    assert.include(workflow.prompt, "RW_READING_REPORT");
    assert.notInclude(workflow.prompt, "research-vault-paper-reading-workflow");
  });
  it("keeps the compact interface usable in a narrow window and captures the rendered article", async function () {
    workspace.togglePanel("read");
    const w = workspace.shell.ownerDocument.defaultView;
    w.resizeTo(1440, 940);
    await Zotero.Promise.delay(400);
    await workspace.adapter.navigatePage(0, 0);
    workspace.articleView.scroller.scrollTop = 0;
    const capture = async (name: string) => {
      await Zotero.Promise.delay(250);
      const global =
        w.browsingContext?.currentWindowGlobal ||
        w.docShell?.browsingContext?.currentWindowGlobal;
      const image = await global.drawSnapshot(
        new w.DOMRect(0, 0, w.innerWidth, w.innerHeight),
        1,
        "white",
      );
      const canvas = w.document.createElementNS(
        "http://www.w3.org/1999/xhtml",
        "canvas",
      );
      canvas.width = w.innerWidth;
      canvas.height = w.innerHeight;
      canvas.getContext("2d").drawImage(image, 0, 0);
      const data = w.atob(canvas.toDataURL("image/png").split(",")[1]);
      image.close();
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          `.test-results/${name}.png`,
        ),
        Uint8Array.from(data, (c: string) => c.charCodeAt(0)),
      );
    };
    await capture("reading9-workspace");
    workspace.togglePanel("note");
    await Zotero.Promise.delay(300);
    await capture("reading9-note");
    workspace.togglePanel("read");
    w.resizeTo(780, 740);
    await Zotero.Promise.delay(400);
    assert.isAbove(workspace.translatedPane.getBoundingClientRect().width, 100);
    assert.isAbove(workspace.adapter.host.getBoundingClientRect().width, 100);
    assert.isBelow(
      workspace.topbar.scrollWidth,
      workspace.topbar.clientWidth + 5,
    );
    await capture("reading9-narrow");
    w.resizeTo(1440, 940);
  });
  it("previews and embeds verified source figures while keeping reports out of notes and Word", async function () {
    const previous = workspace.note,
      previousTab = workspace.tab,
      originalAsk = workspace.askInSidebar;
    const generated = await createWorkspaceNote(pdf);
    let failedNote: any;
    const runId = `reading-figures-${Date.now()}`,
      id = "F_reading_fixture";
    const win = workspace.adapter.pdfWindow;
    const dataURL = await renderPdfPageToDataUrl(
      win.PDFViewerApplication,
      workspace.reader,
      1,
      { scale: 1.5 },
    );
    assert.isOk(
      dataURL,
      "render the real source PDF through the native renderer",
    );
    const canvas = win.document.createElement("img");
    await new Promise<void>((resolve, reject) => {
      canvas.onload = () => resolve();
      canvas.onerror = () =>
        reject(new Error("source PDF image failed to load"));
      canvas.src = dataURL;
    });
    const scale = canvas.naturalWidth / 612;
    const region = [
      68 * scale,
      (792 - 580) * scale,
      544 * scale,
      (792 - 418) * scale,
    ];
    const crop = win.document.createElement("canvas");
    crop.width = Math.ceil(Math.abs(region[2] - region[0]));
    crop.height = Math.ceil(Math.abs(region[3] - region[1]));
    crop
      .getContext("2d")
      .drawImage(
        canvas,
        Math.min(region[0], region[2]),
        Math.min(region[1], region[3]),
        crop.width,
        crop.height,
        0,
        0,
        crop.width,
        crop.height,
      );
    const binary = win.atob(crop.toDataURL("image/png").split(",")[1]);
    const bytes = Uint8Array.from(binary, (c: string) => c.charCodeAt(0));
    const path =
      Zotero.getTempDirectory().path + `/reading-figure-${Date.now()}.png`;
    await IOUtils.write(path, bytes);
    await workspace.openChat();
    await createAgentRun({
      runId,
      conversationKey: workspace.embeddedChat.key,
      mode: "agent",
      status: "completed",
      createdAt: Date.now(),
      completedAt: Date.now(),
    } as any);
    await appendAgentRunEvent(runId, 1, {
      type: "tool_result",
      callId: "reading-figure-call",
      name: "paper_read",
      ok: true,
      content: { mode: "figures", status: "ok" },
      actionReceipts: [],
      artifacts: [
        {
          kind: "image",
          mimeType: "image/png",
          storedPath: path,
          figureId: id,
          title: "Figure 1",
          pageIndex: 0,
          pageLabel: "1",
          paperContext: {
            libraryID: pdf.libraryID,
            itemId: parent.id,
            contextItemId: pdf.id,
            title: "Reading workspace controller study",
          },
        },
      ],
    } as any);
    const markdown = `# 2026_Workspace_控制器研究\n\n## 动态引文\n给定载荷下控制器减小跟踪误差 {{cite item=${parent.key}}}。\n\n## 核心方法\n控制器根据参考量闭环调整机器人。 [PDF 第 1 页](zotero://open-pdf/library/items/${pdf.key}?page=1)\n\n[[figure:${id}]]\n\n图 1：参考量、控制器与机器人组成控制回路。\n\n## 原文读取与核验范围\n这是应移出正文的读取范围。\n\n<!-- RW_READING_REPORT\n图片来自当前原 PDF 的图 1；未读取补充材料。\n-->`;
    const formatted = formatReadingDraft(markdown, parent.key);
    const figures = await prepareReadingFigures(formatted.markdown, pdf, runId);
    assert.equal(figures.size, 1);
    const fragment = readingDraftPreview(
      workspace.panel.ownerDocument,
      formatted.markdown,
      figures,
    );
    assert.match(
      fragment.querySelector("img")!.getAttribute("src")!,
      /^data:image\/png;base64,/,
    );
    await rejects(
      prepareReadingFigures(`[[figure:F_invented]]`, pdf, runId),
      /来源记录/,
    );
    await rejects(
      prepareReadingFigures("![unsafe](file:///tmp/anything.png)", pdf, runId),
      /图片链接/,
    );
    try {
      workspace.note = generated;
      workspace.askInSidebar = async (question: string) => ({
        stop() {},
        waitForAnswer: async () => ({ text: markdown, question, runId }),
      });
      await workspace.generate();
      const preview = workspace.panel.querySelector(".rw-preview");
      assert.isOk(preview);
      assert.isOk(preview.querySelector("img"));
      const report = preview.querySelector(".rw-draft-report");
      assert.include(report.textContent, "未读取补充材料");
      assert.include(report.textContent, "读取范围");
      const baseline = await readNativeNoteHtml(generated);
      assert.notInclude(baseline, "data-attachment-key");
      assert.equal(
        generated.getAttachments().length,
        0,
        "preview imports no note images",
      );
      await IOUtils.remove(path);
      await rejects(
        prepareReadingFigures(formatted.markdown, pdf, runId),
        /缓存已缺失/,
      );
      const apply = Array.from(preview.querySelectorAll("button")).find(
        (b: any) => b.textContent === "应用到此笔记",
      ) as HTMLButtonElement;
      apply.click();
      await until(
        () => !workspace.panel.querySelector(".rw-preview"),
        "figure draft applied",
      );
      const html = await readNativeNoteHtml(generated);
      assert.match(html, /<img[^>]*data-attachment-key="[A-Z0-9]+"/);
      assert.notInclude(html, "file://");
      assert.notInclude(html, "[[figure:");
      assert.notInclude(html, "原文读取与核验范围");
      assert.notInclude(html, "未读取补充材料");
      assert.notInclude(html, "open-pdf");
      assert.equal(generated.getAttachments().length, 1);
      const image = Zotero.Items.get(generated.getAttachments()[0]);
      assert.equal(image.parentID, generated.id);
      assert.equal(image.attachmentContentType, "image/png");
      const imagePath = await image.getFilePathAsync();
      await IOUtils.move(imagePath, imagePath + ".test-missing");
      try {
        await rejects(
          exportWord(generated, pdf, "reading-table"),
          /图片.*缺失|图片文件/,
        );
      } finally {
        await IOUtils.move(imagePath + ".test-missing", imagePath);
      }
      const result = await exportWord(generated, pdf, "reading-table");
      const output = await IOUtils.read(await result.getFilePathAsync());
      const zip = unzipSync(output),
        xml = strFromU8(zip["word/document.xml"]);
      assert.include(xml, "drawing");
      assert.include(xml, "CSL_CITATION");
      assert.notInclude(xml, "原文读取与核验范围");
      assert.notInclude(xml, "未读取补充材料");
      assert.notInclude(xml, "图片请在原笔记查看");
      assert.isAbove(
        Object.keys(zip).filter((name) => name.startsWith("word/media/"))
          .length,
        0,
      );
      await IOUtils.write(
        Zotero.DataDirectory.dir.replace(
          /\.scaffold\/test\/data$/,
          ".test-results/reading9-figures-note.docx",
        ),
        output,
      );
      const again = await readNativeNoteHtml(generated);
      await applyDraft(generated, again, formatted.markdown, figures);
      assert.equal(
        generated.getAttachments().length,
        1,
        "the same crop reuses its embedded asset",
      );
      try {
        await appendAnswer(generated, markdown, "RW_READING_REPORT", figures);
      } catch (error) {
        await IOUtils.write(
          Zotero.DataDirectory.dir.replace(
            /\.scaffold\/test\/data$/,
            ".test-results/reading9-note-mismatch.json",
          ),
          new TextEncoder().encode(
            JSON.stringify(
              (error as any).verification || { error: String(error) },
            ),
          ),
        );
        throw error;
      }
      const savedAnswer = await readNativeNoteHtml(generated);
      assert.notInclude(savedAnswer, "原文读取与核验范围");
      assert.notInclude(savedAnswer, "未读取补充材料");
      assert.notInclude(savedAnswer, "[[figure:");
      assert.equal(generated.getAttachments().length, 1);
      failedNote = await createWorkspaceNote(pdf);
      const before = await readNativeNoteHtml(failedNote);
      const originalImport = Zotero.Attachments.importEmbeddedImage;
      Zotero.Attachments.importEmbeddedImage = async (...args: any[]) => {
        const imported = await originalImport.apply(Zotero.Attachments, args);
        failedNote.setNote(
          before.replace("</div>", "<p>新的个人编辑</p></div>"),
        );
        await failedNote.saveTx();
        return imported;
      };
      try {
        await rejects(
          applyDraft(failedNote, before, formatted.markdown, figures),
          /笔记|编辑|变更|changed/,
        );
        assert.include(await readNativeNoteHtml(failedNote), "新的个人编辑");
        assert.equal(
          failedNote.getAttachments().length,
          0,
          "failed application removes its unreferenced images",
        );
      } finally {
        Zotero.Attachments.importEmbeddedImage = originalImport;
      }
    } finally {
      workspace.askInSidebar = originalAsk;
      workspace.note = previous;
      workspace.tab = previousTab;
      workspace.render();
      if (failedNote) await Zotero.Items.trashTx(failedNote.id);
      await Zotero.Items.trashTx(generated.id);
      await IOUtils.remove(path, { ignoreAbsent: true });
    }
  });
});
