#!/usr/bin/env python3
"""Install or roll back an accepted local XPI with Zotero closed. Ubuntu only."""
import argparse
import fcntl
import hashlib
import json
import os
import re
import shutil
import sqlite3
import time
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ADDON = "zotero-llm@github.com.yilewang"
PREFIX = "extensions.zotero.llmforzotero."


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".reading-tmp")
    temporary.write_bytes(data)
    os.replace(temporary, path)


def pref_values(text):
    values = {}
    for match in re.finditer(r'^user_pref\(("(?:[^"\\]|\\.)*"), (.*)\);$', text, re.M):
        try:
            values[json.loads(match[1])] = json.loads(match[2])
        except ValueError:
            pass
    return values


def set_prefs(path, values):
    text = path.read_text() if path.exists() else ""
    for key, value in values.items():
        pattern = r'^user_pref\(' + re.escape(json.dumps(key)) + r', .*\);\n?'
        text = re.sub(pattern, "", text, flags=re.M)
        if value is not None:
            text += "\nuser_pref(" + json.dumps(key) + ", " + json.dumps(value, ensure_ascii=False) + ");\n"
    atomic(path, text.encode())


def locked_profile(profile):
    # Mozilla uses a POSIX record lock on this exact file. Never remove a lock.
    profile.mkdir(parents=True, exist_ok=True)
    handle = (profile / ".parentlock").open("a+")
    try:
        fcntl.lockf(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except OSError:
        handle.close()
        raise SystemExit("Zotero is still running in this profile. Close it before installing.")
    return handle


def install(args):
    profile, data = args.profile.resolve(), args.data.resolve()
    xpi, pandoc = args.xpi.resolve(), args.pandoc.resolve()
    with zipfile.ZipFile(xpi) as archive:
        manifest = json.loads(archive.read("manifest.json"))
    if manifest.get("applications", {}).get("zotero", {}).get("id") != ADDON:
        raise SystemExit("Unexpected add-on identity; original settings must be retained.")
    if "-reading." not in manifest["version"]:
        raise SystemExit("This installer accepts only the local reading-workspace build.")
    if not pandoc.is_file() or not args.codex.is_file():
        raise SystemExit("Pandoc or the locally installed Codex binary is missing.")
    with locked_profile(profile):
        if args.check:
            print(json.dumps({"ready": True, "version": manifest["version"], "sha256": digest(xpi)}))
            return
        backup = ROOT / ".runtime" / "installation-backups" / time.strftime("%Y%m%d-%H%M%S")
        backup.mkdir(parents=True, mode=0o700)
        target = profile / "extensions" / (ADDON + ".xpi")
        files = [target, profile / "prefs.js", profile / "extensions.json", profile / "addonStartup.json.lz4"]
        for source in files:
            if source.is_file():
                shutil.copy2(source, backup / source.name)
                (backup / source.name).chmod(0o600)
        database = data / "zotero.sqlite"
        if database.is_file():
            with sqlite3.connect(database.as_uri() + "?mode=ro", uri=True) as source:
                with sqlite3.connect(backup / "zotero.sqlite") as destination:
                    source.backup(destination)
                    if destination.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                        raise RuntimeError("The library backup did not pass its integrity check.")
            (backup / "zotero.sqlite").chmod(0o600)
        runtime = profile / "reading-workspace" / "runtime" / "pandoc"
        runtime.parent.mkdir(parents=True, exist_ok=True)
        if not runtime.exists() or digest(runtime) != digest(pandoc):
            temporary = runtime.with_suffix(".tmp")
            shutil.copy2(pandoc, temporary)
            temporary.chmod(0o755)
            os.replace(temporary, runtime)
        values = {
            PREFIX + "readingWorkspace.pandocPath": str(runtime),
            PREFIX + "readingWorkspace.pythonPath": "/usr/bin/python3",
            PREFIX + "readingWorkspace.skillsRoot": str(Path.home() / ".agents" / "skills"),
            PREFIX + "readingWorkspace.readingWorkflowPath": str(Path.home() / ".agents" / "skills" / "research-vault-paper-reading-workflow" / "SKILL.md"),
            PREFIX + "readingWorkspace.analyticalWriterPath": str(Path.home() / ".agents" / "skills" / "zotero-analytical-writer" / "SKILL.md"),
            PREFIX + "codexAppServerPath": str(args.codex.resolve()),
            PREFIX + "enableCodexAppServerMode": True,
            PREFIX + "mineruSyncEnabled": False,
            # Gecko normally skips profile-directory scans. Trigger its normal
            # one-time rescan; Gecko immediately restores the actual build ID.
            "extensions.lastAppBuildId": "",
        }
        if args.vault_root:
            values[PREFIX + "readingWorkspace.vaultRoot"] = str(args.vault_root.resolve())
        if args.agent_project_root:
            if not args.agent_project_root.is_dir():
                raise SystemExit("The default Agent project directory does not exist.")
            values[PREFIX + "readingWorkspace.agentProjectRoot"] = str(args.agent_project_root.resolve())
        if args.word_reference_key:
            if not re.fullmatch(r"[A-Z0-9]{8}", args.word_reference_key):
                raise SystemExit("Word reference must be a valid Zotero attachment key.")
            values[PREFIX + "readingWorkspace.wordReferenceKey"] = args.word_reference_key
        existing = pref_values((profile / "prefs.js").read_text()) if (profile / "prefs.js").exists() else {}
        receipt = {
            "profile": str(profile), "data": str(data), "version": manifest["version"],
            "installedSha256": digest(xpi), "backup": str(backup),
            "previousPrefs": {key: existing.get(key) for key in values},
            "installedPrefs": values, "originalAddon": target.exists(),
        }
        receipt_path = backup / "installation.json"
        receipt_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2))
        receipt_path.chmod(0o600)
        set_prefs(profile / "prefs.js", values)
        atomic(target, xpi.read_bytes())
        print(json.dumps({"installed": True, "version": manifest["version"], "receipt": str(receipt_path)}, ensure_ascii=False))


