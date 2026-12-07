import test from "node:test";
import assert from "node:assert/strict";
import {
  blockScrollAnchors,
  blockScrollOffset,
  blockScrollPosition,
} from "../src/readingWorkspace/pageScrollMap";
import {
  lookupCitations,
  matchReferencesAgainstCandidates,
  parseDocumentReferences,
} from "../src/readingWorkspace/referenceParser";
import {
  exportBilingualSidecar,
  importBilingualSidecar,
} from "../src/readingWorkspace/readingTranslation";
import { resolveReferenceTarget } from "../src/readingWorkspace/referencePreview";
import {
  extractLocalSymbols,
  matchSymbolsInExpression,
  stripMathDelimiters,
} from "../src/readingWorkspace/symbolGlossary";
import { appendGlossaryTerm } from "../src/readingWorkspace/quickLookup";
import {
  filterPhrasebank,
  type PhraseEntry,
} from "../src/readingWorkspace/phrasebank";
import { analyzeSkimFacets } from "../src/readingWorkspace/skimTriage";
import {
  cellKey,
  extractLocalMatrixCell,
  matrixToCSV,
  matrixToMarkdown,
  type EvidenceMatrixState,
} from "../src/readingWorkspace/evidenceMatrix";
import {
  buildCodeContextPrompt,
  extractCodeRepos,
} from "../src/readingWorkspace/paperCodeLink";
import { findEvidenceUnits } from "../src/readingWorkspace/claimCheck";
import { buildLocalMeetingOutline } from "../src/readingWorkspace/meetingOutline";
import {
  computeQueueNavigation,
  stageLabel,
  summarizeQueueStages,
} from "../src/readingWorkspace/readingQueue";
import { incomingRelations } from "../src/readingWorkspace/relationIndex";
import {
  buildPortableBundleData,
  stripSecretsDeep,
} from "../src/readingWorkspace/portability";
import type {
  ArticleTranslation,
  ReadingDocument,
} from "../src/readingWorkspace/types";

