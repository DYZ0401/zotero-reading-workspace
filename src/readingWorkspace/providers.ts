import { config } from "../../package.json";

const PREFIX = `${config.prefsPrefix}.readingWorkspace.`;
export function getSetting(key: string, fallback = ""): string {
  return String(Zotero.Prefs.get(PREFIX + key, true) || fallback);
}
export function setSetting(key: string, value: string): void {
  Zotero.Prefs.set(PREFIX + key, value, true);
}
