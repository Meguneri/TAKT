#!/usr/bin/env python3
"""Produce a reproducible CycloneDX dependency graph for each locked Rust target.

Run after cargo fetch. This graph describes the selected crate, not an installer.
It intentionally drops local source paths and excludes dev-only dependencies.
"""
import argparse
import hashlib
import json
import subprocess
import tomllib
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
PROFILES = {
    'windows': ('takt-private', 'x86_64-pc-windows-gnullvm'),
    'android': ('takt-private', 'aarch64-linux-android'),
    'macos': ('takt-private', 'aarch64-apple-darwin'),
    'swiftui': ('takt-private-mac', 'aarch64-apple-darwin'),
    'wasm': ('takt-mls', 'wasm32-unknown-unknown'),
}


def build(profile):
    package, target = PROFILES[profile]
    folder = ROOT / 'crypto' / package
    lock = (folder / 'Cargo.lock').read_bytes()
    hashes = {(p['name'], p['version'], p['source']): p['checksum']
              for p in tomllib.loads(lock.decode())['package'] if p.get('checksum')}
    data = json.loads(subprocess.check_output([
        'cargo', 'metadata', '--locked', '--offline', '--format-version', '1',
        '--filter-platform', target, '--manifest-path', str(folder / 'Cargo.toml'),
    ], cwd=ROOT))
    packages = {p['id']: p for p in data['packages']}
    root = data['resolve']['root']
    nodes = {n['id']: n for n in data['resolve']['nodes']}
    refs, components, outgoing = {}, {}, {}
    stack = [root]
    while stack:
        pkg_id = stack.pop()
        if pkg_id in refs:
            continue
        p = packages[pkg_id]
        name, version, src = p['name'], p['version'], p.get('source') or ''
        purl = 'pkg:cargo/' + quote(name, safe='') + '@' + quote(version, safe='')
        ref = purl
        comp = {'type': 'library', 'name': name, 'version': version}
        if src.startswith('registry+'):
            assert src == 'registry+https://github.com/rust-lang/crates.io-index'
            comp['hashes'] = [{'alg': 'SHA-256', 'content': hashes[name, version, src]}]
            comp['purl'] = purl
        elif src.startswith('git+'):
            url, commit = src[4:].rsplit('#', 1)
            if url.split('?')[0] != 'https://github.com/openmls/openmls.git' or len(commit) != 40:
                raise ValueError('Review dependency source before exporting.')
            ref += '?vcs_url=' + quote('git+' + url.split('?')[0] + '@' + commit, safe='')
            comp['externalReferences'] = [{'type':'vcs','url': 'https://github.com/openmls/openmls/commit/' + commit}]
            comp['purl'] = ref
        elif src or name not in ('takt-private', 'takt-mls', 'takt-private-mac'):
            raise ValueError('Unrecognized dependency source')
        else:
            ref = 'takt:' + name + ':' + version
            digest = hashlib.sha256()
            source = Path(p['manifest_path']).parent
            for file in sorted([source / 'Cargo.toml', *(source / 'src').rglob('*.rs')]):
                if file.name in ('tests.rs', 'fixture.rs'):
                    continue
                digest.update(file.relative_to(source).as_posix().encode() + b'\0')
                digest.update(hashlib.sha256(file.read_bytes()).digest())
            if name == 'takt-private-mac':
                for path in ('src-tauri/src/private_transport.rs', 'macOS/PrivateBridge/TaktPrivate.h',
                             'macOS/PrivateBridge/module.modulemap'):
                    digest.update(path.encode() + b'\0')
                    digest.update(hashlib.sha256((ROOT / path).read_bytes()).digest())
            comp['properties'] = [{'name':'takt:production-source-sha256', 'value':digest.hexdigest()}]
        if p.get('license'):
            comp['licenses'] = [{'license': {'name': p['license']}}]
        if ref in refs.values():
            raise ValueError('Ambiguous component identity')
        refs[pkg_id] = ref
        comp['bom-ref'] = ref
        components[pkg_id] = comp
        children = {dep['pkg'] for dep in nodes[pkg_id]['deps']
                    if any(kind['kind'] != 'dev' for kind in dep['dep_kinds'])}
        outgoing[pkg_id] = children
        stack.extend(children)
    main = components.pop(root)
    main['properties'].extend([
        {'name': 'takt:target', 'value': target},
        {'name': 'takt:cargo-lock-sha256', 'value': hashlib.sha256(lock).hexdigest()},
    ])
    graph = [{'ref': refs[n], 'dependsOn': sorted(refs[c] for c in outgoing[n])}
             for n in sorted(outgoing, key=refs.get)]
    return {'bomFormat': 'CycloneDX', 'specVersion': '1.5', 'version': 1,
            'metadata': {'component': main},
            'components': sorted(components.values(), key=lambda c: c['bom-ref']),
            'dependencies': graph}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('out', type=Path)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    if not args.check:
        args.out.mkdir(exist_ok=True, parents=True)
    for profile in PROFILES:
        doc = build(profile)
        out = args.out / ('Takt-' + profile + '.cdx.json')
        payload = (json.dumps(doc, ensure_ascii=False, sort_keys=True, indent=2) + '\n').encode()
        if args.check:
            if out.read_bytes() != payload:
                raise SystemExit('Outdated dependency graph ' + out.name)
        else:
            out.write_bytes(payload)
        print(profile, len(doc['components']), 'dependencies', hashlib.sha256(payload).hexdigest())


if __name__ == '__main__':
    main()
