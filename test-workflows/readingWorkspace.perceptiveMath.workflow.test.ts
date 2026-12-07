import { assert } from "chai";
import {
  resolvePaper,
  writeJSON,
  dataPath,
} from "../src/readingWorkspace/store";
import { fingerprint } from "../src/readingWorkspace/document";
import {
  saveArticleTranslation,
  translateArticle,
} from "../src/readingWorkspace/readingTranslation";
import { ensureNativeInlineMath } from "../src/readingWorkspace/nativeInlineMath";
import { unitText } from "../src/readingWorkspace/articleLayout";
import {
  articleHTML,
  exportArticlePDF,
} from "../src/readingWorkspace/articleExport";
import { renderSafeMarkdown } from "../src/readingWorkspace/render";
declare const Zotero: any;
declare const IOUtils: any;

describe("workflow: native inline math from a translated perceptive locomotion paper", function () {
  this.timeout(240000);
  let root: string, fixture: any, parent: any, source: any, workspace: any;
  let articleName: string,
    translationName: string,
    originalArticle: Uint8Array,
    originalTranslation: Uint8Array;
  const results: Record<string, any> = {};
  const text = (id: string) =>
    unitText(workspace.document, workspace.articleTranslation, id);
  const formula = (id: string) =>
    (workspace.document.inlineMath?.units[id] || [])
      .map((s: any) => s.latex)
      .join(" ");
  before(async function () {
    assert.include(Zotero.DataDirectory.dir, ".scaffold/test/data");
    root = Zotero.DataDirectory.dir.replace(/\.scaffold\/test\/data$/, "");
    fixture = JSON.parse(
      await IOUtils.readUTF8(
        root + ".runtime/reading15-perceptive-fixture.json",
      ),
    );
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
    workspace = await Zotero.LLMForZotero.api.readingWorkspace.open(source);
    await workspace.ready;
    assert.isOk(workspace.document?.inlineMath, workspace.status.textContent);
    await IOUtils.writeUTF8(
      root + ".test-results/reading18-perceptive-math-patch.json",
      JSON.stringify(workspace.document.inlineMath),
    );
  });
  after(async function () {
    if (workspace) {
      results.cachedCompletedRows = Object.values(fixture.snapshot.rows).filter(
        (r: any) => r.status === "complete",
      ).length;
      results.newTranslationRequests =
        workspace.articleTranslation.requests - fixture.snapshot.requests;
      await IOUtils.writeUTF8(
        root + ".test-results/reading18-perceptive-results.json",
        JSON.stringify(results, null, 2),
      );
      workspace.dispose();
    }
    if (parent) await Zotero.Items.trashTx(parent.id);
  });
  it("recovers source-verified subscripts, superscripts, bold vectors and blackboard dimensions", function () {
    const latex = formula("sdt-108:1");
    assert.include(latex, "_{des}");
    assert.include(latex, "\\mathbb{R}");
    assert.include(latex, "^{3}");
    assert.include(latex, "_{x}");
    assert.include(latex, "_{y}");
    assert.match(latex, /\\(?:boldsymbol|mathbf)\{v\}/);
    assert.match(formula("sdt-109:1"), /(?:\\pi|π)_\{(?:\\theta|θ)\}/);
    assert.include(formula("sdt-112:2"), "_{i}");
    assert.match(formula("sdt-112:2"), /\\phi|φ/);
    assert.include(formula("sdt-112:2"), "_{l}");
    results.sourceVerifiedScriptsAndVectors = true;
  });
  it("keeps simultaneous scripts, noisy-observation tilde, prime and dimension products", function () {
    const observations = formula("sdt-111:0");
    assert.include(observations, "^{teacher}");
    assert.include(observations, "^{p}");
    assert.include(observations, "^{e}");
    assert.include(observations, "_{t}");
    const encoded = formula("sdt-155:1");
    assert.include(encoded, "\\tilde{o}");
    assert.include(encoded, "\\prime");
    assert.include(encoded, "_{t}");
    assert.match(formula("sdt-141:0"), /\^\{8\s*\\times\s*4\}/);
    assert.include(text("sdt-155:1"), "\\tilde{o}");
    assert.notMatch(text("sdt-155:1"), /(?<!\w)op t[,、]/);
    results.combinedScriptsAccentsAndDimensions = true;
  });
  it("renders recovered math inline in the native article and preserves ordinary Chinese prose", function () {
    const article = workspace.articleView.article;
    for (const id of ["sdt-108:1", "sdt-111:0", "sdt-141:0", "sdt-155:1"]) {
      const span = article.querySelector(`[data-unit-id="${id}"]`);
      assert.isOk(span, id);
      assert.isAbove(span.querySelectorAll(".katex math").length, 0, id);
      assert.isNull(span.querySelector(".katex-error"), id);
      assert.isNull(
        span.querySelector(".katex-display"),
        "inline formulas stay within the paragraph",
      );
      assert.match(span.textContent, /[\u4e00-\u9fff]/);
    }
    const doc = workspace.shell.ownerDocument;
    const generic = renderSafeMarkdown(
      doc,
      String.raw`中文 $x_i^2$ 与 \(\alpha_t\)，代码 \`x_i\`。`,
    );
    assert.equal(generic.querySelectorAll("math").length, 2);
    assert.isNull(generic.querySelector(".katex-error"));
    results.nativeInlineRendering = true;
  });
  it("reuses original translation records and performs no extraction on a math-cache hit", async function () {
    const getReader = Zotero.SDT.getReader,
      mathChars = workspace.adapter.textMathChars;
    try {
      Zotero.SDT.getReader = async () => {
        throw new Error("math cache hit must not read SDT");
      };
      workspace.adapter.textMathChars = async () => {
        throw new Error("math cache hit must not read PDF characters");
      };
      const restored = await ensureNativeInlineMath(
        fixture.document,
        source,
        workspace.adapter,
        new AbortController().signal,
      );
      assert.deepEqual(restored.inlineMath, workspace.document.inlineMath);
    } finally {
      Zotero.SDT.getReader = getReader;
      workspace.adapter.textMathChars = mathChars;
    }
    for (const [id, row] of Object.entries(fixture.snapshot.rows))
      assert.deepEqual(workspace.articleTranslation.rows[id], row);
    assert.equal(
      workspace.articleTranslation.requests,
      fixture.snapshot.requests,
    );
    assert.deepEqual(
      workspace.articleTranslation.usage,
      fixture.snapshot.usage,
    );
    assert.deepEqual(
      await IOUtils.read(dataPath(articleName)),
      originalArticle,
    );
    assert.deepEqual(
      await IOUtils.read(dataPath(translationName)),
      originalTranslation,
    );
    results.originalCachesUnchanged = true;
    results.mathCacheAvoidsReextraction = true;
  });
  it("protects reconstructed source formulas before a newly requested translation", async function () {
    const snapshot = JSON.parse(JSON.stringify(fixture.snapshot));
    let requests = 0,
      protectedInput = "";
    await translateArticle(
      workspace.document,
      snapshot,
      {
        id: "offline-formula-protection-fixture",
        label: "测试",
        ai: true,
        async translate(batch) {
          requests++;
          protectedInput = batch.units[0].text;
          return {
            translations: batch.units.map((u) => ({
              id: u.id,
              text: "测试译文：" + u.text,
            })),
          };
        },
      },
      {
        signal: new AbortController().signal,
        ids: ["sdt-155:1"],
        force: true,
        save: async () => {},
        progress: () => {},
      },
    );
    assert.equal(requests, 1);
    assert.notInclude(protectedInput, "op t");
    assert.notInclude(protectedInput, "\\tilde");
    assert.equal(snapshot.rows["sdt-155:1"].status, "complete");
    assert.include(snapshot.rows["sdt-155:1"].text, "\\tilde{o}");
    assert.equal(
      snapshot.rows["sdt-155:1"].source,
      fixture.snapshot.rows["sdt-155:1"].source,
    );
    results.futureTranslationProtectsFormulas = true;
  });
  it("links translated real-paper sentences, including inline scripts, to native annotatable ranges", async function () {
    const before = source.getAnnotations().length;
    for (const id of ["sdt-22:0", "sdt-155:1"]) {
      workspace.clearSelection();
      const unit = workspace.document.units.find((u: any) => u.blockId === id);
      await workspace.acceptArticleSelection([id], text(id), "select");
      if (!workspace.adapter.hasNativeSelection) {
        const view = workspace.reader._internalReader._primaryView;
        const pageIndexes = [
          ...new Set(unit.locations.map((l: any) => l.pageIndex)),
        ] as number[];
        const pages: Record<number, unknown> = {};
        for (const pageIndex of pageIndexes) {
          await view._ensureBasicPageData(pageIndex);
          const page = view._pdfPages[pageIndex];
          pages[pageIndex] = { chars: page.chars, viewBox: page.viewBox };
        }
        await IOUtils.writeUTF8(
          root + ".test-results/reading18-native-selection-diagnostic.json",
          JSON.stringify({
            id,
            unit,
            selected: workspace.selectedAnchor,
            pages,
            status: workspace.status.textContent,
          }),
        );
      }
      assert.isTrue(
        workspace.adapter.hasNativeSelection,
        `${id}: ${workspace.status.textContent}`,
      );
      const view = workspace.reader._internalReader._primaryView;
      const annotation = view._getAnnotationFromSelectionRanges(
        view._selectionRanges,
        "highlight",
      );
      assert.equal(annotation.position.pageIndex, unit.locations[0].pageIndex);
      const normalize = (s: string) =>
        s.normalize("NFKC").replace(/[\s\u00ad]/g, "");
      if (id === "sdt-22:0") {
        assert.equal(
          normalize(annotation.text),
          normalize(unit.sourceQuote || unit.quote),
        );
      } else {
        const ranges = view._selectionRanges;
        assert.lengthOf(ranges, 1);
        const range = ranges[0],
          chars = view._pdfPages[range.pageIndex].chars;
        assert.equal(range.pageIndex, 13);
        assert.isAtLeast(range.anchorOffset, 0);
        assert.isAtMost(range.headOffset, chars.length);
        const selected = Array.from(
          chars.slice(range.anchorOffset, range.headOffset),
        ) as any[];
        for (const char of selected) {
          const x = (char.rect[0] + char.rect[2]) / 2,
            y = (char.rect[1] + char.rect[3]) / 2;
          assert.isTrue(
            unit.locations.some(
              (l: any) =>
                l.pageIndex === 13 &&
                x >= l.bbox[0] &&
                x <= l.bbox[2] &&
                y >= l.bbox[1] &&
                y <= l.bbox[3],
            ),
            "every original glyph stays inside the mapped sentence",
          );
        }
        const nativeText = selected
          .filter((c: any) => !c.ignorable)
          .map(
            (c: any) =>
              c.c +
              (c.spaceAfter || c.lineBreakAfter || c.paragraphBreakAfter
                ? " "
                : ""),
          )
          .join("")
          .trim();
        assert.equal(annotation.text, nativeText);
        assert.match(annotation.text, /^First, proprioception/);
        assert.match(annotation.text, /intermediate belief state b′t\.$/);
        assert.include(annotation.text, "observations lte = ge(o ̃te)");
        assert.equal((annotation.text.match(/\u0303/g) || []).length, 1);
      }
      assert.equal(workspace.selectedSide, "translated");
    }
    workspace.clearSelection();
    assert.equal(source.getAnnotations().length, before);
    results.actualPaperNativeSelection = true;
  });
  it("exports the same math as the reading view without retranslating the paper", async function () {
    const ids = new Set([
      "sdt-108",
      "sdt-109",
      "sdt-111",
      "sdt-112",
      "sdt-137",
      "sdt-141",
      "sdt-155",
      "sdt-156",
    ]);
    const sample = {
      ...workspace.document,
      blocks: workspace.document.blocks.filter((b: any) => ids.has(b.blockId)),
    };
    const signal = new AbortController().signal;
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
    assert.isAbove(parsed.querySelectorAll("math").length, 20);
    assert.isNull(parsed.querySelector(".katex-error"));
    assert.include(
      parsed.body.textContent,
      "ℝ",
      "print retains blackboard real-space symbols",
    );
    assert.include(
      parsed.body.textContent,
      "𝒗",
      "print retains bold-italic vectors",
    );
    for (const id of ["sdt-108:1", "sdt-111:0", "sdt-155:1"]) {
      const screen = workspace.articleView.article.querySelector(
        `[data-unit-id="${id}"]`,
      );
      const print = parsed.querySelector(`[data-unit-id="${id}"]`);
      assert.deepEqual(
        [
          ...print.querySelectorAll('annotation[encoding="application/x-tex"]'),
        ].map((n: any) => n.textContent),
        [
          ...screen.querySelectorAll(
            'annotation[encoding="application/x-tex"]',
          ),
        ].map((n: any) => n.textContent),
      );
    }
    const out =
      root +
      "output/perceptive-math-preview/Learning robust perceptive locomotion for quadrupedal robots in the wild_行内公式修复预览";
    await IOUtils.writeUTF8(out + ".html", html);
    const exported = await exportArticlePDF(
      sample,
      workspace.articleTranslation,
      workspace.adapter,
      source,
      signal,
    );
    await IOUtils.copy(await exported.getFilePathAsync(), out + ".pdf");
    assert.equal(
      workspace.articleTranslation.requests,
      fixture.snapshot.requests,
    );
    results.screenAndExportSameMath = true;
    results.actualPDFExport = true;
  });
});