function sampleDoc(): ReadingDocument {
  const paper = {
    libraryURI: "http://zotero.org/users/local/items",
    itemKey: "PAPER1",
    attachmentKey: "PDF1",
    pdfSha256: "abc123",
  };
  return {
    schema: 1,
    paper,
    revision: "rev-1",
    diagnostics: [],
    blocks: [
      {
        blockId: "h-title",
        kind: "heading",
        level: 1,
        quote: "Robust Legged Locomotion Control via RL",
        markdown: "# Robust Legged Locomotion Control via RL",
        locations: [
          { pageIndex: 0, bbox: [50, 50, 500, 90], space: "top-left-points" },
        ],
        unitIds: ["u-title"],
      },
      {
        blockId: "h-abs",
        kind: "heading",
        level: 2,
        quote: "Abstract",
        markdown: "## Abstract",
        locations: [
          { pageIndex: 0, bbox: [50, 100, 200, 120], space: "top-left-points" },
        ],
      },
      {
        blockId: "b-abs",
        kind: "paragraph",
        quote:
          "We propose a privileged teacher-student policy framework for quadrupedal locomotion where $\\tau$ denotes joint torque vector and $q$ denotes generalized joint position.",
        markdown:
          "We propose a privileged teacher-student policy framework for quadrupedal locomotion where $\\tau$ denotes joint torque vector and $q$ denotes generalized joint position. See Fig. 1 and https://github.com/legged/loco-rl.",
        locations: [
          { pageIndex: 0, bbox: [50, 130, 520, 210], space: "top-left-points" },
        ],
        unitIds: ["u-abs-1"],
      },
      {
        blockId: "fig-1",
        kind: "figure",
        media: true,
        quote: "Fig. 1: Overview of the hierarchical policy architecture.",
        caption: "Fig. 1: Overview of the hierarchical policy architecture.",
        markdown: "Fig. 1: Overview of the hierarchical policy architecture.",
        locations: [
          { pageIndex: 1, bbox: [60, 80, 480, 280], space: "top-left-points" },
        ],
      },
      {
        blockId: "tbl-1",
        kind: "table",
        media: true,
        quote: "Table 1: Ablation results across uneven terrain benchmarks.",
        caption: "Table 1: Ablation results across uneven terrain benchmarks.",
        markdown:
          "| Method | Success Rate |\n| --- | --- |\n| Ours | 96.4% |\n| Baseline | 81.0% |",
        locations: [
          { pageIndex: 2, bbox: [60, 100, 500, 240], space: "top-left-points" },
        ],
      },
      {
        blockId: "eq-1",
        kind: "formula",
        media: true,
        quote: "r_t = exp(-||v_t - v^*||^2)",
        markdown: "$$r_t = \\exp(-\\|v_t - v^*\\|^2) \\tag{1}$$",
        locations: [
          { pageIndex: 2, bbox: [80, 300, 460, 340], space: "top-left-points" },
        ],
      },
      {
        blockId: "b-res",
        kind: "paragraph",
        quote:
          "Experiments show our policy outperforms baselines by achieving 96.4% success rate under 15 kg payload [1, 2]. However, sim-to-real transfer degrades on wet ice terrain (limitation).",
        markdown:
          "Experiments show our policy outperforms baselines by achieving 96.4% success rate under 15 kg payload [1, 2]. However, sim-to-real transfer degrades on wet ice terrain (limitation).",
        locations: [
          { pageIndex: 3, bbox: [50, 140, 520, 220], space: "top-left-points" },
        ],
        unitIds: ["u-res-1", "u-lim-1"],
      },
      {
        blockId: "h-refs",
        kind: "heading",
        level: 2,
        quote: "References",
        markdown: "## References",
        locations: [
          { pageIndex: 4, bbox: [50, 60, 220, 80], space: "top-left-points" },
        ],
      },
      {
        blockId: "b-refs",
        kind: "paragraph",
        quote:
          "[1] J. Lee et al., Learning quadrupedal locomotion over challenging terrain, Science Robotics, 2020. doi:10.1126/scirobotics.abc5986\n[2] M. Hutter et al., ANYmal dynamic walking, IROS, 2016.",
        markdown:
          "[1] J. Lee et al., Learning quadrupedal locomotion over challenging terrain, Science Robotics, 2020. doi:10.1126/scirobotics.abc5986\n[2] M. Hutter et al., ANYmal dynamic walking, IROS, 2016.",
        locations: [
          { pageIndex: 4, bbox: [50, 90, 520, 190], space: "top-left-points" },
        ],
      },
    ],
    units: [
      {
        blockId: "u-title",
        parentId: "h-title",
        kind: "heading",
        quote: "Robust Legged Locomotion Control via RL",
        markdown: "Robust Legged Locomotion Control via RL",
        start: 0,
        end: 40,
        contentHash: "h1",
        locations: [
          { pageIndex: 0, bbox: [50, 50, 500, 90], space: "top-left-points" },
        ],
      },
      {
        blockId: "u-abs-1",
        parentId: "b-abs",
        kind: "paragraph",
        quote:
          "We propose a privileged teacher-student policy framework for quadrupedal locomotion where $\\tau$ denotes joint torque vector and $q$ denotes generalized joint position.",
        markdown:
          "We propose a privileged teacher-student policy framework for quadrupedal locomotion where $\\tau$ denotes joint torque vector and $q$ denotes generalized joint position.",
        start: 0,
        end: 160,
        contentHash: "abs1",
        locations: [
          { pageIndex: 0, bbox: [50, 130, 520, 210], space: "top-left-points" },
        ],
      },
      {
        blockId: "u-res-1",
        parentId: "b-res",
        kind: "paragraph",
        quote:
          "Experiments show our policy outperforms baselines by achieving 96.4% success rate under 15 kg payload [1, 2].",
        markdown:
          "Experiments show our policy outperforms baselines by achieving 96.4% success rate under 15 kg payload [1, 2].",
        start: 0,
        end: 105,
        contentHash: "res1",
        locations: [
          { pageIndex: 3, bbox: [50, 140, 520, 180], space: "top-left-points" },
        ],
      },
      {
        blockId: "u-lim-1",
        parentId: "b-res",
        kind: "paragraph",
        quote:
          "However, sim-to-real transfer degrades on wet ice terrain (limitation).",
        markdown:
          "However, sim-to-real transfer degrades on wet ice terrain (limitation).",
        start: 106,
        end: 174,
        contentHash: "lim1",
        locations: [
          { pageIndex: 3, bbox: [50, 181, 520, 220], space: "top-left-points" },
        ],
      },
    ],
  };
}

test("blockScrollAnchors preserves monotonicity and maps bidirectional progress", () => {
  const anchors = blockScrollAnchors(
    [
      { pagePos: 0.2, scrollTop: 120 },
      { pagePos: 1.5, scrollTop: 900 },
      { pagePos: 1.8, scrollTop: 850 }, // non-monotone input clamped safely
      { pagePos: 3.0, scrollTop: 2100 },
    ],
    2400,
    5,
  );
  for (let i = 1; i < anchors.length; i++) {
    assert.ok(anchors[i].pagePos >= anchors[i - 1].pagePos);
    assert.ok(anchors[i].scrollTop >= anchors[i - 1].scrollTop);
  }
  const offset = blockScrollOffset(anchors, 1, 500);
  assert.equal(Math.round(offset), 900);
  const back = blockScrollPosition(anchors, 900);
  assert.equal(back.pageIndex, 1);
});

