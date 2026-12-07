import test from "node:test";
import assert from "node:assert/strict";
import katex from "katex";
import { markdownMathSpans } from "../src/readingWorkspace/mathSyntax";
import { protectTranslation } from "../src/readingWorkspace/translation";
import { splitSentences } from "../src/readingWorkspace/vendor/zbr/segment";
import { fromSDT } from "../src/readingWorkspace/structuredDocument";
import {
  deriveNativeInlineMath,
  nativeMathText,
  preparedMathSource,
  validInlineMath,
  inlineMathCacheName,
} from "../src/readingWorkspace/nativeInlineMath";
import type {
  NativeMathSpan,
  PDFMathChar,
  PaperRef,
} from "../src/readingWorkspace/types";
import type { SdtDocument } from "../src/readingWorkspace/vendor/zbr/sdt-types";
const paper: PaperRef = {
  libraryURI: "test-library",
  itemKey: "paper",
  attachmentKey: "pdf",
  pdfSha256: "source-hash",
};
function fixture(script: "sub" | "sup", identity = paper) {
  const chars: PDFMathChar[] = [];
  let x = 30;
  const node = (
    text: string,
    fontSize = 10,
    baseline = 100,
    fontName = "CMR10",
  ) => {
    const mapped: number[][] = [];
    for (const char of text) {
      if (char !== " ") {
        const bbox: [number, number, number, number] = [
          x,
          baseline - 2,
          x + fontSize / 2,
          baseline + fontSize - 2,
        ];
        mapped.push([0, 0, ...bbox]);
        chars.push({
          text: char,
          pageIndex: 0,
          bbox,
          fontName,
          fontSize,
          baseline,
          rotation: 0,
        });
      }
      x += fontSize / 2;
    }
    return { text, anchor: { textMap: JSON.stringify(mapped) } };
  };
  const raw: SdtDocument = {
    schemaVersion: "1.2.0",
    metadata: {
      source: { hash: identity.pdfSha256, contentType: "application/pdf" },
      processor: { type: "pdf", version: 1 },
    },
    catalog: {
      pages: [{ contentRange: [[0], [0]], viewRect: [0, 0, 600, 800] }],
    },
    content: [
      {
        type: "paragraph",
        anchor: { pageRects: [[0, 30, 90, 570, 115]] },
        content: [
          node("The observation "),
          node("x", 10, 100, "CMMI10"),
          node("i", 7, script === "sub" ? 98 : 104, "CMMI7"),
          node(" controls the sensor."),
        ],
      },
    ],
  };
  const document = fromSDT(raw, identity, "A generic sensor paper");
  return { raw, document, chars };
}
test("dollar and bracket LaTeX share boundaries across renderer, translation and sentence splitting", () => {
  const text = String.raw`Use $x_i$, \(y^2\), $$z = 3$$ and \[A. B\]. This is the next sentence.`;
  assert.deepEqual(
    markdownMathSpans(text).map((s) => [s.text, s.display]),
    [
      ["x_i", false],
      ["y^2", false],
      ["z = 3", true],
      ["A. B", true],
    ],
  );
  const protectedText = protectTranslation(text);
  assert.equal(protectedText.restore(protectedText.text), text);
  assert(!protectedText.text.includes("y^2"));
  assert.throws(() =>
    protectedText.restore(protectedText.text.replace("RWPROTECTED1TOKEN", "")),
  );
  assert.equal(splitSentences(text).length, 2);
});
test("code, escaped dollars and mixed currency cannot consume a later formula", () => {
  const text = String.raw`Cost $5 and $10; let $x$ be positive. Also \$20 and \(y\).`;
  assert.deepEqual(
    markdownMathSpans(text).map((s) => s.text),
    ["x", "y"],
  );
  assert.deepEqual(
    markdownMathSpans("`$x$` and ``\\(y\\)`` and\n```tex\n$z$\n```\n$w$").map(
      (s) => s.text,
    ),
    ["w"],
  );
  const inline = protectTranslation("Use `$x$` and $y$.");
  assert.equal(inline.restore(inline.text), "Use `$x$` and $y$.");
});
test("native glyph baselines recover missing SDT scripts in different documents and isolate caches", () => {
  const a = fixture("sub"),
    b = fixture("sup", {
      ...paper,
      itemKey: "other-paper",
      attachmentKey: "other-pdf",
      pdfSha256: "other-hash",
    });
  const patchA = deriveNativeInlineMath(a.document, a.raw, a.chars),
    patchB = deriveNativeInlineMath(b.document, b.raw, b.chars);
  assert.equal(patchA.units["sdt-0:0"][0].latex, "x_{i}");
  assert.equal(patchB.units["sdt-0:0"][0].latex, "x^{i}");
  assert.equal(
    a.document.units![0].quote,
    "The observation xi controls the sensor.",
  );
  assert.notEqual(
    inlineMathCacheName(a.document),
    inlineMathCacheName(b.document),
  );
  assert.equal(
    preparedMathSource(
      { ...a.document, inlineMath: patchA },
      a.document.units![0],
    ),
    "The observation $x_{i}$ controls the sensor.",
  );
  assert.equal(
    nativeMathText("观测xi控制传感器。", patchA.units["sdt-0:0"]),
    "观测$x_{i}$控制传感器。",
  );
});
test("formula repair respects identifiers, existing math/code and ambiguous script occurrences", () => {
  const span: NativeMathSpan = {
    start: 0,
    end: 2,
    source: "xi",
    latex: "x_{i}",
  };
  assert.equal(nativeMathText("exist exit xi", [span]), "exist exit $x_{i}$");
  assert.equal(nativeMathText("$xi$ and `xi`", [span]), "$xi$ and `xi`");
  assert.equal(nativeMathText("xi and xi", [span]), "xi and xi");
  assert.equal(
    nativeMathText("xi and xi", [
      span,
      { ...span, start: 7, end: 9, latex: "x^{i}" },
    ]),
    "xi and xi",
  );
  assert.equal(nativeMathText("x i", [span]), "$x_{i}$");
});
test("native fonts distinguish blackboard symbols from ordinary bold letters", () => {
  const f = fixture("sup");
  f.raw.content[0].content![1] = {
    ...(f.raw.content[0].content![1] as any),
    text: "R",
  };
  f.raw.content[0].content![2] = {
    ...(f.raw.content[0].content![2] as any),
    text: "3",
  };
  f.chars.find((c) => c.text === "x")!.text = "R";
  f.chars.find((c) => c.text === "i" && c.fontSize === 7)!.text = "3";
  f.chars.find((c) => c.text === "R")!.fontName = "PazoMathBlackboardBold";
  const d = fromSDT(f.raw, paper, "Generic geometry");
  assert.equal(
    deriveNativeInlineMath(d, f.raw, f.chars).units["sdt-0:0"][0].latex,
    "\\mathbb{R}^{3}",
  );
  f.chars.find((c) => c.text === "R")!.fontName = "Other-Bold";
  assert.equal(
    deriveNativeInlineMath(d, f.raw, f.chars).units["sdt-0:0"][0].latex,
    "\\mathbf{R}^{3}",
  );
});
test("normal prose and unconfirmed lowered glyphs are not rewritten", () => {
  const f = fixture("sub");
  f.chars.forEach((c) => {
    c.fontName = "CMR10";
    c.fontSize = 10;
    c.baseline = 100;
  });
  // Same-size, same-baseline native glyphs outweigh incidental differences in SDT boxes.
  const source = deriveNativeInlineMath(f.document, f.raw, f.chars);
  assert.equal(source.units["sdt-0:0"]?.length || 0, 0);
});
test("cache validation rejects foreign identity, invalid offsets and overlapping spans", () => {
  const f = fixture("sub"),
    patch = deriveNativeInlineMath(f.document, f.raw, f.chars);
  assert(validInlineMath(patch, f.document));
  assert(!validInlineMath({ ...patch, paper: undefined }, f.document));
  assert(
    !validInlineMath(
      { ...patch, paper: { ...paper, pdfSha256: "changed" } },
      f.document,
    ),
  );
  assert(
    !validInlineMath(
      {
        ...patch,
        units: {
          "sdt-0:0": [{ start: 500, end: 501, source: "", latex: "x" }],
        },
      },
      f.document,
    ),
  );
  assert(
    !validInlineMath(
      {
        ...patch,
        units: {
          "sdt-0:0": [...patch.units["sdt-0:0"], ...patch.units["sdt-0:0"]],
        },
      },
      f.document,
    ),
  );
  for (const s of patch.units["sdt-0:0"])
    assert(
      !katex
        .renderToString(s.latex, { throwOnError: false })
        .includes("katex-error"),
    );
});
test("confirmed repeated variables render without guessing conflicting or ordinary source uses", () => {
  const s: NativeMathSpan = { start: 0, end: 2, source: "ot", latex: "o_{t}" };
  assert.equal(
    nativeMathText("ot 表示观测，ot用于策略。", [s], "ot is the observation."),
    "$o_{t}$ 表示观测，$o_{t}$用于策略。",
  );
  assert.equal(
    nativeMathText("ot ot", [s], "ot and ordinary ot are not the same."),
    "ot ot",
  );
});
test("known rotated glyphs are left readable rather than inverting subscript and superscript", () => {
  const f = fixture("sub");
  f.chars.forEach((c) => (c.rotation = 90));
  assert.deepEqual(
    deriveNativeInlineMath(f.document, f.raw, f.chars).units,
    {},
  );
  for (const raw of f.raw.content[0].content! as any[]) {
    const runs = JSON.parse(raw.anchor.textMap);
    for (const r of runs) r[0] = 2;
    raw.anchor.textMap = JSON.stringify(runs);
  }
  assert.deepEqual(deriveNativeInlineMath(f.document, f.raw, []).units, {});
});
test("null cache spans are misses instead of exceptions", () => {
  const f = fixture("sub"),
    p = deriveNativeInlineMath(f.document, f.raw, f.chars);
  assert.equal(
    validInlineMath({ ...p, units: { "sdt-0:0": [null] } }, f.document),
    false,
  );
});
test("inline math can touch English suffixes without swallowing currency", () => {
  assert.deepEqual(
    markdownMathSpans("The $n$th iteration uses $x_i$th; 输出$o_t$MLP.").map(
      (s) => s.text,
    ),
    ["n", "x_i", "o_t"],
  );
  assert.deepEqual(
    markdownMathSpans("Cost $5 and $10; let $x$ be positive.").map(
      (s) => s.text,
    ),
    ["x"],
  );
  assert.equal(
    markdownMathSpans("允许 $ x_t $ 在正文内保留常见空格。")[0].text,
    " x_t ",
  );
});
test("printable MathML retains double-struck, bold vectors and calligraphic symbols", async () => {
  const { unicodeMathVariant } =
    await import("../src/readingWorkspace/printableMath");
  assert.equal(unicodeMathVariant("RNC", "double-struck"), "ℝℕℂ");
  assert.equal(unicodeMathVariant("v", "bold-italic"), "𝒗");
  assert.equal(unicodeMathVariant("N", "script"), "𝒩");
  assert.equal(unicodeMathVariant("σθ", "bold-italic"), "𝝈𝜽");
  assert.equal(unicodeMathVariant("h", "italic"), "ℎ");
  assert.equal(unicodeMathVariant("x+3", "unknown"), "x+3");
});
test("an italic prose paragraph does not turn its English article into a protected variable", () => {
  const f = fixture("sub");
  (f.raw.content[0].content![1] as any).text = "a";
  f.raw.content[0].content!.splice(2, 1);
  f.chars = f.chars.filter((c) => !(c.text === "i" && c.fontSize === 7));
  f.chars.forEach((c) => {
    if (c.text === "x") c.text = "a";
    c.fontName = "URWPalladioL-Ital";
  });
  const d = fromSDT(f.raw, paper, "Italic abstract");
  assert.equal(d.units![0].quote, "The observation a controls the sensor.");
  assert.deepEqual(deriveNativeInlineMath(d, f.raw, f.chars).units, {});
});
