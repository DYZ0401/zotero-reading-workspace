const NS = "http://www.w3.org/1999/xhtml";
const SVG_NS = "http://www.w3.org/2000/svg";

type SvgShape = Readonly<[string, Readonly<Record<string, string>>]>;

export type RwIconName =
  | "close"
  | "translate"
  | "skim"
  | "capture"
  | "symbol"
  | "chat"
  | "note"
  | "more"
  | "search"
  | "bilingual"
  | "toc"
  | "arrowLeft"
  | "arrowRight"
  | "arrowUp"
  | "arrowDown"
  | "book";

const ICON_PATHS: Record<RwIconName, readonly SvgShape[]> = {
  close: [
    ["line", { x1: "4", y1: "4", x2: "12", y2: "12" }],
    ["line", { x1: "12", y1: "4", x2: "4", y2: "12" }],
  ],
  translate: [
    ["path", { d: "M2.5 4h6.5M5.75 2.5V4M3.5 4c.4 2.4 1.8 4.4 3.8 5.5" }],
    ["path", { d: "M7.5 4c-.5 2.2-1.9 4.2-4 5.5" }],
    ["path", { d: "M9 13.5 11.4 7l2.4 6.5M9.8 11.5h3.2" }],
  ],
  skim: [["path", { d: "M9 1.75 3.5 9H8l-1 5.25L12.5 7H8l1-5.25Z" }]],
  capture: [
    ["path", { d: "M2.5 5.5V3.5a1 1 0 0 1 1-1h2" }],
    ["path", { d: "M10.5 2.5h2a1 1 0 0 1 1 1v2" }],
    ["path", { d: "M13.5 10.5v2a1 1 0 0 1-1 1h-2" }],
    ["path", { d: "M5.5 13.5h-2a1 1 0 0 1-1-1v-2" }],
    ["rect", { x: "5.5", y: "5.5", width: "5", height: "5", rx: "0.8" }],
  ],
  symbol: [["path", { d: "M12.5 3.5h-9l4.5 4.5-4.5 4.5h9" }]],
  chat: [
    [
      "path",
      {
        d: "M3 3.5h10a1 1 0 0 1 1 1v6.5a1 1 0 0 1-1 1H6.5L3 14.5v-2.5a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1Z",
      },
    ],
  ],
  note: [
    [
      "path",
      {
        d: "M4 2.5h5.5L12.5 5.5v8a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z",
      },
    ],
    ["path", { d: "M9.5 2.5v3h3" }],
    ["line", { x1: "5.5", y1: "8.5", x2: "10", y2: "8.5" }],
    ["line", { x1: "5.5", y1: "11", x2: "10", y2: "11" }],
  ],
  more: [
    ["circle", { cx: "3.5", cy: "8", r: "1", fill: "currentColor" }],
    ["circle", { cx: "8", cy: "8", r: "1", fill: "currentColor" }],
    ["circle", { cx: "12.5", cy: "8", r: "1", fill: "currentColor" }],
  ],
  search: [
    ["circle", { cx: "7", cy: "7", r: "4.2" }],
    ["line", { x1: "10.2", y1: "10.2", x2: "13.5", y2: "13.5" }],
  ],
  bilingual: [
    ["rect", { x: "2", y: "3", width: "12", height: "10", rx: "1.2" }],
    ["line", { x1: "8", y1: "3", x2: "8", y2: "13" }],
  ],
  toc: [
    ["line", { x1: "5.5", y1: "4.5", x2: "13.5", y2: "4.5" }],
    ["line", { x1: "5.5", y1: "8", x2: "13.5", y2: "8" }],
    ["line", { x1: "5.5", y1: "11.5", x2: "11.5", y2: "11.5" }],
    ["circle", { cx: "3", cy: "4.5", r: "0.7", fill: "currentColor" }],
    ["circle", { cx: "3", cy: "8", r: "0.7", fill: "currentColor" }],
    ["circle", { cx: "3", cy: "11.5", r: "0.7", fill: "currentColor" }],
  ],
  arrowLeft: [["path", { d: "M10 3.5 5.5 8 10 12.5" }]],
  arrowRight: [["path", { d: "M6 3.5 10.5 8 6 12.5" }]],
  arrowUp: [["path", { d: "M3.5 10 8 5.5l4.5 4.5" }]],
  arrowDown: [["path", { d: "M3.5 6 8 10.5 12.5 6" }]],
  book: [
    [
      "path",
      {
        d: "M2.5 3.5h4a1.5 1.5 0 0 1 1.5 1.5v8.5A1.5 1.5 0 0 0 6.5 12h-4V3.5Z",
      },
    ],
    [
      "path",
      {
        d: "M13.5 3.5h-4A1.5 1.5 0 0 0 8 5v8.5A1.5 1.5 0 0 1 9.5 12h4V3.5Z",
      },
    ],
  ],
};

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