test("referenceParser parses entries, matches DOIs/titles, and resolves hover targets", () => {
  const doc = sampleDoc();
  const refs = parseDocumentReferences(doc);
  assert.equal(refs.length, 2);
  assert.equal(refs[0].doi, "10.1126/scirobotics.abc5986");

  const matched = matchReferencesAgainstCandidates(refs, [
    {
      key: "ITEM_LEE",
      title: "Learning quadrupedal locomotion over challenging terrain",
      doi: "10.1126/scirobotics.abc5986",
    },
  ]);
  assert.equal(matched[0].matchedItemKey, "ITEM_LEE");
  assert.equal(matched[1].matchedItemKey, undefined);

  const cited = lookupCitations(matched, "[1-2]");
  assert.equal(cited.length, 2);

  const fig = resolveReferenceTarget("Fig. 1", doc, matched);
  assert.equal(fig?.kind, "figure");
  assert.equal(fig?.block?.blockId, "fig-1");

  const tbl = resolveReferenceTarget("Table 1", doc, matched);
  assert.equal(tbl?.kind, "table");

  const eq = resolveReferenceTarget("Eq. (1)", doc, matched);
  assert.equal(eq?.kind, "equation");

  const cit = resolveReferenceTarget("[1]", doc, matched);
  assert.equal(cit?.kind, "citation");
  assert.equal(cit?.citations?.[0]?.matchedItemKey, "ITEM_LEE");
});

test("bilingual sidecar exports and re-imports by content hash cleanly", () => {
  const doc = sampleDoc();
  const snap: ArticleTranslation = {
    schema: 1,
    paper: doc.paper,
    sourceRevision: doc.revision,
    glossary: "torque = 力矩",
    requests: 1,
    aiRequests: 1,
    cacheHits: 0,
    retries: 0,
    usage: { input: 10, output: 10, cached: 0, estimated: false },
    rows: {
      "u-abs-1": {
        id: "u-abs-1",
        source: doc.units![1].quote,
        text: "我们提出一种用于四足运动的特权师徒策略框架。",
        engine: "deepseek",
        status: "complete",
      },
    },
  };
  const sidecar = exportBilingualSidecar(doc, snap);
  assert.equal(sidecar.units.length, 1);

  // Simulate re-parsed document where unit ID changed but contentHash stays same
  const clonedDoc = structuredClone(doc);
  clonedDoc.units![1].blockId = "u-abs-new-id";
  const targetSnap: ArticleTranslation = {
    ...snap,
    glossary: "",
    rows: {},
  };
  const imported = importBilingualSidecar(clonedDoc, targetSnap, sidecar);
  assert.equal(imported, 1);
  assert.equal(
    targetSnap.rows["u-abs-new-id"]?.text,
    "我们提出一种用于四足运动的特权师徒策略框架。",
  );
  assert.equal(targetSnap.glossary, "torque = 力矩");
});

test("symbolGlossary extracts local math symbols and matches KaTeX expressions", () => {
  const doc = sampleDoc();
  const entries = extractLocalSymbols(doc);
  assert.equal(stripMathDelimiters("$\\tau$"), "\\tau");
  assert.equal(stripMathDelimiters("$$x_t$$"), "x_t");
  assert.equal(stripMathDelimiters("\\(q^*\\)"), "q^*");
  assert.ok(
    entries.some(
      (e) => e.symbol.includes("\\tau") && e.meaning.includes("joint torque"),
    ),
  );
  assert.ok(
    entries.some(
      (e) => e.symbol.includes("q") && e.meaning.includes("joint position"),
    ),
  );
  const matches = matchSymbolsInExpression("\\tau_t = K_p (q^* - q)", entries);
  assert.ok(matches.length >= 2);
});

test("quickLookup glossary helper and phrasebank filter work deterministically", () => {
  let g = "policy = 策略";
  g = appendGlossaryTerm(g, "policy", "重复");
  assert.equal(g.split("\n").length, 1);
  g = appendGlossaryTerm(g, "privileged learning", "特权学习");
  assert.ok(g.includes("privileged learning = 特权学习"));

  const phrases: PhraseEntry[] = [
    {
      id: "1",
      category: "method",
      text: "We formulate the locomotion problem as a Markov Decision Process.",
      createdAt: "2026-12-08T00:00:00Z",
    },
    {
      id: "2",
      category: "limitation",
      text: "Our approach assumes accurate state estimation on slippery terrain.",
      createdAt: "2026-12-08T00:00:00Z",
    },
  ];
  assert.equal(filterPhrasebank(phrases, "method", "markov").length, 1);
  assert.equal(filterPhrasebank(phrases, "limitation", "markov").length, 0);
});

