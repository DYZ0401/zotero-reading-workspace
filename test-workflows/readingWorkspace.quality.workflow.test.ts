import { assert } from "chai";
import { normalizeMineru } from "../src/readingWorkspace/document";
import { ensureDocumentQuality } from "../src/readingWorkspace/documentQuality";
import { repairedReadingText } from "../src/readingWorkspace/readingTextRepair";
import { resolvePaper, writeJSON } from "../src/readingWorkspace/store";
import { fingerprint } from "../src/readingWorkspace/document";
import {
  loadArticleTranslation,
  saveArticleTranslation,
} from "../src/readingWorkspace/readingTranslation";
import { articleHTML } from "../src/readingWorkspace/articleExport";
declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: verified native figures and local PDF2zh captions", function () {
  this.timeout(240000);
  let root: string,
    fixture: any,
    parent: any,
    source: any,
    target: any,
    workspace: any,
    cacheBefore: string;
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    root = Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "");
    fixture = JSON.parse(
      await IOUtils.readUTF8(root + ".runtime/reading11-rma-fixture.json"),
    );
    parent = new Zotero.Item("journalArticle");
    parent.setField("title", fixture.document.title);
    await parent.saveTx();
    source = await Zotero.Attachments.importFromFile({
      file: fixture.original,
      parentItemID: parent.id,
    });
    target = await Zotero.Attachments.importFromFile({
      file: fixture.translated,
      parentItemID: parent.id,
    });
    const metadata = normalizeMineru(
      fixture.mineru,
      fixture.document.paper,
      fixture.document.title,
    );
    const captions = new Map(
      metadata.blocks.map((b: any) => [`mineru-${b.blockId}`, b.caption]),
    );
    fixture.document.blocks = fixture.document.blocks.map((b: any) => ({
      ...b,
      caption: captions.get(b.blockId) || b.caption,
    }));
    fixture.document.paper = await resolvePaper(source);
    fixture.snapshot.paper = fixture.document.paper;
    cacheBefore = JSON.stringify(fixture.snapshot);
    await saveArticleTranslation(fixture.snapshot);
    await writeJSON(
      `article-${fingerprint(JSON.stringify(fixture.document.paper))}.json`,
      fixture.document,
    );
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(source);
    await workspace.ready;
    fixture.document = await workspace.figureTranslation.prepare(
      fixture.document,
      source,
    );
    workspace.document = fixture.document;
    workspace.articleTranslation = await loadArticleTranslation(
      fixture.document,
    );
    workspace.articleView.setDocument(
      fixture.document,
      workspace.articleTranslation,
    );
  });
  after(async function () {
    workspace?.dispose();
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("recovers the full missing figure 4 and supplementary figures without duplicates", async function () {
    const media = fixture.document.blocks.filter((b: any) =>
      b.blockId.startsWith("recovered-figure-"),
    );
    assert.deepEqual(
      media.map((b: any) => b.locations[0].pageIndex),
      [6, 12, 13, 14],
    );
    const figure = media[0];
    assert.isAtLeast(figure.locations[0].bbox[3], 738);
    assert.isAbove(figure.locations[0].bbox[2], 510);
    const image = await workspace.figureTranslation.crop(
      fixture.document,
      figure,
    );
    const binary = Zotero.getMainWindow().atob(image.split(",")[1]);
    await IOUtils.write(
      root + ".test-results/reading14-rma-recovered-figure4.png",
      Uint8Array.from(binary, (c: string) => c.charCodeAt(0)),
    );
    assert.match(image, /^data:image\/png;base64,/);
    assert.equal(new Set(media.map((b: any) => b.blockId)).size, 4);
  });
  it("reuses Chinese captions locally and keeps the original translation records unchanged", async function () {
    const local = fixture.document.localTranslations;
    assert.isAtLeast(Object.keys(local).length, 6, JSON.stringify(local));
    for (const text of Object.values(local) as any[])
      assert.match(text.text, /^[图表]\s*(?:[A-Z]?\d+|[IVXLC]+)/);
    assert.isTrue(
      Object.values(local).some((v: any) => /^图\s*4[:：]/.test(v.text)),
    );
    const rows = workspace.articleTranslation.rows;
    for (const [id, value] of Object.entries(fixture.snapshot.rows))
      assert.deepEqual(rows[id], value);
    assert.equal(JSON.stringify(fixture.snapshot), cacheBefore);
    assert.equal(
      workspace.articleTranslation.requests,
      fixture.snapshot.requests,
    );
    for (const b of fixture.document.blocks.filter(
      (b: any) => b.kind === "table" && b.caption,
    ))
      assert.isOk(rows[b.captionUnitId]?.text);
  });
  it("keeps cache hits free of SDT/PDF text extraction", async function () {
    const targetAdapter = await workspace.layoutView.open(target),
      old = targetAdapter.textBlocks,
      oldSDT = Zotero.SDT.getReader;
    try {
      targetAdapter.textBlocks = async () => {
        throw new Error("cached quality must not extract PDF text");
      };
      Zotero.SDT.getReader = async () => {
        throw new Error("cached quality must not materialize SDT");
      };
      const result = await ensureDocumentQuality(
        {
          ...fixture.document,
          blocks: fixture.document.blocks.filter(
            (b: any) => !b.blockId.startsWith("recovered-"),
          ),
        },
        source,
        workspace.adapter,
        { adapter: targetAdapter, item: target },
      );
      assert.equal(
        result.blocks.filter((b: any) => b.blockId === "recovered-figure-87")
          .length,
        1,
      );
      assert.deepEqual(
        result.localTranslations,
        fixture.document.localTranslations,
      );
    } finally {
      targetAdapter.textBlocks = old;
      Zotero.SDT.getReader = oldSDT;
    }
  });
  it("renders learning-rate notation, source-confirmed numbers and the same recovered captions in export", async function () {
    const unit = fixture.document.units.find((u: any) =>
      u.quote.includes("1000 iterations with a learning rate"),
    );
    const repaired = repairedReadingText(
      fixture.snapshot.rows[unit.blockId].text,
      unit.sourceQuote,
    );
    assert.include(repaired, "5\\times 10^{-4}");
    assert.include(repaired, "80,000");
    assert.notInclude(repaired, "80、000");
    const sample = {
      ...fixture.document,
      blocks: fixture.document.blocks.filter(
        (b: any, index: number) =>
          b.blockId.startsWith("recovered-") ||
          b.captionUnitId ||
          (fixture.document.blocks[index - 1]?.captionUnitId &&
            b.blockId.startsWith("mineru-caption-")) ||
          b.unitIds?.includes(unit.blockId),
      ),
    };
    const html = await articleHTML(
      sample,
      workspace.articleTranslation,
      workspace.adapter,
      new AbortController().signal,
      {
        crop: (b: any) => workspace.figureTranslation.crop(fixture.document, b),
      },
    );
    assert.match(html, /图\s*4/);
    assert.include(html, "表");
    assert.include(html, "katex");
    const parsed =
      new workspace.shell.ownerDocument.defaultView.DOMParser().parseFromString(
        html,
        "text/html",
      );
    assert.include(
      parsed.querySelector(".rw-table-caption .rw-source-bold")?.textContent ||
        "",
      "仿真测试结果",
      "export preserves the real translated caption's emphasized title",
    );
    assert.notInclude(html, "图内文字对照");
    await IOUtils.writeUTF8(
      root + ".test-results/reading14-rma-quality-preview.html",
      html,
    );
    await IOUtils.writeUTF8(
      root + ".test-results/reading14-rma-quality-results.json",
      JSON.stringify({
        recoveredFigures: 4,
        localCaptions: Object.keys(fixture.document.localTranslations).length,
        sourceConfirmedScientificNotation: true,
        oldTranslationRowsUnchanged:
          JSON.stringify(fixture.snapshot) === cacheBefore,
        newTranslationRequests: 0,
      }),
    );
  });
});
