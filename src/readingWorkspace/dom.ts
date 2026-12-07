const NS = "http://www.w3.org/1999/xhtml";

export function html<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElementNS(NS, tag) as HTMLElementTagNameMap[K];
  if (text !== undefined) el.textContent = text;
  if (className) el.className = className;
  return el;
}

export function menuDetails(
  doc: Document,
  label: string,
  items: Array<[string, () => void | Promise<void>]>,
  buttonFactory: (
    label: string,
    onClick: () => void | Promise<void>,
  ) => HTMLButtonElement,
): HTMLElement {
  const box = html(doc, "details", undefined, "rw-menu");
  const summary = html(doc, "summary", label);
  const body = html(doc, "div", undefined, "rw-menu-items");
  for (const [text, action] of items) {
    body.append(
      buttonFactory(text, async () => {
        (box as HTMLDetailsElement).open = false;
        await action();
      }),
    );
  }
  box.append(summary, body);
  return box;
}
