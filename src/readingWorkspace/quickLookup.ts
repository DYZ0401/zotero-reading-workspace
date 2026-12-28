import { runIsolatedTask } from "./agentBridge";
import { html, setCloseButtonIcon } from "./dom";
import { isFeatureEnabled } from "./featureFlags";
import { buildQuickLookupPrompt } from "./prompts";
import { PHRASE_CATEGORIES, type PhraseCategory } from "./phrasebank";
import { configuredArticleEngine } from "./readingTranslation";

export interface QuickLookupResult {
  term: string;
  translation: string;
  explanation?: string;
}

/** Format a glossary entry line consistently and avoid duplicates. */
export function appendGlossaryTerm(
  existingGlossary: string,
  term: string,
  translation: string,
): string {
  const cleanTerm = term.replace(/\s+/g, " ").trim();
  const cleanTrans = translation.replace(/\s+/g, " ").trim();
  if (!cleanTerm) return existingGlossary;
  const lines = existingGlossary
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const exists = lines.some(
    (l) =>
      l.toLowerCase().startsWith(`${cleanTerm.toLowerCase()} =`) ||
      l.toLowerCase().startsWith(`${cleanTerm.toLowerCase()}:`),
  );
  if (exists) return existingGlossary;
  lines.push(cleanTrans ? `${cleanTerm} = ${cleanTrans}` : cleanTerm);
  return lines.join("\n");
}

function isAgentRuntimeUnavailableError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || "");
  return /后台\s*(?:Codex|Antigravity|Claude)?\s*会话未建立|运行时.*尚未就绪|未找到|未安装|未配置|未登录|unavailable|not found|ENOENT/i.test(
    msg,
  );
}

export interface LookupSelectionDeps {
  engine?: {
    label: string;
    translate: ReturnType<typeof configuredArticleEngine>["translate"];
  };
  runTask?: typeof runIsolatedTask;
}

export async function lookupSelectionText(
  text: string,
  contextSentence: string,
  signal: AbortSignal,
  deps?: LookupSelectionDeps,
): Promise<QuickLookupResult> {
  const term = text.replace(/\s+/g, " ").trim();
  if (!term) throw new Error("请先选择需要查询的词或短语。");

  // Fast path: use configured translation engine first for single terms, or AI for contextual explanation.
  const engine = deps?.engine || configuredArticleEngine();
  let fastError: unknown;
  try {
    const out = await engine.translate(
      {
        units: [{ id: "lookup-0", text: term }],
        paragraphs: [{ context: contextSentence || term, ids: ["lookup-0"] }],
        glossary: "",
        title: "",
        extractGlossary: false,
      },
      signal,
    );
    const translated = out.translations?.[0]?.text?.trim();
    if (translated) {
      return {
        term,
        translation: translated,
        explanation: engine.label,
      };
    }
  } catch (fastErr) {
    if (signal.aborted) throw new Error("已取消任务");
    fastError = fastErr;
    /* Fall back to isolated AI task when fast engine fails */
  }

  const prompt = buildQuickLookupPrompt(term, contextSentence);
  const runTask = deps?.runTask || runIsolatedTask;
  let ai: { text: string; backend: string };
  try {
    ai = await runTask({
      prompt,
      signal,
      allowTools: false,
      timeoutMs: 45000,
    });
  } catch (fallbackErr) {
    if (signal.aborted) throw new Error("已取消任务");
    if (
      isAgentRuntimeUnavailableError(fallbackErr) &&
      fastError instanceof Error &&
      fastError.message.trim()
    ) {
      throw fastError;
    }
    throw fallbackErr;
  }
  const lines = ai.text
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  return {
    term,
    translation: lines[0] || ai.text.trim(),
    explanation: lines.slice(1).join(" "),
  };
}

export interface QuickPopupHooks {
  getContextSentence: () => string;
  onAddGlossary: (term: string, translation: string) => Promise<void>;
  onAddPhrase: (
    text: string,
    category: PhraseCategory,
    translation?: string,
  ) => Promise<void>;
  say: (msg: string, isError?: boolean) => void;
}

