#!/usr/bin/env python3
"""Download official, isolated runtime dependencies. Never alters a Zotero profile."""
import hashlib
import json
import platform
import tarfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ROOT / ".runtime"


def request(url):
    return urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "zotero-reading-workspace-setup"}), timeout=120)


def asset(pinned, destination):
    if destination.exists() and hashlib.sha256(destination.read_bytes()).hexdigest() == pinned["sha256"]:
        return dict(pinned)
    with request(pinned["url"]) as stream:
        data = stream.read()
    digest = hashlib.sha256(data).hexdigest()
    if digest != pinned["sha256"]:
        raise RuntimeError("Pinned runtime checksum mismatch")
    partial = destination.with_suffix(destination.suffix + ".part")
    partial.write_bytes(data)
    partial.replace(destination)
    return dict(pinned)


def main():
    if platform.system() != "Linux" or platform.machine() not in ("x86_64", "amd64"):
        raise SystemExit("This setup targets Ubuntu x86_64. Configure a native Pandoc on other platforms.")
    RUNTIME.mkdir(exist_ok=True)
    lock = {}
    pinned = json.loads((ROOT / "reading-runtime.lock.json").read_text())
    archive = RUNTIME / "pandoc.tar.gz"
    lock["pandoc"] = asset(pinned["pandoc"], archive)
    with tarfile.open(archive) as tar:
        tar.extractall(RUNTIME / "pandoc", filter="data")
    binary = next((RUNTIME / "pandoc").rglob("bin/pandoc"))
    lock["pandoc"]["binary"] = str(binary)
    lock["betterNotes"] = asset(pinned["betterNotes"], RUNTIME / "better-notes.xpi")
    (RUNTIME / "runtime-lock.json").write_text(json.dumps(lock, indent=2, ensure_ascii=False))
    print(json.dumps(lock, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
