import { test } from "node:test";
import assert from "node:assert/strict";
import {
  projectAnnotations,
  annotationsByUnit,
  type NativeAnnotationRecord,
} from "../src/readingWorkspace/annotationProjection";
import type {
  ReadingDocument,
  ReadingUnit,
  Rect,
} from "../src/readingWorkspace/types";

function unit(
  id: string,
  page = 0,
  rect: Rect = [50, 700, 220, 710],
): ReadingUnit {
  return {
    blockId: id,
    parentId: "paragraph-" + id,
    start: 0,
    end: 34,
    quote: "The controller follows a reference.",
    markdown: "The controller follows a reference.",
    kind: "paragraph",
    contentHash: "fixture-" + id,
    sourceSpans: [{ blockId: "paragraph-" + id, start: 0, end: 34 }],
    locations: [{ pageIndex: page, space: "pdf", bbox: rect }],
  };
}
function document(units: ReadingUnit[]): ReadingDocument {
  return {
    schema: 1,
    paper: {
      libraryURI: "local-library",
      itemKey: "PAPER123",
      attachmentKey: "ATTACH12",
      pdfSha256: "known-source",
    },
    title: "Projection fixture",
    revision: "source-revision",
    diagnostics: [],
    blocks: [],
    units,
  };
}
function mark(
  key = "MARK0001",
  position: unknown = { pageIndex: 0, rects: [[70, 699, 100, 712]] },
): NativeAnnotationRecord {
  return { key, type: "highlight", color: "#FFD400", position };
}

test("projects a partial source selection to its complete sentence/group without editing source data", () => {
  const doc = document([unit("one")]),
    records = [mark()],
    before = JSON.stringify({ doc, records });
  const result = projectAnnotations(doc, records);
  assert.deepEqual(result, [
    {
      key: "MARK0001",
      type: "highlight",
      color: "#ffd400",
      unitIDs: ["one"],
      granularity: "sentence-group",
    },
  ]);
  assert.equal(JSON.stringify({ doc, records }), before);
});

test("identical wording on other pages and columns does not receive the mark", () => {
  const doc = document([
    unit("left"),
    unit("right", 0, [350, 700, 530, 710]),
    unit("next-page", 1),
  ]);
  assert.deepEqual(projectAnnotations(doc, [mark()])[0].unitIDs, ["left"]);
  assert.deepEqual(
    projectAnnotations(doc, [
      mark("right", { pageIndex: 0, rects: [[380, 699, 420, 712]] }),
    ])[0].unitIDs,
    ["right"],
  );
  assert.deepEqual(
    projectAnnotations(doc, [
      mark("page-two", { pageIndex: 1, rects: [[70, 699, 100, 712]] }),
    ])[0].unitIDs,
    ["next-page"],
  );
});

test("rejects neighboring-line and sentence-boundary slivers", () => {
  const doc = document([
    unit("one", 0, [50, 700, 200, 710]),
    unit("same-line", 0, [201, 700, 350, 710]),
    unit("next-line", 0, [50, 687, 200, 697]),
  ]);
  assert.deepEqual(
    projectAnnotations(doc, [
      mark("boundary", { pageIndex: 0, rects: [[198, 700, 203, 710]] }),
    ]),
    [],
  );
  assert.deepEqual(projectAnnotations(doc, [mark()])[0].unitIDs, ["one"]);
});

test("uses native nextPageRects and supports units spanning adjacent pages", () => {
  const a = unit("one"),
    b = unit("two", 1),
    cross = unit("cross", 0, [250, 30, 310, 40]);
  cross.locations.push({
    pageIndex: 1,
    space: "pdf",
    bbox: [250, 700, 310, 710],
  });
  const doc = document([a, cross, b]);
  const result = projectAnnotations(doc, [
    mark("cross-page", {
      pageIndex: 0,
      rects: [
        [70, 699, 100, 712],
        [255, 29, 290, 42],
      ],
      nextPageRects: [
        [70, 699, 100, 712],
        [255, 699, 290, 712],
      ],
    }),
  ]);
  assert.deepEqual(result[0].unitIDs, ["one", "cross", "two"]);
  assert.deepEqual(
    projectAnnotations(doc, [
      mark("unknown-page", { pageIndex: 19, rects: [[70, 699, 100, 712]] }),
    ]),
    [],
  );
});

test("accepts separate native line rectangles without broadening to intervening lines", () => {
  const doc = document([
    unit("top"),
    unit("middle", 0, [50, 680, 220, 690]),
    unit("bottom", 0, [50, 660, 220, 670]),
  ]);
  const result = projectAnnotations(doc, [
    mark("two-lines", {
      pageIndex: 0,
      rects: [
        [60, 699, 180, 712],
        [60, 659, 180, 672],
      ],
    }),
  ]);
  assert.deepEqual(result[0].unitIDs, ["top", "bottom"]);
});

