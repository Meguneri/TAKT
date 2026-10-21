import importlib.util
import sqlite3
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import app as app_module


def database():
    connection = sqlite3.connect(':memory:')
    connection.row_factory = sqlite3.Row
    connection.executescript(app_module.SCHEMA)
    return connection


def test_duration_histograms_keep_tail_distribution_and_safe_cohorts():
    with database() as connection:
        for value in [16] * 94 + [350] + [5000] * 4 + [60000]:
            app_module.record_operational_metric(connection, 'chat_open_ms', 'history', value,
                                                now_seconds=1800000000, platform='android', release='0.8.135')
        rows = connection.execute('SELECT upper_bound_ms,sample_count,value_total,value_max FROM operational_latency_histograms ORDER BY upper_bound_ms').fetchall()
        assert [tuple(row) for row in rows] == [(16,94,1504,16),(350,1,350,350),(5000,4,20000,5000),(60000,1,60000,60000)]
        assert tuple(connection.execute('SELECT sample_count,value_total,value_max FROM operational_metrics').fetchone()) == (100,81854,60000)
        columns = {row['name'] for row in connection.execute('PRAGMA table_info(operational_latency_histograms)')}
        assert columns == {'bucket_start','metric','dimension','platform','release','upper_bound_ms','sample_count','value_total','value_max'}


def test_histogram_cohorts_reject_personal_strings_and_counts_do_not_become_latencies():
    with database() as connection:
        app_module.record_operational_metric(connection, 'ui_render_ms', 'mobile', 70, platform='some-user-email', release='private-message')
        row = connection.execute('SELECT platform,release FROM operational_latency_histograms').fetchone()
        assert tuple(row) == ('unknown','unknown')
        app_module.record_operational_metric(connection, 'upload_error', 'network')
        assert connection.execute('SELECT COUNT(*) FROM operational_latency_histograms').fetchone()[0] == 1


def test_backlog_histogram_writes_are_bounded_by_buckets_not_messages():
    with database() as connection:
        now = datetime.now(timezone.utc)
        created = [(now-timedelta(milliseconds=index*37)).isoformat() for index in range(1000)]
        statements=[]; connection.set_trace_callback(statements.append)
        assert app_module.record_delivery_latency_batch(connection,created,now.isoformat()) == 1000
        writes = [sql for sql in statements if 'INSERT INTO operational_latency_histograms' in sql]
        assert 1 <= len(writes) <= len(app_module.OPERATIONAL_LATENCY_BOUNDS_MS)
        assert connection.execute('SELECT SUM(sample_count) FROM operational_latency_histograms').fetchone()[0] == 1000


def test_histogram_export_combines_hours_and_reports_bounds_not_exact_percentiles(tmp_path):
    path = Path(__file__).resolve().parents[1] / 'scripts/export-operational-metrics.py'
    spec=importlib.util.spec_from_file_location('histogram_export',path)
    module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    with database() as connection:
        for index,value in enumerate([16]*94 + [350] + [5000]*4 + [60000]):
            app_module.record_operational_metric(connection,'chat_open_ms','history',value,
                now_seconds=1800000000+(3600 if index>49 else 0),platform='android',release='0.8.135')
        report=module.export_histograms(connection,since=1800000000-3600)
        assert len(report['series']) == 1
        series=report['series'][0]
        assert series['sample_count'] == 100
        assert series['p95_upper_bound_ms'] == 350
        assert series['p99_upper_bound_ms'] == 5000
        assert series['max_ms'] == 60000
        assert series['percentile_method'] == 'nearest_rank_bucket_upper_bound'
        assert all('user' not in key and 'chat_id' not in key for key in series)


def test_metrics_api_accepts_cohort_metadata_and_keeps_legacy_clients(tmp_path):
    app=app_module.create_app({'TESTING':True,'DATABASE':str(tmp_path/'test.sqlite3'),
        'UPLOAD_FOLDER':str(tmp_path/'uploads'),'BACKUP_FOLDER':str(tmp_path/'backups')})
    client=app.test_client(); token=client.post('/api/auth/demo').get_json()['csrf_token']
    sample={'metric':'media_preview_ms','dimension':'image','value':125}
    for metadata in [{'platform':'windows','release':'0.8.135'},{}]:
        response=client.post('/api/metrics',headers={'X-CSRF-Token':token},json={'samples':[sample],**metadata})
        assert response.status_code == 200
        assert response.get_json() == {'accepted':1}
    with sqlite3.connect(app.config['DATABASE']) as connection:
        assert connection.execute('SELECT platform,release,sample_count FROM operational_latency_histograms ORDER BY platform').fetchall() == [
            ('unknown','unknown',1),('windows','0.8.135',1)]


def test_metrics_versions_have_bounded_hourly_cardinality(tmp_path):
    app=app_module.create_app({'TESTING':True,'DATABASE':str(tmp_path/'test.sqlite3'),
        'UPLOAD_FOLDER':str(tmp_path/'uploads'),'BACKUP_FOLDER':str(tmp_path/'backups')})
    client=app.test_client(); token=client.post('/api/auth/demo').get_json()['csrf_token']
    for version in range(24):
        response=client.post('/api/metrics',headers={'X-CSRF-Token':token},json={
            'samples':[{'metric':'chat_open_ms','dimension':'warm','value':50}],
            'platform':'android','release':f'0.8.{version}'})
        assert response.status_code == 200
    with sqlite3.connect(app.config['DATABASE']) as connection:
        assert connection.execute('SELECT COUNT(DISTINCT release) FROM operational_latency_histograms').fetchone()[0] == 17
        assert connection.execute("SELECT SUM(sample_count) FROM operational_latency_histograms WHERE release='unknown'").fetchone()[0] == 8


def test_histogram_retention_cleans_expired_buckets_with_existing_counters(monkeypatch):
    now=int(time.time()); old=now-app_module.OPERATIONAL_METRIC_RETENTION_SECONDS-7200
    with database() as connection:
        app_module.record_operational_metric(connection,'chat_open_ms','warm',50,now_seconds=old)
        monkeypatch.setattr(app_module,'_last_operational_metric_cleanup_bucket',None)
        app_module.record_operational_metric(connection,'chat_open_ms','warm',75,now_seconds=now)
        assert connection.execute('SELECT SUM(sample_count) FROM operational_latency_histograms').fetchone()[0] == 1
        assert connection.execute('SELECT SUM(sample_count) FROM operational_metrics').fetchone()[0] == 1


def test_export_cli_is_read_only_and_does_not_create_missing_databases(tmp_path):
    path=tmp_path/'metric.sqlite3'; script=Path(__file__).resolve().parents[1]/'scripts/export-operational-metrics.py'
    with sqlite3.connect(path) as connection:
        connection.executescript(app_module.SCHEMA)
        app_module.record_operational_metric(connection,'ui_render_ms','mobile',50)
    before=path.read_bytes()
    result=subprocess.run([sys.executable,str(script),'--database',str(path)],capture_output=True,text=True)
    assert result.returncode == 0, result.stderr
    assert 'p95_upper_bound_ms' in result.stdout
    assert path.read_bytes() == before
    missing=tmp_path/'missing.sqlite3'
    result=subprocess.run([sys.executable,str(script),'--database',str(missing)],capture_output=True,text=True)
    assert result.returncode != 0 and not missing.exists()
