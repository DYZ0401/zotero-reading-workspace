import {
  extendedInlineTransaction,
  extendedBlockTransaction,
  hasOpenMath,
  hasOpenCode,
  handleSyntaxEnter,
  textBeforeCursor,
} from "./noteSyntax";
import { installLiveMath } from "./noteMath";
import {
  getNoteEditorIframeWindow,
  getNoteEditorInstance,
  getNoteEditorView,
  unwrapXray,
} from "./zoteroInternals";

/** Keep Markdown shortcuts inside the native editor, including table cells.
 * Native input rules handle normal keystrokes. This adapter handles text
 * committed through IMEs, remote input and insertText after DOM reconciliation.
 * It never reparses the note HTML, so citations, images and native undo survive.
 */
export function nativeEditorView(editor: any): any {
  return getNoteEditorView(editor);
}

function inlineRule(text: string) {
  for (const [delimiter, mark] of [
    ["**", "strong"],
    ["__", "strong"],
    ["~~", "strike"],
    ["`", "code"],
    ["*", "em"],
    ["_", "em"],
  ]) {
    if (!text.endsWith(delimiter)) continue;
    const end = text.length - delimiter.length;
    const start = text.lastIndexOf(delimiter, end - delimiter.length);
    if (start < 0) continue;
    const content = text.slice(start + delimiter.length, end);
    const before = text.slice(0, start);
    if (
      !content ||
      content.trim() !== content ||
      content.includes("\ufffc") ||
      (mark !== "code" && content.includes(delimiter[0])) ||
      before.endsWith(delimiter[0]) ||
      (before.match(/\\+$/)?.[0].length || 0) % 2 === 1 ||
      (delimiter[0] === "_" && /[\p{L}\p{N}]$/u.test(before))
    )
      continue;
    return { start, end, delimiter, mark };
  }
  return null;
}

