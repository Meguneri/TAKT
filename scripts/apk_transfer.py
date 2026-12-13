"""Lossless, temporary transport for already signed universal Android packages."""

import hashlib
import lzma
from pathlib import Path
import shutil
import sys


def compress_apk(source: Path, destination: Path, expected: str) -> None:
    # One dictionary spans shared resources across consecutive native libraries.
    filters = [{"id": lzma.FILTER_LZMA2, "preset": 0, "dict_size": 48 << 20}]
    with source.open("rb") as apk, destination.open("xb") as output:
        try:
            with lzma.open(output, "wb", filters=filters) as compressed:
                shutil.copyfileobj(apk, compressed, 1 << 20)
            output.close()
            with lzma.open(destination, "rb") as restored:
                if hashlib.file_digest(restored, "sha256").hexdigest() != expected:
                    raise ValueError("Restored APK SHA-256 mismatch")
        except Exception:
            output.close()
            destination.unlink(missing_ok=True)
            raise


if __name__ == "__main__":
    compress_apk(Path(sys.argv[1]), Path(sys.argv[2]), sys.argv[3])
