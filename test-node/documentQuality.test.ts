import {
  captionTypography,
  translatedLabelCrossesCrop,
  withLocalTypography,
} from "../src/readingWorkspace/captionTypography";
import test from "node:test";
import assert from "node:assert/strict";
import { repairedReadingText } from "../src/readingWorkspace/readingTextRepair";
import {
  captionLabel,
  qualityCacheName,
  captionReadingText,
  validQualityPatch,
  nativeQualityPatch,
  applyQualityPatch,
  type PageTextLine,
} from "../src/readingWorkspace/documentQuality";
import { normalizeMineru } from "../src/readingWorkspace/document";
import type { ReadingDocument, PaperRef } from "../src/readingWorkspace/types";
const paper: PaperRef = {
  libraryURI: "library",
  itemKey: "PAPER",
  attachmentKey: "PDF",
  pdfSha256: "hash",
};
test("scientific notation and thousands separators retain source-confirmed numeric meaning", () => {
  const source =
    "1000 iterations with a learning rate of 5e−4, batch size of 80, 000.";
  assert.equal(
    repairedReadingText("学习率5e−4，批量80、000。", source),
    "学习率$5\\times 10^{-4}$，批量80,000。",
  );
  assert.equal(
    repairedReadingText("学习率5e−4，批量80、000。", "unrelated source"),
    "学习率5e−4，批量80、000。",
  );
  assert.equal(
    repairedReadingText("$5e−4$ and `5e−4`", source),
    "$5e−4$ and `5e−4`",
  );
});
test("verified OCR repairs preserve real math and remove accidental formula punctuation/enumerators", () => {
  const source =
    "We train φ due to a) random start and b) imperfect prediction of zt. A1’s PD controller.";
  assert.equal(
    repairedReadingText("$\\phi .$和$^{b)}$对$z_t .$", source),
    "$\\phi$和b)对$z_t$",
  );
  assert.equal(
    repairedReadingText("$\\mathbf{Al}\\mathbf{\\dot{s}}\\mathbf{PD}$", source),
    "A1’s PD",
  );
  assert.equal(
    repairedReadingText("$E=mc^2$，$\\mu(e_t)$", source),
    "$E=mc^2$，$\\mu(e_t)$",
  );
  assert.equal(repairedReadingText("$^{b)}$", "no enumeration"), "$^{b)}$");
});
test("native recovery includes the photo/vector region and caption, with stable IDs and idempotent merging", () => {
  const document: ReadingDocument = {
    schema: 1,
    paper,
    title: "test",
    revision: "1",
    diagnostics: [],
    blocks: [],
    units: [],
  };
  const raw: any = {
    schemaVersion: "1.2.0",
    metadata: { source: { hash: "hash" }, processor: { version: 14 } },
    catalog: { pages: [{ viewRect: [0, 0, 612, 792] }] },
    content: [
      {
        type: "image",
        anchor: { pageRects: [[0, 100, 420, 456, 637]] },
        content: [],
      },
      {
        type: "caption",
        anchor: { pageRects: [[0, 49, 330, 564, 410]] },
        content: [{ text: "Fig. 4: Robot performance." }],
      },
    ],
  };
  const patch = nativeQualityPatch(document, raw);
  assert.equal(patch.additions.length, 2);
  assert.deepEqual(
    patch.additions[0].block.locations[0].bbox,
    [47, 414, 566, 744],
  );
  const merged = applyQualityPatch(document, patch);
  assert.equal(merged.units?.length, 1);
  assert.equal(merged.units?.[0].quote, "Fig. 4: Robot performance.");
  assert.deepEqual(applyQualityPatch(merged, patch), merged);
  const covered = { ...document, blocks: [patch.additions[0].block] };
  assert.equal(nativeQualityPatch(covered, raw).additions.length, 0);
});
test("MinerU images with valid source geometry survive missing path/caption metadata", () => {
  const document = normalizeMineru(
    [{ type: "image", page_idx: 0, bbox: [50, 60, 700, 500] }],
    paper,
    "test",
  );
  assert.equal(document.blocks.length, 1);
  assert.equal(document.blocks[0].kind, "figure");
  assert.equal(document.blocks[0].locations.length, 1);
});

