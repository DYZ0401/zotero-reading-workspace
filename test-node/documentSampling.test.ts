import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBlockForPrompt,
  formatSampledExcerpts,
  isExcludedSectionHeading,
  sampleDocumentExcerpts,
  sampleSymbolBlocks,
} from "../src/readingWorkspace/documentSampling";
import {
  extractLocalMatrixCell,
  resolveMatrixColumnWeights,
  sampleMatrixColumnExcerpts,
} from "../src/readingWorkspace/evidenceMatrix";
import { buildLocalMeetingOutline } from "../src/readingWorkspace/meetingOutline";
import type {
  ReadingDocument,
  SourceBlock,
} from "../src/readingWorkspace/types";

function makeDoc(blocks: SourceBlock[]): ReadingDocument {
  return {
    schema: 1,
    paper: {
      libraryURI: "http://zotero.org/users/local/items",
      itemKey: "LONGPAPER1",
      attachmentKey: "PDF_LONG",
      pdfSha256: "deadbeef",
    },
    title: "Long Paper Sample",
    revision: "rev-long-1",
    diagnostics: [],
    blocks,
  };
}

function block(
  blockId: string,
  pageIndex: number,
  quote: string,
  extra: Partial<SourceBlock> = {},
): SourceBlock {
  return {
    blockId,
    kind: extra.kind ?? "paragraph",
    quote,
    markdown: extra.markdown ?? quote,
    caption: extra.caption,
    level: extra.level,
    locations: [
      { pageIndex, bbox: [40, 80, 520, 140], space: "top-left-points" },
    ],
  };
}