test("rejects unsupported whole-page, gutter-spanning and outside-source rectangles", () => {
  const doc = document([unit("left"), unit("right", 0, [350, 700, 530, 710])]);
  for (const rect of [
    [0, 0, 612, 792],
    [50, 699, 530, 712],
    [5000, 700, 5050, 712],
  ])
    assert.deepEqual(
      projectAnnotations(doc, [mark("broad", { pageIndex: 0, rects: [rect] })]),
      [],
    );
});

test("filters malformed positions, deleted items, other annotation types and invalid colors", () => {
  const doc = document([unit("one")]);
  for (const position of [
    null,
    "{broken",
    [],
    {},
    { pageIndex: -1, rects: [[50, 700, 80, 710]] },
    { pageIndex: 0.5, rects: [[50, 700, 80, 710]] },
    { pageIndex: 0, rects: [] },
    { pageIndex: 0, rects: [[50, 700, 50, 710]] },
    { pageIndex: 0, rects: [[50, 710, 80, 700]] },
    { pageIndex: 0, rects: [[50, 700, Infinity, 710]] },
    { pageIndex: 0, rects: [[50, 700, 80, 710]], nextPageRects: "invalid" },
  ])
    assert.deepEqual(projectAnnotations(doc, [mark("bad", position)]), []);
  for (const record of [
    { ...mark(), deleted: true },
    { ...mark(), type: "note" },
    { ...mark(), type: "image" },
    { ...mark(), color: "url(file:///bad)" },
  ])
    assert.deepEqual(projectAnnotations(doc, [record]), []);
  assert.equal(
    projectAnnotations(doc, [mark("json", JSON.stringify(mark().position))])
      .length,
    1,
  );
});

test("requires real PDF positions and valid source character spans", () => {
  const values = [
    unit("no-spans"),
    unit("parser-space"),
    unit("invalid-span"),
    unit("bad-rect"),
  ];
  values[0].sourceSpans = undefined;
  values[1].locations[0].space = "normalized-1000";
  values[2].sourceSpans![0].end = -1;
  values[3].locations[0].bbox = [50, 700, NaN, 710];
  assert.deepEqual(projectAnnotations(document(values), [mark()]), []);
});

test("keeps overlapping types and colors and groups them by unit deterministically", () => {
  const doc = document([unit("one")]);
  const records = [
    { ...mark("ZRED"), color: "#ff6666" },
    { ...mark("ABLUE"), type: "underline", color: "#2ea8e5" },
    mark("MYELLOW"),
  ];
  const result = projectAnnotations(doc, records);
  assert.deepEqual(
    result.map((a) => a.key),
    ["ABLUE", "MYELLOW", "ZRED"],
  );
  assert.deepEqual(
    annotationsByUnit(result)
      .get("one")
      ?.map((a) => [a.type, a.color]),
    [
      ["underline", "#2ea8e5"],
      ["highlight", "#ffd400"],
      ["highlight", "#ff6666"],
    ],
  );
  assert.deepEqual(projectAnnotations(doc, [...records].reverse()), result);
});

test("the newest record for a key replaces color/geometry and deletion never revives an older mark", () => {
  const doc = document([unit("one"), unit("two", 1)]),
    old = mark();
  const newer = {
    ...old,
    color: "#2ea8e5",
    position: { pageIndex: 1, rects: [[70, 699, 100, 712]] },
  };
  const result = projectAnnotations(doc, [old, newer]);
  assert.equal(result.length, 1);
  assert.equal(result[0].color, "#2ea8e5");
  assert.deepEqual(result[0].unitIDs, ["two"]);
  assert.deepEqual(
    projectAnnotations(doc, [old, { ...newer, deleted: true }]),
    [],
  );
  assert.deepEqual(
    projectAnnotations(doc, [old, { ...newer, position: null }]),
    [],
  );
  assert.deepEqual(projectAnnotations(doc, []), []);
});

test("native rotated coordinates are consumed directly without page-space guessing", () => {
  const vertical = unit("vertical", 3, [20, 500, 30, 700]);
  vertical.locations[0].rotation = 90;
  const result = projectAnnotations(document([vertical]), [
    mark("vertical-mark", { pageIndex: 3, rects: [[19, 560, 32, 590]] }),
  ]);
  assert.deepEqual(result[0].unitIDs, ["vertical"]);
});
