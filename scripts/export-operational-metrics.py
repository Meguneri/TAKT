"""Read-only export of anonymous duration histograms; no application startup or database migration."""
import argparse
import json
import sqlite3
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


def export_histograms(connection: sqlite3.Connection, since: int) -> dict:
    connection.row_factory = sqlite3.Row
    rows = connection.execute('''
      SELECT metric,dimension,platform,release,upper_bound_ms,
             SUM(sample_count) AS sample_count,SUM(value_total) AS value_total,MAX(value_max) AS value_max
      FROM operational_latency_histograms WHERE bucket_start >= ?
      GROUP BY metric,dimension,platform,release,upper_bound_ms
      ORDER BY metric,dimension,platform,release,upper_bound_ms
    ''', (since,)).fetchall()
    groups = {}
    for row in rows:
        key = tuple(row[field] for field in ('metric','dimension','platform','release'))
        series = groups.setdefault(key, {**dict(zip(('metric','dimension','platform','release'),key)),
            'sample_count':0, 'total_ms':0, 'max_ms':0, 'buckets':[]})
        count = int(row['sample_count'])
        series['sample_count'] += count
        series['total_ms'] += int(row['value_total'])
        series['max_ms'] = max(series['max_ms'], int(row['value_max']))
        series['buckets'].append({'upper_bound_ms':int(row['upper_bound_ms']),'sample_count':count})
    for series in groups.values():
        count = series['sample_count']
        series['mean_ms'] = round(series['total_ms']/count,3) if count else None
        series['percentile_method'] = 'nearest_rank_bucket_upper_bound'
        series['measurement_ceiling_ms'] = 86400000 if series['metric'] == 'delivery_latency_ms' else 60000
        series['ceiling_reached'] = series['max_ms'] >= series['measurement_ceiling_ms']
        for percentile in (50,95,99):
            rank = (count*percentile+99)//100
            cumulative = 0
            bound = None
            for bucket in series['buckets']:
                cumulative += bucket['sample_count']
                if count and cumulative >= rank:
                    bound = bucket['upper_bound_ms']; break
            series[f'p{percentile}_upper_bound_ms'] = bound
        # This server timestamp measures event-read acknowledgement, not device display or push presentation.
        series['measurement_scope'] = 'server_event_read' if series['metric'] == 'delivery_latency_ms' else 'sampled_client_duration'
    return {'schema_version':1, 'since_bucket_start':since, 'series':list(groups.values())}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--database', required=True, type=Path)
    parser.add_argument('--hours', type=int, default=24, help='Completed/current hourly buckets to include (1–2160).')
    args = parser.parse_args()
    if not 1 <= args.hours <= 2160:
        parser.error('--hours must be between 1 and 2160')
    path = args.database.resolve()
    if not path.is_file():
        parser.error('Database does not exist; no database will be created')
    now = int(time.time())
    since = now-now%3600-(args.hours-1)*3600
    try:
        with sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=5) as connection:
            report = export_histograms(connection,since)
    except sqlite3.Error as error:
        print(f'Cannot read metrics: {error}',file=sys.stderr)
        return 1
    report['generated_at'] = datetime.fromtimestamp(now,timezone.utc).isoformat()
    report['hours'] = args.hours
    print(json.dumps(report,ensure_ascii=False,indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