function buildLongMultiSectionDoc(): ReadingDocument {
  const blocks: SourceBlock[] = [];
  let seq = 0;
  const push = (
    id: string,
    page: number,
    quote: string,
    extra: Partial<SourceBlock> = {},
  ) => {
    seq += 1;
    blocks.push(block(id || `b-${seq}`, page, quote, extra));
  };

  push("h-title", 0, "Hierarchical Adaptive Control for Legged Robots", {
    kind: "heading",
    level: 1,
  });
  push("h-abs", 0, "Abstract", { kind: "heading", level: 2 });
  push(
    "intro-abs",
    0,
    "In this paper we propose an adaptive control framework for challenging terrain with real-time stability.",
  );
  push("h-intro", 0, "I. INTRODUCTION", { kind: "heading", level: 2 });
  for (let i = 1; i <= 14; i++) {
    push(
      `intro-${i}`,
      Math.floor(i / 5),
      `Introduction background paragraph ${i} discussing legged mobility context and domain history.`,
    );
  }
  push("h-rel", 2, "2. Related Work on Reinforcement Learning", {
    kind: "heading",
    level: 2,
  });
  for (let i = 1; i <= 6; i++) {
    push(
      `rel-${i}`,
      2,
      `Prior work ${i} explored model-free policy learning without terrain adaptation.`,
    );
  }

  push("h-method", 3, "III. METHODOLOGY", { kind: "heading", level: 2 });
  for (let i = 1; i <= 15; i++) {
    push(
      `method-${i}`,
      3 + Math.floor(i / 4),
      `Method section detail ${i} explaining optimization dynamics and representation modules.`,
    );
  }
  push("h-method-sub", 6, "3.1 Reference Tracking Control", {
    kind: "heading",
    level: 3,
  });
  push(
    "method-ref-track",
    6,
    "We formulate the reference tracking objective as a quadratic program with joint constraints.",
  );
  push("method-eq", 7, "L = ||v - v*||^2", {
    kind: "formula",
    markdown:
      "$$\\mathcal{L} = \\|v_t - v_t^*\\|^2 + \\lambda \\|\\tau_t\\|^2$$",
  });
  for (let i = 16; i <= 25; i++) {
    push(
      `method-${i}`,
      7 + Math.floor((i - 15) / 4),
      `Additional methodology detail ${i} for latent encoder distillation.`,
    );
  }

  push("h-exp", 10, "IV. EXPERIMENTS AND RESULTS", {
    kind: "heading",
    level: 2,
  });
  for (let i = 1; i <= 24; i++) {
    push(
      `exp-prose-${i}`,
      10 + Math.floor(i / 5),
      `Experimental narrative paragraph ${i} describing qualitative trial observations on outdoor courses.`,
    );
  }
  push("h-exp-ablation", 14, "IV-A. Ablation Study", {
    kind: "heading",
    level: 3,
  });
  push(
    "exp-table-main",
    14,
    "Table 1: Main benchmark comparison across rough terrain.",
    {
      kind: "table",
      caption: "Table 1: Main benchmark comparison across rough terrain.",
      markdown:
        "| Method | Success Rate | Energy |\n| --- | --- | --- |\n| Ours | 96.4% ± 0.8% | 12.1 J |\n| SOTA Baseline | 81.2% ± 1.5% | 16.4 J |",
    },
  );
  push(
    "exp-fig-caption",
    15,
    "Fig. 4: Real-world deployment across stairs and wet gravel.",
    {
      kind: "figure",
      caption: "Fig. 4: Real-world deployment across stairs and wet gravel.",
    },
  );
  push(
    "exp-quant-sota",
    15,
    "In our ablation study (Table 1), our controller outperforms SOTA baselines by 15.2% ± 0.7% in success rate.",
  );

  push("h-concl", 16, "V. DISCUSSION AND LIMITATIONS", {
    kind: "heading",
    level: 2,
  });
  for (let i = 1; i <= 10; i++) {
    push(
      `concl-prose-${i}`,
      16 + Math.floor(i / 4),
      `General summary remark ${i} reiterating overall system versatility across test runs.`,
    );
  }
  push(
    "concl-limit-1",
    17,
    "A key limitation is that the estimator assumes rigid ground contact and fails to recover on low-friction ice.",
  );
  push(
    "concl-limit-2",
    18,
    "Future work will address onboard compute bottlenecks and latency constraints under heavy payload.",
  );
  push("h-final-concl", 18, "VI. CONCLUSION", { kind: "heading", level: 2 });
  push(
    "concl-summary",
    18,
    "We presented an adaptive framework validated in simulation and real hardware.",
  );

  push("h-ack", 19, "Acknowledgments", { kind: "heading", level: 2 });
  push(
    "ack-1",
    19,
    "This work was supported by National Robotics Grant 12345 and computing credits.",
  );

  push("h-refs", 19, "VII. REFERENCES", { kind: "heading", level: 2 });
  for (let i = 1; i <= 25; i++) {
    push(
      `ref-${i}`,
      19 + Math.floor(i / 8),
      `[${i}] A. Author et al., Outperforming SOTA benchmarks by 99.9% with limitation analysis, ICRA 2024.`,
    );
  }

  push("h-app", 22, "Appendix A: Additional Proofs", {
    kind: "heading",
    level: 2,
  });
  push("h-app-sub", 22, "A.1 Additional Experiments", {
    kind: "heading",
    level: 3,
  });
  for (let i = 1; i <= 8; i++) {
    push(
      `app-${i}`,
      22 + Math.floor(i / 4),
      `Appendix supplementary proof and hyperparameter table detail ${i} with 98.1% score.`,
    );
  }

  return makeDoc(blocks);
}