test("local captions restore source-confirmed ordinals, hats and numbers and reject changed values", () => {
  const source = "Fig. 4: The 1st and 5th components of zˆ; 90% success.";
  assert.equal(
    captionReadingText("图 4: ˆ z 的 st 1 和 5 分量，90% 成功。", source),
    "图 4: $\\hat{z}$ 的 1st 和 5 分量,90% 成功。",
  );
  assert.equal(
    captionReadingText(
      "图 S2:总共 15 , 000 次训练。",
      "Fig. S2: 15, 000 training iterations.",
    ),
    "图 S2:总共 15,000 次训练。",
  );
  assert.equal(
    captionReadingText(
      "图 S2:总共 1500 次训练。",
      "Fig. S2: 15, 000 training iterations.",
    ),
    undefined,
  );
});

test("balanced mu formulas are kept, and malformed cache records are rejected for rebuilding", () => {
  assert.equal(repairedReadingText("$B(\\mu)$", "B(μ)"), "$B(\\mu)$");
  assert.equal(
    repairedReadingText("$\\left(B(\\mu)\\right)$", "B(μ)"),
    "$\\left(B(\\mu)\\right)$",
  );
  assert.equal(
    repairedReadingText("编码器$\\mu )$给出", "encoder μ)."),
    "编码器$\\mu$给出",
  );
  const empty = {
    schema: 2,
    additions: [],
    units: [],
    captions: {},
    localTranslations: {},
  };
  assert.equal(validQualityPatch(empty), true);
  assert.equal(validQualityPatch({ ...empty, additions: {} }), false);
  assert.equal(validQualityPatch({ ...empty, units: "bad" }), false);
  assert.equal(validQualityPatch({ ...empty, schema: 1 }), false);
  assert.equal(
    validQualityPatch({ ...empty, additions: [{ before: 0, block: {} }] }),
    false,
  );
  assert.equal(
    validQualityPatch({
      ...empty,
      localTranslations: { unknown: { text: "test", engine: "local" } },
    }),
    false,
  );
});

test("caption repair never adds ordinal suffixes to unrelated Chinese numbers and retains signs/exponents", () => {
  assert.equal(
    captionReadingText(
      "图1：第2幅图比较2个机器人。",
      "Fig. 1: The 2nd plot compares 2 robots.",
    ),
    "图1:第2幅图比较2个机器人。",
  );
  assert.equal(
    captionReadingText(
      "表1：误差从1变为1。",
      "Table 1: error changes from -1 to 1.",
    ),
    undefined,
  );
  assert.equal(
    captionReadingText(
      "表1：误差从−1变为1。",
      "Table 1: error changes from -1 to 1.",
    ),
    "表1:误差从−1变为1。",
  );
  assert.equal(
    captionReadingText("表1：学习率为5e4。", "Table 1: learning rate is 5e-4."),
    undefined,
  );
  assert.equal(
    captionReadingText(
      "表1：学习率为5e-4。",
      "Table 1: learning rate is 5e-4.",
    ),
    "表1:学习率为5e-4。",
  );
});

test("translated caption font evidence preserves Chinese emphasis and unsafe labels stay out of crops", () => {
  const runs: any[] = [
    { text: "仿真", bold: true, pageIndex: 0, bbox: [20, 20, 40, 30] },
    { text: "测试结果:", bold: true, pageIndex: 0, bbox: [40, 20, 80, 30] },
    { text: "普通正文", pageIndex: 0, bbox: [80, 20, 120, 30] },
  ];
  assert.deepEqual(
    captionTypography("表 II:仿真测试结果:普通正文", runs, [[0, 0, 200, 50]]),
    { marks: [{ text: "仿真测试结果:", bold: true, italic: undefined }] },
  );
  assert.equal(
    translatedLabelCrossesCrop(
      [[0, 20, 100, 120]],
      [{ ...runs[0], bbox: [10, 10, 30, 30] }],
    ),
    true,
  );
  assert.equal(
    translatedLabelCrossesCrop(
      [[0, 20, 100, 120]],
      [{ ...runs[0], bbox: [10, 30, 30, 40] }],
    ),
    false,
  );
  assert.equal(
    translatedLabelCrossesCrop(
      [[0, 20, 100, 120]],
      [{ ...runs[0], text: "Original label", bbox: [10, 10, 30, 30] }],
    ),
    false,
  );
  const document: any = {
    paper,
    revision: "1",
    localTranslations: {
      caption: { text: "中文题注", engine: "local", style: { bold: true } },
    },
    typography: {
      schema: 1,
      paper,
      revision: "1",
      units: { old: { italic: true } },
    },
  };
  assert.deepEqual(withLocalTypography(document)?.units, {
    old: { italic: true },
    caption: { bold: true },
  });
  assert.equal(
    validQualityPatch({
      schema: 2,
      additions: [],
      units: [
        {
          blockId: "cap",
          kind: "paragraph",
          quote: "source",
          markdown: "source",
          parentId: "parent",
          contentHash: "hash",
          start: 0,
          end: 6,
          locations: [{ pageIndex: 0, space: "pdf", bbox: [1, 2, 3, 4] }],
        },
      ],
      captions: {},
      localTranslations: {
        cap: { text: "中文", engine: "local", style: { marks: "bad" } },
      },
    }),
    false,
  );
});

