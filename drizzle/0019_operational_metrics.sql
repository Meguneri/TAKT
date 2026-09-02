CREATE TABLE IF NOT EXISTS operational_metrics (
  bucket_start INTEGER NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'realtime_reconnect', 'upload_error', 'push_failure')),
  dimension TEXT NOT NULL DEFAULT 'none',
  sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
  value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
  value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
  PRIMARY KEY (bucket_start, metric, dimension)
);

CREATE INDEX IF NOT EXISTS idx_operational_metrics_metric_bucket
ON operational_metrics(metric, bucket_start);

INSERT OR IGNORE INTO schema_migrations (version, name, applied_at)
VALUES (19, '0019_operational_metrics', datetime('now'));

PRAGMA optimize;