test("sampleDocumentExcerpts balances sections on long papers, excludes references, and prioritizes key cues", () => {
  const doc = buildLongMultiSectionDoc();
  const excerpts = sampleDocumentExcerpts(doc, {
    maxBlocks: 40,
    maxCharsPerBlock: 220,
  });

  assert.equal(excerpts.length, 40);

  // Deduplicated and strictly in original document order
  const ids = excerpts.map((e) => e.blockId);
  assert.equal(new Set(ids).size, ids.length);
  const blockIndex = new Map(doc.blocks.map((b, i) => [b.blockId, i]));
  for (let i = 1; i < excerpts.length; i++) {
    assert.ok(
      blockIndex.get(excerpts[i].blockId)! >
        blockIndex.get(excerpts[i - 1].blockId)!,
      "excerpts must preserve original block order",
    );
  }

  // Bucket counts match default 20% / 30% / 35% / 15% of 40 = 8 / 12 / 14 / 6
  const counts: Record<string, number> = {};
  for (const e of excerpts) counts[e.bucket] = (counts[e.bucket] ?? 0) + 1;
  assert.equal(counts.intro, 8);
  assert.equal(counts.method, 12);
  assert.equal(counts.experiments, 14);
  assert.equal(counts.conclusion, 6);
  assert.equal(counts.appendix ?? 0, 0);

  // References and Acknowledgments must be strictly excluded
  assert.ok(!ids.some((id) => id.startsWith("ref-") || id.startsWith("ack-")));
  // Appendix excluded when core buckets fill budget
  assert.ok(!ids.some((id) => id.startsWith("app-")));

  // Related Work on RL stays in intro, and Reference Tracking Control stays in method (not excluded!)
  const allCore = sampleDocumentExcerpts(doc, { maxBlocks: 200 });
  const bucketMap = new Map(allCore.map((e) => [e.blockId, e.bucket]));
  assert.equal(bucketMap.get("rel-1"), "intro");
  assert.equal(bucketMap.get("method-ref-track"), "method");
  assert.equal(bucketMap.get("app-1"), "appendix");

  // Experiments priority: table, caption, and quantitative cues beat generic prose
  assert.ok(ids.includes("exp-table-main"));
  assert.ok(ids.includes("exp-fig-caption"));
  assert.ok(ids.includes("exp-quant-sota"));
  const tableExcerpt = excerpts.find((e) => e.blockId === "exp-table-main")!;
  assert.ok(
    tableExcerpt.text.includes("96.4%"),
    "table excerpt should include markdown metrics alongside caption",
  );

  // Conclusion priority: limitation/assumption/future-work cues beat generic remarks
  assert.ok(ids.includes("concl-limit-1"));
  assert.ok(ids.includes("concl-limit-2"));

  // Truncation & [p.N] formatting
  for (const e of excerpts) {
    assert.ok(e.text.length <= 220);
    assert.ok(e.formatted.startsWith(`[p.${e.pageNumber}] `));
  }
  const joined = formatSampledExcerpts(excerpts);
  assert.equal(joined.split("\n").length, 40);
});

test("sampleDocumentExcerpts uses Appendix strictly as low-priority overflow and redistributes empty buckets", () => {
  // Paper with ONLY Intro (4 blocks) and Experiments (6 blocks), plus 4 References and 5 Appendix blocks
  const blocks: SourceBlock[] = [
    block("h1", 0, "1. Introduction", { kind: "heading" }),
    ...Array.from({ length: 4 }, (_, i) =>
      block(`in-${i}`, 0, `Intro paragraph ${i} with problem motivation.`),
    ),
    block("h2", 1, "2. Experiments", { kind: "heading" }),
    ...Array.from({ length: 6 }, (_, i) =>
      block(
        `ex-${i}`,
        1 + i,
        `Experiment paragraph ${i} achieving ${80 + i}% accuracy.`,
      ),
    ),
    block("h3", 7, "References", { kind: "heading" }),
    ...Array.from({ length: 4 }, (_, i) =>
      block(`ref-${i}`, 7, `[${i + 1}] Reference entry ${i}.`),
    ),
    block("h4", 8, "Appendix", { kind: "heading" }),
    ...Array.from({ length: 5 }, (_, i) =>
      block(`app-${i}`, 8, `Appendix note ${i}.`),
    ),
  ];
  const doc = makeDoc(blocks);

  // Budget = 8 (< 10 core blocks): empty method/conclusion quota redistributed to intro & experiments, 0 appendix
  const tight = sampleDocumentExcerpts(doc, { maxBlocks: 8 });
  assert.equal(tight.length, 8);
  assert.ok(tight.every((e) => e.bucket !== "appendix"));
  assert.ok(tight.every((e) => !e.blockId.startsWith("ref-")));
  const tightIntro = tight.filter((e) => e.bucket === "intro").length;
  const tightExp = tight.filter((e) => e.bucket === "experiments").length;
  assert.equal(tightIntro + tightExp, 8);
  assert.ok(tightExp >= tightIntro);

  // Budget = 13 (> 10 core blocks): all 10 core blocks + 3 appendix overflow, still 0 references
  const overflow = sampleDocumentExcerpts(doc, { maxBlocks: 13 });
  assert.equal(overflow.length, 13);
  assert.equal(overflow.filter((e) => e.bucket === "appendix").length, 3);
  assert.ok(overflow.every((e) => !e.blockId.startsWith("ref-")));
});