function genericDocument(
  name: string,
  page: number,
  caption: string,
): ReadingDocument {
  return {
    schema: 1,
    paper: {
      libraryURI: `library-${name}`,
      itemKey: `paper-${name}`,
      attachmentKey: `attachment-${name}`,
      pdfSha256: `hash-${name}`,
    },
    title: `Independent ${name} research`,
    revision: "generic-revision",
    diagnostics: [],
    units: [],
    blocks: [
      {
        blockId: `table-${name}`,
        kind: "table",
        quote: "",
        markdown: "<table></table>",
        media: true,
        caption,
        locations: [
          { pageIndex: page, space: "pdf", bbox: [320, 250, 560, 420] },
        ],
      },
    ],
  };
}
function genericSDT(
  name: string,
  page: number,
  caption: string,
  tableCaption?: string,
): any {
  return {
    schemaVersion: "1.2.0",
    metadata: { source: { hash: `hash-${name}` }, processor: { version: 14 } },
    catalog: {
      pages: Array.from({ length: 3 }, () => ({ viewRect: [0, 0, 612, 792] })),
    },
    content: [
      {
        type: "image",
        anchor: { pageRects: [[page, 50, 300, 280, 530]] },
        content: [],
      },
      {
        type: "caption",
        anchor: { pageRects: [[page, 49, 250, 285, 286]] },
        content: [{ text: caption }],
      },
      ...(tableCaption
        ? [
            {
              type: "caption",
              anchor: { pageRects: [[page, 320, 430, 560, 445]] },
              content: [{ text: tableCaption }],
            },
          ]
        : []),
    ],
  };
}
test("generic caption labels support standard punctuation, roman and appendix numbering without catching prose", () => {
  for (const [text, key] of [
    ["Fig. 2. Sensor geometry", "figure:2"],
    ["Figure12. Overview", "figure:12"],
    ["Table III. Metrics", "table:III"],
    ["图1：装置", "figure:1"],
    ["Table A-3: Metrics", "table:A.3"],
    ["Figure A.7: Overview", "figure:A.7"],
  ])
    assert.equal(captionLabel(text), key);
  assert.equal(captionLabel("Fig. 2 shows measurements."), "");
  assert.equal(captionLabel("Figure12 is referenced in this paragraph."), "");
  assert.equal(
    captionLabel("Figure A.7 Optical system overview", true),
    "figure:A.7",
  );
  assert.equal(captionLabel("Figure A.7 Optical system overview"), "");
});
test("independent sensor document recovers figures and translatable roman table captions with native page anchors", () => {
  const doc = genericDocument("sensor", 0, "Table III. Sensor comparison"),
    raw = genericSDT(
      "sensor",
      0,
      "Fig. 2. Sensor geometry",
      "Table III. Sensor comparison",
    ),
    before = JSON.stringify(doc);
  const patch = nativeQualityPatch(doc, raw),
    result = applyQualityPatch(doc, patch);
  assert.equal(
    patch.additions.filter((a) => a.block.kind === "figure").length,
    1,
  );
  assert.equal(patch.units.length, 2);
  assert.ok(
    patch.units.every((u) => u.translatable && u.locations[0].pageIndex === 0),
  );
  assert.equal(
    Object.keys(result.localTranslations || {}).length,
    0,
    "no existing translated PDF does not fabricate a translation",
  );
  assert.deepEqual(applyQualityPatch(result, patch), result);
  assert.equal(JSON.stringify(doc), before);
});
test("different appendix document preserves metadata-only captions without precise-coordinate claims or cross-paper caches", () => {
  const doc = genericDocument("optics", 2, "Table IV Sensor comparison"),
    raw = genericSDT("optics", 1, "Figure A.7 Optical system overview"),
    patch = nativeQualityPatch(doc, raw),
    result = applyQualityPatch(doc, patch);
  const figure = patch.additions.find((a) => a.block.kind === "figure")!;
  assert.equal(figure.block.locations[0].pageIndex, 1);
  const id = patch.captions[doc.blocks[0].blockId],
    unit = patch.units.find((u) => u.blockId === id)!;
  assert.equal(unit.quote, doc.blocks[0].caption);
  assert.equal(unit.translatable, true);
  assert.deepEqual(unit.locations, []);
  assert.equal(unit.sourceSpans, undefined);
  assert.equal(
    result.blocks.find((b) => b.blockId === unit.parentId)!.locations[0]
      .pageIndex,
    2,
    "the fallback returns to the actual parent page, not a guessed caption rectangle",
  );
  assert.deepEqual(result.localTranslations, {});
  assert.equal(validQualityPatch(patch), true);
  const other = genericDocument("sensor", 0, "Table III. Other caption");
  assert.notEqual(qualityCacheName(doc), qualityCacheName(other));
  assert.notEqual(
    qualityCacheName(doc, "translated-a"),
    qualityCacheName(doc, "translated-b"),
  );
  assert.equal(
    qualityCacheName({ ...doc, title: "Renamed title" }),
    qualityCacheName(doc),
    "cache identity does not depend on paper-name special cases",
  );
  const fallback = nativeQualityPatch(doc);
  assert.equal(fallback.additions.length, 0);
  assert.equal(fallback.units.length, 1);
  assert.equal(fallback.units[0].translatable, true);
  assert.deepEqual(fallback.units[0].locations, []);
});
test("repeated figure numbers on different pages never steal another chapter's caption insertion point", () => {
  const doc = genericDocument("chapters", 2, "Table IV. Metrics");
  doc.blocks.unshift(
    {
      blockId: "caption-chapter-one",
      kind: "paragraph",
      quote: "Fig. 2. Earlier chapter",
      markdown: "Earlier",
      locations: [{ pageIndex: 0, space: "pdf", bbox: [49, 250, 285, 286] }],
    },
    {
      blockId: "chapter-two-body",
      kind: "paragraph",
      quote: "Second chapter",
      markdown: "Second chapter",
      locations: [{ pageIndex: 1, space: "pdf", bbox: [49, 100, 285, 200] }],
    },
  );
  const patch = nativeQualityPatch(
    doc,
    genericSDT("chapters", 1, "Fig. 2. Later chapter"),
  );
  const image = patch.additions.find((a) => a.block.kind === "figure")!;
  assert.equal(image.before, 1);
  const merged = applyQualityPatch(doc, patch);
  assert.equal(merged.blocks[0].blockId, "caption-chapter-one");
  assert.equal(merged.blocks[1].blockId, image.block.blockId);
});
test("generic scientific values require source tokens and preserve identifiers and existing code or math", () => {
  assert.equal(
    repairedReadingText("数值3e5和1.2E+3。", "Measurements are 3e5 and 1.2e3."),
    "数值$3\\times 10^{5}$和$1.2\\times 10^{+3}$。",
  );
  assert.equal(
    repairedReadingText("数值6E-8。", "The value is 6e−8."),
    "数值$6\\times 10^{-8}$。",
  );
  assert.equal(
    repairedReadingText("x3e5 var1.2E+3 `3e5` $3e5$", "3e5 and 1.2E+3"),
    "x3e5 var1.2E+3 `3e5` $3e5$",
  );
  assert.equal(
    repairedReadingText("数值3e5。", "The identifier is x3e5."),
    "数值3e5。",
  );
});

