import test from "node:test";
import { LayoutPDFPane } from "../src/readingWorkspace/layoutPdfPane";
import { ReaderAdapter } from "../src/readingWorkspace/readerAdapter";
import {
  publishReaderSelection,
  subscribeReaderSelection,
} from "../src/services/pdf/readerSelectionEvents";
import { selectionScrollTarget } from "../src/readingWorkspace/selectionScroll";
import { ScrollMotion } from "../src/readingWorkspace/scrollMotion";
import {
  pageScrollStops,
  pageScrollOffset,
  pageScrollPosition,
} from "../src/readingWorkspace/pageScrollMap";
import {
  pdfTextBlocks,
  pdfTextKey,
  uniqueTextBlock,
} from "../src/readingWorkspace/pdfText";
import { selectionActions } from "../src/readingWorkspace/selectionActions";
import { canonicalNoteHtml, noteHtmlMatches } from "../src/utils/noteHtml";
import {
  formatReadingDraft,
  replaceReadingFigures,
} from "../src/readingWorkspace/draftPolicy";
import {
  layoutWidths,
  normalizedLayout,
} from "../src/readingWorkspace/layoutState";
import {
  PDFScrollSync,
  type PDFSide,
  type PDFScrollMode,
  type PDFViewport,
  type ScrollPort,
} from "../src/readingWorkspace/scrollSync";
import {
  translationScore,
  pairedPage,
} from "../src/readingWorkspace/pdfPairing";
import assert from "node:assert/strict";
import {
  normalizeMineru,
  resolveQuote,
  locationToRect,
  samePaper,
  structuredMineruSource,
} from "../src/readingWorkspace/document";
import {
  protectTranslation,
  reusableTranslations,
  translateDocument,
} from "../src/readingWorkspace/translation";
import {
  appendToNote,
  assertNoteUnchanged,
  excerptHTML,
  indexNoteRelations,
} from "../src/readingWorkspace/noteModel";
import type {
  PaperRef,
  TranslationSnapshot,
} from "../src/readingWorkspace/types";

const paper: PaperRef = {
  libraryURI: "https://zotero.org/users/123",
  itemKey: "PAPER001",
  attachmentKey: "PDF00001",
  pdfSha256: "a".repeat(64),
};

test("text layer grouping keeps columns apart and uses real text rather than equal PDF coordinates", () => {
  const viewport = {
    width: 600,
    height: 800,
    convertToViewportPoint: (x: number, y: number) => [x, 800 - y],
  };
  const item = (str: string, x: number, y: number) => ({
    str,
    width: 130,
    transform: [10, 0, 0, 10, x, y],
  });
  const blocks = pdfTextBlocks(
    [
      item("Left column first", 50, 700),
      item("Right column first", 330, 700),
      item("Left column next", 50, 685),
      item("Right column next", 330, 685),
    ],
    viewport,
    0,
  );
  assert.equal(blocks.length, 2);
  assert.match(blocks[0].quote, /Left column first\nLeft column next/);
  assert.match(blocks[1].quote, /Right column first\nRight column next/);
  assert.equal(pdfTextKey("trans-\nlation\u00ad"), "translation");
  assert.equal(
    uniqueTextBlock(
      [...blocks, { ...blocks[0], blockId: "repeated" }],
      blocks[0].quote,
    ),
    undefined,
  );
  assert.equal(uniqueTextBlock(blocks, "a different language"), undefined);
});
test("single PDF focus uses the available width without changing saved ratios or selection actions", () => {
  for (const width of [320, 1440])
    for (const visible of [true, false])
      for (const focus of ["original", "translated"] as const) {
        const state = { pdfRatio: 0.35, panelRatio: 0.3 };
        const size = layoutWidths(width, visible, state, focus);
        assert.equal(size[focus === "original" ? "translated" : "original"], 0);
        assert(
          Math.abs(
            size.original +
              size.translated +
              size.panel +
              (visible ? size.gutter : 0) -
              width,
          ) < 0.01,
        );
        assert.equal(state.pdfRatio, 0.35);
      }
  assert.deepEqual(
    selectionActions(true).map((a) => a[1]),
    selectionActions(false).map((a) => a[1]),
  );
});
test("native editor normalization accepts rendered citation labels while protecting evidence and personal content", () => {
  const citation = encodeURIComponent(
    JSON.stringify({
      citationItems: [
        {
          uris: ["http://zotero.org/users/123/items/PAPER001"],
          locator: "1",
          label: "page",
        },
      ],
    }),
  );
  const expected = `<p>个人文字<a href="zotero://open-pdf/library/items/PDF00001">来源</a><span class="citation" data-citation="${citation}">作者, p. 1</span></p>`;
  const native = expected
    .replace(
      'href="zotero:',
      'rel="noopener noreferrer nofollow" href="zotero:',
    )
    .replace("作者, p. 1", "作者, page 1");
  const equivalent = (a: string, b: string) =>
    canonicalNoteHtml(a, { nativeEditor: true }) ===
    canonicalNoteHtml(b, { nativeEditor: true });
  assert(equivalent(native, expected));
  assert(
    !noteHtmlMatches(native, expected),
    "default change detection remains strict",
  );
  assert(!equivalent(native.replace("个人文字", "被覆盖的文字"), expected));
  assert(!equivalent(native.replace("PDF00001", "OTHERPDF"), expected));
  assert(
    !equivalent(
      native.replace(
        citation,
        encodeURIComponent(
          JSON.stringify({ citationItems: [{ locator: "2" }] }),
        ),
      ),
      expected,
    ),
  );
});
const source = [
  {
    type: "text",
    text: "Study title",
    text_level: 1,
    bbox: [100, 50, 900, 100],
    page_idx: 0,
  },
  {
    type: "text",
    text: "A controller minimizes $x^2$ [1].",
    bbox: [100, 150, 500, 210],
    page_idx: 0,
  },
  {
    type: "text",
    text: "A controller minimizes $x^2$ [1].",
    bbox: [100, 150, 500, 210],
    page_idx: 1,
  },
];
const doc = normalizeMineru(source, paper, "Study title");

