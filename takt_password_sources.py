"""Additional signals for Takt passwords. No network requests without explicit opt-in."""
import bisect
import hashlib
import hmac
import json
import re
import time
from functools import lru_cache
from pathlib import Path

import requests

SCREEN = Path(__file__).with_name('password-screen') / 'common.dat'
SCREEN_DIGEST = 'cb95e596c54acecf22fb102f3f6f8541da11e4734c2b2049edf54ef71ad47e33'
WIDTH = 21
XON_URL = 'https://passwords.xposedornot.com/api/v1/pass/anon/'


@lru_cache(maxsize=1)
def _screen():
    data = SCREEN.read_bytes()
    if len(data) % WIDTH or hashlib.sha256(data).hexdigest() != SCREEN_DIGEST:
        raise ValueError('Common password index unavailable')
    return data


def common_sources(prefix, matches):
    """Look up a single anonymous range without storing a user's digest."""
    try:
        data = _screen()
    except (OSError, ValueError):
        return None
    start = bisect.bisect_left(range(len(data) // WIDTH), bytes.fromhex(prefix + '0'),
                               key=lambda i: data[i * WIDTH:i * WIDTH + 3])
    for offset in range(start * WIDTH, len(data), WIDTH):
        candidate = data[offset:offset + 20].hex().upper()
        if not candidate.startswith(prefix):
            break
        if matches(candidate):
            bits = data[offset + 20]
            return [name for bit, name in enumerate(('Django', 'zxcvbn')) if bits & (1 << bit)]
    return []


def common_password(password):
    digest = hashlib.sha1(password.encode(), usedforsecurity=False).hexdigest().upper()
    return common_sources(digest[:5], lambda value: hmac.compare_digest(value, digest))


def xon_prefix(password):
    # XposedOrNot uses Keccak-512, not standardized SHA3-512.
    from Cryptodome.Hash import keccak
    return keccak.new(digest_bits=512, data=password.encode('utf-8')).hexdigest()[:10]


def _claim(db):
    # One shared time slot across processes. Do not hold the write lock over HTTP.
    now = int(time.time() * 1000)
    with db:
        return db.execute("""INSERT INTO api_rate_limits(scope,subject_hash,bucket_start,count)
            VALUES('password-xon','service',0,?)
            ON CONFLICT(scope,subject_hash,bucket_start) DO UPDATE SET count=excluded.count
            WHERE api_rate_limits.count<=excluded.count-1050""", (now,)).rowcount == 1


def check_xon(db, prefix):
    """A prefix hit is a warning, never proof the entire password matched."""
    if not re.fullmatch('[0-9a-f]{10}', prefix) or not _claim(db):
        return None
    return _fetch_xon(prefix)


def _fetch_xon(prefix):
    try:
        with requests.get(XON_URL + prefix, allow_redirects=False, timeout=(2, 3), stream=True,
                          headers={'Accept': 'application/json', 'Cache-Control': 'no-store'}) as response:
            if response.status_code not in (200, 404):
                return None
            if response.headers.get('Content-Type', '').split(';')[0].strip().lower() != 'application/json':
                return None
            data = bytearray()
            for block in response.iter_content(4096):
                if len(data) + len(block) > 16384:
                    return None
                data.extend(block)
            payload = json.loads(data)
            if not isinstance(payload, dict):
                return None
            if response.status_code == 404:
                return False if str(payload.get('Error', '')).lower() == 'not found' else None
            entry = payload.get('SearchPassAnon')
            if not isinstance(entry, dict) or str(entry.get('anon', '')).lower() != prefix:
                return None
            count = str(entry.get('count', ''))
            return int(count) > 0 if re.fullmatch(r'[0-9]{1,16}', count) else None
    except (requests.RequestException, ValueError, RecursionError):
        return None


def provider_self_test():
    """Operator-only smoke test using the fixed XposedOrNot SDK test case."""
    prefix = xon_prefix('password123')
    return prefix == 'aa77c1b9b7' and _fetch_xon(prefix) is True


if __name__ == '__main__':
    import sys

    if sys.argv[1:] != ['--check-provider']:
        raise SystemExit('Usage: python -I takt_password_sources.py --check-provider')
    _screen()
    if not provider_self_test():
        raise SystemExit('XposedOrNot unavailable or unexpected reply to public test case')
    print('OK local password index and XposedOrNot public test case')