test("normalized MinerU media geometry is deduplicated against native PDF figures", () => {
  const doc = genericDocument("normalized", 0, "Table III. Metrics"),
    raw = genericSDT("normalized", 0, "Figure 2. Camera layout");
  doc.blocks.unshift({
    blockId: "coarse-media",
    kind: "figure",
    quote: "",
    markdown: "",
    media: true,
    locations: [
      {
        pageIndex: 0,
        space: "normalized-1000",
        bbox: [
          (50 / 612) * 1000,
          ((792 - 530) / 792) * 1000,
          (280 / 612) * 1000,
          ((792 - 300) / 792) * 1000,
        ],
      },
    ],
  });
  assert.equal(
    nativeQualityPatch(doc, raw).additions.filter(
      (a) => a.block.kind === "figure",
    ).length,
    0,
  );
});

test("caption-driven recovery recovers wrapfigure (Poke and Strike Fig. 5) without colliding with body lines", () => {
  const doc: ReadingDocument = {
    schema: 1,
    paper,
    title: "Poke and Strike",
    revision: "ps-1",
    diagnostics: [],
    blocks: [
      {
        blockId: "sdt-78",
        kind: "paragraph",
        quote:
          "ing the highest estimation thresholds (to trigger exploration rewards) while maintaining sufficiently",
        markdown: "",
        locations: [
          { pageIndex: 7, space: "pdf", bbox: [108, 695.3, 504, 719.2] },
        ],
      },
      {
        blockId: "sdt-81",
        kind: "paragraph",
        quote:
          "(a) (b) Uncertainty estimates. Fig. 5a shows that both estimation errors and uncertainties decrease",
        markdown: "",
        locations: [
          { pageIndex: 7, space: "pdf", bbox: [392.1, 602.3, 479.5, 613.5] },
          { pageIndex: 7, space: "pdf", bbox: [108, 558.3, 501.1, 690.2] },
        ],
      },
      {
        blockId: "sdt-82",
        kind: "paragraph",
        quote:
          "Figure 5: (a) RMSE and uncertainty of dynamic friction over time. (b) Uncertainty distribution",
        markdown: "",
        locations: [
          { pageIndex: 7, space: "pdf", bbox: [349.6, 569.4, 504, 600.1] },
        ],
      },
    ],
    units: [],
  };
  const pageLines = new Map<number, PageTextLine[]>([
    [
      7,
      [
        {
          bbox: [108, 707, 504, 719],
          text: "ing the highest estimation thresholds (to trigger exploration rewards) while maintaining sufficiently",
        },
        {
          bbox: [108, 695.3, 495, 706.5],
          text: "low thresholds (to obtain more accurate estimates) is crucial. See Appx. C.3 for complete results.",
        },
        {
          bbox: [108, 678, 338, 690],
          text: "Uncertainty estimates. Fig. 5a shows that both estimation",
        },
        {
          bbox: [108, 663, 338, 675],
          text: "errors and uncertainties decrease as exploration progresses",
        },
        {
          bbox: [108, 648, 338, 660],
          text: "when rolling out the exploration policy 100 times for the",
        },
        { bbox: [392.1, 602.3, 405, 613.5], text: "(a)" },
        { bbox: [468.0, 602.3, 479.5, 613.5], text: "(b)" },
        { bbox: [358, 618, 412, 628], text: "Time [s]" },
        { bbox: [452, 618, 498, 628], text: "Trial Outcome" },
      ],
    ],
  ]);

  const patch = nativeQualityPatch(doc, undefined, pageLines);
  assert.equal(patch.additions.length, 1);
  assert.equal(
    patch.additions[0].block.blockId,
    "recovered-caption-figure-sdt-82",
  );
  assert.equal(patch.additions[0].before, 2);
  const [x0, y0, x1, y1] = patch.additions[0].block.locations[0].bbox;
  assert.ok(x0 >= 340, `must stay clear of left-column prose, got x0=${x0}`);
  assert.ok(x1 >= 504);
  assert.ok(Math.abs(y0 - 604.1) < 1);
  assert.ok(Math.abs(y1 - 691.3) < 1);
  assert.equal(validQualityPatch(patch), true);
});

