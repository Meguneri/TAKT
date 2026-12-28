"""Pack one reviewed prepare result for macOS Terminal or Windows PowerShell 5.1.

Only the local builder needs a checkout. No SSH credentials, downloads or
dependency installation. Use --apply (macOS) or -Apply (Windows) to apply
the exact original plan. No parameters means a non-destructive check.
"""
from __future__ import annotations

import argparse
import ast
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from ipaddress import IPv4Address
import json
from pathlib import Path
import re
import sys

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
from vps_snapshot_kit import container_source


def receipt(raw):
    fields = ('schema', 'planned', 'pending_full', 'unknown', 'can_compact', 'resume',
              'upload_count', 'sha256', 'created_at', 'removed', 'restored', 'plan')
    ticket = {name: raw[name] for name in fields}
    counts = ticket['planned']
    if not (ticket['schema'] == 47 and ticket['can_compact'] is True
            and ticket['resume'] is False and ticket['restored'] is False and ticket['removed'] == 0
            and isinstance(counts, dict) and set(counts) <= {'full','split','database'}
            and all(type(x) is int and x >= 0 for x in (ticket['unknown'], ticket['pending_full'],
                                                          ticket['upload_count'], *counts.values()))
            and ticket['pending_full'] < counts.get('full', 0)
            and all(re.fullmatch('[0-9a-f]{64}', ticket[k]) for k in ('plan', 'sha256'))):
        raise ValueError('expected a compactable initial schema 47 plan')
    created = datetime.fromisoformat(ticket['created_at'])
    if created.tzinfo != timezone.utc or created.isoformat() != ticket['created_at']:
        raise ValueError('expected a canonical UTC snapshot timestamp')
    return json.loads(json.dumps(ticket,sort_keys=True,allow_nan=False))


def probe_source():
    # Only include non-mutating capacity helpers. No webhooks, shell
    # commands or queries for message contents.
    probe = (SCRIPTS/'vps_release_probe.py').read_text(encoding='ascii')
    common = (SCRIPTS/'vps_storage.py').read_text(encoding='utf-8')
    helpers = ('Blocked','check','safe_dir','scan','capacity')
    parts = {n.name: ast.get_source_segment(common,n) for n in ast.parse(common).body
             if isinstance(n,(ast.ClassDef,ast.FunctionDef)) and n.name in helpers}
    marker = 'from vps_storage import ' + ', '.join(helpers)
    if probe.count(marker) != 1:
        raise ValueError('unexpected capacity probe imports')
    code = probe.replace(marker, '\n\n\n'.join(parts[k] for k in helpers))
    compile(code, '<probe>', 'exec')
    return code


HOST = r'''
def history():
    # This is advisory. An unconfirmed old release is always held.
    try:
        namespace = dict(__name__='rollback_probe')
        exec(compile(HISTORY_SOURCE, '<rollback>', 'exec'), namespace)
        result = namespace['inspect_releases']()
        result = {key:result[key] for key in ('counts','allocated_mib','issues')}
    except Exception:
        result = {'issues':{'unconfirmed':1}}
    print(json.dumps({'rollback':result},separators=(',',':')),flush=True)


def measure(stage):
    import time
    probe = dict(__name__='capacity_probe')
    exec(compile(PROBE, '<probe>', 'exec'), probe)
    for attempt in range(3):
        try:
            information = probe['report'](probe['roots']())
        except probe['Blocked'] as error:
            information = {'codes': [str(error)]}
        except Exception:
            information = {'codes': ['probe_failed']}
        codes = set(information['codes'])
        if not codes.intersection(('schema_unknown','uploads_changed_or_unsafe')) or attempt == 2:
            break
        time.sleep(0.5)
    print(json.dumps({stage: information},separators=(',',':')),flush=True)
    return codes


def once(mode):
    if mode not in ('check','apply'):
        raise ValueError('unexpected invocation')
    print('TAKT inspecting',flush=True)
    cid = container_id()
    if measure('before') - {'space_low'} or container_id() != cid:
        print('STOP preflight',flush=True)
        return 2
    history()
    args = ['apply', PLAN] if mode == 'apply' else ['prepare']
    if launch(args, expected_id=cid):
        return 1
    if container_id() != cid:
        raise ValueError('container_changed')
    if mode == 'apply' and measure('after'):
        print('CHECK capacity_before_release',flush=True)
        return 3
    if container_id() != cid:
        raise ValueError('container_changed')
    print('OK complete' if mode == 'apply' else 'OK check',flush=True)
    return 0


if __name__ == '__main__':
    try:
        action, = sys.argv[1:]
        raise SystemExit(once(action))
    except (Exception,KeyboardInterrupt):
        print('STOP host_or_service_check',flush=True)
        raise SystemExit(1)
'''