test("reading drafts keep established prose and one formal citation while moving audit details out", () => {
  const result = formatReadingDraft(
    `# 2026_Test_方法研究
## 动态引文
方法在给定工况有效 {{cite item=PAPER001}}。
## 核心方法
第一段分析。（[PDF 第 2 页](zotero://open-pdf/library/items/PDF00001?page=2)） {{cite item=PAPER001 page=2}}
第二段分析。 [原文](zotero://open-pdf/library/items/PDF00001?page=3)
与其他论文的比较 {{cite item=OTHER001 page=4}}。参见[图 2](zotero://open-pdf/library/items/PDF00001?page=3)。
### 方法适用范围
仅在给定载荷下验证。
## 原文读取与核验范围
已读取原文，某附录尚未核验。
## 个人记录

<!-- RW_READING_REPORT
图片已提取，补充材料未读取。
-->`,
    "PAPER001",
  );
  assert.equal((result.markdown.match(/cite item=PAPER001/g) || []).length, 1);
  assert(!result.markdown.includes("open-pdf"));
  assert(!result.markdown.includes("原文读取与核验范围"));
  assert(!result.markdown.includes("某附录"));
  assert(result.markdown.includes("cite item=OTHER001 page=4"));
  assert(result.markdown.includes("参见图 2"));
  assert(result.markdown.includes("方法适用范围"));
  assert(result.report.includes("某附录尚未核验"));
  assert(result.report.includes("补充材料未读取"));
});
test("draft figure replacement respects fenced code and does not alter formula or prose", () => {
  const text =
    "## 核心方法\n$x_{t+1}=Ax_t$\n[[figure:F_one]]\n```text\n[[figure:F_literal]]\n```\n";
  const ids: string[] = [];
  const result = replaceReadingFigures(text, (id) => {
    ids.push(id);
    return "PICTURE";
  });
  assert.deepEqual(ids, ["F_one"]);
  assert(result.includes("PICTURE"));
  assert(result.includes("[[figure:F_literal]]"));
  assert(result.includes("$x_{t+1}=Ax_t$"));
});

