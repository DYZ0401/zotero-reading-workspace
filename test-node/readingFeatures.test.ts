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
  findCitationOccurrences,
  fetchExternalCitationMeta,
} from "../src/readingWorkspace/referenceParser";
import {
  exportBilingualSidecar,
  importBilingualSidecar,
} from "../src/readingWorkspace/readingTranslation";
import { resolveReferenceTarget } from "../src/readingWorkspace/referencePreview";
import {
  extractLocalSymbols,
  findSymbolOccurrences,
  matchSymbolsInExpression,
  stripMathDelimiters,
} from "../src/readingWorkspace/symbolGlossary";
import {
  appendGlossaryTerm,
  lookupSelectionText,
} from "../src/readingWorkspace/quickLookup";
import { formatPdf2zhGlossaryCsv } from "../src/readingWorkspace/pdf2zh";
import {
  filterPhrasebank,
  type PhraseEntry,
} from "../src/readingWorkspace/phrasebank";
import { analyzeSkimFacets } from "../src/readingWorkspace/skimTriage";
import {
  cellKey,
  extractLocalMatrixCell,
  fillMatrixRowWithAI,
  matrixToCSV,
  matrixToMarkdown,
  pendingMatrixColumns,
  type EvidenceMatrixState,
} from "../src/readingWorkspace/evidenceMatrix";
import { formatAnnotationsMarkdown } from "../src/readingWorkspace/notesView";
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
import {
  applyRelationDelta,
  incomingRelations,
} from "../src/readingWorkspace/relationIndex";
import { selectPageForClientRect } from "../src/readingWorkspace/regionCapture";
import {
  cleanWorkspaceCache,
  inspectWorkspaceCache,
} from "../src/readingWorkspace/store";
import { NavigationHistory } from "../src/readingWorkspace/workspace";
import { formatAnnotationsForPrompt } from "../src/readingWorkspace/workflow";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

test("matchSymbolsInExpression avoids substring false positives and findSymbolOccurrences returns page indices", () => {
  const glossary = [
    { symbol: "$t$", meaning: "time step", source: "local" as const },
    {
      symbol: "$\\theta_t$",
      meaning: "policy params at t",
      source: "local" as const,
    },
    { symbol: "$\\tau$", meaning: "joint torque", source: "local" as const },
  ];
  const textHits = matchSymbolsInExpression(
    "\\text{state} + \\exp(1)",
    glossary,
  );
  assert.equal(textHits.length, 0);

  const thetaHits = matchSymbolsInExpression("\\theta_t + \\tau", glossary);
  assert.equal(thetaHits[0].symbol, "$\\theta_t$");
  assert.ok(thetaHits.some((h) => h.symbol === "$\\tau$"));

  const occs = findSymbolOccurrences(sampleDoc(), "$\\tau$", 5);
  assert.equal(occs.length, 1);
  assert.equal(occs[0].pageIndex, 0);
});

test("referenceParser handles Author-Year refs, co-citation occurrences, and mocked external TL;DR lookup", async () => {
  const ayDoc: ReadingDocument = {
    schema: 1,
    paper: {
      libraryURI: "u",
      itemKey: "P1",
      attachmentKey: "A1",
      pdfSha256: "h",
    },
    title: "AY Paper",
    revision: "r",
    diagnostics: [],
    blocks: [
      {
        blockId: "b1",
        kind: "paragraph",
        quote:
          "Prior studies (Smith et al., 2021; Lee & Kim, 2020) and Vaswani et al. (2017) introduced attention.",
        markdown: "",
        locations: [{ pageIndex: 1, bbox: [0, 0, 100, 20], space: "pdf" }],
      },
      {
        blockId: "hr",
        kind: "heading",
        quote: "References",
        markdown: "## References",
        locations: [{ pageIndex: 5, bbox: [0, 0, 100, 20], space: "pdf" }],
      },
      {
        blockId: "br",
        kind: "paragraph",
        quote:
          "Smith, J., et al. (2021). Deep Control. ICML.\nLee, H. & Kim, S. (2020). Legged Motion. RSS.\nVaswani, A. et al. (2017). Attention Is All You Need. NeurIPS.",
        markdown: "",
        locations: [{ pageIndex: 5, bbox: [0, 25, 100, 80], space: "pdf" }],
      },
    ],
    units: [
      {
        blockId: "u1",
        parentId: "b1",
        kind: "paragraph",
        start: 0,
        end: 90,
        contentHash: "c1",
        quote:
          "Prior studies (Smith et al., 2021; Lee & Kim, 2020) and Vaswani et al. (2017) introduced attention.",
        markdown: "",
        locations: [{ pageIndex: 1, bbox: [0, 0, 100, 20], space: "pdf" }],
      },
    ],
  };
  const refs = parseDocumentReferences(ayDoc);
  assert.equal(refs.length, 3);
  const hit = lookupCitations(refs, "(Smith et al., 2021; Lee & Kim, 2020)");
  assert.equal(hit.length, 2);
  const navHit = lookupCitations(refs, "Vaswani et al. (2017)");
  assert.equal(navHit.length, 1);
  const occs = findCitationOccurrences(ayDoc, navHit[0], 5);
  assert.equal(occs.length, 1);
  assert.equal(occs[0].pageIndex, 1);

  const meta = await fetchExternalCitationMeta(
    { index: "1", raw: "test", doi: "10.1000/xyz", title: "Test" },
    undefined,
    (async () => ({
      status: 200,
      response: {
        title: "Test Paper",
        year: 2024,
        citationCount: 42,
        tldr: { text: "A concise TL;DR summary." },
        authors: [{ name: "Alice" }],
      },
    })) as any,
  );
  assert.equal(meta?.source, "semanticscholar");
  assert.equal(meta?.tldr, "A concise TL;DR summary.");
});