test("caption-driven recovery recovers compound subplot figures (Fig. S2) while ignoring bare supplementary list items", () => {
  const doc: ReadingDocument = {
    schema: 1,
    paper,
    title: "Perceptive Locomotion",
    revision: "pl-1",
    diagnostics: [],
    blocks: [
      {
        blockId: "sdt-toc-s1",
        kind: "paragraph",
        quote: "Figure S1.",
        markdown: "",
        locations: [
          { pageIndex: 13, space: "pdf", bbox: [41.8, 400, 120, 412] },
        ],
      },
      {
        blockId: "sdt-283",
        kind: "paragraph",
        quote:
          "Fig. S1. Comparison of the presented controller to a proprioceptive baseline.",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [41.8, 422.1, 565.8, 452.0] },
        ],
      },
      {
        blockId: "sdt-285",
        kind: "paragraph",
        quote: "A Learning curves of student training",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [41.8, 394.5, 209.7, 403.2] },
        ],
      },
      {
        blockId: "sdt-284",
        kind: "paragraph",
        quote: "B Step traversal success rate",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [41.8, 274.1, 173.2, 282.8] },
        ],
      },
      {
        blockId: "sdt-286",
        kind: "paragraph",
        quote: "Small noise",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [99.2, 262.3, 144.9, 270.0] },
        ],
      },
      {
        blockId: "sdt-287",
        kind: "paragraph",
        quote: "Large noise",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [98.9, 194.4, 144.9, 202.2] },
        ],
      },
      {
        blockId: "sdt-288",
        kind: "paragraph",
        quote:
          "Fig. S2. Ablation analysis of the presented belief encoder. We compared GRU gate and MLP.",
        markdown: "",
        locations: [
          { pageIndex: 21, space: "pdf", bbox: [41.6, 65.8, 565.8, 128.4] },
        ],
      },
    ],
    units: [],
  };

  const patch = nativeQualityPatch(doc);
  assert.equal(
    patch.additions.some((a) => a.block.locations[0].pageIndex === 13),
    false,
    "bare Figure S1. entry must not trigger figure recovery",
  );
  const s2 = patch.additions.find(
    (a) => a.block.blockId === "recovered-caption-figure-sdt-288",
  );
  assert.ok(s2, "Fig. S2 must be recovered");
  assert.equal(s2.before, 6);
  assert.deepEqual(s2.block.locations[0].bbox, [37.6, 132.4, 569.8, 418.1]);
});