test("resizable columns stay within wide and narrow windows", () => {
  for (const width of [320, 680, 1024, 1920])
    for (const visible of [true, false])
      for (const pdfRatio of [0.1, 0.5, 0.9])
        for (const panelRatio of [0.1, 0.35, 0.9]) {
          const size = layoutWidths(width, visible, { pdfRatio, panelRatio });
          assert(
            Math.abs(
              size.original +
                size.translated +
                size.panel +
                size.gutter * (visible ? 2 : 1) -
                width,
            ) < 0.01,
          );
          assert(size.original > 0 && size.translated > 0);
          assert.equal(size.panel === 0, !visible);
        }
  assert.deepEqual(normalizedLayout({ pdfRatio: NaN, panelRatio: Infinity }), {
    pdfRatio: 0.5,
    panelRatio: 0.35,
  });
});
function scrollingFixture(mode: PDFScrollMode = "live") {
  let id = 0;
  let clock = 0;
  const frames = new Map<number, () => void>();
  const delays = new Map<number, { at: number; callback: () => void }>();
  const writes: Array<{ side: PDFSide; page: number; top: number }> = [];
  const ports = Object.fromEntries(
    (["original", "translated"] as PDFSide[]).map((side) => [
      side,
      {
        pageCount: () => 20,
        viewport: () => ({ pageIndex: 0, top: 0, scrollTop: 0 }),
        scroll: (page: number, top: number) => {
          writes.push({ side, page, top });
          return true;
        },
      },
    ]),
  ) as Record<PDFSide, ScrollPort>;
  const sync = new PDFScrollSync(
    ports,
    (callback) => {
      frames.set(++id, callback);
      return id;
    },
    (at) => {
      frames.delete(at);
    },
    (callback, milliseconds) => {
      delays.set(++id, { at: clock + milliseconds, callback });
      return id;
    },
    (at) => {
      delays.delete(at);
    },
  );
  sync.mode = mode;
  const advance = (milliseconds: number) => {
    const end = clock + milliseconds;
    while (true) {
      const next = [...delays.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      clock = next[1].at;
      delays.delete(next[0]);
      next[1].callback();
    }
    clock = end;
  };
  const frame = () => {
    const current = [...frames.values()];
    frames.clear();
    current.forEach((callback) => callback());
  };
  const view = (top: number, pageIndex = 0): PDFViewport => ({
    pageIndex,
    top,
    scrollTop: top,
  });
  return { sync, writes, frame, view, frames, delays, advance };
}
test("settled alignment keeps the follower still throughout a scroll and applies its final position once", () => {
  const f = scrollingFixture("settled");
  for (let n = 0; n < 60; n++) {
    f.sync.receive("original", f.view(n));
    f.frame();
    f.advance(16);
    assert.equal(f.writes.length, 0);
  }
  f.advance(133);
  f.frame();
  assert.equal(f.writes.length, 0);
  f.advance(1);
  f.frame();
  assert.deepEqual(f.writes, [{ side: "translated", page: 0, top: 59 }]);
  assert.equal(f.delays.size, 0);
});
test("new motion cancels a settled write already queued for the next frame", () => {
  const f = scrollingFixture("settled");
  f.sync.receive("original", f.view(100));
  f.advance(150);
  assert.equal(f.frames.size, 1);
  f.sync.receive("original", f.view(200));
  f.frame();
  assert.equal(f.writes.length, 0);
  f.advance(150);
  f.frame();
  assert.equal(f.writes[0].top, 200);
});
test("reversing input cancels the old leader's pending alignment without a bounce", () => {
  const f = scrollingFixture("settled");
  f.sync.receive("original", f.view(100));
  f.advance(100);
  f.sync.input("translated");
  f.sync.receive("translated", f.view(230, 2));
  f.sync.receive("original", f.view(300));
  f.advance(150);
  f.frame();
  assert.deepEqual(f.writes, [{ side: "original", page: 2, top: 230 }]);
  f.sync.receive("original", f.view(230, 2));
  f.advance(150);
  f.frame();
  assert.equal(f.writes.length, 1);
});
test("mode changes, suspension, explicit jumps and disposal discard delayed work", () => {
  const f = scrollingFixture("settled");
  f.sync.receive("original", f.view(100));
  f.sync.mode = "independent";
  f.advance(300);
  f.frame();
  assert.equal(f.writes.length, 0);
  f.sync.mode = "settled";
  f.sync.receive("original", f.view(200));
  f.sync.pause(true);
  f.advance(300);
  f.frame();
  assert.equal(f.writes.length, 0);
  f.sync.pause(false);
  f.sync.receive("original", f.view(300));
  f.sync.force("translated", f.view(400, 3));
  f.advance(300);
  f.frame();
  assert.deepEqual(f.writes, [{ side: "original", page: 3, top: 400 }]);
  f.sync.receive("translated", f.view(500));
  f.sync.dispose();
  f.advance(300);
  f.frame();
  assert.equal(f.writes.length, 1);
  assert.equal(f.delays.size, 0);
});
test("scroll bursts coalesce once per frame using the latest position", () => {
  const f = scrollingFixture();
  for (let n = 0; n < 150; n++) f.sync.receive("original", f.view(n));
  assert.equal(f.frames.size, 1);
  f.frame();
  assert.deepEqual(f.writes, [{ side: "translated", page: 0, top: 149 }]);
});
test("resizing preserves both views unless newer user navigation or an explicit jump needs alignment", () => {
  const f = scrollingFixture("settled");
  f.sync.pause(true);
  f.sync.pause(false);
  assert.equal(
    f.writes.length,
    0,
    "layout alone must not overwrite either restored centre",
  );
  f.sync.pause(true);
  f.sync.input("translated");
  f.sync.pause(true);
  f.sync.pause(false);
  assert.deepEqual(f.writes, [{ side: "original", page: 0, top: 0 }]);
  f.sync.pause(true);
  f.sync.force("original", f.view(420, 3));
  assert.equal(f.writes.length, 1);
  f.sync.pause(false);
  assert.deepEqual(f.writes[1], { side: "translated", page: 3, top: 420 });
  f.sync.pause(true);
  f.sync.input("original");
  f.sync.mode = "independent";
  f.sync.pause(false);
  assert.equal(
    f.writes.length,
    2,
    "switching to independent mode cancels deferred alignment",
  );
});
test("continuous PDF scrolling is not capped by a 250 ms mute window", () => {
  const f = scrollingFixture();
  for (let n = 0; n < 60; n++) {
    f.sync.receive("original", f.view(n));
    f.frame();
  }
  assert.equal(f.writes.length, 60);
  assert.equal(f.sync.stats.writes, 60);
});
test("follower scroll echoes do not take ownership; user input switches direction immediately", () => {
  const f = scrollingFixture();
  f.sync.receive("original", f.view(100));
  f.frame();
  f.sync.receive("translated", f.view(100));
  f.frame();
  assert.equal(f.writes.length, 1);
  f.sync.input("translated");
  f.sync.receive("translated", f.view(200));
  f.frame();
  assert.deepEqual(f.writes[1], { side: "original", page: 0, top: 200 });
  f.sync.receive("original", f.view(200));
  f.frame();
  assert.equal(f.writes.length, 2);
});
test("resize suspension, independent scrolling and disposal cancel pending writes", () => {
  const f = scrollingFixture();
  f.sync.receive("original", f.view(100));
  f.sync.pause(true);
  f.frame();
  assert.equal(f.writes.length, 0);
  f.sync.pause(false);
  f.sync.receive("original", f.view(200));
  f.sync.enabled = false;
  f.frame();
  assert.equal(f.writes.length, 0);
  f.sync.enabled = true;
  f.sync.receive("original", f.view(300));
  f.sync.dispose();
  f.frame();
  assert.equal(f.writes.length, 0);
});

test("paired PDFs prefer translated-only files and reject arbitrary supplements", () => {
  const score = (filename: string, title = "Study title") =>
    translationScore({ key: "PDF", filename, title }, "Study title");
  assert(score("Study title_mono.pdf") > score("Study title_zh.pdf"));
  assert(score("Study title_dual.pdf") < 0);
  assert(score("Study title.pdf", "Study title — 中文译文") > 0);
  assert.equal(score("supplement.pdf"), 0);
  assert.equal(
    translationScore(
      {
        key: "PDF",
        filename: "Translation of locomotion.pdf",
        title: "Translation of locomotion",
      },
      "Translation of locomotion",
    ),
    0,
  );
});
test("PDF page offsets reverse correctly and clamp at document boundaries", () => {
  assert.equal(pairedPage(3, 2, false, 20), 5);
  assert.equal(pairedPage(5, 2, true, 20), 3);
  assert.equal(pairedPage(0, 2, true, 20), 0);
  assert.equal(pairedPage(19, 2, false, 20), 19);
  assert.equal(pairedPage(19, 0, false, 2), 1);
});

test("portable identity distinguishes libraries and PDF revisions", () => {
  assert(
    !samePaper(paper, {
      ...paper,
      libraryURI: "https://zotero.org/groups/123",
    }),
  );
  assert(!samePaper(paper, { ...paper, pdfSha256: "b".repeat(64) }));
});
test("normalization keeps distinct source anchors for repeated paragraphs", () => {
  assert.equal(doc.blocks.length, 3);
  assert.notEqual(doc.blocks[1].blockId, doc.blocks[2].blockId);
  assert.equal(resolveQuote(doc.blocks, "A controller"), null);
  assert.equal(
    resolveQuote(doc.blocks, "A controller", 1)?.blockId,
    doc.blocks[2].blockId,
  );
});
test("invalid geometry stays readable and unmapped", () => {
  const d = normalizeMineru(
    [{ type: "text", text: "hello", bbox: [-1, 0, 900, 100], page_idx: 0 }],
    paper,
    "Study",
  );
  assert.equal(d.blocks[0].locations.length, 0);
  assert.equal(d.diagnostics.length, 1);
});
test("current Middle JSON is selected by schema and keeps point geometry", () => {
  const d = normalizeMineru(
    {
      schema: "docvortex.middle",
      schema_version: "2.0",
      extensions: {
        docvortex_layout: {
          pages: [{ page_idx: 2, width_pt: 612, height_pt: 792 }],
        },
      },
      pages: [
        {
          page_idx: 2,
          blocks: [
            {
              type: "text",
              content: [{ type: "text", content: "Middle text" }],
              bbox: [10, 20, 400, 100],
            },
          ],
        },
      ],
    },
    paper,
    "Study",
  );
  assert.equal(d.blocks[0].locations[0].space, "top-left-points");
  assert.equal(d.blocks[0].locations[0].width, 612);
  assert.throws(() =>
    normalizeMineru({ status: "done", content: "text" }, paper, "Study"),
  );
});
test("PDF conversion delegates crop and rotation to the viewport", () => {
  const l = doc.blocks[1].locations[0];
  assert.deepEqual(
    locationToRect(l, {
      width: 600,
      height: 800,
      convertToPdfPoint: (x, y) => [x + 20, 830 - y],
    }),
    [80, 662, 320, 710],
  );
  assert.deepEqual(
    locationToRect(l, {
      width: 800,
      height: 600,
      convertToPdfPoint: (x, y) => [y + 20, x + 30],
    }),
    [110, 110, 146, 430],
  );
  assert.throws(() =>
    locationToRect(
      { ...l, space: "top-left-points" },
      { width: 600, height: 800, convertToPdfPoint: (x, y) => [x, y] },
    ),
  );
});
test("legacy pdf_info uses point geometry and keeps uncaptained figures", () => {
  const legacy = normalizeMineru(
    {
      pdf_info: [
        {
          page_idx: 0,
          page_size: [612, 792],
          para_blocks: [
            {
              type: "text",
              bbox: [12, 20, 580, 90],
              lines: [{ spans: [{ content: "Legacy evidence" }] }],
            },
          ],
        },
      ],
    },
    paper,
    "Legacy",
  );
  assert.equal(legacy.blocks[0].locations[0].space, "top-left-points");
  assert.equal(legacy.blocks[0].locations[0].height, 792);
  const figure = normalizeMineru(
    [
      {
        type: "image",
        img_path: "images/figure.png",
        bbox: [10, 10, 200, 200],
        page_idx: 0,
      },
    ],
    paper,
    "Figure",
  );
  assert.equal(figure.blocks[0].kind, "figure");
  assert.match(figure.blocks[0].markdown, /images\/figure\.png/);
});
test("multi-chunk parsing selects the merged document rather than one local chunk", () => {
  const encode = (value: unknown) =>
    new TextEncoder().encode(JSON.stringify(value));
  const chunk = {
    pdf_info: [
      {
        page_idx: 0,
        page_size: [612, 792],
        para_blocks: [
          {
            type: "text",
            bbox: [12, 20, 580, 90],
            lines: [{ spans: [{ content: "Only one chunk" }] }],
          },
        ],
      },
    ],
  };
  const merged = [
    ...source,
    { ...source[1], page_idx: 200, text: "Final chunk evidence" },
  ];
  const input = structuredMineruSource(
    [
      {
        relativePath: "images/chunk-001/paper_middle.json",
        data: encode(chunk),
      },
      {
        relativePath: "images/chunk-002/paper_middle.json",
        data: encode(chunk),
      },
      { relativePath: "content_list.json", data: encode(merged) },
    ],
    paper,
  );
  const full = normalizeMineru(input, paper, "Long document");
  assert.equal(full.blocks.at(-1)?.locations[0].pageIndex, 200);
  assert.equal(full.blocks.length, merged.length);
  assert.equal(structuredMineruSource([], paper), undefined);
});
test("translation protects math, citations, image paths and rejects changed tokens", () => {
  const p = protectTranslation("Force $F=ma$ [1, 2] ![image](images/a.png)");
  assert(!p.text.includes("F=ma"));
  assert.equal(
    p.restore(p.text.replace("Force", "力")),
    "力 $F=ma$ [1, 2] ![image](images/a.png)",
  );
  assert.throws(() => p.restore("missing"));
  assert.throws(() => p.restore(p.text + "RWPROTECTED0TOKEN"));
});
test("translation resumes completed blocks, persists failures, and retries only failures", async () => {
  const saved: TranslationSnapshot[] = [];
  let count = 0;
  const first = await translateDocument(
    doc,
    {
      id: "mock",
      version: "v1",
      async translate(text) {
        count++;
        if (count === 2) throw new Error("temporary failure");
        return text;
      },
    },
    {
      signal: new AbortController().signal,
      save: async (s) => {
        saved.push(s);
      },
    },
  );
  assert.equal(saved.length, 3);
  assert.equal(first.blocks.filter((b) => b.status === "failed").length, 1);
  let resumed = 0;
  const result = await translateDocument(
    doc,
    {
      id: "mock",
      version: "v1",
      async translate(text) {
        resumed++;
        return text;
      },
    },
    {
      previous: first,
      signal: new AbortController().signal,
      save: async () => {},
    },
  );
  assert.equal(resumed, 1);
  assert(result.blocks.every((b) => b.status === "complete"));
  assert.equal(
    reusableTranslations(
      { ...doc, paper: { ...paper, pdfSha256: "c".repeat(64) } },
      result,
    ).size,
    0,
  );
});
test("cancellation retains the last durable completed block", async () => {
  const abort = new AbortController();
  const snapshots: TranslationSnapshot[] = [];
  await assert.rejects(
    translateDocument(
      doc,
      {
        id: "mock",
        version: "v1",
        async translate(text) {
          return text;
        },
      },
      {
        signal: abort.signal,
        save: async (s) => {
          snapshots.push(s);
          abort.abort();
        },
      },
    ),
  );
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].blocks.length, 1);
});
test("note fragments escape content, preserve wrapper and detect concurrent editing", () => {
  const html = '<div data-schema-version="10"><p>Personal text</p></div>';
  const fragment = excerptHTML(
    "<script>alert(1)</script>",
    "zotero://open-pdf/library/items/PDF00001?page=1",
    "Original",
  );
  assert(fragment.includes("&lt;script&gt;"));
  assert(appendToNote(html, fragment).endsWith("<p></p></div>"));
  assert.throws(() =>
    assertNoteUnchanged(html, html.replace("Personal", "Edited")),
  );
  assert.throws(() => excerptHTML("text", "javascript:alert(1)", "bad"));
});
test("relations distinguish confirmed citation data from ordinary note links", () => {
  const citation = encodeURIComponent(
    JSON.stringify({
      citationItems: [
        { uris: ["https://zotero.org/users/123/items/PAPER001"] },
      ],
    }),
  );
  const rel = indexNoteRelations(
    "note:1",
    `<a href="zotero://note/u/NOTE0001/">Note</a><span data-citation="${citation}">[1]</span>`,
  );
  assert.deepEqual(
    rel.map((r) => r.kind),
    ["links-to", "cites"],
  );
});