/** Attach quick lookup, glossary add, and phrasebank actions to TranslationPane selection popup. */
export function attachQuickLookupToPopup(
  menu: HTMLElement,
  text: string,
  closeMenu: () => void,
  hooks: QuickPopupHooks,
): void {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > 220) return;

  const d = menu.ownerDocument;
  const w = d.defaultView!;

  if (isFeatureEnabled("quickWordTranslate")) {
    const lookupBtn = html(d, "button", "查词/术语");
    lookupBtn.type = "button";
    lookupBtn.title = "快速查询词义并可加入项目术语表";
    lookupBtn.addEventListener("mousedown", (e) => e.preventDefault());
    lookupBtn.addEventListener("click", () => {
      const anchorRect = menu.getBoundingClientRect();
      closeMenu();
      showQuickLookupCard(d, w, anchorRect, clean, hooks);
    });
    menu.append(lookupBtn);
  }

  if (isFeatureEnabled("phrasebank") && clean.length >= 10) {
    const phraseWrap = html(
      d,
      "details",
      undefined,
      "rw-popup-phrase",
    ) as HTMLDetailsElement;
    const summary = html(d, "summary", "收藏句式");
    summary.addEventListener("mousedown", (e) => e.preventDefault());
    const list = html(d, "div", undefined, "rw-excerpt-choices");
    for (const cat of PHRASE_CATEGORIES) {
      const btn = html(d, "button", cat.label);
      btn.type = "button";
      btn.addEventListener("mousedown", (e) => e.preventDefault());
      btn.addEventListener("click", () => {
        void hooks
          .onAddPhrase(clean, cat.id)
          .then(() => closeMenu())
          .catch((e) =>
            hooks.say(e instanceof Error ? e.message : String(e), true),
          );
      });
      list.append(btn);
    }
    phraseWrap.append(summary, list);
    menu.append(phraseWrap);
  }
}

function showQuickLookupCard(
  d: Document,
  w: Window,
  anchorRect: DOMRect,
  term: string,
  hooks: QuickPopupHooks,
): void {
  d.querySelectorAll(".rw-quick-lookup-card").forEach((n) => n.remove());
  const card = html(d, "div", undefined, "rw-quick-lookup-card");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-label", "划词速查");

  const head = html(d, "div", undefined, "rw-ref-popover-head");
  head.append(html(d, "strong", term.slice(0, 48)));
  const abort = new (w as any).AbortController() as AbortController;
  const cleanup = () => {
    abort.abort();
    d.removeEventListener("keydown", onEsc, true);
    d.removeEventListener("pointerdown", onOutside, true);
    card.remove();
  };
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      cleanup();
    }
  };
  const onOutside = (e: PointerEvent) => {
    if (!e.composedPath().includes(card)) cleanup();
  };
  d.addEventListener("keydown", onEsc, true);
  d.addEventListener("pointerdown", onOutside, true);
  const closeBtn = setCloseButtonIcon(
    html(d, "button"),
    d,
    "关闭",
    "关闭（Esc）",
  );
  closeBtn.type = "button";
  closeBtn.addEventListener("click", cleanup);
  head.append(closeBtn);

  const resultBox = html(d, "div", "正在查词翻译…", "rw-quick-lookup-body");
  const actions = html(d, "div", undefined, "rw-actions");
  let lastTranslation = "";

  const addGlossaryBtn = html(d, "button", "加入项目术语表");
  addGlossaryBtn.type = "button";
  addGlossaryBtn.disabled = true;
  addGlossaryBtn.addEventListener("click", () => {
    void hooks
      .onAddGlossary(term, lastTranslation)
      .then(cleanup)
      .catch((e) =>
        hooks.say(e instanceof Error ? e.message : String(e), true),
      );
  });

  actions.append(addGlossaryBtn);
  card.append(head, resultBox, actions);
  d.documentElement.append(card);
  card.style.left = `${Math.max(8, Math.min(anchorRect.left, w.innerWidth - 340))}px`;
  card.style.top = `${Math.max(8, Math.min(anchorRect.bottom + 8, w.innerHeight - 180))}px`;

  void lookupSelectionText(term, hooks.getContextSentence(), abort.signal)
    .then((res) => {
      if (!card.isConnected) return;
      lastTranslation = res.translation;
      addGlossaryBtn.disabled = false;
      resultBox.replaceChildren(
        html(d, "p", res.translation, "rw-quick-lookup-trans"),
      );
      if (res.explanation) {
        resultBox.append(html(d, "small", res.explanation));
      }
    })
    .catch((err) => {
      if (!card.isConnected || abort.signal.aborted) return;
      resultBox.textContent =
        err instanceof Error ? err.message : "查询失败，请重试";
    });
}
