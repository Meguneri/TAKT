"""Build the server-only common-password validator from two pinned library wheels."""
import argparse
import ast
import gzip
import hashlib
import zipfile
from pathlib import Path

WHEELS = {
    'django-5.2.20-py3-none-any.whl': '3b06f7a4843dea6bc14e33daf2044a40dc6df8c2105765ea03a29c64b61be0e0',
    'zxcvbn-4.5.0-py2.py3-none-any.whl': '2b6eed621612ce6d65e6e4c7455b966acee87d0280e257956b1f06ccc66bd5ff',
}


def build(directory, output):
    entries = {}
    output.mkdir(exist_ok=True)
    for bit, (name, expected) in enumerate(WHEELS.items()):
        path = directory / name
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError('Unexpected library archive ' + name)
        with zipfile.ZipFile(path) as wheel:
            if name.startswith('django-'):
                data = wheel.read('django/contrib/auth/common-passwords.txt.gz')
                values = gzip.decompress(data).decode().splitlines()
                license_path = 'django-5.2.20.dist-info/licenses/LICENSE'
            else:
                # Only the password field of the strength checker, no names or ordinary words.
                expression = ast.parse(wheel.read('zxcvbn/frequency_lists.py')).body[0].value
                index = [key.value for key in expression.keys].index('passwords')
                values = ast.literal_eval(expression.values[index].func.value).split(',')
                license_path = 'zxcvbn-4.5.0.dist-info/LICENSE.txt'
            (output / (name.split('-')[0] + '-LICENSE.txt')).write_bytes(wheel.read(license_path))
            for value in values:
                # Exact UTF-8 only, using the monitor's existing range lookup representation.
                # Shorter strings cannot be Takt passwords.
                if len(value) >= 8:
                    ident = hashlib.sha1(value.encode(), usedforsecurity=False).digest()
                    entries[ident] = entries.get(ident, 0) | (1 << bit)
    result = b''.join(ident + bytes([flags]) for ident, flags in sorted(entries.items()))
    (output / 'common.dat').write_bytes(result)
    print('Records', len(entries), 'SHA256', hashlib.sha256(result).hexdigest())


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('wheels', type=Path)
    parser.add_argument('--output', type=Path, default=Path(__file__).resolve().parents[1] / 'password-screen')
    args = parser.parse_args()
    build(args.wheels, args.output)
