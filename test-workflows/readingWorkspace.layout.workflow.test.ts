import { assert } from "chai";
import { articleLayout } from "../src/readingWorkspace/articleLayout";
import {
  articleHTML,
  exportArticlePDF,
  exportLayoutPDF,
} from "../src/readingWorkspace/articleExport";
import {
  resolvePaper,
  readJSON,
  writeJSON,
} from "../src/readingWorkspace/store";
import { fingerprint, normalizeMineru } from "../src/readingWorkspace/document";
import { saveArticleTranslation } from "../src/readingWorkspace/readingTranslation";
import { translateArticle } from "../src/readingWorkspace/readingTranslation";
declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: approved RMA layout and existing PDF2zh", function () {
  this.timeout(300000);
  let root: string,
    fixture: any,
    parent: any,
    original: any,
    translated: any,
    workspace: any,
    cacheBefore: string;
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
    );
    assert.equal(
      metadata.revision,
      fixture.binding.revision,
      "caption metadata preserves verified source binding",
    );
    const byID = new Map(
      metadata.blocks.map((b) => [`mineru-${b.blockId}`, b]),
    );
    fixture.document.blocks = fixture.document.blocks.map((b: any) => ({
      ...b,
      caption: byID.get(b.blockId)?.caption,
    }));
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", fixture.document.title);
    await parent.saveTx();
    original = await Zotero.Attachments.importFromFile({
      file: fixture.original,
      parentItemID: parent.id,
    });
    translated = await Zotero.Attachments.importFromFile({
      file: fixture.translated,
      parentItemID: parent.id,
    });
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(original);
    await workspace.ready;
    fixture.document.paper = await resolvePaper(original);
    fixture.snapshot.paper = fixture.document.paper;
    workspace.document = fixture.document;
    workspace.articleTranslation = fixture.snapshot;
    cacheBefore = JSON.stringify(fixture.snapshot);
    await writeJSON(
      `article-${fingerprint(JSON.stringify(fixture.document.paper))}.json`,
      fixture.document,
    );
    await saveArticleTranslation(fixture.snapshot);
    workspace.articleView.setDocument(fixture.document, fixture.snapshot);
  });
  after(async function () {
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("joins split paragraphs, removes only margin stamps and displays each table once", async function () {
    const layout = articleLayout(fixture.document);
    assert.isFalse(layout.some((b) => /^arxiv:/i.test(b.quote)));
    for (const [a, b] of [
      [10, 14],
      [112, 113],
    ]) {
      const first = fixture.document.blocks[a],
        second = fixture.document.blocks[b];
      const merged = layout.find((r) => r.aliases.includes(first.blockId));
      assert.include(merged!.aliases, second.blockId);
      assert.includeMembers(merged!.unitIds!, second.unitIds);
    }
    const composite = layout.find((b) =>
      b.aliases.includes(fixture.document.blocks[71].blockId),
    );
    assert.equal(composite!.kind, "figure");
    assert.include(composite!.aliases, fixture.document.blocks[78].blockId);
    assert.equal(
      layout.filter((b) => b.kind === "table" && b.locations[0]?.pageIndex < 9)
        .length,
      2,
    );
    const html = await articleHTML(
      { ...fixture.document, blocks: fixture.document.blocks.slice(0, 119) },
      fixture.snapshot,
      workspace.adapter,
      new AbortController().signal,
      { crop: async () => "data:image/png;base64," },
    );
    assert.equal((html.match(/<table>/g) || []).length, 2);
    assert.notInclude(html, "arXiv:2107");
    assert.notInclude(html, "图内文字对照");
    assert.notInclude(html, "读图说明");
    assert.include(html, "0.05");
    assert.include(html, "0.9");
    await IOUtils.writeUTF8(
      root + ".test-results/reading11-rma-structure.html",
      html,
    );
  });
  it("switches to the existing translated PDF and retains scale/position on resizing and switching back", async function () {
    await workspace.setReadingFormat("original");
    assert.equal(workspace.layoutView.item.id, translated.id);
    const adapter = workspace.layoutView.adapter;
    await adapter.navigatePage(1, 250);
    const state = adapter.captureView();
    assert.isOk(state);
    workspace.layoutView.beginLayout();
    workspace.layout.restore({ ...workspace.layout.snapshot(), pdfRatio: 0.6 });
    await workspace.layoutView.endLayout();
    assert.closeTo(adapter.captureView().pageIndex, 1, 0);
    const after = adapter.captureView();
    await workspace.setReadingFormat("article");
    await workspace.setReadingFormat("original");
    assert.equal(adapter.captureView().pageIndex, after.pageIndex);
    assert.closeTo(adapter.captureView().scale, after.scale, 0.02);
    await workspace.layoutPDF();
    assert.equal(workspace.layoutView.item.id, translated.id);
    await workspace.setReadingFormat("article");
  });
  it("persists the selected layout and native PDF position and exports an exact existing PDF copy", async function () {
    await workspace.setReadingFormat("original");
    workspace.layoutView.setMode("independent");
    await workspace.layoutView.adapter.navigatePage(2, 180);
    const previous = workspace.layoutView.adapter.captureView();
    await workspace.remember();
    const saved = await readJSON<any>(workspace.viewName());
    assert.equal(
      saved.layoutPDFPosition.view.pageIndex,
      previous.pageIndex,
      "saved position must be correct before reopening",
    );
    workspace.dispose();
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(original);
    await workspace.ready;
    await IOUtils.writeUTF8(
      root + ".test-results/reading14-layout-restore.json",
      JSON.stringify({
        previous,
        saved,
        restored: workspace.layoutView.adapter.captureView(),
        remembered: workspace.layoutPDFPosition,
        pendingAnchor: workspace.layoutView.adapter.layoutView,
        layoutVersion: workspace.layoutView.adapter.layoutVersion,
        layoutRevision: workspace.layoutView.layoutRevision,
        layoutPaused: workspace.layoutView.layoutPause,
        syncLeader: workspace.layoutView.sync.leader,
      }),
    );
    assert.equal(workspace.readingFormat, "original");
    assert.equal(workspace.layoutView.item.id, translated.id);
    assert.equal(
      workspace.layoutView.adapter.captureView().pageIndex,
      previous.pageIndex,
    );
    const output = await exportLayoutPDF(
      original,
      translated,
      new AbortController().signal,
    );
    assert.deepEqual(
      await IOUtils.read(output),
      await IOUtils.read(await translated.getFilePathAsync()),
    );
    await workspace.setReadingFormat("article");
  });
  it("reuses the translated figure locally and exports cached RMA without a translation request", async function () {
    const figure = fixture.document.blocks[12];
    const image = await workspace.figureTranslation.crop(
      fixture.document,
      figure,
    );
    assert.match(image, /^data:image\/png;base64,/);
    const binary = Zotero.getMainWindow().atob(image.split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading11-rma-figure2.png",
      Uint8Array.from(binary, (c: string) => c.charCodeAt(0)),
    );
    assert.equal(
      await workspace.figureTranslation.crop(fixture.document, figure),
      image,
    );
    let calls = 0;
    await translateArticle(
      fixture.document,
      fixture.snapshot,
      {
        id: "fixture-never-call",
        label: "fixture",
        ai: true,
        async translate() {
          calls++;
          throw new Error("Repeated translation");
        },
      },
      {
        ids: Object.keys(fixture.snapshot.rows).filter(
          (id) => fixture.snapshot.rows[id].status === "complete",
        ),
        signal: new AbortController().signal,
        save: async () => {},
        progress: () => {},
      },
    );
    assert.equal(calls, 0);
    assert.equal(JSON.stringify(fixture.snapshot), cacheBefore);
    const sample = {
      ...fixture.document,
      blocks: fixture.document.blocks.slice(0, 119),
    };
    const result = await exportArticlePDF(
      sample,
      fixture.snapshot,
      workspace.adapter,
      original,
      new AbortController().signal,
      { crop: (b) => workspace.figureTranslation.crop(fixture.document, b) },
    );
    await IOUtils.copy(
      await result.getFilePathAsync(),
      root + ".test-results/reading11-rma.pdf",
    );
    assert.equal(JSON.stringify(fixture.snapshot), cacheBefore);
    await IOUtils.writeUTF8(
      root + ".test-results/reading11-rma-results.json",
      JSON.stringify({
        cacheRows: Object.values(fixture.snapshot.rows).filter(
          (r: any) => r.status === "complete",
        ).length,
        translationRequests: calls,
        pdf2zhReused: translated.key,
        figure: image.length,
        exported: true,
      }),
    );
  });
});