test("findEvidenceUnits supports bilingual matching with cached translation and IDF ranking", () => {
  const doc = sampleDoc();
  const tr: ArticleTranslation = {
    schema: 2,
    paper: doc.paper,
    rows: {
      "u-abs-1": {
        id: "u-abs-1",
        source: doc.units![1].quote,
        text: "我们提出一种用于四足机器人的特权教师-学生策略框架。",
        engine: "test",
        status: "complete",
      },
      "u-res-1": {
        id: "u-res-1",
        source: doc.units![2].quote,
        text: "实验表明在 15 kg 载荷下成功率达到 96.4%。",
        engine: "test",
        status: "complete",
      },
    },
    cache: {},
    glossary: "",
    usage: { input: 0, output: 0, cached: 0 },
    retries: 0,
    cacheHits: 0,
  };
  const hits = findEvidenceUnits(doc, "15 kg 载荷下成功率是多少", 3, tr);
  assert.ok(hits.length > 0);
  assert.equal(hits[0].unitId, "u-res-1");
});

test("selectPageForClientRect chooses the page with maximum overlap across a boundary", () => {
  const res = selectPageForClientRect(
    [
      { pageIndex: 2, rect: { left: 0, top: 0, right: 500, bottom: 200 } },
      { pageIndex: 3, rect: { left: 0, top: 210, right: 500, bottom: 800 } },
    ],
    { left: 50, top: 180, right: 350, bottom: 360 },
    2,
  );
  assert.equal(res.pageIndex, 3);
});

test("applyRelationDelta purges deleted keys and NavigationHistory supports back/forward", () => {
  const updated = applyRelationDelta(
    {
      schema: 2,
      libraryURI: "lib",
      updatedAt: "t0",
      relations: [
        {
          from: "a",
          fromKey: "DEL1",
          fromTitle: "Old",
          to: "P1",
          kind: "cites",
        },
        {
          from: "b",
          fromKey: "KEEP",
          fromTitle: "Keep",
          to: "P1",
          kind: "cites",
        },
      ],
    },
    new Set(["DEL1"]),
    [],
  );
  assert.deepEqual(
    updated.relations.map((r) => r.fromKey),
    ["KEEP"],
  );

  const hist = new NavigationHistory<number>(3);
  hist.push(1);
  hist.push(2);
  assert.equal(hist.peekBack(), 2);
  assert.equal(hist.back(5), 2);
  assert.equal(hist.canForward, true);
  assert.equal(hist.forward(2), 5);
  assert.equal(hist.canForward, false);
});

test("formatAnnotationsForPrompt formats concise read-only bullets", () => {
  const out = formatAnnotationsForPrompt([
    {
      key: "A1",
      type: "highlight",
      color: "#ffd400",
      position: { pageIndex: 2, rects: [[0, 0, 10, 10]] },
      text: "Zero-shot transfer works indoors.",
      comment: "核对室外泛化",
    },
  ]);
  assert.match(out, /\[p\.3 · 黄\]/);
  assert.match(out, /核对室外泛化/);
});

