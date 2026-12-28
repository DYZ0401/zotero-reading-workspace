import { config, version } from "../../package.json";
import { ReadingWorkspace, html } from "./workspace";
import { writeJSON } from "./store";
import { getCodexRuntimeModelPref } from "./host/agentHost";
import { resolveCodexNativeRuntimeCwd } from "./host/panelHost";
import {
  applyFeaturePreset,
  getAllFeatureFlags,
  getReadingAgentSystem,
  setFeatureEnabled,
  setReadingAgentSystem,
} from "./featureFlags";
import { selectionActions } from "./selectionActions";
import { subscribeReaderSelection } from "./host/noteHost";
import { disposeReferenceLibraryCache } from "./referenceParser";
import {
  getReaderIframe,
  getReaderInitPromise,
  isReaderAlive,
  probeZoteroCapabilities,
} from "./zoteroInternals";

const workspaces = new Map<any, ReadingWorkspace>();
const toolbarButtons = new Map<any, HTMLButtonElement>();
const windows = new Map<Window, () => void>();
let registered = false;
let unsubscribeSelection: (() => void) | undefined;

async function pdfAttachment(item: Zotero.Item): Promise<Zotero.Item> {
  const attachment = item.isAttachment()
    ? item
    : await item.getBestAttachment();
  if (
    !attachment ||
    !attachment.isAttachment() ||
    attachment.attachmentContentType !== "application/pdf"
  )
    throw new Error("请先选择一篇带本地 PDF 附件的论文。");
  return attachment;
}
export async function openReadingWorkspace(
  item?: Zotero.Item,
  openInWindow = false,
): Promise<ReadingWorkspace> {
  const selected =
    item || (Zotero.getActiveZoteroPane() as any)?.getSelectedItems?.()?.[0];
  if (!selected) throw new Error("请先选择论文或打开原 PDF。");
  const attachment = await pdfAttachment(selected);
  const reader = await Zotero.Reader.open(attachment.id, undefined, {
    openInWindow,
  } as any);
  if (!reader) throw new Error("无法打开 Zotero 原生 PDF 阅读器。");
  // A cached article can load before the new native Reader exists. Await its
  // lifecycle before attaching selection hooks or mounting dependent panes.
  await getReaderInitPromise(reader);
  return mount(reader, attachment);
}
function mount(reader: any, attachment?: Zotero.Item): ReadingWorkspace {
  const existing = workspaces.get(reader);
  if (existing) return existing;
  const source = attachment || Zotero.Items.get(reader.itemID);
  if (!source) throw new Error("当前阅读器没有 PDF 附件。");
  const workspace = new ReadingWorkspace(reader, source, () => {
    workspaces.delete(reader);
    const btn = toolbarButtons.get(reader);
    if (btn?.isConnected) btn.hidden = false;
  });
  workspaces.set(reader, workspace);
  const btn = toolbarButtons.get(reader);
  if (btn?.isConnected) btn.hidden = true;
  return workspace;
}
function ensureReaderIframeStyle(doc: Document): void {
  if (doc.getElementById("rw-reader-iframe-style")) return;
  const style = html(doc, "style");
  style.id = "rw-reader-iframe-style";
  style.textContent = `
button.toolbar-button.rw-reader-toolbar-btn {
  width: auto !important;
  min-width: max-content !important;
  max-width: none !important;
  height: 24px !important;
  box-sizing: border-box !important;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 0 9px !important;
  margin: 0 4px;
  font: 500 12px/1 system-ui, -apple-system, sans-serif;
  letter-spacing: 0.01em;
  white-space: nowrap;
  border: 1px solid var(--color-panedivider, var(--color-border, #c4ccd1));
  border-radius: 6px;
  background: var(--material-button, var(--material-background, transparent));
  color: var(--fill-primary, inherit);
  box-shadow: 0 1px 1px rgba(15, 23, 42, 0.06);
  cursor: pointer;
  flex-shrink: 0;
  position: relative;
  z-index: 2;
  transition: background-color 140ms ease, border-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
  -moz-window-dragging: no-drag;
}
button.toolbar-button.rw-reader-toolbar-btn[hidden] {
  display: none !important;
}
button.toolbar-button.rw-reader-toolbar-btn:hover {
  background: var(--material-button-hover, var(--fill-quinary, rgba(15, 23, 42, 0.06)));
  border-color: var(--color-accent, #276b64);
  color: var(--color-accent, #276b64);
}
button.toolbar-button.rw-reader-toolbar-btn:active {
  background: var(--fill-quarternary, rgba(15, 23, 42, 0.12));
  box-shadow: none;
}
button.toolbar-button.rw-reader-toolbar-btn:focus-visible {
  outline: 2px solid var(--color-accent, var(--accent-blue, #2563eb));
  outline-offset: 1px;
}
button.toolbar-button.rw-reader-toolbar-btn svg {
  flex: none;
  display: block;
  pointer-events: none;
}
[data-rw-reader-selection-actions="true"] {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
  width: 100%;
  box-sizing: border-box;
  padding-top: 4px;
  margin-top: 2px;
  border-top: 1px solid var(--color-panedivider, var(--color-border, #d8e0e8));
}
[data-rw-reader-selection-actions="true"] button,
[data-rw-reader-selection-actions="true"] summary {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  font: 500 11.5px/1.3 system-ui, -apple-system, sans-serif;
  padding: 3px 7px;
  border: 1px solid var(--color-panedivider, var(--color-border, #cbd5e1));
  border-radius: 5px;
  background: var(--material-button, var(--material-background, transparent));
  color: var(--fill-primary, inherit);
  white-space: nowrap;
  cursor: pointer;
  flex: 0 0 auto;
  user-select: none;
  list-style: none;
  transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
}
[data-rw-reader-selection-actions="true"] summary::-webkit-details-marker {
  display: none;
}
[data-rw-reader-selection-actions="true"] summary::after {
  content: "";
  width: 4px;
  height: 4px;
  border-right: 1.4px solid currentColor;
  border-bottom: 1.4px solid currentColor;
  transform: translateY(-1px) rotate(45deg);
  opacity: 0.7;
  transition: transform 140ms ease;
}
[data-rw-reader-selection-actions="true"] details[open] > summary::after {
  transform: translateY(1px) rotate(-135deg);
}
[data-rw-reader-selection-actions="true"] button:hover,
[data-rw-reader-selection-actions="true"] summary:hover {
  background: var(--material-button-hover, var(--fill-quinary, rgba(15, 23, 42, 0.07)));
  border-color: var(--color-accent, #276b64);
}
[data-rw-reader-selection-actions="true"] button:focus-visible,
[data-rw-reader-selection-actions="true"] summary:focus-visible {
  outline: 2px solid var(--color-accent, var(--accent-blue, #2563eb));
  outline-offset: 1px;
}
[data-rw-reader-selection-actions="true"] details {
  position: relative;
}
[data-rw-reader-selection-actions="true"] .rw-reader-excerpt-choices {
  position: absolute;
  top: calc(100% + 4px);
  left: 0;
  z-index: 10000;
  min-width: 104px;
  display: none;
  flex-direction: column;
  gap: 2px;
  padding: 4px;
  border: 1px solid var(--color-panedivider, var(--color-border, #c4ccd1));
  border-radius: 7px;
  background: var(--material-sidepane, var(--material-background, #fff));
  color: var(--fill-primary, inherit);
  box-shadow: 0 8px 22px rgba(15, 23, 42, 0.18);
}
[data-rw-reader-selection-actions="true"] .rw-reader-excerpt-choices button {
  justify-content: flex-start;
  border-color: transparent;
  background: transparent;
  padding: 5px 8px;
}
[data-rw-reader-selection-actions="true"] .rw-reader-excerpt-choices button:hover {
  background: var(--material-button-hover, var(--fill-quinary, rgba(15, 23, 42, 0.07)));
  border-color: transparent;
}
[data-rw-reader-selection-actions="true"] details[open] > .rw-reader-excerpt-choices {
  display: flex;
}
@media (prefers-reduced-motion: reduce) {
  button.toolbar-button.rw-reader-toolbar-btn,
  [data-rw-reader-selection-actions="true"] button,
  [data-rw-reader-selection-actions="true"] summary,
  [data-rw-reader-selection-actions="true"] summary::after {
    transition: none;
  }
}
`;
  (doc.head || doc.documentElement).append(style);
}
function toolbar(event: any): void {
  if (event.reader.__readingWorkspaceTranslation) return;
  ensureReaderIframeStyle(event.doc);
  const button = html(event.doc, "button");
  button.type = "button";
  button.className = "toolbar-button rw-reader-toolbar-btn";
  button.title = "论文阅读与研究笔记工作区";
  const icon = event.doc.createElementNS(
    "http://www.w3.org/2000/svg",
    "svg",
  ) as SVGElement;
  icon.setAttribute("viewBox", "0 0 16 16");
  icon.setAttribute("width", "13");
  icon.setAttribute("height", "13");
  icon.setAttribute("fill", "none");
  icon.setAttribute("stroke", "currentColor");
  icon.setAttribute("stroke-width", "1.4");
  icon.setAttribute("aria-hidden", "true");
  const rect = event.doc.createElementNS("http://www.w3.org/2000/svg", "rect");
  rect.setAttribute("x", "1.5");
  rect.setAttribute("y", "2.5");
  rect.setAttribute("width", "13");
  rect.setAttribute("height", "11");
  rect.setAttribute("rx", "2");
  const divider = event.doc.createElementNS(
    "http://www.w3.org/2000/svg",
    "line",
  );
  divider.setAttribute("x1", "8");
  divider.setAttribute("y1", "2.5");
  divider.setAttribute("x2", "8");
  divider.setAttribute("y2", "13.5");
  icon.append(rect, divider);
  button.append(icon, html(event.doc, "span", "工作区"));
  button.style.cssText =
    "width:auto;min-width:max-content;max-width:none;height:24px;box-sizing:border-box;padding:0 9px;margin:0 4px;white-space:nowrap;flex-shrink:0;";
  button.hidden = workspaces.has(event.reader);
  toolbarButtons.set(event.reader, button);
  button.addEventListener("click", () => {
    try {
      const existing = workspaces.get(event.reader);
      if (existing) existing.dispose();
      else mount(event.reader);
    } catch (e) {
      Zotero.logError(e as Error);
    }
  });
  event.append(button);
}
function selection(event: any): boolean {
  // A read-only layout PDF retains native copy, without a second chat entry.
  if (event.reader.__readingWorkspaceTranslation) return true;
  const annotation = event.params?.annotation;
  if (!annotation?.text) return false;
  const opened = workspaces.get(event.reader);
  if (!opened) return false;
  // React can deliver a popup render after its selection was cleared/replaced.
  // It must not revive an old native range or start another follower jump.
  if (!opened.adapter.isCurrentSelection(annotation)) {
    event.__readingWorkspaceStaleSelection = true;
    return true;
  }
  // A translation has already selected this source sentence/group. Preserve
  // its originating DOM range and leave native annotation controls available.
  if (opened.adapter.isLinkedSelection(annotation)) return true;
  void opened
    .acceptSelection(annotation, "select")
    .catch((error) => Zotero.logError(error));
  ensureReaderIframeStyle(event.doc);
  const row = html(event.doc, "div");
  row.dataset.rwReaderSelectionActions = "true";
  row.setAttribute("role", "toolbar");
  row.setAttribute("aria-label", "论文选文操作");
  row.addEventListener("pointerdown", (event) => event.stopPropagation());
  for (const [label, action] of selectionActions(false)) {
    if (action === "note") {
      const details = html(event.doc, "details"),
        summary = html(event.doc, "summary", "摘录"),
        choices = html(
          event.doc,
          "div",
          undefined,
          "rw-reader-excerpt-choices",
        );
      summary.title = "加入当前笔记";
      choices.hidden = true;
      details.addEventListener("toggle", () => {
        choices.hidden = !details.open;
      });
      for (const [text, kind] of [
        ["仅原文", "note"],
        ["双语摘录", "bilingual"],
      ]) {
        const button = html(event.doc, "button", text);
        button.type = "button";
        button.title = text;
        button.addEventListener("mousedown", (event) => event.preventDefault());
        button.addEventListener("click", () => {
          details.open = false;
          void mount(event.reader)
            .acceptSelection(annotation, kind)
            .catch((error) => Zotero.logError(error));
        });
        choices.append(button);
      }
      details.append(summary, choices);
      row.append(details);
      continue;
    }
    const button = html(event.doc, "button", label);
    button.type = "button";
    button.title = label;
    button.addEventListener("mousedown", (event) => event.preventDefault());
    button.addEventListener("click", () => {
      try {
        const owner = mount(event.reader);
        const result = owner?.acceptSelection(annotation, action);
        void result?.catch((error) => Zotero.logError(error));
      } catch (error) {
        Zotero.logError(error as Error);
      }
    });
    row.append(button);
  }
  // The managed tracker reuses this row for its existing dismissal cleanup.
  event.__readingWorkspaceSelectionRow = row;
  event.append(row);
  return true;
}
function registerReader(): void {
  if (registered) return;
  registered = true;
  void disableBackgroundUpdates();
  Zotero.Reader.registerEventListener("renderToolbar", toolbar, config.addonID);
  unsubscribeSelection = subscribeReaderSelection(selection);
}
async function disableBackgroundUpdates(): Promise<void> {
  try {
    const manager = (globalThis as any).ChromeUtils.importESModule(
      "resource://gre/modules/AddonManager.sys.mjs",
    ).AddonManager;
    const installed = await manager.getAddonByID(config.addonID);
    if (installed)
      installed.applyBackgroundUpdates = manager.AUTOUPDATE_DISABLE;
  } catch (error) {
    Zotero.debug(
      `Reading workspace: local update policy unavailable: ${String(error)}`,
    );
  }
}
export function registerReadingWorkspaceWindow(win: Window): void {
  registerReader();
  if (windows.has(win)) return;
  const doc = win.document;
  const menus: Element[] = [];
  const command = async (separate = false) => {
    try {
      await openReadingWorkspace(undefined, separate);
    } catch (e) {
      Zotero.alert(
        win,
        "论文阅读工作区",
        e instanceof Error ? e.message : String(e),
      );
    }
  };
  for (const id of ["menu_ToolsPopup", "zotero-itemmenu"]) {
    const popup = doc.getElementById(id);
    if (!popup) continue;
    for (const separate of [false, true]) {
      const menu = (doc as any).createXULElement("menuitem") as Element;
      menu.setAttribute(
        "label",
        separate ? "在独立窗口打开论文阅读工作区" : "打开论文阅读工作区",
      );
      menu.setAttribute(
        "data-reading-workspace-command",
        separate ? "window" : "tab",
      );
      menu.addEventListener("command", () => void command(separate));
      popup.append(menu);
      menus.push(menu);
    }
  }
  const unload = () => {
    for (const [reader, workspace] of workspaces)
      if (getReaderIframe(reader)?.ownerDocument === doc) workspace.dispose();
    windows.get(win)?.();
    windows.delete(win);
  };
  win.addEventListener("unload", unload, { once: true });
  const timer = win.setInterval(() => {
    for (const [reader, workspace] of workspaces)
      if (!isReaderAlive(reader)) workspace.dispose();
  }, 3000);
  windows.set(win, () => {
    menus.forEach((m) => m.remove());
    win.clearInterval(timer);
    win.removeEventListener("unload", unload);
    doc.getElementById("reading-workspace-style")?.remove();
  });
  void writeJSON("installation-status.json", {
    version,
    startedAt: new Date().toISOString(),
    nativeReaderRegistered: registered,
    libraryMenusInstalled: menus.length,
    codexConfigured: Boolean(
      Zotero.Prefs.get(`${config.prefsPrefix}.codexAppServerPath`, true),
    ),
    mineruCacheSync: Boolean(
      Zotero.Prefs.get(`${config.prefsPrefix}.mineruSyncEnabled`, true),
    ),
    capabilities: probeZoteroCapabilities(),
  }).catch((error) => Zotero.logError(error));
}
export function disposeReadingWorkspace(): void {
  for (const workspace of [...workspaces.values()]) workspace.dispose();
  workspaces.clear();
  const seenDocs = new Set<Document>();
  for (const btn of toolbarButtons.values()) {
    if (btn?.ownerDocument) seenDocs.add(btn.ownerDocument);
  }
  for (const doc of seenDocs) {
    doc.getElementById("rw-reader-iframe-style")?.remove();
  }
  toolbarButtons.clear();
  for (const dispose of windows.values()) dispose();
  windows.clear();
  disposeReferenceLibraryCache();
  if (registered) {
    Zotero.Reader.unregisterEventListener("renderToolbar", toolbar);
    unsubscribeSelection?.();
    unsubscribeSelection = undefined;
  }
  registered = false;
}
export function getReadingWorkspaceAPI() {
  return {
    open: openReadingWorkspace,
    askCodex: async (attachment: Zotero.Item, question: string) =>
      (await openReadingWorkspace(attachment)).askInSidebar(question),
    get: (reader: any) => workspaces.get(reader),
    getAIDefaults: () => ({
      projectRoot: resolveCodexNativeRuntimeCwd(),
      model: getCodexRuntimeModelPref(),
    }),
    getFeatureFlags: getAllFeatureFlags,
    setFeatureEnabled,
    applyFeaturePreset,
    getAgentSystem: getReadingAgentSystem,
    setAgentSystem: setReadingAgentSystem,
    closeAll: disposeReadingWorkspace,
  };
}