test("skimTriage, evidenceMatrix, paperCodeLink, claimCheck, meetingOutline, queue, and portability", () => {
  const doc = sampleDoc();
  const skim = analyzeSkimFacets(doc);
  assert.ok(skim.methodUnitIDs.includes("u-abs-1"));
  assert.ok(skim.resultUnitIDs.includes("u-res-1"));
  assert.ok(skim.limitUnitIDs.includes("u-lim-1"));

  const col = { id: "metrics", label: "关键指标提升", promptHint: "metrics" };
  const cell = extractLocalMatrixCell(doc, col);
  assert.ok(cell.value.includes("96.4%"));
  const matrix: EvidenceMatrixState = {
    schema: 1,
    projectId: "proj-1",
    presetId: "robotics_rl",
    columns: [col],
    cells: { [cellKey("PAPER1", "metrics")]: cell },
  };
  const md = matrixToMarkdown(matrix, [{ key: "PAPER1", title: "Loco Study" }]);
  assert.ok(md.includes("| Loco Study |"));
  const csv = matrixToCSV(matrix, [
    { key: "PAPER1", title: 'Loco, "RL" Study' },
  ]);
  assert.ok(csv.includes('"Loco, ""RL"" Study"'));

  const repos = extractCodeRepos(doc);
  assert.equal(repos[0]?.url, "https://github.com/legged/loco-rl");
  assert.equal(repos[0]?.kind, "github");
  assert.ok(
    buildCodeContextPrompt({
      repoUrl: "https://github.com/legged/loco-rl",
      localDir: "/code/loco",
      updatedAt: "2026-12-08",
    }).includes("/code/loco"),
  );

  const evidence = findEvidenceUnits(
    doc,
    "policy 96.4% success rate under 15 kg payload",
  );
  assert.equal(evidence[0]?.unitId, "u-res-1");

  const outline = buildLocalMeetingOutline(doc, [
    {
      key: "A1",
      type: "highlight",
      color: "#ffd400",
      position: {},
      comment: "关键奖励函数",
    },
  ]);
  assert.ok(outline.includes("Slide 1") && outline.includes("关键奖励函数"));

  const nav = computeQueueNavigation(
    [{ itemKey: "P0" }, { itemKey: "P1" }, { itemKey: "P2" }],
    "P1",
  );
  assert.equal(nav.prev?.itemKey, "P0");
  assert.equal(nav.next?.itemKey, "P2");
  assert.equal(stageLabel("deep-reading"), "精读中");
  const stats = summarizeQueueStages(["P0", "P1", "P2"], {
    schema: 1,
    libraryURI: "lib",
    stages: { P0: "skimming", P1: "deep-reading" },
    updatedAt: "2026",
  });
  assert.equal(stats.total, 3);
  assert.equal(stats.skimming, 1);
  assert.equal(stats.deepReading, 1);
  assert.equal(stats.unread, 1);

  const rels = incomingRelations(
    {
      schema: 2,
      libraryURI: "lib",
      updatedAt: "2026",
      relations: [
        {
          from: "z://n1",
          fromKey: "N1",
          fromTitle: "读后感",
          to: "z://PAPER1",
          kind: "cites",
        },
      ],
    },
    ["PAPER1"],
  );
  assert.equal(rels.length, 1);
  assert.equal(rels[0].fromTitle, "读后感");

  const stripped = stripSecretsDeep({
    model: "deepseek-chat",
    apiKey: "sk-secret",
    nested: { authToken: "xyz", browser: "/usr/bin/chrome" },
  });
  assert.equal("apiKey" in stripped, false);
  assert.equal("authToken" in stripped.nested, false);
  assert.equal(stripped.nested.browser, "/usr/bin/chrome");

  const bundle = buildPortableBundleData({
    preferences: {
      features: { skimTriage: true } as any,
      settings: { apiKey: "leak", theme: "light" } as any,
    },
    projects: [{ schema: 1, id: "p1", title: "RL", papers: [], glossary: "g" }],
    phrasebank: [],
    readingStages: { PAPER1: "annotated" },
    codeBindings: {
      PAPER1: {
        repoUrl: "https://github.com/legged/loco-rl",
        localDir: "/home/private/secret-path",
        updatedAt: "2026",
      },
    },
  });
  assert.equal("apiKey" in bundle.preferences.settings, false);
  assert.equal((bundle.codeRepos.PAPER1 as any).localDir, undefined);
  assert.equal(
    bundle.codeRepos.PAPER1.repoUrl,
    "https://github.com/legged/loco-rl",
  );
});
