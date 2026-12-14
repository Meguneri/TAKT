import hashlib
import lzma
import random

import pytest

from scripts.apk_transfer import compress_apk


def test_apk_transport_preserves_bytes_and_does_not_replace_files(tmp_path):
    data = random.Random(1).randbytes(512 * 1024) * 4
    apk = tmp_path / "signed.apk"
    apk.write_bytes(data)
    destination = tmp_path / "transport.xz"
    digest = hashlib.sha256(data).hexdigest()
    compress_apk(apk, destination, digest)
    assert destination.stat().st_size < len(data) // 2
    assert lzma.decompress(destination.read_bytes(), memlimit=64 << 20) == data
    assert apk.read_bytes() == data
    with pytest.raises(FileExistsError):
        compress_apk(apk, destination, digest)
    with pytest.raises(ValueError, match="SHA-256"):
        compress_apk(apk, tmp_path / "wrong.xz", "0" * 64)
    assert not (tmp_path / "wrong.xz").exists()
