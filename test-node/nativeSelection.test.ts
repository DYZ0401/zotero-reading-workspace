import { test } from "node:test";
import assert from "node:assert/strict";
import {
  nativeRangesForAnchor,
  type NativePDFPage,
} from "../src/readingWorkspace/nativeSelection";
import type { SourceAnchor, Rect } from "../src/readingWorkspace/types";

function page(text: string, top = 700): NativePDFPage {
  return {
    viewBox: [0, 0, 612, 792],
    chars: [...text].map((c, i) => ({
      c,
      rect: [50 + i * 6, top, 56 + i * 6, top + 12] as Rect,
      inlineRect: [50 + i * 6, top, 56 + i * 6, top + 12] as Rect,
      lineBreakAfter: i === text.length - 1,
    })),
  };
}
function anchor(quote: string, entries: Array<[number, Rect]>): SourceAnchor {
  return {
    blockId: "any-stable-source-unit",
    quote,
    locations: entries.map(([pageIndex, bbox]) => ({
      pageIndex,
      bbox,
      space: "pdf",
    })),
  };
}

test("selects native character offsets and geometry, not guessed text coordinates", () => {
  const data = page("first sentence. next"),
    input = anchor("first sentence.", [[0, [50, 700, 140, 712]]]),
    result = nativeRangesForAnchor(input, { 0: data });
  assert.ok(result);
  assert.equal(result.length, 1);
  assert.equal(result[0].anchorOffset, 0);
  assert.equal(result[0].headOffset, 15);
  assert.equal(result[0].text, "first sentence.");
  assert.deepEqual(result[0].position.rects, [[50, 700, 140, 712]]);
  assert.deepEqual(input.locations[0].bbox, [50, 700, 140, 712]);
});

test("repeated wording stays at the mapped page and cannot select a different occurrence", () => {
  const result = nativeRangesForAnchor(
    anchor("same text", [[6, [50, 700, 104, 712]]]),
    {
      0: page("same text"),
      6: page("same text"),
    },
  );
  assert.equal(result?.[0].position.pageIndex, 6);
  assert.equal(
    nativeRangesForAnchor(anchor("same text", [[6, [50, 700, 104, 712]]]), {
      0: page("same text"),
      6: page("other one"),
    }),
    null,
  );
});

test("supports a contiguous group on two adjacent pages and leaves source data immutable", () => {
  const pages = { 2: page("first part"), 3: page("second part") },
    before = JSON.stringify(pages),
    result = nativeRangesForAnchor(
      anchor("first part second part", [
        [2, [50, 700, 110, 712]],
        [3, [50, 700, 116, 712]],
      ]),
      pages,
    );
  assert.equal(result?.length, 2);
  assert.equal(result?.[0].anchor, true);
  assert.equal(result?.[1].head, true);
  assert.equal(result?.[0].head, false);
  assert.equal(JSON.stringify(pages), before);
});

test("rejects disjoint pages, more than two pages and absent native character data", () => {
  const pages = { 0: page("a"), 1: page("b"), 2: page("c") };
  assert.equal(
    nativeRangesForAnchor(
      anchor("a c", [
        [0, [50, 700, 56, 712]],
        [2, [50, 700, 56, 712]],
      ]),
      pages,
    ),
    null,
  );
  assert.equal(
    nativeRangesForAnchor(
      anchor("a b c", [
        [0, [50, 700, 56, 712]],
        [1, [50, 700, 56, 712]],
        [2, [50, 700, 56, 712]],
      ]),
      pages,
    ),
    null,
  );
  assert.equal(
    nativeRangesForAnchor(anchor("a", [[3, [50, 700, 56, 712]]]), pages),
    null,
  );
});

test("rejects holes containing unrelated column text even if an outer bounding box exists", () => {
  assert.equal(
    nativeRangesForAnchor(
      anchor("one two", [
        [0, [50, 700, 68, 712]],
        [0, [110, 700, 128, 712]],
      ]),
      { 0: page("one WRONG two") },
    ),
    null,
  );
});

test("uses native rotated geometry without reinterpreting it in viewport coordinates", () => {
  const data = page("AB");
  data.chars[0].rect = data.chars[0].inlineRect = [20, 600, 30, 606];
  data.chars[1].rect = data.chars[1].inlineRect = [20, 606, 30, 612];
  const result = nativeRangesForAnchor(
    anchor("AB", [[0, [20, 600, 30, 612]]]),
    { 0: data },
  );
  assert.deepEqual(result?.[0].position.rects, [[20, 600, 30, 612]]);
});