def host_program(ticket):
    source = container_source(receipt(ticket))
    history, sep, _ = (SCRIPTS/'vps_release_history.py').read_text(encoding='utf-8').partition('def capture_transition(')
    if not sep or 'def inspect_releases(' not in history:
        raise ValueError('release history entry point changed')
    compile(history, '<rollback>', 'exec')
    source += '\nHISTORY_SOURCE = ' + ascii(history)
    source += '\nPLAN = ' + ascii(ticket['plan']) + '\nPROBE = ' + ascii(probe_source()) + '\n' + HOST
    compile(source, '<host>', 'exec')
    if not source.isascii() or "\n'@" in source:
        raise ValueError('invalid stdin payload')
    return source


WINDOWS = r'''#requires -Version 5.1
<#
Такт. Проверка и восстановление одной копии переписки.
Подготовлено для одного плана от {{CREATED}} UTC, {{COUNT}} файлов.
Без параметров скрипт только сверяет план и состояние хранилища.
-Apply разрешает заменить {{POINTS}} прежних точек одной проверенной копией.
Первый запуск с -Apply до {{LATEST}} UTC. Позднее нужен свежий снимок.
Отдельные ZIP, нужные для места под пробное восстановление, удаляются
после проверки новой составной копии. Связанные части остаются до
проверки итогового ZIP. Рабочие данные и версии приложения не меняются.
Не запускайте обновление сервера или другие операции с копиями одновременно.
#>
[CmdletBinding()]
param([switch] $Apply)
& {
    param([bool] $Commit)
    $ErrorActionPreference = 'Stop'
    $mode = if ($Commit) { 'apply' } else { 'check' }
    $ssh = (Get-Command ssh.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    $payload = @'
{{PAYLOAD}}
'@
    $payload = $payload.Replace([string][char]13, '')
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::ASCII.GetBytes($payload))).Replace('-', '')
    } finally { $sha.Dispose() }
    if ($digest -ne '{{PAYLOAD_HASH}}') { throw 'Нарушена целостность программы. Подключение отменено.' }
    $OutputEncoding = [Text.Encoding]::ASCII
    $result = @{ archive = ''; applied = $false; done = $false; busy = $false }
    if ($Commit) {
        Write-Host 'Такт проверит снимок, восстановит его отдельно и оставит один архив. Не закрывайте окно.'
    } else {
        Write-Host 'Проверка без замены архивов. Для применения нужен параметр -Apply.'
    }
    $payload | & $ssh -T -a -x -o StrictHostKeyChecking=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=6 'root@{{HOST}}' "python3 -IB - $mode" | ForEach-Object {
        $line = [string]$_
        Write-Output $line
        if ($line -eq 'OK apply') { $result.applied = $true }
        if ($line -eq 'OK complete' -or $line -eq 'OK check') { $result.done = $true }
        if ($line.StartsWith('{')) {
            $record = $line | ConvertFrom-Json
            if ($record.blocked -eq 'backup_busy') { $result.busy = $true }
            if ($record.kept -eq 1 -and ($record.restored -or $record.already_kept) -and
                $record.schema -eq 47 -and $record.upload_count -eq {{COUNT}} -and
                $record.sha256 -cmatch '^[0-9a-f]{64}$') {
                $result.archive = $record.sha256
            }
        }
    }
    $code = $LASTEXITCODE
    if ($result.busy) {
        throw 'С копиями уже работает другой процесс. Этот запуск ничего не изменил. Дождись первого окна.'
    }
    if ($result.archive -and (($Commit -and $result.applied) -or (!$Commit -and $result.done))) {
        # The independent digest stays on this PC, outside the VPS.
        Write-Host ('ZIP SHA256 ' + $result.archive)
        $receipt = Join-Path $HOME 'Downloads/Takt-{{ID}}.sha256'
        if (Test-Path -LiteralPath $receipt) {
            if ([IO.File]::ReadAllText($receipt).Trim() -cne $result.archive) {
                throw 'SHA256 архива не совпал с сохранённым на ПК. Файл на ПК сохранён без изменений. Проверь обе суммы.'
            }
            Write-Host 'SHA256 совпал с сохранённым на ПК.'
        } elseif ($Commit) {
            try {
                $bytes = [Text.Encoding]::ASCII.GetBytes($result.archive + [Environment]::NewLine)
                $stream = [IO.File]::Open($receipt,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
                try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush() } finally { $stream.Dispose() }
                Write-Host 'В Загрузках сохранён SHA256 архива. Самого архива на ПК нет.'
            } catch {
                Write-Warning 'Не получилось сохранить SHA256. Сохрани строку ZIP SHA256 отдельно. Существующий файл не заменён.'
            }
        }
    }
    if ($code -eq 3 -and $Commit -and $result.applied -and $result.archive) {
        throw 'Архив готов. Проверка места или конфигурации перед обновлением требует внимания. Повторять очистку не нужно.'
    }
    if ($code -ne 0 -or !$result.done -or ($Commit -and (!$result.applied -or !$result.archive))) {
        throw 'Операция не подтверждена. Сохрани последние строки. Ничего не удаляй вручную.'
    }
    if ($Commit) { Write-Host 'Копия проверена. Обновление приложения не запускалось.' }
    else { Write-Host 'Состояние проверено. Архивы сохранены.' }
} ([bool]$Apply)
'''