export function applyPendingMarkdown(
  view: any,
  input?: { from: number; to: number; text: string },
): boolean {
  if (!view || view.isDestroyed || view.composing) return false;
  const state = view.state;
  const schema = state.schema;
  const pending = input
    ? state.tr.insertText(input.text, input.from, input.to)
    : state.tr;
  const selection = pending.selection;
  if (!selection.empty || !selection.$cursor) return false;
  const cursor = selection.$cursor;
  if (
    !cursor.parent.isTextblock ||
    cursor.parent.type.spec.code ||
    cursor
      .marks()
      .some((mark: any) => mark.type.name === "code" || mark.type.spec.code) ||
    /^math_/.test(cursor.parent.type.name)
  )
    return false;
  const run = textBeforeCursor(cursor);
  const text = run.text;
  let tr: any = extendedInlineTransaction(view, pending);
  if (!tr && (hasOpenMath(text) || hasOpenCode(text))) return false;
  const inline = tr ? null : inlineRule(text);
  if (!tr && inline && schema.marks[inline.mark]) {
    const from = run.from + inline.start;
    const end = run.from + inline.end;
    // Inline atoms (citations, math, images) must never be treated as markup.
    let atom = false;
    pending.doc.nodesBetween(from, cursor.pos, (node: any) => {
      node = unwrapXray(node);
      if (node.isAtom && !node.isText) atom = true;
    });
    if (atom) return false;
    const mark = schema.marks[inline.mark];
    tr = pending
      .delete(end, cursor.pos)
      .delete(from, from + inline.delimiter.length)
      .addMark(from, end - inline.delimiter.length, mark.create())
      .removeStoredMark(mark);
    tr.setSelection(
      selection.constructor.create(
        tr.doc,
        cursor.pos - 2 * inline.delimiter.length,
      ),
    );
  } else if (!tr) tr = extendedBlockTransaction(view, pending);
  if (!tr) return false;
  const rules = state.plugins.find((plugin: any) => plugin.spec.isInputRules);
  // Native Backspace can undo this conversion just like its own input rules.
  if (rules) {
    // Native undo executes in the iframe and cannot read a chrome object.
    const win = view.dom.ownerDocument.defaultView;
    const meta = new (unwrapXray(win) as any).Object();
    meta.transform = tr;
    meta.from = input?.from ?? cursor.pos;
    meta.to = input?.to ?? cursor.pos;
    meta.text = input?.text ?? "";
    tr.setMeta(rules, meta);
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

export interface MarkdownEditorElement extends HTMLElement {
  _editorInstance?: any;
  destroy?: () => void;
  rwMarkdownReady?: Promise<void>;
}
const sourceModeIntent = new WeakMap<MarkdownEditorElement, boolean>();

/** The only boundary accessing Zotero's private ProseMirror view. */
export function installLiveMarkdown(element: MarkdownEditorElement): void {
  const hostWindow = element.ownerDocument.defaultView!;
  let disposed = false;
  let cleanup = () => {};
  let timer: number | undefined;
  let wake: (() => void) | undefined;
  const destroy = element.destroy;
  element.destroy = function () {
    if (disposed) return destroy?.call(this);
    disposed = true;
    if (timer !== undefined) hostWindow.clearTimeout(timer);
    wake?.();
    try {
      cleanup();
    } catch (error) {
      // The iframe may already have gone away during native window shutdown.
      Zotero.logError(error as Error);
    }
    return destroy?.call(this);
  };
  element.rwMarkdownReady = (async () => {
    const deadline = Date.now() + 15000;
    while (!disposed) {
      const editor = getNoteEditorInstance(element);
      const view = nativeEditorView(editor);
      const win = getNoteEditorIframeWindow(editor);
      if (view?.dom && !view.isDestroyed && win) {
        const doc = win.document;
        const typography = doc.createElement("style");
        typography.id = "rw-note-typography";
        typography.textContent =
          ":is(.primary-editor,.primary-editor td,.primary-editor th,.primary-editor blockquote)>p{margin-block-start:.5em!important;margin-block-end:.5em!important}";
        doc.head.append(typography);
        let frame: number | undefined;
        let composing = false;
        const update = () => {
          frame = undefined;
          if (disposed || composing || view.composing) return;
          try {
            applyPendingMarkdown(view);
          } catch (error) {
            Zotero.logError(error as Error);
          }
        };
        const schedule = () => {
          if (frame !== undefined) win.cancelAnimationFrame(frame);
          frame = win.requestAnimationFrame(update);
        };
        const start = () => {
          composing = true;
        };
        const end = () => {
          composing = false;
          schedule();
        };
        const rules = view.state.plugins.find((p: any) => p.spec.isInputRules);
        const originalTextInput = rules?.props.handleTextInput;
        const originalKeyDown = rules?.props.handleKeyDown;
        const originalCompositionEnd =
          rules?.props.handleDOMEvents?.compositionend;
        const cu = (globalThis as any).Components.utils;
        const textInput = cu.exportFunction(
          (_view: any, from: number, to: number, text: string) => {
            if (view.composing) return false;
            if (frame !== undefined) {
              win.cancelAnimationFrame(frame);
              frame = undefined;
            }
            if (applyPendingMarkdown(view, { from, to, text })) return true;
            const cursor = view.state.doc.resolve(from);
            const before = textBeforeCursor(cursor).text + text;
            // Do not let the native inline rule consume escaped delimiters.
            if (
              /\\(?:\*\*|__|~~|\*|_|`)[^\n]+(?:\*\*|__|~~|\*|_|`)$/.test(
                before,
              ) ||
              hasOpenMath(before) ||
              hasOpenCode(before) ||
              /^(`{3,}|~{3,})[\w+-]*$/.test(before)
            ) {
              view.dispatch(view.state.tr.insertText(text, from, to));
              return true;
            }
            return originalTextInput?.(view, from, to, text) || false;
          },
          win,
        );
        const compositionEnd = cu.exportFunction(() => {
          schedule();
          return false;
        }, win);
        const keyDown = cu.exportFunction(
          (_view: any, event: KeyboardEvent) => {
            if (frame !== undefined) {
              win.cancelAnimationFrame(frame);
              frame = undefined;
            }
            const undo = rules?.getState(view.state);
            if (
              event.key === "Enter" &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              handleSyntaxEnter(view)
            )
              return true;
            // Zotero's Mod-z first reverses input rules as a new edit, which
            // clears redo. Let its normal history handle this shortcut instead.
            if (
              undo &&
              !view.composing &&
              !event.altKey &&
              (event.ctrlKey || event.metaKey) &&
              !event.shiftKey &&
              event.key.toLowerCase() === "z"
            )
              view.dispatch(
                view.state.tr
                  .setSelection(view.state.selection)
                  .setMeta("addToHistory", false),
              );
            if (
              event.key === "Backspace" &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.shiftKey &&
              !view.composing &&
              undo
            ) {
              const tr = view.state.tr;
              const applied = undo.transform;
              for (let index = applied.steps.length - 1; index >= 0; index--)
                tr.step(applied.steps[index].invert(applied.docs[index]));
              if (undo.text) tr.insertText(undo.text, undo.from, undo.to);
              else tr.delete(undo.from, undo.to);
              view.dispatch(tr.scrollIntoView());
              return true;
            }
            return originalKeyDown?.(view, event) || false;
          },
          win,
        );
        if (rules) {
          rules.props.handleTextInput = textInput;
          rules.props.handleKeyDown = keyDown;
          if (rules.props.handleDOMEvents)
            rules.props.handleDOMEvents.compositionend = compositionEnd;
        }
        const cleanupMath = installLiveMath(view, win);
        const defaultToBody = () => {
          if (
            !disposed &&
            !sourceModeIntent.get(element) &&
            doc.body.classList.contains("bn-md-mode")
          )
            void setNativeNoteMode(element, false).catch((error) =>
              Zotero.logError(error),
            );
        };
        const chooseMode = (event: Event) => {
          if ((event.target as Element).closest?.(".bn-md-toggle")) {
            const api = (Zotero as any).BetterNotes?.api?.editor;
            sourceModeIntent.set(element, !api?.isMarkdownMode(editor));
          }
        };
        // Better Notes can enter its persisted source mode after native init.
        // Follow only this iframe; explicit source-mode choices remain usable.
        const observer = new (win as any).MutationObserver(defaultToBody);
        observer.observe(doc.body, {
          attributes: true,
          attributeFilter: ["class"],
        });
        doc.addEventListener("click", chooseMode, true);
        view.dom.addEventListener("compositionstart", start);
        view.dom.addEventListener("compositionend", end);
        cleanup = () => {
          typography.remove();
          cleanupMath();
          if (rules?.props.handleTextInput === textInput)
            rules.props.handleTextInput = originalTextInput;
          if (rules?.props.handleKeyDown === keyDown)
            rules.props.handleKeyDown = originalKeyDown;
          if (rules?.props.handleDOMEvents?.compositionend === compositionEnd)
            rules.props.handleDOMEvents.compositionend = originalCompositionEnd;
          observer.disconnect();
          doc.removeEventListener("click", chooseMode, true);
          if (frame !== undefined) win.cancelAnimationFrame(frame);
          view.dom.removeEventListener("compositionstart", start);
          view.dom.removeEventListener("compositionend", end);
        };
        element.dataset.rwMarkdown = "ready";
        hostWindow.setTimeout(defaultToBody, 0);
        return;
      }
      if (Date.now() >= deadline) {
        element.dataset.rwMarkdown = "unavailable";
        Zotero.logError(new Error("笔记实时 Markdown 未连接到原生编辑器。"));
        return;
      }
      await new Promise<void>((resolve) => {
        wake = resolve;
        timer = hostWindow.setTimeout(resolve, 50);
      });
    }
  })();
}

export async function setNativeNoteMode(
  element: MarkdownEditorElement,
  source: boolean,
): Promise<void> {
  sourceModeIntent.set(element, source);
  await element.rwMarkdownReady;
  const editor = getNoteEditorInstance(element);
  if (!editor) throw new Error("请先等待笔记编辑器加载。");
  const api = (Zotero as any).BetterNotes?.api?.editor;
  if (!api?.toggleMarkdownMode) {
    if (!source) return;
    throw new Error(
      "Markdown 源码编辑需要 Better Notes；正文快捷排版仍可使用。",
    );
  }
  if (api.isMarkdownMode(editor) !== source)
    await api.toggleMarkdownMode(editor);
}
