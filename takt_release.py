"""Content-based release identity shared by every process in a deployment."""

import hashlib
from pathlib import Path


def compute_release(root: Path) -> str:
    # Docker can reuse an unchanged app.py COPY layer after frontend-only edits.
    # Hash the shipped code and assets, never mtimes, Git metadata or user data.
    files = [*root.glob("*.py"), root / "requirements.txt"]
    for directory in ("templates", "static"):
        files.extend((root / directory).rglob("*"))
    digest = hashlib.sha256()
    for path in sorted(files, key=lambda item: item.relative_to(root).as_posix()):
        relative = path.relative_to(root)
        if not path.is_file() or any(part.startswith(".") or part == "__pycache__" for part in relative.parts):
            continue
        content = hashlib.sha256()
        with path.open("rb") as source:
            for chunk in iter(lambda: source.read(128 * 1024), b""):
                content.update(chunk)
        digest.update(relative.as_posix().encode("utf-8") + b"\0")
        digest.update(content.digest())
    return f"sha256-{digest.hexdigest()}"