def build(ticket, host):
    ticket = receipt(ticket)
    stamp = datetime.fromisoformat(ticket['created_at'])
    payload = host_program(ticket).rstrip('\n')
    mapping = dict(CREATED=stamp.strftime('%d.%m.%Y %H:%M:%S'), COUNT=str(ticket['upload_count']),
                   POINTS=str(sum(ticket['planned'].values())), HOST=str(IPv4Address(host)),
                   LATEST=(stamp + timedelta(hours=23)).strftime('%d.%m.%Y %H:%M:%S'),
                   ID=stamp.strftime('%Y%m%dT%H%M%SZ-') + ticket['plan'][:12],
                   PAYLOAD_HASH=sha256(payload.encode('ascii')).hexdigest(), PAYLOAD=payload)
    return re.sub(r'{{([A-Z_]+)}}', lambda match: mapping[match[1]], WINDOWS).replace(
        '\n','\r\n').encode('utf-8-sig')


def build_mac(ticket, host):
    ticket = receipt(ticket)
    payload = host_program(ticket).rstrip('\n')
    if '\nTAKT_PYTHON_ONCE\n' in payload:
        raise ValueError('unexpected here-document terminator')
    template = (SCRIPTS/'vps_snapshot_macos.sh.in').read_text(encoding='utf-8')
    stamp = datetime.fromisoformat(ticket['created_at'])
    mapping = dict(HOST=str(IPv4Address(host)), COUNT=str(ticket['upload_count']),
                   ID=stamp.strftime('%Y%m%dT%H%M%SZ-') + ticket['plan'][:12], PAYLOAD=payload)
    return re.sub(r'{{([A-Z_]+)}}', lambda m: mapping[m[1]], template).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('ticket', type=Path, help='Local JSON from an approved prepare run')
    parser.add_argument('host', help='Exact IPv4 address of the SSH server')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    builder = {'.sh':build_mac,'.ps1':build}.get(args.output.suffix.lower())
    if builder is None:
        parser.error('Choose a .sh (macOS) or .ps1 (Windows) output')
    program = builder(json.loads(args.ticket.read_text(encoding='utf-8-sig')), args.host)
    with args.output.open('xb') as stream:
        stream.write(program)
    print(sha256(program).hexdigest())


if __name__ == '__main__':
    main()
