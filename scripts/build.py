from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
import stat
import zipfile

ROOT = Path(__file__).resolve().parents[1]

PACKAGE = json.loads((ROOT / "engine/package.json").read_text(encoding="utf-8"))
VERSION = PACKAGE["version"]
PI_VERSION = "1.10.0"
OUT = ROOT / "dist" / f"NeoPi-{VERSION}.zip"


def main() -> None:
    lock = json.loads((ROOT / "engine/package-lock.json").read_text(encoding="utf-8"))
    installer = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    if any(item["version"] != VERSION for item in (installer, lock, lock["packages"][""])):
        raise SystemExit("NeoPi version mismatch")
    for package in ("pi-coding-agent", "pi-ai", "pi-tui"):
        name = "@earendil-works/" + package
        if any(value != PI_VERSION for value in (PACKAGE["dependencies"][name],
                lock["packages"][""]["dependencies"][name], lock["packages"]["node_modules/" + name]["version"])):
            raise SystemExit("Unexpected Pi version for " + name)
    listed = (ROOT / "scripts/payload.txt").read_text(encoding="utf-8-sig").splitlines()
    expected = [line.strip() for line in listed if line.strip()]
    if expected != sorted(set(expected)):
        raise SystemExit("payload.txt must contain unique sorted paths")
    actual = [p.relative_to(ROOT).as_posix() for p in ROOT.joinpath("engine").rglob("*") if p.is_file()]
    actual += [name for name in ("neopi.mjs", "onboard.mjs", "releases.mjs", "privacy.mjs", "migration.mjs", "compatibility.mjs", "Setup.cmd", "NeoPi.cmd", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "AGENTS.md", "ADMIN.md", "CONNECTORS.md", "POLICIES.md", "GUIDE.md") if (ROOT / name).is_file()]
    actual += [p.relative_to(ROOT).as_posix() for p in (ROOT / "DOC").rglob("*.md") if p.is_file()]
    docs = ['AGENTS.en.md', 'ADMIN.en.md', 'CONNECTORS.en.md', 'GUIDE.en.md', 'POLICIES.en.md', 'README.en.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'SECURITY.md', 'assets/banner.svg', 'assets/logo.svg', 'assets/swarm.gif', 'assets/detail.png', 'assets/tasks.png']
    actual += [name for name in docs if (ROOT / name).is_file()]
    actual.sort()
    if actual != expected:
        raise SystemExit("Payload differs from payload.txt\nMissing: " + repr(sorted(set(expected)-set(actual))) + "\nUnexpected: " + repr(sorted(set(actual)-set(expected))))
    if not (ROOT / "AGENTS.md").is_file():
        raise SystemExit("AGENTS.md is not ready")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(OUT, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for name in expected:
            data = (ROOT / Path(name)).read_bytes()
            info = zipfile.ZipInfo("NeoPi/" + name, (2026, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.create_system = 3
            zf.writestr(info, data, compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
    digest = hashlib.sha256(OUT.read_bytes()).hexdigest()
    OUT.with_suffix(OUT.suffix + ".sha256").write_text(f"{digest}  {OUT.name}\n", encoding="ascii", newline="\n")
    print(f"Built {OUT.name} {digest}")


if __name__ == "__main__":
    main()
