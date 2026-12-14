"""Content-based release identity shared by every process in a deployment."""

import hashlib
import re
from functools import lru_cache
from pathlib import Path


@lru_cache(maxsize=1)
def client_assets(root: Path) -> tuple[str, dict[str, tuple[bytes, str]]]:
    """Prepare classic scripts once per release, using the same groups as the native build."""
    assets = {}
    seen = set()
    source = (root / 'templates/messenger.html').read_text(encoding='utf-8')
    script = re.compile(r"""<script defer src="\{\{ url_for\('static', filename='(js/[a-z0-9-]+\.js)'\) \}\}\?v=__RELEASE_VERSION__"></script>""")

    def pack(group: re.Match) -> str:
        filename = f'js/bundle-{group[1]}.js'
        lines = [script.fullmatch(line.strip()) for line in group[2].strip().splitlines()]
        if not lines or not all(lines) or filename in assets:
            raise ValueError(f'Invalid client group: {filename}')
        paths = []
        for line in lines:
            if line[1] in seen:
                raise ValueError(f'Repeated client module: {line[1]}')
            seen.add(line[1])
            paths.append(root / 'static' / line[1])
        data = b'\n;\n'.join(path.read_bytes() for path in paths)
        digest = hashlib.sha256(data).hexdigest()
        assets[filename] = (data, digest)
        return """<script defer src="{{ url_for('static', filename='%s') }}?v=%s"></script>""" % (filename, digest)

    page = re.sub(r'<!-- takt-bundle:([a-z0-9-]+) -->(.*?)<!-- /takt-bundle -->', pack, source, flags=re.S)
    if not assets or 'takt-bundle:' in page:
        raise ValueError('Missing client script groups')
    return page, assets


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
