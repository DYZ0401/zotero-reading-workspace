import { nativeObject, selectNativeNode } from "./noteSyntax";
import { unwrapXray } from "./zoteroInternals";

/** Preserve native KaTeX, LaTeX source and note serialization while editing. */
export function installLiveMath(view: any, win: Window): () => void {
  const cu = (globalThis as any).Components.utils;
  // Changing node-view factories rebuilds the DOM. Commit any typing that
  // arrived between native load and adapter initialization before that rebuild.
  view.domObserver?.forceFlush?.();
  view.domObserver?.flush?.();
  const nativeViews = view.nodeViews;
  view.dom.dataset.rwMathPlugin = nativeViews?.math_inline
    ? "ready"
    : "unavailable";
  if (!nativeViews?.math_inline) return () => {};
  const previousViews = view.props.nodeViews;
  const overrides = nativeObject(view);
  for (const name of Object.keys(previousViews || {}))
    overrides[name] = previousViews[name];
  const active = new Map<any, { destroy: any; open: any; dispatch: any }>();
  for (const name of ["math_inline", "math_display"]) {
    const original = previousViews?.[name] || nativeViews[name];
    if (!original) continue;
    const factory = cu.exportFunction(
      (wrappedNode: any, wrappedView: any, wrappedPos: any) => {
        const math = unwrapXray(
          original(
            unwrapXray(wrappedNode),
            unwrapXray(wrappedView),
            unwrapXray(wrappedPos),
          ),
        );
        const methods = {
          destroy: math.destroy,
          open: math.openEditor,
          dispatch: math.dispatchInner,
        };
        math.dom.dataset.rwLiveMath = "true";
        active.set(math, methods);
        math.dispatchInner = cu.exportFunction((tr: any) => {
          methods.dispatch.call(math, unwrapXray(tr));
          const node = view.state.doc.nodeAt(math._getPos());
          if (node) math._node = node;
          math.renderMath();
        }, win);
        math.openEditor = cu.exportFunction(() => {
          methods.open.call(math);
          const inner = math._innerView;
          if (!inner || name !== "math_display") return;
          const props = nativeObject(view);
          props.handleKeyDown = cu.exportFunction(
            (_inner: any, event: KeyboardEvent) => {
              if (
                event.key !== "Enter" ||
                event.shiftKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.altKey ||
                inner.composing
              )
                return false;
              const value = inner.state.doc.textContent;
              if (
                !/(?:^|\n)\$\$$/.test(value) ||
                inner.state.selection.to !== inner.state.doc.content.size
              )
                return false;
              const from = value.lastIndexOf("\n");
              inner.dispatch(
                inner.state.tr.delete(
                  Math.max(0, from),
                  inner.state.doc.content.size,
                ),
              );
              const at = math._getPos() + math._node.nodeSize;
              const tr = view.state.tr;
              if (
                tr.doc.resolve(at).nodeAfter?.type !==
                view.state.schema.nodes.paragraph
              )
                tr.insert(at, view.state.schema.nodes.paragraph.create());
              tr.setSelection(
                view.state.selection.constructor.near(tr.doc.resolve(at + 1)),
              );
              view.dispatch(tr.scrollIntoView());
              view.focus();
              return true;
            },
            win,
          );
          inner.setProps(props);
        }, win);
        math.destroy = cu.exportFunction(() => {
          active.delete(math);
          return methods.destroy.call(math);
        }, win);
        return math;
      },
      win,
    );
    overrides[name] = factory;
  }
  const style = win.document.createElement("style");
  style.textContent = `
    .math-node.ProseMirror-selectednode .math-render {display:inline-block!important;visibility:visible!important;}
    math-display.ProseMirror-selectednode .math-render {display:block!important;margin-bottom:6px;}
    math-display.ProseMirror-selectednode .math-src {display:block;}
  `;
  win.document.head.append(style);
  const props = nativeObject(view);
  props.nodeViews = overrides;
  view.setProps(props);
  return () => {
    style.remove();
    for (const [math] of active) {
      math._innerView?.domObserver?.forceFlush?.();
      math._innerView?.domObserver?.flush?.();
    }
    view.domObserver?.forceFlush?.();
    view.domObserver?.flush?.();
    for (const [math, methods] of active) {
      math.openEditor = methods.open;
      math.dispatchInner = methods.dispatch;
      math.destroy = methods.destroy;
    }
    active.clear();
    if (!view.isDestroyed && view.props.nodeViews === overrides) {
      const props = nativeObject(view);
      props.nodeViews = previousViews;
      view.setProps(props);
    }
  };
}

export function insertMath(view: any, display: boolean): void {
  const { state } = view;
  const selected = state.doc.textBetween(
    state.selection.from,
    state.selection.to,
    "\n",
    "\ufffc",
  );
  if (selected.includes("\ufffc"))
    throw new Error("请先只选择公式文字，保留图片和引文。");
  const type = display
    ? state.schema.nodes.math_display
    : state.schema.nodes.math_inline;
  const node = type.create(null, selected ? state.schema.text(selected) : null);
  const from = state.selection.from;
  const tr = state.tr.replaceSelectionWith(node);
  let at = tr.mapping.map(from, -1);
  // Block insertion can replace its containing empty paragraph.
  for (
    let position = Math.max(0, at - 1);
    position <= Math.min(tr.doc.content.size, at + 1);
    position++
  )
    if (tr.doc.nodeAt(position)?.type === type) {
      at = position;
      break;
    }
  if (display) {
    const end = at + node.nodeSize;
    if (!tr.doc.resolve(end).nodeAfter)
      tr.insert(end, state.schema.nodes.paragraph.create());
  }
  selectNativeNode(view, tr, at);
  view.dispatch(tr.scrollIntoView());
  view.focus();
}

export function toggleSubsup(view: any, type: "sup" | "sub"): void {
  const { state } = view;
  const mark = state.schema.marks.subsup;
  const active = (state.storedMarks || state.selection.$from.marks()).some(
    (m: any) => m.type.name === "subsup" && m.attrs.type === type,
  );
  const tr = state.tr;
  if (state.selection.empty) {
    if (active) tr.removeStoredMark(mark);
    else tr.addStoredMark(mark.create(nativeObject(view, { type })));
  } else if (active)
    tr.removeMark(state.selection.from, state.selection.to, mark);
  else
    tr.addMark(
      state.selection.from,
      state.selection.to,
      mark.create(nativeObject(view, { type })),
    );
  view.dispatch(tr.scrollIntoView());
  view.focus();
}