test("inspectWorkspaceCache and cleanWorkspaceCache safely report and remove exports and orphans", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "rw-cache-test-"));
  const expDir = join(tmp, "exports");
  mkdirSync(expDir, { recursive: true });
  const keepFile = join(tmp, "article-keep.json");
  const orphanFile = join(tmp, "article-orphan.json");
  const exportFile = join(expDir, "tmp.docx");
  writeFileSync(
    keepFile,
    JSON.stringify({ paper: { itemKey: "KEEP1", attachmentKey: "ATT1" } }),
  );
  writeFileSync(
    orphanFile,
    JSON.stringify({ paper: { itemKey: "DEAD1", attachmentKey: "DEAD2" } }),
  );
  writeFileSync(exportFile, "docx-bytes");

  const { readdirSync, statSync, readFileSync, unlinkSync } =
    await import("node:fs");
  const prevIO = (globalThis as any).IOUtils;
  (globalThis as any).IOUtils = {
    getChildren: async (dir: string) =>
      readdirSync(dir).map((name) => join(dir, name)),
    stat: async (p: string) => {
      const s = statSync(p);
      return { type: s.isDirectory() ? "directory" : "regular", size: s.size };
    },
    read: async (p: string) => new Uint8Array(readFileSync(p)),
    remove: async (p: string) => unlinkSync(p),
  };
  try {
    const active = new Set(["KEEP1", "ATT1"]);
    const stats = await inspectWorkspaceCache(active, tmp);
    assert.equal(stats.totalFiles, 3);
    assert.equal(stats.exportFiles, 1);
    assert.equal(stats.orphanFiles, 1);

    const expClean = await cleanWorkspaceCache("exports", active, tmp);
    assert.equal(expClean.removedFiles, 1);
    const orphClean = await cleanWorkspaceCache("orphans", active, tmp);
    assert.equal(orphClean.removedFiles, 1);

    const after = await inspectWorkspaceCache(active, tmp);
    assert.equal(after.totalFiles, 1);
    assert.equal(after.orphanFiles, 0);
  } finally {
    if (prevIO === undefined) delete (globalThis as any).IOUtils;
    else (globalThis as any).IOUtils = prevIO;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("pendingMatrixColumns preserves manual/ai cells and fillMatrixRowWithAI batches JSON with per-column fallback", async () => {
  const cols = [
    { id: "algo", label: "算法", promptHint: "method" },
    { id: "metrics", label: "指标", promptHint: "metrics" },
    { id: "manualCol", label: "手工", promptHint: "manual" },
    { id: "aiCol", label: "已有AI", promptHint: "ai" },
  ];
  const cells = {
    [cellKey("P1", "metrics")]: {
      value: "local hit",
      pageAnchors: [1],
      docRevision: "r",
      source: "local" as const,
      updatedAt: "t",
    },
    [cellKey("P1", "manualCol")]: {
      value: "用户手写",
      pageAnchors: [],
      docRevision: "r",
      source: "manual" as const,
      updatedAt: "t",
    },
    [cellKey("P1", "aiCol")]: {
      value: "旧 AI",
      pageAnchors: [],
      docRevision: "r",
      source: "ai" as const,
      updatedAt: "t",
    },
  };
  const pending = pendingMatrixColumns(cols, cells, "P1");
  assert.deepEqual(
    pending.map((c) => c.id),
    ["algo", "metrics"],
  );

  // Single JSON call returning only "algo" -> "metrics" falls back to per-column call.
  let calls = 0;
  const filled = await fillMatrixRowWithAI(
    sampleDoc(),
    pending,
    new AbortController().signal,
    async (prompt) => {
      calls++;
      if (calls === 1) {
        assert.match(prompt, /"algo"/);
        assert.match(prompt, /"metrics"/);
        return JSON.stringify({ algo: "教师-学生策略 [p.1]" });
      }
      return "96.4% 成功率 [p.4]";
    },
  );
  assert.equal(calls, 2);
  assert.equal(filled.algo.value, "教师-学生策略 [p.1]");
  assert.deepEqual(filled.algo.pageAnchors, [1]);
  assert.equal(filled.metrics.value, "96.4% 成功率 [p.4]");
  assert.deepEqual(filled.metrics.pageAnchors, [4]);
});

test("formatAnnotationsMarkdown groups by color with zotero://open-pdf links and respects colorFilter", () => {
  const prevZotero = (globalThis as any).Zotero;
  (globalThis as any).Zotero = {
    Libraries: {
      get: () => ({ libraryType: "user" }),
    },
  };
  try {
    const attachment = {
      key: "PDFATT01",
      libraryID: 1,
    } as any;
    const annotations = [
      {
        key: "A1",
        type: "highlight",
        color: "#ffd400",
        position: { pageIndex: 1, rects: [[0, 0, 10, 10]] },
        text: "Key finding.",
        comment: "重点结论",
      },
      {
        key: "A2",
        type: "highlight",
        color: "#2ea8e5",
        position: { pageIndex: 3, rects: [[0, 0, 10, 10]] },
        text: "Method detail.",
      },
    ];
    const allMd = formatAnnotationsMarkdown(annotations, attachment);
    assert.match(allMd, /### 黄色（1 条）/);
    assert.match(allMd, /### 蓝色（1 条）/);
    assert.match(allMd, /zotero:\/\/open-pdf\/.*PDFATT01\?page=2/);
    assert.match(allMd, /批注：重点结论/);

    const blueOnly = formatAnnotationsMarkdown(
      annotations,
      attachment,
      "#2ea8e5",
    );
    assert.ok(!blueOnly.includes("黄色"));
    assert.match(blueOnly, /Method detail\./);
  } finally {
    if (prevZotero === undefined) delete (globalThis as any).Zotero;
    else (globalThis as any).Zotero = prevZotero;
  }
});

test("inspectWorkspaceCache and cleanWorkspaceCache preserve cache files belonging to other libraries", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "rw-cache-multilib-"));
  const sameLibKeep = join(tmp, "article-same-keep.json");
  const sameLibOrphan = join(tmp, "article-same-orphan.json");
  const otherLibFile = join(tmp, "article-other-lib.json");
  const legacyNoLibOrphan = join(tmp, "article-legacy-orphan.json");
  writeFileSync(
    sameLibKeep,
    JSON.stringify({
      paper: {
        libraryURI: "http://zotero.org/users/1/items",
        itemKey: "KEEP1",
        attachmentKey: "ATT1",
      },
    }),
  );
  writeFileSync(
    sameLibOrphan,
    JSON.stringify({
      paper: {
        libraryURI: "http://zotero.org/users/1/items",
        itemKey: "DEAD1",
        attachmentKey: "DEAD2",
      },
    }),
  );
  writeFileSync(
    otherLibFile,
    JSON.stringify({
      paper: {
        libraryURI: "http://zotero.org/groups/99/items",
        itemKey: "GROUP_ITEM_1",
        attachmentKey: "GROUP_ATT_1",
      },
    }),
  );
  writeFileSync(
    legacyNoLibOrphan,
    JSON.stringify({
      paper: {
        itemKey: "LEGACY_DEAD",
        attachmentKey: "LEGACY_ATT",
      },
    }),
  );

  const { readdirSync, statSync, readFileSync, unlinkSync, existsSync } =
    await import("node:fs");
  const prevIO = (globalThis as any).IOUtils;
  (globalThis as any).IOUtils = {
    getChildren: async (dir: string) =>
      readdirSync(dir).map((name) => join(dir, name)),
    stat: async (p: string) => {
      const s = statSync(p);
      return { type: s.isDirectory() ? "directory" : "regular", size: s.size };
    },
    read: async (p: string) => new Uint8Array(readFileSync(p)),
    remove: async (p: string) => unlinkSync(p),
  };
  try {
    const active = new Set(["KEEP1", "ATT1"]);
    const libURI = "http://zotero.org/users/1/items";
    const stats = await inspectWorkspaceCache(active, tmp, libURI);
    assert.equal(stats.totalFiles, 4);
    assert.equal(stats.orphanFiles, 2);

    const cleaned = await cleanWorkspaceCache("orphans", active, tmp, libURI);
    assert.equal(cleaned.removedFiles, 2);
    assert.equal(existsSync(sameLibKeep), true);
    assert.equal(existsSync(otherLibFile), true);
    assert.equal(existsSync(sameLibOrphan), false);
    assert.equal(existsSync(legacyNoLibOrphan), false);
  } finally {
    if (prevIO === undefined) delete (globalThis as any).IOUtils;
    else (globalThis as any).IOUtils = prevIO;
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("formatPdf2zhGlossaryCsv escapes commas, quotes, and newlines with RFC-4180 quoting", () => {
  const csv = formatPdf2zhGlossaryCsv(
    [
      "policy = 策略",
      'end-to-end, "RL" = 端到端, "强化学习"',
      "plain term : 普通术语",
    ].join("\n"),
  );
  assert.equal(
    csv,
    [
      "policy,策略",
      '"end-to-end, ""RL""","端到端, ""强化学习"""',
      "plain term,普通术语",
    ].join("\n"),
  );
});

test("lookupSelectionText aborts promptly and preserves meaningful fast-engine errors when runtime is unavailable", async () => {
  // 1. Aborted signal during fast engine failure stops immediately without fallback
  const abortCtrl = new AbortController();
  let fallbackCalls = 0;
  await assert.rejects(
    () =>
      lookupSelectionText("torque", "joint torque", abortCtrl.signal, {
        engine: {
          label: "mock",
          translate: async () => {
            abortCtrl.abort();
            throw new Error("network aborted");
          },
        },
        runTask: async () => {
          fallbackCalls++;
          return { text: "fallback", backend: "codex" };
        },
      }),
    /已取消任务/,
  );
  assert.equal(fallbackCalls, 0);

  // 2. Fallback runtime unavailable rethrows meaningful fast error (e.g. HTTP 429)
  const rateLimitErr = new Error("Google 翻译直连请求过于频繁（HTTP 429）");
  await assert.rejects(
    () =>
      lookupSelectionText(
        "locomotion",
        "legged locomotion",
        new AbortController().signal,
        {
          engine: {
            label: "google-direct",
            translate: async () => {
              throw rateLimitErr;
            },
          },
          runTask: async () => {
            throw new Error("后台 Codex 会话未建立");
          },
        },
      ),
    /HTTP 429/,
  );

  // 3. Fallback non-runtime error is still surfaced as-is
  await assert.rejects(
    () =>
      lookupSelectionText(
        "locomotion",
        "legged locomotion",
        new AbortController().signal,
        {
          engine: {
            label: "google-direct",
            translate: async () => {
              throw new Error("empty");
            },
          },
          runTask: async () => {
            throw new Error("模型输出被截断");
          },
        },
      ),
    /模型输出被截断/,
  );
});

test("fetchExternalCitationMeta verifies OpenAlex title-search similarity and year across top 3 results", async () => {
  const seenUrls: string[] = [];
  // Matches second candidate with year delta <= 1, skips unrelated first candidate
  const matched = await fetchExternalCitationMeta(
    {
      index: "3",
      raw: "Lee et al. (2020) Learning quadrupedal locomotion over challenging terrain",
      title: "Learning quadrupedal locomotion over challenging terrain",
      year: "2020",
    },
    undefined,
    (async (_method: string, url: string) => {
      seenUrls.push(url);
      return {
        status: 200,
        response: {
          results: [
            {
              title: "Unrelated cooking recipe optimization with heat",
              publication_year: 2020,
              cited_by_count: 99,
            },
            {
              title:
                "Learning quadrupedal locomotion over challenging terrain in simulation",
              publication_year: 2021,
              cited_by_count: 500,
            },
          ],
        },
      };
    }) as any,
  );
  assert.match(seenUrls[0], /per-page=3/);
  assert.equal(matched?.source, "openalex");
  assert.equal(matched?.year, 2021);
  assert.equal(matched?.citationCount, 500);

  // Rejects unrelated or year-mismatched candidates and returns null
  const rejectedYear = await fetchExternalCitationMeta(
    {
      index: "4",
      raw: "Author (2015) Unique Robot Control Algorithm",
      title: "Unique Robot Control Algorithm",
      year: "2015",
    },
    undefined,
    (async () => ({
      status: 200,
      response: {
        results: [
          {
            title: "Unique Robot Control Algorithm",
            publication_year: 2024,
            cited_by_count: 10,
          },
        ],
      },
    })) as any,
  );
  assert.equal(rejectedYear, null);

  const rejectedTitle = await fetchExternalCitationMeta(
    {
      index: "5",
      raw: "Author (2022) Tactile Dexterous Hand Manipulation",
      title: "Tactile Dexterous Hand Manipulation",
      year: "2022",
    },
    undefined,
    (async () => ({
      status: 200,
      response: {
        results: [
          {
            title: "Financial Market Portfolio Forecasting",
            publication_year: 2022,
          },
        ],
      },
    })) as any,
  );
  assert.equal(rejectedTitle, null);
});