/** Create a crisp 16×16 stroke SVG icon that inherits `currentColor` and stays invisible to textContent/AT. */
export function svgIcon(
  doc: Document,
  name: RwIconName,
  size = 13,
): SVGElement {
  const svg = doc.createElementNS(SVG_NS, "svg") as unknown as SVGElement;
  svg.setAttribute("class", "rw-icon");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of ICON_PATHS[name]) {
    const shape = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) shape.setAttribute(k, v);
    svg.appendChild(shape);
  }
  return svg;
}

/** Attach an inline SVG icon + `<span>label</span>` so `el.textContent` stays byte-identical to `label`. */
export function setElementIconLabel<T extends HTMLElement>(
  el: T,
  doc: Document,
  icon: RwIconName,
  label: string,
  size = 13,
): T {
  el.classList.add("rw-btn-icon");
  el.replaceChildren(svgIcon(doc, icon, size), html(doc, "span", label));
  return el;
}

/** Render a crisp icon-only close button with accessible label & tooltip. */
export function setCloseButtonIcon(
  btn: HTMLButtonElement,
  doc: Document,
  ariaLabel = "关闭",
  title?: string,
): HTMLButtonElement {
  btn.classList.add("rw-btn-icon", "rw-panel-close");
  btn.replaceChildren(svgIcon(doc, "close", 13));
  btn.setAttribute("aria-label", ariaLabel);
  if (title !== undefined) btn.title = title;
  return btn;
}

/** Render a compact keyboard shortcut badge (`<kbd class="rw-kbd">`). */
export function kbdHint(doc: Document, keys: string): HTMLElement {
  return html(doc, "kbd", keys, "rw-kbd");
}

/** Render a calm, accessible empty-state block. */
export function emptyState(
  doc: Document,
  opts: {
    icon?: RwIconName;
    title: string;
    description?: string;
    kbd?: string;
    className?: string;
  },
): HTMLElement {
  const cls = ["rw-empty-state", opts.className].filter(Boolean).join(" ");
  const box = html(doc, "div", undefined, cls);
  if (opts.icon) {
    const iconWrap = html(doc, "span", undefined, "rw-empty-state-icon");
    iconWrap.append(svgIcon(doc, opts.icon, 20));
    box.append(iconWrap);
  }
  box.append(html(doc, "div", opts.title, "rw-empty-state-title"));
  if (opts.description) {
    const desc = html(doc, "p", opts.description, "rw-empty-state-desc");
    if (opts.kbd) {
      desc.append(doc.createTextNode(" "), kbdHint(doc, opts.kbd));
    }
    box.append(desc);
  } else if (opts.kbd) {
    box.append(kbdHint(doc, opts.kbd));
  }
  return box;
}

/** Pure translation batch progress percentage (clamped integer 0..100). */
export function computeTranslationProgress(
  done: number,
  total: number,
): number {
  if (!Number.isFinite(done) || !Number.isFinite(total) || total <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((done / total) * 100)));
}

