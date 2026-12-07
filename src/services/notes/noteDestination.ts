import { config } from "../../../package.json";
import { resolveParentItemForNoteTarget } from "./noteTarget";

const PREF = `${config.prefsPrefix}.readingWorkspace.noteDestinations`;
const NS = "http://www.w3.org/1999/xhtml";

export interface NoteDestinationScope {
  libraryID: number;
  parentKey?: string;
}
export interface NoteDestinationChoice {
  /** Empty only when the user explicitly clicked New. */
  note?: Zotero.Item;
  remember: boolean;
}
export function noteDestinationScope(item: Zotero.Item): NoteDestinationScope {
  const parent = resolveParentItemForNoteTarget(item);
  return {
    libraryID: item.libraryID,
    parentKey: parent?.isRegularItem() ? parent.key : undefined,
  };
}
function scopeKey(scope: NoteDestinationScope) {
  return JSON.stringify([
    (Zotero.URI as any).getLibraryURI(scope.libraryID),
    scope.parentKey || "",
  ]);
}
function destinations(): Record<string, string> {
  try {
    const value = JSON.parse(String(Zotero.Prefs.get(PREF, true) || "{}"));
    return value && typeof value === "object" && !Array.isArray(value)
      ? value
      : {};
  } catch {
    return {};
  }
}
export function validNoteDestination(
  value: unknown,
  scope: NoteDestinationScope,
): value is Zotero.Item {
  const note = value as Zotero.Item | undefined;
  return (
    !!note &&
    typeof note.isNote === "function" &&
    note.isNote() &&
    !note.deleted &&
    note.libraryID === scope.libraryID &&
    (Zotero.Libraries.get(scope.libraryID) as any)?.editable !== false
  );
}
export function defaultNoteDestination(
  scope: NoteDestinationScope,
): Zotero.Item | undefined {
  const key = destinations()[scopeKey(scope)];
  const note = key
    ? Zotero.Items.getByLibraryAndKey(scope.libraryID, key)
    : undefined;
  return validNoteDestination(note, scope) ? note : undefined;
}
export function setDefaultNoteDestination(
  scope: NoteDestinationScope,
  note?: Zotero.Item,
): void {
  if (note && !validNoteDestination(note, scope))
    throw new Error("这份笔记不可编辑，请重新选择。");
  const values = destinations();
  if (note) values[scopeKey(scope)] = note.key;
  else delete values[scopeKey(scope)];
  Zotero.Prefs.set(PREF, JSON.stringify(values), true);
}
export function noteDestinationTitle(note: Zotero.Item): string {
  return String(
    note.getField("title") ||
      note
        .getNote()
        .replace(/<[^>]*>/g, "")
        .slice(0, 80) ||
      "未命名笔记",
  );
}

