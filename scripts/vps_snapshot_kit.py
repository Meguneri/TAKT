"""Build a self-contained, ASCII-only SSH input for the constrained 47→48 host.

No third-party packages, credentials, network lookup, or files on the host.
The fixed application container receives all modules from the reviewed kit.
"""
from __future__ import annotations

from hashlib import sha256
from pathlib import Path
import sys

SCRIPTS = Path(__file__).resolve().parent
MODULES = {'takt_maintenance': SCRIPTS.parent/'takt_maintenance.py',
           **{name: SCRIPTS/(name + '.py') for name in ('takt_backup', 'backup_bridge', 'vps_snapshot')}}

# Keep only small, fixed status messages on stdout even on an invalid archive.
INSIDE = r'''
import json, os, re, sys, types
from pathlib import Path


def load_modules(sources):
    for key, code in sources.items():
        module = types.ModuleType(key)
        module.__file__ = '/nonexistent/takt/' + key + '.py'
        sys.modules[key] = module
        exec(compile(code, module.__file__, 'exec'), module.__dict__)


def main():
    load_modules(SOURCES)
    import takt_backup as b
    import vps_snapshot as rotation
    root = Path('/data')
    b.require(os.getuid() == 10001 and os.getgid() == 10001, 'application_owner')
    env = {'TAKT_DATABASE':'/data/takt.sqlite3', 'TAKT_UPLOAD_FOLDER':'/data/uploads',
           'TAKT_BACKUP_FOLDER':'/data/backups'}
    b.require(all(os.getenv(key) == value for key, value in env.items()), 'layout')
    with open('/proc/self/mountinfo', 'rb') as stream:
        mounts = [row.split()[4] for row in stream if row]
    b.require(mounts.count(b'/data') == 1 and not any(p.startswith(b'/data/') for p in mounts), 'mount')
    os.umask(0o077)
    os.nice(12)
    def status(step):
        print('TAKT ' + step, flush=True)
    rotation.status = status
    result = rotation.run(root, *sys.argv[1:], expected=EXPECTED)
    if EXPECTED is not None:
        if sys.argv[1] == 'apply':
            b.require(result.get('kept') == 1 and (result.get('restored') or result.get('already_kept')),
                      'unexpected_result')
        else:
            b.require(result.get('removed') == 0, 'unexpected_result')
            result.pop('plan', None)
    print(json.dumps(result, separators=(',', ':')), flush=True)


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt) as exc:
        name = type(exc).__name__
        code = str(exc) if name == 'InvalidBackup' else 'operation_stopped'
        if not re.fullmatch('[a-z_0-9]{1,64}', code):
            code = 'operation_stopped'
        detail = {'blocked':code,'type':name}
        if isinstance(exc, OSError):
            detail['errno'] = exc.errno
        print(json.dumps(detail,separators=(',',':')),flush=True)
        raise SystemExit(1)
'''

OUTSIDE = r'''
import json, re, subprocess, sys

DOCKER = ["docker", "-H", "unix:///var/run/docker.sock"]
ENV = {"HOME":"/nonexistent", "PATH":"/usr/bin:/bin:/usr/sbin:/sbin"}


def container_id():
    fmt = """{{.Id}}
{{.State.Health.Status}}
{{index .Config.Labels "com.docker.compose.service"}}
{{range .Mounts}}{{if and (eq .Destination "/data") .RW}}V{{end}}{{end}}"""
    info = subprocess.check_output(DOCKER + ['inspect', '--type=container', '-f', fmt, 'takt-messenger'],
                                   stdin=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=15,
                                   text=True, env=ENV).splitlines()
    if info[1:] != ['healthy','takt','V'] or not re.fullmatch('[0-9a-f]{64}', info[0]):
        raise ValueError('unexpected_container')
    return info[0]


def launch(args, *, expected_id=None):
    if not (args == ['prepare'] or
            (len(args) == 2 and args[0] == 'apply' and re.fullmatch('[0-9a-f]{64}', args[1]))):
        raise ValueError('expected_prepare_or_apply')
    cid = container_id()
    if expected_id is not None and cid != expected_id:
        raise ValueError('service_changed')
    command = DOCKER + ['exec','-i','--user','10001:10001',cid,'python','-IB','-',*args]
    result = subprocess.run(command, input=PROGRAM.encode('ascii'), env=ENV, stderr=subprocess.DEVNULL)
    if result.returncode:
        return 1
    if container_id() != cid:
        raise ValueError('service_changed')
    print('OK ' + args[0], flush=True)
    return 0
'''

ENTRY = r'''
if __name__ == '__main__':
    try:
        raise SystemExit(launch(sys.argv[1:]))
    except (Exception,KeyboardInterrupt):
        print('STOP host_or_service_check',flush=True)
        raise SystemExit(1)
'''


def container_source(expected=None):
    source = 'EXPECTED = ' + ascii(expected) + '\n'
    source += 'SOURCES = ' + ascii({k: p.read_text(encoding='utf-8') for k,p in MODULES.items()}) + '\n' + INSIDE
    compile(source, '<container>', 'exec')
    return 'PROGRAM = ' + ascii(source) + '\n' + OUTSIDE


def program():
    kit = '# Takt snapshot. prepare adds a verified recovery point. apply requires its exact plan.\n'
    kit += container_source() + ENTRY
    compile(kit, '<host>', 'exec')
    return kit.encode('ascii')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        raise SystemExit('Usage: python3 -I scripts/vps_snapshot_kit.py TaktSnapshot210.py')
    output = program()
    with Path(sys.argv[1]).open('xb') as target:
        target.write(output)
    print(sha256(output).hexdigest())