test("continuous page mapping stays monotone through missing pages and reflowed paragraphs", () => {
  const stops = pageScrollStops(
    4,
    new Map([
      [1, 900],
      [3, 3000],
    ]),
    4200,
  );
  assert.deepEqual(stops, [0, 900, 1950, 3000, 4200]);
  const offsets = Array.from({ length: 41 }, (_, i) =>
    pageScrollOffset(
      stops,
      Math.min(3, Math.floor(i / 10)),
      i === 40 ? 1000 : (i % 10) * 100,
    ),
  );
  assert(offsets.slice(1).every((v, i) => v >= offsets[i]));
  for (const at of [0, 450, 1000, 1800, 2300, 3900, 4200]) {
    const p = pageScrollPosition(stops, at);
    assert(Math.abs(pageScrollOffset(stops, p.pageIndex, p.top) - at) < 0.001);
  }
});
test("one scroll animation follows the latest target without accumulating callbacks or overshooting", () => {
  let value = 0,
    time = 0,
    next = 0;
  const frames = new Map<number, () => void>();
  const motion = new ScrollMotion(
    () => value,
    (v) => {
      value = v;
    },
    (cb) => {
      frames.set(++next, cb);
      return next;
    },
    (id) => {
      frames.delete(id);
    },
    () => time,
  );
  motion.move(100);
  for (let i = 0; i < 20; i++) motion.move(100 + i * 10);
  assert.equal(frames.size, 1);
  let previous = value;
  for (let i = 0; i < 80 && motion.running; i++) {
    time += 16;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((cb) => cb());
    assert(value >= previous && value <= 290);
    previous = value;
    assert(frames.size <= 1);
  }
  assert.equal(value, 290);
  assert.equal(motion.running, false);
  assert.equal(frames.size, 0);
  motion.move(500);
  motion.stop();
  const stopped = value;
  assert.equal(frames.size, 0);
  assert.equal(value, stopped);
});
test("reduced-motion writes are immediate and cancel any in-flight animation", () => {
  let value = 0,
    next = 0;
  const frames = new Map<number, () => void>();
  const motion = new ScrollMotion(
    () => value,
    (v) => {
      value = v;
    },
    (cb) => {
      frames.set(++next, cb);
      return next;
    },
    (id) => {
      frames.delete(id);
    },
  );
  motion.move(800);
  motion.move(120, false);
  assert.equal(value, 120);
  assert.equal(frames.size, 0);
  assert.equal(motion.running, false);
});