/** A cancelled picker never creates or modifies a note. Defaults are portable Zotero keys. */
export async function chooseNoteDestination(input: {
  scope: NoteDestinationScope;
  owner: Document;
  preferred?: Zotero.Item;
  forceChoose?: boolean;
  allowCreate?: boolean;
  anchor?: Element;
}): Promise<NoteDestinationChoice | undefined> {
  const { scope, owner: doc } = input;
  const existing = validNoteDestination(input.preferred, scope)
    ? input.preferred
    : defaultNoteDestination(scope);
  if (existing && !input.forceChoose)
    return { note: existing, remember: false };
  if ((Zotero.Libraries.get(scope.libraryID) as any)?.editable === false)
    throw new Error("当前文库只读，无法保存笔记。");
  const notes = (await Zotero.Items.getAll(scope.libraryID, false, false))
    .filter((item) => validNoteDestination(item, scope))
    .sort(
      (a, b) =>
        Number(b.parentItem?.key === scope.parentKey) -
          Number(a.parentItem?.key === scope.parentKey) ||
        noteDestinationTitle(a).localeCompare(noteDestinationTitle(b), "zh-CN"),
    );
  const win = doc.defaultView!;
  if (win.closed || input.anchor?.isConnected === false) return;
  return new Promise((resolve) => {
    const el = (tag: string, text?: string) => {
      const node = doc.createElementNS(NS, tag) as HTMLElement;
      if (text) node.textContent = text;
      return node;
    };
    const overlay = el("div"),
      dialog = el("section"),
      title = el("h3", "保存到笔记");
    overlay.dataset.rwNoteDestination = "true";
    overlay.style.cssText =
      "position:fixed;inset:0;z-index:2147483646;display:grid;place-items:center;background:rgba(0,0,0,.24);font:13px system-ui";
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    title.id = `rw-note-destination-${Date.now()}`;
    dialog.setAttribute("aria-labelledby", title.id);
    dialog.style.cssText =
      "background:var(--material-background,#fff);color:var(--fill-primary,#222);border:1px solid var(--color-panedivider,#aaa);border-radius:9px;padding:20px;width:min(520px,calc(100vw - 64px));box-shadow:0 12px 48px #0004;display:flex;flex-direction:column;gap:12px";
    title.style.margin = "0";
    const help = el("p", "选择已有笔记，内容会追加到末尾，保留原有文字。");
    help.style.margin = "0";
    const search = el("input") as HTMLInputElement;
    search.type = "search";
    search.placeholder = "搜索笔记";
    search.setAttribute("aria-label", "搜索目标笔记");
    const picker = el("select") as HTMLSelectElement;
    picker.setAttribute("aria-label", "目标笔记");
    picker.size = Math.min(8, Math.max(3, notes.length));
    picker.style.cssText = "min-height:100px;width:100%";
    const defaultLabel = el("label"),
      remember = el("input") as HTMLInputElement;
    remember.type = "checkbox";
    remember.checked = true;
    defaultLabel.append(
      remember,
      doc.createTextNode(
        scope.parentKey ? " 作为本篇论文的默认笔记" : " 作为当前文库的默认笔记",
      ),
    );
    const actions = el("div"),
      save = el("button", "添加到所选笔记") as HTMLButtonElement;
    actions.style.cssText =
      "display:flex;justify-content:flex-end;gap:8px;flex-wrap:wrap";
    const cancel = el("button", "取消") as HTMLButtonElement;
    const previousFocus = doc.activeElement as HTMLElement | null;
    let finished = false;
    let observer: MutationObserver | undefined;
    const done = (value?: NoteDestinationChoice) => {
      if (finished) return;
      finished = true;
      overlay.remove();
      observer?.disconnect();
      win.removeEventListener("unload", unloaded);
      if (!win.closed && previousFocus?.isConnected)
        previousFocus.focus({ preventScroll: true });
      resolve(value);
    };
    const unloaded = () => done();
    const render = () => {
      const selected = picker.value || existing?.key;
      picker.replaceChildren();
      const query = search.value.trim().toLocaleLowerCase();
      for (const note of notes.filter((note) =>
        noteDestinationTitle(note).toLocaleLowerCase().includes(query),
      )) {
        const option = el(
          "option",
          noteDestinationTitle(note),
        ) as HTMLOptionElement;
        option.value = note.key;
        picker.append(option);
      }
      if (
        selected &&
        (Array.from(picker.querySelectorAll("option")) as Element[]).some(
          (option) => option.getAttribute("value") === selected,
        )
      )
        picker.value = selected;
      save.disabled = !picker.value;
    };
    search.addEventListener("input", render);
    picker.addEventListener("change", () => {
      save.disabled = !picker.value;
    });
    save.addEventListener("click", () => {
      const note = Zotero.Items.getByLibraryAndKey(
        scope.libraryID,
        picker.value,
      );
      if (validNoteDestination(note, scope))
        done({ note, remember: remember.checked });
    });
    cancel.addEventListener("click", () => done());
    actions.append(cancel);
    if (input.allowCreate !== false) {
      const create = el("button", "新建笔记并保存") as HTMLButtonElement;
      create.dataset.rwCreateNote = "true";
      create.addEventListener("click", () =>
        done({ remember: remember.checked }),
      );
      actions.append(create);
    }
    actions.append(save);
    dialog.append(title, help, search, picker, defaultLabel, actions);
    overlay.append(dialog);
    overlay.addEventListener("pointerdown", (event) => {
      if (event.target === overlay) done();
    });
    overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        done();
      }
      if (event.key === "Tab") {
        const controls = [
          ...dialog.querySelectorAll("input,select,button"),
        ].filter(
          (node) => !(node as HTMLButtonElement).disabled,
        ) as HTMLElement[];
        const index = controls.indexOf(doc.activeElement as HTMLElement);
        if (
          (event.shiftKey && index === 0) ||
          (!event.shiftKey && index === controls.length - 1)
        ) {
          event.preventDefault();
          controls[event.shiftKey ? controls.length - 1 : 0].focus();
        }
      }
    });
    win.addEventListener("unload", unloaded, { once: true });
    if (input.anchor) {
      observer = new win.MutationObserver(() => {
        if (!input.anchor!.isConnected) done();
      });
      observer.observe(doc.documentElement, { childList: true, subtree: true });
    }
    doc.documentElement.append(overlay);
    render();
    search.focus();
  });
}