def rollback(path):
    receipt = json.loads(path.read_text())
    profile, backup = Path(receipt["profile"]), Path(receipt["backup"])
    target = profile / "extensions" / (ADDON + ".xpi")
    with locked_profile(profile):
        if target.exists() and digest(target) != receipt["installedSha256"]:
            raise SystemExit("The installed add-on changed after this receipt. Refusing to overwrite another version.")
        if receipt["originalAddon"]:
            atomic(target, (backup / target.name).read_bytes())
        else:
            target.unlink(missing_ok=True)
        current = pref_values((profile / "prefs.js").read_text())
        # Preserve any setting the user changed since this installation.
        restore = {key: value for key, value in receipt["previousPrefs"].items()
                   if current.get(key) == receipt["installedPrefs"].get(key)}
        set_prefs(profile / "prefs.js", restore)
        set_prefs(profile / "prefs.js", {"extensions.lastAppBuildId": ""})
        print(json.dumps({"rolledBack": True, "libraryRestored": False, "notesAndAttachmentsRetained": True}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rollback", type=Path)
    parser.add_argument("--profile", type=Path)
    parser.add_argument("--data", type=Path)
    parser.add_argument("--xpi", type=Path)
    parser.add_argument("--pandoc", type=Path)
    parser.add_argument("--vault-root", type=Path)
    parser.add_argument("--agent-project-root", type=Path)
    parser.add_argument("--word-reference-key")
    parser.add_argument("--codex", type=Path, default=Path("/usr/lib/chatgpt/resources/codex"))
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    if args.rollback:
        rollback(args.rollback)
    elif all((args.profile, args.data, args.xpi, args.pandoc)):
        install(args)
    else:
        parser.error("--profile, --data, --xpi and --pandoc are required for installation")