test("selection jumps leave visible text still and reveal offscreen ranges without overscrolling", () => {
  assert.equal(selectionScrollTarget(100, 600, 180, 260, 2200), 100);
  assert.equal(selectionScrollTarget(100, 600, 180, 1180, 2200), 100);
  assert.equal(selectionScrollTarget(100, 600, 1500, 1530, 2200), 1368);
  assert.equal(selectionScrollTarget(900, 600, 30, 60, 2200), 0);
  assert.equal(selectionScrollTarget(100, 600, 2900, 2930, 2200), 2200);
  assert.equal(selectionScrollTarget(100, 0, 2900, 2930, 2200), 100);
});

test("cancelled and completed scrolls release selection navigation waiters", async () => {
  let value = 0,
    clock = 0,
    next = 0;
  const frames = new Map<number, () => void>();
  const motion = new ScrollMotion(
    () => value,
    (v) => {
      value = v;
    },
    (cb) => {
      frames.set(++next, cb);
      return next;
    },
    (id) => {
      frames.delete(id);
    },
    () => clock,
  );
  motion.move(1000);
  const cancelled = motion.settled();
  motion.stop();
  await cancelled;
  assert.equal(frames.size, 0);
  motion.move(700);
  const done = motion.settled();
  for (let i = 0; i < 100 && frames.size; i++) {
    clock += 16;
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((cb) => cb());
  }
  await done;
  assert.equal(value, 700);
  assert.equal(frames.size, 0);
});