/** Close all open workspace dropdown `<details>` except `except`. */
export function closeSiblingMenus(
  root: ParentNode,
  except?: HTMLDetailsElement,
): void {
  const selector = "details.rw-menu[open], .rw-article-toolbar details[open]";
  for (const open of Array.from(
    root.querySelectorAll(selector),
  ) as HTMLDetailsElement[]) {
    if (open !== except) open.open = false;
  }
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
  summary.setAttribute("aria-label", label);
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
  box.addEventListener("toggle", () => {
    if (!box.open) return;
    const scope = box.closest(".rw-shell") || doc;
    closeSiblingMenus(scope, box as HTMLDetailsElement);
  });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && box.open) {
      e.preventDefault();
      e.stopPropagation();
      box.open = false;
      summary.focus();
    }
  });
  return box;
}

type ZoteroFilePickerLike = {
  init?: (parent: unknown, title: string, mode: number) => void;
  appendFilter?: (title: string, filter: string) => void;
  show?: () => number | Promise<number>;
  open?: (callback: (result: number) => void) => void;
  defaultString?: string;
  defaultExtension?: string;
  file?: string | { path?: string };
  modeOpen?: number;
  modeSave?: number;
  returnOK?: number;
  returnReplace?: number;
};

function createZoteroFilePicker(
  win: Window | null,
): ZoteroFilePickerLike | null {
  const fromGlobal = (
    Zotero as unknown as { FilePicker?: new () => ZoteroFilePickerLike }
  ).FilePicker;
  const fromWin = (
    win as unknown as {
      Zotero?: { FilePicker?: new () => ZoteroFilePickerLike };
    }
  )?.Zotero?.FilePicker;
  let Ctor = fromGlobal || fromWin;
  if (typeof Ctor !== "function") {
    try {
      const mod = (
        globalThis as unknown as {
          ChromeUtils?: { importESModule?: (url: string) => unknown };
        }
      ).ChromeUtils?.importESModule?.(
        "chrome://zotero/content/modules/filePicker.mjs",
      ) as { FilePicker?: new () => ZoteroFilePickerLike } | undefined;
      if (typeof mod?.FilePicker === "function") Ctor = mod.FilePicker;
    } catch {
      /* FilePicker unavailable */
    }
  }
  return typeof Ctor === "function" ? new Ctor() : null;
}

async function showZoteroFilePicker(
  picker: ZoteroFilePickerLike,
): Promise<number> {
  if (typeof picker.show === "function") {
    return Number(await picker.show());
  }
  if (typeof picker.open === "function") {
    return await new Promise<number>((resolve) => picker.open!(resolve));
  }
  return -1;
}

function pickerFilePath(file: string | { path?: string } | undefined): string {
  if (typeof file === "string") return file;
  return typeof file?.path === "string" ? file.path : "";
}

export async function pickSaveFile(
  win: Window | null,
  opts: {
    title: string;
    filterTitle: string;
    filterPattern: string;
    defaultExtension?: string;
    defaultString?: string;
  },
): Promise<{ file: string | { path?: string }; path: string } | null> {
  const fp = createZoteroFilePicker(win);
  if (!fp) return null;
  fp.init?.(win || Zotero.getMainWindow(), opts.title, fp.modeSave ?? 1);
  fp.appendFilter?.(opts.filterTitle, opts.filterPattern);
  if (opts.defaultExtension) fp.defaultExtension = opts.defaultExtension;
  if (opts.defaultString) fp.defaultString = opts.defaultString;
  const rv = await showZoteroFilePicker(fp);
  const ok = rv === (fp.returnOK ?? 0) || rv === (fp.returnReplace ?? 2);
  if (!ok || !fp.file) return null;
  return { file: fp.file, path: pickerFilePath(fp.file) };
}

export async function pickOpenFile(
  win: Window | null,
  opts: {
    title: string;
    filterTitle: string;
    filterPattern: string;
  },
): Promise<{ file: string | { path?: string }; path: string } | null> {
  const fp = createZoteroFilePicker(win);
  if (!fp) return null;
  fp.init?.(win || Zotero.getMainWindow(), opts.title, fp.modeOpen ?? 0);
  fp.appendFilter?.(opts.filterTitle, opts.filterPattern);
  const rv = await showZoteroFilePicker(fp);
  if (rv !== (fp.returnOK ?? 0) || !fp.file) return null;
  return { file: fp.file, path: pickerFilePath(fp.file) };
}
