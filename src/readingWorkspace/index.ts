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
function toolbar(event: any): void {
  if (event.reader.__readingWorkspaceTranslation) return;
  const button = html(event.doc, "button", "工作区");
  button.type = "button";
  button.className = "toolbar-button rw-reader-toolbar-btn";
  button.title = "论文阅读与研究笔记工作区";
  button.style.cssText =
    "font:12px/1 system-ui;white-space:nowrap;padding:3px 7px;border:1px solid #a7b6b1;border-radius:4px;background:var(--material-toolbar,var(--material-background,#fff));color:inherit;margin:0 4px;flex-shrink:0;position:relative;z-index:2;";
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
  const row = html(event.doc, "div");
  row.dataset.rwReaderSelectionActions = "true";
  row.setAttribute("role", "toolbar");
  row.setAttribute("aria-label", "论文选文操作");
  row.style.cssText =
    "display:flex;align-items:center;gap:4px;white-space:nowrap;flex-wrap:nowrap";
  row.addEventListener("pointerdown", (event) => event.stopPropagation());
  for (const [label, action] of selectionActions(false)) {
    if (action === "note") {
      const details = html(event.doc, "details"),
        summary = html(event.doc, "summary", "摘录"),
        choices = html(event.doc, "div");
      summary.title = "加入当前笔记";
      summary.style.cssText =
        "cursor:pointer;padding:4px 7px;white-space:nowrap";
      details.style.position = "relative";
      choices.hidden = true;
      choices.style.cssText =
        "position:absolute;top:100%;left:0;z-index:10000;min-width:100px;display:none;flex-direction:column;padding:4px;border:1px solid var(--color-panedivider,#c4ccd1);border-radius:5px;background:var(--material-background,#fff);color:inherit";
      details.addEventListener("toggle", () => {
        choices.hidden = !details.open;
        choices.style.display = details.open ? "flex" : "none";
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
    button.style.cssText = "padding:4px 7px;white-space:nowrap;flex:0 0 auto";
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