test("sampleDocumentExcerpts falls back to 4 positional strata (0-20%, 20-55%, 55-85%, 85-100%) when no headings match", () => {
  const blocks: SourceBlock[] = [
    block("h-custom", 0, "A Study of Autonomous Navigation", {
      kind: "heading",
    }),
    ...Array.from({ length: 100 }, (_, i) =>
      block(
        `p-${i}`,
        Math.floor(i / 5),
        i === 72
          ? "Ablation results in Table 2 outperform SOTA by 11.4% ± 0.3%."
          : i === 93
            ? "A major limitation is sensor drift failure on reflective floors."
            : `Body paragraph ${i} describing technical details on page ${Math.floor(i / 5) + 1}.`,
      ),
    ),
    block("h-ref", 20, "Bibliography", { kind: "heading" }),
    block("ref-bib-1", 20, "[1] Cited paper that should remain excluded."),
  ];
  const doc = makeDoc(blocks);

  const sampled = sampleDocumentExcerpts(doc, { maxBlocks: 20 });
  assert.equal(sampled.length, 20);
  assert.ok(!sampled.some((e) => e.blockId === "ref-bib-1"));

  const byBucket = new Map<string, number[]>();
  for (const e of sampled) {
    const num = Number(e.blockId.replace("p-", ""));
    const list = byBucket.get(e.bucket) ?? [];
    list.push(num);
    byBucket.set(e.bucket, list);
  }

  // Exact positional strata bounds: [0..19], [20..54], [55..84], [85..99]
  assert.equal(byBucket.get("intro")?.length, 4);
  assert.ok(byBucket.get("intro")!.every((n) => n < 20));
  assert.equal(byBucket.get("method")?.length, 6);
  assert.ok(byBucket.get("method")!.every((n) => n >= 20 && n < 55));
  assert.equal(byBucket.get("experiments")?.length, 7);
  assert.ok(byBucket.get("experiments")!.every((n) => n >= 55 && n < 85));
  assert.equal(byBucket.get("conclusion")?.length, 3);
  assert.ok(byBucket.get("conclusion")!.every((n) => n >= 85 && n < 100));

  // In-bucket cue prioritization still works inside positional strata
  assert.ok(sampled.some((e) => e.blockId === "p-72"));
  assert.ok(sampled.some((e) => e.blockId === "p-93"));
});

test("sampleDocumentExcerpts supports Chinese headings, deduplicates blockIds, and handles empty inputs", () => {
  assert.deepEqual(sampleDocumentExcerpts(makeDoc([]), { maxBlocks: 20 }), []);
  assert.deepEqual(
    sampleDocumentExcerpts(buildLongMultiSectionDoc(), { maxBlocks: 0 }),
    [],
  );

  const doc = makeDoc([
    block("h1", 0, "一、引言", { kind: "heading" }),
    block("dup-id", 0, "本文提出一种面向双足机器人的全身控制框架。"),
    block("dup-id", 0, "重复 blockId 不应重复采样。"),
    block("h2", 1, "二、核心方法", { kind: "heading" }),
    block("m1", 1, "核心算法基于模型预测控制优化接触力。"),
    block("h3", 2, "三、实验结果", { kind: "heading" }),
    block("e1", 2, "消融实验表明成功率提升 18.5%，显著优于基线方法。"),
    block("h4", 3, "四、结论与局限", { kind: "heading" }),
    block("c1", 3, "本文局限在于高动态跳跃场景下存在计算延迟瓶颈。"),
    block("h5", 4, "参考文献", { kind: "heading" }),
    block("r1", 4, "[1] 张三等，机器人控制综述，2024。"),
  ]);

  const excerpts = sampleDocumentExcerpts(doc, { maxBlocks: 20 });
  assert.deepEqual(
    excerpts.map((e) => [e.blockId, e.bucket]),
    [
      ["dup-id", "intro"],
      ["m1", "method"],
      ["e1", "experiments"],
      ["c1", "conclusion"],
    ],
  );
  assert.equal(isExcludedSectionHeading("VII. References"), true);
  assert.equal(isExcludedSectionHeading("3.1 Reference Tracking"), false);
});

