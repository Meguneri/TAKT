ALTER TABLE operational_metrics RENAME TO operational_metrics_v24;

CREATE TABLE operational_metrics (
  bucket_start INTEGER NOT NULL,
  metric TEXT NOT NULL CHECK (metric IN ('delivery_latency_ms', 'realtime_reconnect', 'upload_error', 'push_failure', 'ui_render_ms', 'ui_long_task_ms', 'chat_open_ms', 'media_preview_ms')),
  dimension TEXT NOT NULL DEFAULT 'none',
  sample_count INTEGER NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
  value_total INTEGER NOT NULL DEFAULT 0 CHECK (value_total >= 0),
  value_max INTEGER NOT NULL DEFAULT 0 CHECK (value_max >= 0),
  PRIMARY KEY (bucket_start, metric, dimension)
);

INSERT INTO operational_metrics SELECT * FROM operational_metrics_v24;
DROP TABLE operational_metrics_v24;
CREATE INDEX idx_operational_metrics_metric_bucket ON operational_metrics(metric, bucket_start);

INSERT OR REPLACE INTO schema_migrations(version, name, applied_at)
VALUES(25, '0025_ui_performance_metrics', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
PRAGMA user_version = 25;
PRAGMA optimize;
