import test from "node:test";
import assert from "node:assert/strict";
import {
  READING_FEATURE_KEYS,
  READING_FEATURE_DEFS,
  READING_FEATURE_GROUPS,
  isFeatureEnabled,
  setFeatureEnabled,
  getAllFeatureFlags,
  setAllFeatureFlags,
  applyFeaturePreset,
  getReadingAgentSystem,
  setReadingAgentSystem,
  subscribeFeatureFlags,
  exportPortablePreferences,
  importPortablePreferences,
  featurePrefSubkey,
} from "../src/shared/readingWorkspaceFeatures";

function installMockZoteroPrefs() {
  const store = new Map<string, string | number | boolean>();
  const observers = new Set<(name: string) => void>();
  (globalThis as any).Zotero = {
    Prefs: {
      get(key: string) {
        return store.has(key) ? store.get(key) : undefined;
      },
      set(key: string, value: string | number | boolean) {
        store.set(key, value);
        for (const fn of observers) fn(key);
      },
      registerObserver(_key: string, cb: (name: string) => void) {
        observers.add(cb);
        return cb;
      },
      unregisterObserver(id: any) {
        observers.delete(id);
      },
    },
  };
  return store;
}

test("all 16 feature flags default to true when prefs are unset", () => {
  installMockZoteroPrefs();
  assert.equal(READING_FEATURE_KEYS.length, 16);
  assert.equal(READING_FEATURE_DEFS.length, 16);
  assert.equal(READING_FEATURE_GROUPS.length, 4);

  const flags = getAllFeatureFlags();
  for (const key of READING_FEATURE_KEYS) {
    assert.equal(flags[key], true, `${key} must default to true`);
    assert.equal(
      isFeatureEnabled(key),
      true,
      `${key} isFeatureEnabled default`,
    );
  }
});

test("toggling feature flags notifies subscribers and applies presets", () => {
  const store = installMockZoteroPrefs();
  const seen: boolean[] = [];
  const dispose = subscribeFeatureFlags((flags) => {
    seen.push(flags.skimTriage);
  });

  setFeatureEnabled("skimTriage", false);
  assert.equal(isFeatureEnabled("skimTriage"), false);
  assert.equal(
    store.get(
      `extensions.zotero.llmforzotero.${featurePrefSubkey("skimTriage")}`,
    ),
    false,
  );
  assert.ok(seen.includes(false));

  applyFeaturePreset("core");
  const coreOnly = getAllFeatureFlags();
  for (const def of READING_FEATURE_DEFS) {
    assert.equal(coreOnly[def.key], def.core, `core preset for ${def.key}`);
  }

  applyFeaturePreset("all");
  const allOn = getAllFeatureFlags();
  for (const key of READING_FEATURE_KEYS) {
    assert.equal(allOn[key], true, `all preset restores ${key}`);
  }

  dispose();
});

test("agent runtime selector and portable prefs exclude secrets and roundtrip", () => {
  const store = installMockZoteroPrefs();
  store.set(
    "extensions.zotero.llmforzotero.readingWorkspace.apiKey",
    "SECRET-KEY-999",
  );

  assert.equal(getReadingAgentSystem(), "codex");
  setReadingAgentSystem("antigravity");
  assert.equal(getReadingAgentSystem(), "antigravity");
  setReadingAgentSystem("claude");
  assert.equal(getReadingAgentSystem(), "claude");
  setFeatureEnabled("evidenceMatrix", false);
  store.set(
    "extensions.zotero.llmforzotero.readingWorkspace.pdfPrintBrowserPath",
    "/opt/custom/chrome",
  );

  const exported = exportPortablePreferences();
  assert.equal(exported.features.evidenceMatrix, false);
  assert.equal(exported.settings["readingWorkspace.agentSystem"], "claude");
  assert.equal(
    exported.settings["readingWorkspace.pdfPrintBrowserPath"],
    "/opt/custom/chrome",
  );
  assert.equal(
    "apiKey" in exported.settings ||
      "readingWorkspace.apiKey" in exported.settings,
    false,
    "portable preferences must never include apiKey",
  );

  // Reset store cleanly and import back
  setAllFeatureFlags(true);
  setReadingAgentSystem("codex");
  const summary = importPortablePreferences(exported);
  assert.equal(summary.appliedFeatures, 16);
  assert.ok(summary.appliedSettings >= 2);
  assert.equal(isFeatureEnabled("evidenceMatrix"), false);
  assert.equal(getReadingAgentSystem(), "claude");
});