test("custom bucket weights and evidenceMatrix column-aware sampling + local keyword seeding", () => {
  const doc = buildLongMultiSectionDoc();
  // Add a unique keyword hit in intro for a metrics-heavy column to prove seeding works
  doc.blocks.splice(
    4,
    0,
    block(
      "seed-metric-intro",
      0,
      "Our headline system achieves 99.1% tracking accuracy in real-time evaluation.",
    ),
  );

  // Verify custom weights shift distribution
  const expHeavy = sampleDocumentExcerpts(doc, {
    maxBlocks: 20,
    weights: { intro: 0.1, method: 0.15, experiments: 0.55, conclusion: 0.2 },
  });
  const expCount = expHeavy.filter((e) => e.bucket === "experiments").length;
  const conclCount = expHeavy.filter((e) => e.bucket === "conclusion").length;
  assert.equal(expCount, 11);
  assert.equal(conclCount, 4);

  // Partial custom weight preserves exact specified weight
  const partial = sampleDocumentExcerpts(doc, {
    maxBlocks: 20,
    weights: { experiments: 0.55 },
  });
  assert.equal(partial.filter((e) => e.bucket === "experiments").length, 11);

  // Evidence matrix column weights
  const metricsCol = {
    id: "metrics",
    label: "关键指标提升",
    promptHint: "quantitative metrics vs baselines",
  };
  const limitsCol = {
    id: "limits",
    label: "局限与失效模式",
    promptHint: "limitations, assumptions, failure cases",
  };
  const algoCol = {
    id: "algo",
    label: "核心算法/控制器",
    promptHint: "control architecture",
  };
  const customLimitCol = {
    id: "custom_abc",
    label: "部署风险与局限",
    promptHint: "failure risks",
  };

  assert.equal(resolveMatrixColumnWeights(metricsCol).experiments, 0.55);
  assert.equal(resolveMatrixColumnWeights(limitsCol).conclusion, 0.4);
  assert.equal(resolveMatrixColumnWeights(limitsCol).experiments, 0.35);
  assert.equal(resolveMatrixColumnWeights(algoCol).method, 0.5);
  assert.equal(resolveMatrixColumnWeights(customLimitCol).conclusion, 0.4);

  // Column-aware sampling seeds local keyword hits and never leaks References
  const metricsSampled = sampleMatrixColumnExcerpts(
    doc,
    metricsCol,
    undefined,
    24,
  );
  const metricsIds = metricsSampled.map((e) => e.blockId);
  assert.ok(
    metricsIds.includes("seed-metric-intro"),
    "top local keyword hit should be seeded into AI excerpts",
  );
  assert.ok(!metricsIds.some((id) => id.startsWith("ref-")));

  const limitsSampled = sampleMatrixColumnExcerpts(
    doc,
    limitsCol,
    undefined,
    24,
  );
  assert.ok(
    limitsSampled.filter((e) => e.bucket === "conclusion").length >= 8,
    "limits column should allocate heavy conclusion quota",
  );
  assert.ok(limitsSampled.some((e) => e.blockId === "concl-limit-1"));

  // Local cell extraction also excludes References
  const localLimits = extractLocalMatrixCell(doc, limitsCol);
  assert.ok(!localLimits.value.includes("ICRA 2024"));
  assert.ok(localLimits.value.includes("limitation"));
});

