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
