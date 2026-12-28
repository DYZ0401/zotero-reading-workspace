import { unwrapXray } from "./zoteroInternals";

/** Small native-schema transactions for CommonMark/GFM and Typora math. */
export function nativeObject(
  view: any,
  values: Record<string, unknown> = {},
): any {
  const win = view.dom.ownerDocument.defaultView;
  const result = new (unwrapXray(win) as any).Object();
  for (const [key, value] of Object.entries(values)) result[key] = value;
  return result;
}
export function nativeArray(view: any, values: any[]): any {
  const win = view.dom.ownerDocument.defaultView;
  const result = new (unwrapXray(win) as any).Array();
  for (const value of values) result.push(value);
  return result;
}
export function textBeforeCursor(cursor: any): { text: string; from: number } {
  let text = "";
  let from = cursor.start();
  cursor.parent.forEach((wrapped: any, offset: number) => {
    const node = unwrapXray(wrapped);
    if (offset >= cursor.parentOffset) return;
    if (node.isText) text += node.text.slice(0, cursor.parentOffset - offset);
    else {
      // Citations and non-leaf math atoms occupy native document positions.
      // Never use their displayed text length to calculate a replacement range.
      text = "";
      from = cursor.start() + offset + node.nodeSize;
    }
  });
  return { text, from };
}
const escaped = (text: string, at: number) =>
  (text.slice(0, at).match(/\\+$/)?.[0].length || 0) % 2 === 1;

