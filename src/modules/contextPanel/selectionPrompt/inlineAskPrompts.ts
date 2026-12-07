/**
 * The Inline Ask card's quick prompts (pills). A pill sends its prompt; the
 * card shows its label as the question.
 *
 * The built-ins explain, define terms and translate in Chinese. The user edits,
 * deletes, adds and resets prompts from the card's right-click menu; the
 * changes live in Inline Ask's own prefs (inlineAskPrompts and
 * inlineAskDeletedPrompts), apart from the sidebar's shortcut prefs. The
 * list's storage rules are quickPromptStore.ts's.
 */
import {
  createQuickPromptEditing,
  listQuickPrompts,
  type QuickPrompt,
  type QuickPromptEditing,
  type QuickPromptList,
} from "./quickPromptStore";

export const INLINE_ASK_PROMPT_LIST: QuickPromptList = {
  defaults: [
    {
      id: "explain",
      label: "解释",
      prompt:
        "请结合论文上下文，用中文解释这段文字的含义与关键概念。公式、符号和专业术语保留原样。",
    },
    {
      id: "define",
      label: "术语释义",
      prompt:
        "请用中文解释这段文字中的专业术语，并结合本文说明其含义。保留术语原文与符号。",
    },
    {
      id: "translate",
      label: "翻译",
      prompt:
        "请把这段文字翻译成中文，准确保留公式、符号、数值、单位与引用编号。",
    },
  ],
  savedPref: "inlineAskPrompts",
  deletedPref: "inlineAskDeletedPrompts",
  customIdPrefix: "inline-ask-custom",
};

/** The pills as the card shows them now. */
export function getInlineAskQuickPrompts(): QuickPrompt[] {
  return listQuickPrompts(INLINE_ASK_PROMPT_LIST);
}

export function createInlineAskPromptEditing(): QuickPromptEditing {
  return createQuickPromptEditing(INLINE_ASK_PROMPT_LIST);
}
