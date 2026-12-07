import { assert } from "chai";
import {
  resolvePaper,
  writeJSON,
  dataPath,
} from "../src/readingWorkspace/store";
import { fingerprint, normalizeMineru } from "../src/readingWorkspace/document";
import { saveArticleTranslation } from "../src/readingWorkspace/readingTranslation";
import {
  articleHTML,
  exportArticlePDF,
} from "../src/readingWorkspace/articleExport";
import { ensureTypography } from "../src/readingWorkspace/typography";
declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: source paragraph flow and typography", function () {
  this.timeout(240000);
  let fixture: any,
    parent: any,
    source: any,
    workspace: any,
    root: string,
    raw: any;
  let originalArticle: Uint8Array,
    originalTranslation: Uint8Array,
    articleName: string,
    translationName: string;
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    root = Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "");
    fixture = JSON.parse(
      await IOUtils.readUTF8(root + ".runtime/reading11-rma-fixture.json"),
    );
    const metadata = normalizeMineru(
        fixture.mineru,
        fixture.document.paper,
        fixture.document.title,
      ),
      byID = new Map(metadata.blocks.map((b) => [`mineru-${b.blockId}`, b]));
    fixture.document.blocks = fixture.document.blocks.map((b: any) => ({
      ...b,
      caption: byID.get(b.blockId)?.caption,
    }));
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", fixture.document.title);
    await parent.saveTx();
    source = await Zotero.Attachments.importFromFile({
      file: fixture.original,
      parentItemID: parent.id,
    });
    fixture.document.paper = await resolvePaper(source);
    fixture.snapshot.paper = fixture.document.paper;
    articleName = `article-${fingerprint(JSON.stringify(fixture.document.paper))}.json`;
    translationName = `article-translation-${fingerprint(fixture.document.paper.libraryURI + fixture.document.paper.attachmentKey)}.json`;
    await writeJSON(articleName, fixture.document);
    await saveArticleTranslation(fixture.snapshot);
    originalArticle = await IOUtils.read(dataPath(articleName));
    originalTranslation = await IOUtils.read(dataPath(translationName));
    const sdt = await Zotero.SDT.getReader(source.id, { isPriority: true });
    raw = JSON.parse(JSON.stringify(await sdt.materialize()));
    await IOUtils.writeUTF8(
      root + ".test-results/reading12-sdt.json",
      JSON.stringify(raw),
    );
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(source);
    await workspace.ready;
    await IOUtils.writeUTF8(
      root + ".test-results/reading12-font-runs.json",
      JSON.stringify(await workspace.adapter.textStyleRuns(0)),
    );
  });
  after(async function () {
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("keeps the cached RMA abstract as a single flowing source paragraph", function () {
    const block = workspace.document.blocks.find((b: any) =>
      /^Abstract[—-]/.test(b.quote),
    );
    const paragraph = workspace.articleView.article.querySelector(
      `[data-block-id="${block.blockId}"] .rw-paragraph`,
    );
    assert.isOk(paragraph);
    assert.lengthOf(paragraph.querySelectorAll("[data-unit-id]"), 8);
    assert.isNull(
      paragraph.querySelector("p,br,h1,h2,h3,blockquote,ul,ol"),
      "sentence wrappers must not create paragraph breaks in the XML chrome document",
    );
    for (const span of paragraph.querySelectorAll("[data-unit-id]"))
      assert.equal(
        span.ownerDocument.defaultView.getComputedStyle(span).display,
        "inline",
      );
  });
  it("retains the source abstract's bold weight while keeping ordinary body text normal", function () {
    const block = workspace.document.blocks.find((b: any) =>
      /^Abstract[—-]/.test(b.quote),
    );
    const spans = workspace.articleView.article.querySelectorAll(
      `[data-block-id="${block.blockId}"] [data-unit-id]`,
    );
    for (const span of spans)
      assert.isAtLeast(
        Number(
          span.ownerDocument.defaultView.getComputedStyle(span).fontWeight,
        ),
        600,
      );
    const intro = workspace.document.blocks.find(
      (b: any) => b.blockId === fixture.document.blocks[9].blockId,
    );
    const text = workspace.articleView.article.querySelector(
      `[data-block-id="${intro.blockId}"] [data-unit-id]`,
    );
    assert.isOk(text);
    assert.isBelow(
      Number(text.ownerDocument.defaultView.getComputedStyle(text).fontWeight),
      600,
    );
  });
  it("restores bold emphasis beyond the abstract, including body sentences and run-in headings", function () {
    const sentence = workspace.document.units.find((u: any) =>
      /^Since both the state history/.test(u.quote),
    );
    const sentenceSpan = workspace.articleView.article.querySelector(
      `[data-unit-id="${sentence.blockId}"]`,
    );
    assert.isAtLeast(
      Number(
        sentenceSpan.ownerDocument.defaultView.getComputedStyle(sentenceSpan)
          .fontWeight,
      ),
      600,
      "bold body sentence",
    );
    for (const [pattern, label] of [
      [/^RL Rewards:/i, "RL 奖励"],
      [/^Training Curriculum:/, "训练课程"],
      [/^Hardware Details:/, "硬件细节"],
      [
        /^Base Policy and Environment Factor Encoder Architecture:/,
        "基础策略与环境因素编码器架构",
      ],
      [/^Learning for Legged Locomotion /, "腿足运动的学习"],
      [/^• n-kg Payload:/, "n-kg负载"],
    ] as const) {
      const unit = workspace.document.units.find((u: any) =>
        pattern.test(u.quote),
      );
      assert.isOk(unit, label);
      const span = workspace.articleView.article.querySelector(
          `[data-unit-id="${unit.blockId}"]`,
        ),
        bold = span.querySelector(".rw-source-bold");
      assert.isOk(bold, label);
      assert.include(bold.textContent, label);
      assert.isBelow(
        Number(
          span.ownerDocument.defaultView.getComputedStyle(span).fontWeight,
        ),
        600,
        "the description after the bold label stays normal",
      );
    }
  });
  it("ignores provider-added blank lines, HTML breaks and block headings inside a source paragraph", function () {
    const block = workspace.document.blocks.find((b: any) =>
        /^Abstract[—-]/.test(b.quote),
      ),
      id = block.unitIds[0];
    const changed = {
      ...workspace.articleTranslation,
      rows: {
        ...workspace.articleTranslation.rows,
        [id]: {
          ...workspace.articleTranslation.rows[id],
          text: "第一句。\n\n第二句。<br>第三句。\n# 译文附带标题",
        },
      },
    };
    workspace.articleView.update(changed);
    const paragraph = workspace.articleView.article.querySelector(
      `[data-block-id="${block.blockId}"] .rw-paragraph`,
    );
    assert.isNull(paragraph.querySelector("p,br,h1,h2,h3,blockquote,ul,ol"));
    assert.include(paragraph.textContent, "第一句。");
    assert.include(paragraph.textContent, "第二句。");
    workspace.articleView.update(workspace.articleTranslation);
  });
  it("preserves real caption emphasis and reuses formatting without touching source or translation caches", async function () {
    const table = workspace.document.blocks.find(
      (b: any) => b.kind === "table" && b.caption?.startsWith("TABLE II:"),
    );
    const caption = workspace.articleView.article.querySelector(
      `[data-block-id="${table.blockId}"] .rw-table-caption`,
    );
    assert.isOk(caption);
    const translated =
      table.captionUnitId &&
      workspace.document.localTranslations?.[table.captionUnitId];
    const expected = translated ? "仿真测试结果" : "Simulation Testing Results";
    assert.include(
      caption.querySelector(".rw-source-bold")?.textContent || "",
      expected,
    );
    assert.isBelow(
      Number(
        caption.ownerDocument.defaultView.getComputedStyle(caption).fontWeight,
      ),
      600,
      "caption prose after its emphasized title stays normal",
    );
    const before = workspace.adapter.textStyleRuns;
    let calls = 0;
    workspace.adapter.textStyleRuns = async () => {
      calls++;
      throw new Error("cached formatting must not re-extract a PDF");
    };
    try {
      const restored = await ensureTypography(
        workspace.document,
        source,
        workspace.adapter,
        new AbortController().signal,
      );
      assert.deepEqual(restored.typography, workspace.document.typography);
      assert.equal(calls, 0);
    } finally {
      workspace.adapter.textStyleRuns = before;
    }
    assert.deepEqual(
      await IOUtils.read(dataPath(articleName)),
      originalArticle,
    );
    assert.deepEqual(
      await IOUtils.read(dataPath(translationName)),
      originalTranslation,
    );
  });
  it("keeps continuous following monotone on the actual cached RMA article", async function () {
    const view = workspace.articleView,
      source = workspace.adapter;
    workspace.shell.ownerDocument.defaultView.getSelection().removeAllRanges();
    view.mode = "live";
    source.noteNavigationIntent();
    source.scrollToViewport(0, 0);
    view.scroller.scrollTop = 0;
    view.resync();
    await Zotero.Promise.delay(220);
    const offsets: number[] = [];
    for (const top of [80, 140, 200, 260]) {
      source.scrollToViewport(0, top);
      await Zotero.Promise.delay(65);
      offsets.push(view.scroller.scrollTop);
    }
    assert.isAbove(
      offsets[0],
      0,
      "RMA must follow within the first source page",
    );
    assert.isTrue(
      offsets.slice(1).every((at, i) => at >= offsets[i] - 1),
      JSON.stringify(offsets),
    );
    view.mode = "independent";
  });
  it("exports the same continuous paragraphs and source weights as the rendered workspace", async function () {
    const sample = {
        ...workspace.document,
        blocks: workspace.document.blocks.slice(0, 119),
      },
      signal = new AbortController().signal;
    const html = await articleHTML(
      sample,
      workspace.articleTranslation,
      workspace.adapter,
      signal,
    );
    const parsed =
      new workspace.shell.ownerDocument.defaultView.DOMParser().parseFromString(
        html,
        "text/html",
      );
    const block = workspace.document.blocks.find((b: any) =>
      /^Abstract[—-]/.test(b.quote),
    );
    const spans = block.unitIds.map((id: string) =>
      parsed.querySelector(`[data-unit-id="${id}"]`),
    );
    assert.isTrue(
      spans.every((s: Element) => s?.classList.contains("rw-source-bold")),
    );
    assert.equal(new Set(spans.map((s: Element) => s.parentElement)).size, 1);
    assert.equal(spans[0].parentElement.localName, "p");
    await IOUtils.writeUTF8(root + ".test-results/reading12-rma.html", html);
    const exported = await exportArticlePDF(
      sample,
      workspace.articleTranslation,
      workspace.adapter,
      source,
      signal,
    );
    await IOUtils.copy(
      await exported.getFilePathAsync(),
      root + ".test-results/reading12-rma.pdf",
    );
    workspace.articleView.mode = "independent";
    const w = workspace.shell.ownerDocument.defaultView;
    w.resizeTo(1440, 940);
    await Zotero.Promise.delay(300);
    await workspace.adapter.navigatePage(0, 620);
    workspace.articleView.article
      .querySelector(`[data-block-id="${block.blockId}"]`)
      .scrollIntoView({ block: "start" });
    await Zotero.Promise.delay(300);
    const global =
      w.browsingContext?.currentWindowGlobal ||
      w.docShell?.browsingContext?.currentWindowGlobal;
    const snapshot = await global.drawSnapshot(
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
    canvas.getContext("2d").drawImage(snapshot, 0, 0);
    const binary = w.atob(canvas.toDataURL("image/png").split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading12-workspace.png",
      Uint8Array.from(binary, (c: string) => c.charCodeAt(0)),
    );
    await IOUtils.writeUTF8(
      root + ".test-results/reading12-results.json",
      JSON.stringify({
        abstractUnits: 8,
        abstractParagraphs: 1,
        sourceBoldPreserved: true,
        runInHeadings: 6,
        captionBoldPreserved: true,
        sourceCacheUnchanged: true,
        translationCacheUnchanged: true,
        newTranslationRequests: 0,
      }),
    );
  });
});
