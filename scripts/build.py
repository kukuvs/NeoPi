from __future__ import annotations

import hashlib
import os
from pathlib import Path
import stat
import zipfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = "2.3.0"
OUT = ROOT / "dist" / f"NeoPi-{VERSION}.zip"


def main() -> None:
    listed = (ROOT / "scripts/payload.txt").read_text(encoding="utf-8-sig").splitlines()
    expected = [line.strip() for line in listed if line.strip()]
    if expected != sorted(set(expected)):
        raise SystemExit("payload.txt must contain unique sorted paths")
    actual = [p.relative_to(ROOT).as_posix() for p in ROOT.joinpath("engine").rglob("*") if p.is_file()]
    actual += [name for name in ("neopi.mjs", "onboard.mjs", "releases.mjs", "privacy.mjs", "migration.mjs", "compatibility.mjs", "Setup.cmd", "NeoPi.cmd", "README.md", "LICENSE", "THIRD_PARTY_NOTICES.md", "AGENTS.md", "ADMIN.md", "CONNECTORS.md", "POLICIES.md") if (ROOT / name).is_file()]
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