export function hasOpenMath(text: string): boolean {
  let dollars = 0;
  for (let at = 0; at < text.length; at++)
    if (text[at] === "$" && !escaped(text, at)) dollars++;
  return dollars % 2 === 1 || /^\$\$(?![\s\S]*\$\$)/.test(text);
}
export function hasOpenCode(text: string): boolean {
  let ticks = "";
  for (const match of text.matchAll(/`+/g)) {
    if (escaped(text, match.index)) continue;
    if (!ticks) ticks = match[0];
    else if (ticks === match[0]) ticks = "";
  }
  return !!ticks;
}

export function selectNativeNode(view: any, tr: any, at: number): any {
  const Selection = Object.getPrototypeOf(view.state.selection.constructor);
  return tr.setSelection(
    Selection.fromJSON(
      tr.doc,
      nativeObject(view, { type: "node", anchor: at }),
    ),
  );
}

function replaceBlock(view: any, tr: any, node: any, edit = false): any {
  const cursor = tr.selection.$from;
  const from = cursor.before();
  tr.replaceWith(
    from,
    cursor.after(),
    nativeArray(view, [node, view.state.schema.nodes.paragraph.create()]),
  );
  return edit
    ? selectNativeNode(view, tr, from)
    : tr.setSelection(
        view.state.selection.constructor.create(
          tr.doc,
          from + node.nodeSize + 1,
        ),
      );
}

export function extendedInlineTransaction(view: any, tr: any): any | null {
  const cursor = tr.selection.$cursor;
  if (!cursor) return null;
  const schema = view.state.schema;
  const run = textBeforeCursor(cursor);
  const text = run.text;
  if (hasOpenCode(text)) return null;
  const display = /^\$\$([\s\S]+)\$\$$/.exec(text);
  if (
    display &&
    run.from === cursor.start() &&
    cursor.parentOffset === cursor.parent.content.size &&
    cursor.parent.type === schema.nodes.paragraph
  )
    return replaceBlock(
      view,
      tr,
      schema.nodes.math_display.create(null, schema.text(display[1].trim())),
    );

  const math = /(^|[^$])\$([^$\n]+)\$([\s，。！？；：,.!?;:]?)$/.exec(text);
  if (math) {
    const start = math.index + math[1].length;
    if (
      !escaped(text, start) &&
      !escaped(text, text.length - math[3].length - 1) &&
      math[2].trim() === math[2]
    ) {
      const from = run.from + start;
      const to = cursor.pos - math[3].length;
      const node = schema.nodes.math_inline.create(null, schema.text(math[2]));
      tr.replaceWith(from, to, node);
      return tr.setSelection(
        view.state.selection.constructor.create(
          tr.doc,
          from + node.nodeSize + math[3].length,
        ),
      );
    }
  }
  if (hasOpenMath(text)) return null;
  // Double delimiters take precedence over the single-tilde subscript extension.
  for (const [delimiter, type, attrs] of [
    ["***", "strong-em", {}],
    ["___", "strong-em", {}],
    ["^", "subsup", { type: "sup" }],
    ["~", "subsup", { type: "sub" }],
    ["==", "backgroundColor", { color: "#ffd40080" }],
  ] as const) {
    const script = delimiter === "^" || delimiter === "~";
    if (!script && !text.endsWith(delimiter)) continue;
    const end = script
      ? text.lastIndexOf(delimiter)
      : text.length - delimiter.length;
    if (
      end < 0 ||
      (script && !/^[\p{L}\p{N}，。,.]*$/u.test(text.slice(end + 1)))
    )
      continue;
    const start = text.lastIndexOf(delimiter, end - delimiter.length);
    const content = text.slice(start + delimiter.length, end);
    if (
      start < 0 ||
      !content ||
      content.trim() !== content ||
      content.includes(delimiter[0]) ||
      escaped(text, start) ||
      text[start - 1] === delimiter[0] ||
      (delimiter === "~" && text[end - 1] === "~")
    )
      continue;
    const from = run.from + start;
    tr.delete(run.from + end, run.from + end + delimiter.length).delete(
      from,
      from + delimiter.length,
    );
    const marks =
      type === "strong-em"
        ? [schema.marks.strong.create(), schema.marks.em.create()]
        : [schema.marks[type].create(nativeObject(view, attrs))];
    for (const mark of marks)
      tr.addMark(from, from + content.length, mark).removeStoredMark(mark.type);
    return tr.setSelection(
      view.state.selection.constructor.create(
        tr.doc,
        cursor.pos - 2 * delimiter.length,
      ),
    );
  }
  const link =
    /(^|[^!\\])\[([^\]\n]+)\]\(([^\s()]+)(?:\s+"([^"\n]*)")?\)$/.exec(text);
  if (link && /^(?:https?:|mailto:|zotero:|#)/i.test(link[3])) {
    const from = run.from + link.index + link[1].length;
    const mark = schema.marks.link.create(
      nativeObject(view, { href: link[3], title: link[4] || null }),
    );
    tr.replaceWith(
      from,
      cursor.pos,
      schema.text(link[2], nativeArray(view, [mark])),
    );
    return tr.setSelection(
      view.state.selection.constructor.create(tr.doc, from + link[2].length),
    );
  }
  return null;
}

export function extendedBlockTransaction(view: any, tr: any): any | null {
  const cursor = tr.selection.$cursor;
  const schema = view.state.schema;
  if (
    !cursor ||
    cursor.parent.type !== schema.nodes.paragraph ||
    cursor.parentOffset !== cursor.parent.content.size
  )
    return null;
  const run = textBeforeCursor(cursor);
  if (run.from !== cursor.start()) return null;
  const text = run.text;
  if (/^(?:-{3,}|\*{3,}|_{3,})$/.test(text))
    return replaceBlock(view, tr, schema.nodes.horizontalRule.create());
  const heading = /^(#{1,6})[ \t]+([\s\S]*)$/.exec(text);
  const list = /^([-+*]|\d{1,9}[.)])[ \t]+([\s\S]*)$/.exec(text);
  const quote = /^(>)[ \t]+([\s\S]*)$/.exec(text);
  const match = heading || list || quote;
  if (!match) return null;
  const prefix = match[0].length - match[2].length;
  const paragraph = cursor.parent.cut(prefix);
  let node: any;
  let depth = 1;
  if (heading)
    node = schema.nodes.heading.create(
      nativeObject(view, { level: heading[1].length }),
      paragraph.content,
    );
  else if (list) {
    const numbered = /^\d/.test(list[1]);
    node = (
      numbered ? schema.nodes.orderedList : schema.nodes.bulletList
    ).create(
      numbered ? nativeObject(view, { order: parseInt(list[1], 10) }) : null,
      schema.nodes.listItem.create(null, paragraph),
    );
    depth = 3;
  } else {
    node = schema.nodes.blockquote.create(null, paragraph);
    depth = 2;
  }
  const from = cursor.before();
  tr.replaceWith(from, cursor.after(), node);
  return tr.setSelection(
    view.state.selection.constructor.create(
      tr.doc,
      from + depth + match[2].length,
    ),
  );
}

export function handleSyntaxEnter(view: any): boolean {
  const { state } = view;
  const cursor = state.selection.$cursor;
  if (!cursor || view.composing) return false;
  const text = cursor.parent.textContent;
  if (cursor.parentOffset !== cursor.parent.content.size) return false;
  if (
    cursor.parent.type === state.schema.nodes.codeBlock &&
    /(?:^|\n)(?:`{3,}|~{3,})$/.test(text)
  ) {
    const from = Math.max(0, text.lastIndexOf("\n"));
    const tr = state.tr.delete(cursor.start() + from, cursor.end());
    const after = tr.mapping.map(cursor.after());
    tr.insert(after, state.schema.nodes.paragraph.create());
    tr.setSelection(state.selection.constructor.create(tr.doc, after + 1));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  if (cursor.parent.type !== state.schema.nodes.paragraph) return false;
  if (text === "$$") {
    view.dispatch(
      replaceBlock(
        view,
        state.tr,
        state.schema.nodes.math_display.create(),
        true,
      ).scrollIntoView(),
    );
    return true;
  }
  if (/^(`{3,}|~{3,})[\w+-]*$/.test(text)) {
    const tr = state.tr;
    const from = cursor.before();
    tr.replaceWith(from, cursor.after(), state.schema.nodes.codeBlock.create());
    tr.setSelection(state.selection.constructor.create(tr.doc, from + 1));
    view.dispatch(tr.scrollIntoView());
    return true;
  }
  // A GFM header and separator form a native, editable table on Enter.
  const cells = (line: string) =>
    line
      .trim()
      .replace(/^\|/, "")
      .replace(/\|$/, "")
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replace(/\\\|/g, "|"));
  const separator = cells(text);
  const before = cursor.before();
  const parent = cursor.node(-1);
  const index = cursor.index(-1);
  if (
    index > 0 &&
    text.includes("|") &&
    separator.every((cell) => /^:?-{3,}:?$/.test(cell))
  ) {
    const previous = parent.child(index - 1);
    const headings = cells(previous.textContent);
    if (
      previous.type === state.schema.nodes.paragraph &&
      headings.length === separator.length
    ) {
      const { schema } = state;
      const row = (header: boolean) =>
        schema.nodes.table_row.create(
          null,
          nativeArray(
            view,
            headings.map((heading) =>
              (header
                ? schema.nodes.table_header
                : schema.nodes.table_cell
              ).create(
                null,
                schema.nodes.paragraph.create(
                  null,
                  header && heading ? schema.text(heading) : null,
                ),
              ),
            ),
          ),
        );
      const header = row(true);
      const node = schema.nodes.table.create(
        null,
        nativeArray(view, [header, row(false)]),
      );
      const from = before - previous.nodeSize;
      const tr = state.tr.replaceWith(from, cursor.after(), node);
      tr.setSelection(
        state.selection.constructor.create(tr.doc, from + header.nodeSize + 4),
      );
      view.dispatch(tr.scrollIntoView());
      return true;
    }
  }
  return false;
}