test("normalizes PDF ligatures and spacing while preserving nonmatching math and punctuation", () => {
  assert.ok(
    nativeRangesForAnchor(anchor("efficient", [[0, [50, 700, 92, 712]]]), {
      0: page("eﬃcient"),
    }),
  );
  assert.equal(
    nativeRangesForAnchor(anchor("x-1", [[0, [50, 700, 68, 712]]]), {
      0: page("x+1"),
    }),
    null,
  );
});

test("page-only, normalized parser rectangles and invalid rectangles never produce annotatable selections", () => {
  const data = { 0: page("text") };
  assert.equal(nativeRangesForAnchor(anchor("text", []), data), null);
  const normalized = anchor("text", [[0, [50, 700, 74, 712]]]);
  normalized.locations[0].space = "normalized-1000";
  assert.equal(nativeRangesForAnchor(normalized, data), null);
  assert.equal(
    nativeRangesForAnchor(anchor("text", [[0, [50, 700, 50, 712]]]), data),
    null,
  );
  assert.equal(
    nativeRangesForAnchor(anchor("text", [[0, [50, 700, 74, 712]]]), {
      0: { chars: [{ c: "t", rect: [NaN, 0, 1, 1] }] },
    }),
    null,
  );
});

function scriptedPage(accent = false): NativePDFPage {
  const data = page(accent ? "x\u0303te" : "x1a2b");
  data.chars.forEach((c, i) => {
    const raised = accent ? i === 1 || i === 3 : i === 2 || i === 4;
    c.fontSize = i === 0 || (accent && i === 1) ? 10 : 7;
    c.baseline = i === 0 ? 702 : raised ? 708 : 699;
    const left = i === 0 ? 50 : accent && i === 1 ? 52 : 56 + (i > 2 ? 4 : 0);
    c.rect = c.inlineRect = [left, c.baseline - 2, left + 6, c.baseline + 8];
  });
  return data;
}

test("accepts stacked script interleavings while retaining native annotation text", () => {
  const data = scriptedPage();
  for (const quote of ["xab12", "xa1b2", "x12ab"]) {
    const result = nativeRangesForAnchor(
      anchor(quote, [[0, [50, 690, 90, 720]]]),
      { 0: data },
    );
    assert.equal(result?.[0].text, "x1a2b");
    assert.equal(result?.[0].headOffset, 5);
  }
  // Characters in the same script row cannot be reordered or changed.
  for (const quote of ["xba12", "xab21", "xac12", "x1a2c"])
    assert.equal(
      nativeRangesForAnchor(anchor(quote, [[0, [50, 690, 90, 720]]]), {
        0: data,
      }),
      null,
    );
});

test("accepts a separate accent over a scripted base but preserves its identity and count", () => {
  const data = scriptedPage(true);
  assert.equal(
    nativeRangesForAnchor(anchor("xe\u0303t", [[0, [50, 690, 90, 720]]]), {
      0: data,
    })?.[0].text,
    "x\u0303te",
  );
  for (const quote of ["xet", "xe\u0301t", "xe\u0303\u0303t"])
    assert.equal(
      nativeRangesForAnchor(anchor(quote, [[0, [50, 690, 90, 720]]]), {
        0: data,
      }),
      null,
    );
});

test("does not reorder ordinary text or ignore natural-language accents", () => {
  for (const [native, source] of [
    ["x1a2b", "xab12"],
    ["café", "cafe"],
    ["café", "cáfe"],
  ])
    assert.equal(
      nativeRangesForAnchor(anchor(source, [[0, [50, 690, 120, 720]]]), {
        0: page(native),
      }),
      null,
    );
  assert.ok(
    nativeRangesForAnchor(anchor("cafe\u0301", [[0, [50, 690, 120, 720]]]), {
      0: page("café"),
    }),
  );
});

test("requires local unrotated script geometry and never joins a cluster across pages", () => {
  for (const corrupt of [
    (p: NativePDFPage) => {
      p.chars.forEach((c) => {
        c.rotation = 90;
      });
    },
    (p: NativePDFPage) => {
      p.chars.forEach((c) => {
        c.baseline = 702;
      });
    },
    (p: NativePDFPage) => {
      p.chars[2].rect = [95, 706, 101, 716];
    },
  ]) {
    const data = scriptedPage();
    corrupt(data);
    assert.equal(
      nativeRangesForAnchor(anchor("xab12", [[0, [50, 690, 120, 720]]]), {
        0: data,
      }),
      null,
    );
  }
  const data = scriptedPage();
  assert.equal(
    nativeRangesForAnchor(
      anchor("xab12", [
        [0, [50, 690, 90, 720]],
        [1, [50, 690, 90, 720]],
      ]),
      {
        0: { chars: data.chars.slice(0, 1) },
        1: { chars: data.chars.slice(1) },
      },
    ),
    null,
  );
});