test("partial multi-panel figure expands to include vector subfigures and stays idempotent", () => {
  const doc: ReadingDocument = {
    schema: 1,
    paper,
    title: "Poke and Strike",
    revision: "ps-fig10",
    diagnostics: [],
    blocks: [
      {
        blockId: "sdt-139",
        kind: "figure",
        media: true,
        quote: "",
        markdown: "",
        locations: [
          { pageIndex: 15, space: "pdf", bbox: [210.4, 618.9, 329.2, 700.1] },
        ],
      },
      {
        blockId: "sdt-140",
        kind: "paragraph",
        quote: "(a)",
        markdown: "",
        locations: [
          { pageIndex: 15, space: "pdf", bbox: [263.1, 602.5, 274.1, 614.5] },
        ],
      },
      {
        blockId: "sdt-141",
        kind: "paragraph",
        quote: "θ px τ x",
        markdown: "",
        locations: [
          { pageIndex: 15, space: "pdf", bbox: [336.7, 618.9, 401.6, 720] },
        ],
      },
      {
        blockId: "sdt-142",
        kind: "paragraph",
        quote: "(b)",
        markdown: "",
        locations: [
          { pageIndex: 15, space: "pdf", bbox: [362.1, 602.5, 373.7, 614.5] },
        ],
      },
      {
        blockId: "sdt-143",
        kind: "paragraph",
        quote:
          "Figure 10: CartPole environment (a) in Isaac Lab [40,41] and (b) horizontal view schematics.",
        markdown: "",
        locations: [
          { pageIndex: 15, space: "pdf", bbox: [108, 557.8, 504, 591.6] },
        ],
      },
    ],
    units: [],
  };

  const patch = nativeQualityPatch(doc);
  assert.equal(patch.additions.length, 0);
  const exp = patch.figureExpansions?.["sdt-139"];
  assert.ok(exp, "must expand partial panel sdt-139 to cover (b)");
  assert.equal(exp.trimMedia, true);
  assert.ok(exp.bbox[0] <= 210.4);
  assert.ok(exp.bbox[2] >= 401.6);
  assert.ok(exp.bbox[1] < 602.5);
  assert.ok(exp.bbox[3] >= 720);
  assert.equal(validQualityPatch(patch), true);

  const merged = applyQualityPatch(doc, patch);
  assert.deepEqual(applyQualityPatch(merged, patch), merged);
  assert.equal(
    validQualityPatch({
      ...patch,
      figureExpansions: { bad: { bbox: [10, 10, 5, 20] } },
    }),
    false,
  );
});
