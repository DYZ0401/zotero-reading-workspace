import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_IMAGE_ASK_PROMPT,
  DEFAULT_SELECTION_ASK_PROMPT,
  ISOLATED_NO_TOOLS_SYSTEM_PROMPT,
  REFINEMENT_SYSTEM_PROMPT,
  TRANSLATION_SYSTEM_PROMPT,
  buildClaimCheckPrompt,
  buildClaimQueryExpansionPrompt,
  buildCodeContextBlock,
  buildEvidenceMatrixCellPrompt,
  buildEvidenceMatrixRowPrompt,
  buildImageAskPrompt,
  buildMeetingOutlinePrompt,
  buildQuickLookupPrompt,
  buildReadingDraftPrompt,
  buildRegionLatexPrompt,
  buildRegionTablePrompt,
  buildSelectionAskPrompt,
  buildSkimTriagePrompt,
  buildSymbolGlossaryPrompt,
  parseCustomReadingSections,
} from "../src/readingWorkspace/prompts";
import { PORTABLE_PREF_KEYS } from "../src/shared/readingWorkspaceFeatures";

test("buildSelectionAskPrompt preserves default or custom question when code context is bound", () => {
  const code = buildCodeContextBlock({
    repoUrl: "https://github.com/example/repo",
    localDir: "/workspace/repo",
  });
  const withDefault = buildSelectionAskPrompt(undefined, code);
  assert.ok(withDefault.startsWith(DEFAULT_SELECTION_ASK_PROMPT));
  assert.ok(withDefault.includes("https://github.com/example/repo"));
  assert.ok(withDefault.includes("/workspace/repo"));

  const withCustom = buildSelectionAskPrompt("请重点推导公式。", code);
  assert.ok(withCustom.startsWith("请重点推导公式。"));
  assert.ok(withCustom.includes("/workspace/repo"));
});

test("buildImageAskPrompt and region prompts use concise Chinese instructions", () => {
  const code = buildCodeContextBlock({ repoUrl: "https://github.com/a/b" });
  const imgPrompt = buildImageAskPrompt(undefined, code);
  assert.ok(imgPrompt.startsWith(DEFAULT_IMAGE_ASK_PROMPT));
  assert.ok(imgPrompt.includes("https://github.com/a/b"));
  assert.match(buildRegionLatexPrompt(3), /第 3 页.*LaTeX/);
  assert.match(buildRegionTablePrompt(4), /第 4 页.*Markdown 表格/);
});

test("parseCustomReadingSections splits delimiters and deduplicates", () => {
  assert.deepEqual(parseCustomReadingSections(""), []);
  assert.deepEqual(
    parseCustomReadingSections(
      "论文题目、摘要，核心方法, 摘要\n个人记录; 实验",
    ),
    ["论文题目", "摘要", "核心方法", "个人记录", "实验"],
  );
});

test("buildReadingDraftPrompt is self-contained, concise, and supports optional overrides", () => {
  const prompt = buildReadingDraftPrompt({
    title: "Test Paper",
    libraryURI: "http://zotero.org/users/1/items",
    parentKey: "ABCD1234",
    attachmentKey: "PDF56789",
    noteTitle: "2026_Test_测试精读",
    keepExistingTitle: false,
    sections: ["论文题目", "动态引文", "摘要", "核心方法", "个人记录"],
    glossary: "MPC = 模型预测控制",
    extraInstructions: "重点对比控制频率与延迟假设。",
  });
  assert.ok(
    prompt.length < 2500,
    `expected concise prompt, got ${prompt.length}`,
  );
  assert.ok(prompt.includes("{{cite item=ABCD1234}}"));
  assert.ok(prompt.includes("[[figure:ID]]"));
  assert.ok(prompt.includes("RW_READING_REPORT"));
  assert.ok(prompt.includes("MPC = 模型预测控制"));
  assert.ok(prompt.includes("重点对比控制频率与延迟假设。"));
  assert.ok(!prompt.includes("research-vault-paper-reading-workflow"));
  assert.ok(!prompt.includes("word-zotero-links.json"));
});

test("task prompts enforce strict Chinese output, JSON contracts, and no-tool rules", () => {
  assert.match(ISOLATED_NO_TOOLS_SYSTEM_PROMPT, /禁止调用/);
  assert.match(TRANSLATION_SYSTEM_PROMPT, /RWPROTECTED.*RWNUM/);
  assert.match(REFINEMENT_SYSTEM_PROMPT, /translations/);
  assert.match(buildSkimTriagePrompt("excerpt"), /不超过 180 字.*\[p\.N\]/s);
  assert.match(buildSymbolGlossaryPrompt("excerpt"), /JSON 数组/);
  assert.match(
    buildEvidenceMatrixCellPrompt("核心方法", "algorithm", "excerpt"),
    /原文未报告/,
  );
  assert.match(buildClaimCheckPrompt("Paper", "Claim", "Ctx"), /"verdict"/);
  assert.match(buildMeetingOutlinePrompt("draft", "excerpts"), /10 分钟/);
  assert.match(buildQuickLookupPrompt("proprioception", "ctx"), /两行/);
});

test("PORTABLE_PREF_KEYS exports prompt customizations and excludes machine-local paths", () => {
  const keys = new Set<string>(PORTABLE_PREF_KEYS);
  assert.ok(keys.has("readingWorkspace.selectionAskPrompt"));
  assert.ok(keys.has("readingWorkspace.draftCustomSections"));
  assert.ok(keys.has("readingWorkspace.draftExtraPrompt"));
  assert.equal(keys.has("readingWorkspace.codeBindings"), false);
  assert.equal(keys.has("readingWorkspace.agentProjectRoot"), false);
  assert.equal(keys.has("readingWorkspace.skillsRoot"), false);
  assert.equal(keys.has("readingWorkspace.readingWorkflowPath"), false);
});

test("Phase 1-3 new prompt builders preserve strict JSON, keyword, and personal-record constraints", () => {
  const rowPrompt = buildEvidenceMatrixRowPrompt(
    [
      { id: "algo", label: "核心算法", promptHint: "control method" },
      { id: "limits", label: "局限", promptHint: "limitations" },
    ],
    "[p.1] excerpt",
  );
  assert.match(rowPrompt, /"algo"/);
  assert.match(rowPrompt, /"limits"/);
  assert.match(rowPrompt, /原文未报告/);

  const expPrompt = buildClaimQueryExpansionPrompt("四足机器人湿滑冰面退化");
  assert.match(expPrompt, /4 至 6 个/);

  const withAnn = buildReadingDraftPrompt({
    title: "Test",
    libraryURI: "u",
    parentKey: "P1",
    attachmentKey: "A1",
    noteTitle: "2026_T_精读",
    keepExistingTitle: false,
    sections: ["论文题目", "摘要", "个人记录"],
    annotationContext: '- [p.2 · 黄] "key sentence"',
  });
  assert.match(withAnn, /读者已做 PDF 高亮与批注参考/);
  assert.match(withAnn, /严禁代写或填入「个人记录」栏/);

  const withoutAnn = buildReadingDraftPrompt({
    title: "Test",
    libraryURI: "u",
    parentKey: "P1",
    attachmentKey: "A1",
    noteTitle: "2026_T_精读",
    keepExistingTitle: false,
    sections: ["论文题目", "摘要", "个人记录"],
  });
  assert.ok(!withoutAnn.includes("读者已做 PDF 高亮与批注参考"));
});