function layoutPaneFixture() {
  let next = 0;
  const frames = new Map<number, () => void>();
  const originalWrites: number[] = [],
    translatedWrites: number[] = [];
  let viewport: (p: number, t: number, v: PDFViewport) => void = () => {};
  let input: () => void = () => {};
  const win = {
    requestAnimationFrame(cb: () => void) {
      frames.set(++next, cb);
      return next;
    },
    cancelAnimationFrame(id: number) {
      frames.delete(id);
    },
    setTimeout(cb: () => void) {
      frames.set(++next, cb);
      return next;
    },
    clearTimeout(id: number) {
      frames.delete(id);
    },
  };
  const source = {
    pageCount: 4,
    viewport: () => ({ pageIndex: 0, top: 0, scrollTop: 0 }),
    scrollToViewport(p: number) {
      originalWrites.push(p);
      return true;
    },
    stopScrollMotion() {},
    onViewport(cb: typeof viewport) {
      viewport = cb;
      return () => {};
    },
    onNavigationIntent(cb: typeof input) {
      input = cb;
      return () => {};
    },
  };
  const adapter = {
    pageCount: 4,
    navigationRevision: 0,
    viewport: () => ({ pageIndex: 2, top: 200, scrollTop: 2000 }),
    scrollToViewport(p: number) {
      translatedWrites.push(p);
      return true;
    },
    stopScrollMotion() {},
    beginLayout() {},
    async endLayout() {},
    async restoreView() {},
  };
  const host = { ownerDocument: { defaultView: win }, dataset: {} };
  const pane = new LayoutPDFPane(host as any, source as any);
  pane.adapter = adapter as any;
  return {
    pane,
    adapter,
    originalWrites,
    translatedWrites,
    sourceInput: () => input(),
    sourceViewport(p = 0) {
      viewport(p, 0, { pageIndex: p, top: 0, scrollTop: p * 1000 });
    },
    flush() {
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((cb) => cb());
    },
  };
}