test("sampleSymbolBlocks prioritizes notation/math tables, post-formula defs, and 3-way stratified formulas", () => {
  const blocks: SourceBlock[] = [
    block("h-intro", 0, "1. Introduction", { kind: "heading" }),
    block("intro-p", 0, "General text without formulas."),
    block("h-not", 1, "2. Notation and Preliminaries", { kind: "heading" }),
    block(
      "not-p1",
      1,
      "Throughout this paper, $\\mathcal{S}$ denotes state space and $\\mathcal{A}$ denotes action space.",
    ),
    block("h-method", 2, "3. Method", { kind: "heading" }),
  ];

  // Add 18 early formula blocks (pages 2-5)
  for (let i = 1; i <= 18; i++) {
    blocks.push(
      block(`eq-early-${i}`, 2 + Math.floor(i / 5), `x_${i} = f_${i}(u_${i})`, {
        kind: "formula",
        markdown: `$$x_{${i}} = f_{${i}}(u_{${i}})$$`,
      }),
    );
    if (i === 5) {
      // Definition-bearing prose right after formula (even WITHOUT $ signs!)
      blocks.push(
        block(
          "def-after-eq5",
          3,
          "where kappa denotes the contact stiffness gain and gamma represents damping.",
        ),
      );
    } else if (i === 6) {
      // Non-definition prose right after formula — should NOT be picked as Tier 2
      blocks.push(
        block(
          "nondef-after-eq6",
          3,
          "We evaluate this formulation across several simulated benchmark tasks.",
        ),
      );
    }
  }

  // Mid-section formulas + Chinese post-formula definition
  blocks.push(block("h-mid", 7, "4. Optimization", { kind: "heading" }));
  for (let i = 1; i <= 12; i++) {
    blocks.push(
      block(`eq-mid-${i}`, 7 + Math.floor(i / 4), `J_${i} = sum r`, {
        kind: "formula",
        markdown: `$$J_{${i}} = \\sum_t \\gamma^t r_t$$`,
      }),
    );
    if (i === 4) {
      blocks.push(
        block(
          "def-after-mid4-zh",
          8,
          "其中 $\\gamma$ 表示折扣因子，$r_t$ 代表即时奖励。",
        ),
      );
    }
  }

  // Late section formulas + a late math symbol table in Appendix
  blocks.push(block("h-exp", 11, "5. Experiments", { kind: "heading" }));
  for (let i = 1; i <= 10; i++) {
    blocks.push(
      block(
        `eq-late-${i}`,
        11 + Math.floor(i / 4),
        `Metric $\\eta_${i} = 0.9$ on benchmark ${i}.`,
      ),
    );
  }
  blocks.push(block("h-refs", 14, "References", { kind: "heading" }));
  blocks.push(
    block("ref-math", 14, "[1] On $\\ell_2$-regularized RL methods, 2023."),
  );
  blocks.push(
    block("h-app", 15, "Appendix A: Symbol Table", { kind: "heading" }),
  );
  blocks.push(
    block("tbl-symbols", 15, "Table A1: Summary of mathematical symbols", {
      kind: "table",
      caption: "Table A1: Summary of mathematical symbols",
      markdown:
        "| Symbol | Meaning |\n| --- | --- |\n| $\\tau$ | Joint torque |\n| $q$ | Joint angle |",
    }),
  );

  const doc = makeDoc(blocks);
  const picked = sampleSymbolBlocks(doc, 14);
  const pickedIds = picked.map((b) => b.blockId);

  assert.equal(picked.length, 14);
  // Deduplicated and in original document order
  assert.equal(new Set(pickedIds).size, pickedIds.length);
  const idxMap = new Map(blocks.map((b, i) => [b.blockId, i]));
  for (let i = 1; i < pickedIds.length; i++) {
    assert.ok(idxMap.get(pickedIds[i])! > idxMap.get(pickedIds[i - 1])!);
  }

  // Tier 1: Notation section and math table (even in Appendix) are included
  assert.ok(pickedIds.includes("not-p1"));
  assert.ok(pickedIds.includes("tbl-symbols"));

  // Tier 2: Definition-bearing prose right after formulas (EN without $ and ZH with $) included; non-def prose excluded
  assert.ok(pickedIds.includes("def-after-eq5"));
  assert.ok(pickedIds.includes("def-after-mid4-zh"));
  assert.ok(!pickedIds.includes("nondef-after-eq6"));

  // Tier 3: Early, mid, AND late formula/$ blocks are all represented
  assert.ok(pickedIds.some((id) => id.startsWith("eq-early-")));
  assert.ok(pickedIds.some((id) => id.startsWith("eq-mid-")));
  assert.ok(pickedIds.some((id) => id.startsWith("eq-late-")));

  // References excluded even when containing $
  assert.ok(!pickedIds.includes("ref-math"));

  // Formatting check for prompt payload
  const formattedTable = formatBlockForPrompt(
    picked.find((b) => b.blockId === "tbl-symbols")!,
    400,
    true,
  );
  assert.ok(formattedTable.startsWith("[p.16] "));
  assert.ok(formattedTable.includes("$\\tau$"));

  // Non-math doc returns empty
  const noMathDoc = makeDoc([
    block("p1", 0, "A qualitative survey without equations or notation."),
  ]);
  assert.deepEqual(sampleSymbolBlocks(noMathDoc, 20), []);
});

test("buildLocalMeetingOutline excludes References headings and includes late tables/formulas", () => {
  const doc = buildLongMultiSectionDoc();
  const md = buildLocalMeetingOutline(doc, [], "Test Long Paper");
  assert.ok(!md.includes("VII. REFERENCES"));
  assert.ok(!md.includes("Acknowledgments"));
  assert.ok(md.includes("Table 1: Main benchmark comparison"));
  assert.ok(md.includes("\\mathcal{L}"));
});