test("hidden PDF warmup and saved-position restore never replay an original scroll across layout", async () => {
  const f = layoutPaneFixture();
  f.sourceInput();
  f.pane.beginLayout();
  f.sourceInput();
  f.pane.setVisible(true, "live");
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [],
    "visibility cannot override layout suspension",
  );
  await f.pane.restorePosition({
    pageIndex: 2,
    point: [20, 300],
    scale: 1,
    scaleValue: "page-width",
  });
  await f.pane.endLayout();
  f.flush();
  f.sourceViewport(0);
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [],
    "restored translation is not overwritten by old original events",
  );
  (f.pane as any).sync.receive("translated", {
    pageIndex: 2,
    top: 200,
    scrollTop: 2000,
  });
  f.flush();
  assert.deepEqual(
    f.originalWrites,
    [2],
    "translated position leads without a focus transfer",
  );
  f.sourceInput();
  f.sourceViewport(1);
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [1],
    "subsequent real original input takes control",
  );
});

test("layout revisions and independent focus suspension survive overlapping layout completion", async () => {
  const f = layoutPaneFixture();
  const releases: Array<() => void> = [];
  f.adapter.endLayout = () =>
    new Promise<void>((resolve) => releases.push(resolve));
  f.pane.setVisible(true, "live");
  f.pane.beginLayout();
  const old = f.pane.endLayout(),
    same = f.pane.endLayout();
  assert.equal(releases.length, 1, "one native layout completion per revision");
  f.pane.beginLayout();
  const current = f.pane.endLayout();
  assert.equal(releases.length, 2);
  releases[0]();
  await Promise.all([old, same]);
  f.sourceInput();
  f.sourceViewport(1);
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [],
    "old completion cannot resume the new layout",
  );
  f.pane.suspend(true);
  releases[1]();
  await current;
  f.pane.setVisible(false, "live");
  f.pane.setVisible(true, "live");
  f.sourceViewport(1);
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [],
    "visibility and layout cannot release external focus suspension",
  );
  f.pane.suspend(false);
  f.flush();
  assert.deepEqual(
    f.translatedWrites,
    [],
    "unpausing discards stale layout input",
  );
  f.sourceInput();
  f.sourceViewport(3);
  f.flush();
  assert.deepEqual(f.translatedWrites, [3]);
});

test("an explicit saved view replaces an in-flight layout anchor instead of being overwritten by it", async () => {
  const restored: number[] = [];
  const frames: Array<() => void> = [];
  const saved = { pageIndex: 2, point: [50, 300], scale: 1, scaleValue: "1" };
  const state: any = {
    layoutVersion: 1,
    layoutView: { ...saved, pageIndex: 0 },
    layoutInterrupted: false,
    intent: 0,
    disposed: false,
    host: { clientWidth: 400 },
    pdfViewer: { container: { clientWidth: 400 }, currentScaleValue: "1" },
    restoreLayoutScale() {},
    restoreCenter(view: any) {
      restored.push(view.pageIndex);
    },
    layoutFrame: () => new Promise<void>((resolve) => frames.push(resolve)),
  };
  const finish = (ReaderAdapter.prototype as any).endLayout;
  const oldLayout = finish.call(state);
  const restore = ReaderAdapter.prototype.restoreView.call(state, saved, 0);
  for (let round = 0; round < 8; round++) {
    frames.splice(0).forEach((resolve) => resolve());
    await Promise.resolve();
  }
  await Promise.all([oldLayout, restore]);
  assert.equal(
    state.layoutView.pageIndex,
    2,
    "the obsolete finish cannot consume the remembered anchor",
  );
  assert.deepEqual(restored, [2]);
  const latestLayout = finish.call(state);
  for (let round = 0; round < 8; round++) {
    frames.splice(0).forEach((resolve) => resolve());
    await Promise.resolve();
  }
  await latestLayout;
  assert.deepEqual(restored, [2, 2, 2]);
  assert.equal(state.layoutView, undefined);
});

test("managed selection publishing reports menu ownership without skipping cache subscribers", () => {
  const calls: string[] = [];
  const closeWorkspace = subscribeReaderSelection(() => {
    calls.push("workspace");
    return true;
  });
  const closeObserver = subscribeReaderSelection(() => {
    calls.push("observer");
  });
  try {
    assert.equal(publishReaderSelection({}), true);
    assert.deepEqual(calls, ["workspace", "observer"]);
    closeWorkspace();
    calls.length = 0;
    assert.equal(publishReaderSelection({}), false);
    assert.deepEqual(calls, ["observer"]);
  } finally {
    closeWorkspace();
    closeObserver();
  }
  assert.equal(publishReaderSelection({}), false);
});
