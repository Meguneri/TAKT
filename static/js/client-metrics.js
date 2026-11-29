(() => {
'use strict';

window.TaktClientMetrics = ({
  requestJson, getUserId, packagedAndroid, packagedMac, packagedDesktop, nativeShellDetected, clientRelease, mobileLayoutPreference,
}) => {
  const operationalMetricQueue = [];
  let operationalMetricFlushTimer = 0;
  let operationalMetricFlushing = false;

  const flushOperationalMetrics = async (keepalive = false) => {
    window.clearTimeout(operationalMetricFlushTimer);
    operationalMetricFlushTimer = 0;
    if (operationalMetricFlushing || !operationalMetricQueue.length || !getUserId() || !navigator.onLine) return;
    const samples = operationalMetricQueue.splice(0, 20);
    operationalMetricFlushing = true;
    try {
      const platform = packagedAndroid ? 'android' : packagedMac ? 'macos'
        : packagedDesktop ? (/Windows/i.test(navigator.userAgent || '') ? 'windows' : 'linux')
        : mobileLayoutPreference.matches ? 'web-mobile' : 'web-desktop';
      const rawRelease = nativeShellDetected ? String(document.documentElement.dataset.shellVersion || '') : clientRelease;
      const release = /^(?:[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,6}|sha256-[a-f0-9]{64})$/.test(rawRelease) ? rawRelease : 'unknown';
      await requestJson('/api/metrics', { method: 'POST', body: JSON.stringify({ samples, platform, release }), keepalive });
    } catch (error) {
      if (!error.status || error.status >= 500) {
        operationalMetricQueue.unshift(...samples);
        trimMetricQueue();
      }
    } finally {
      operationalMetricFlushing = false;
      if (operationalMetricQueue.length) {
        operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 15000);
      }
    }
  };

  const trimMetricQueue = () => {
    if (operationalMetricQueue.length > 50) operationalMetricQueue.splice(0, operationalMetricQueue.length - 50);
  };
  const recordOperationalMetric = (metric, dimension, value = 1) => {
    operationalMetricQueue.push({ metric, dimension, value });
    trimMetricQueue();
    if (operationalMetricQueue.length >= 10) void flushOperationalMetrics();
    else if (!operationalMetricFlushTimer) {
      operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 2000);
    }
  };

  const lastUiSampleAt = new Map();
  const recordUiMetric = (metric, dimension, value) => {
    if (!getUserId() || !Number.isFinite(value) || document.visibilityState !== 'visible') return;
    const key = `${metric}:${dimension}`, now = Date.now();
    if (now - (lastUiSampleAt.get(key) || 0) < 15000) return;
    lastUiSampleAt.set(key, now);
    // Aggregate durations only: no message text, URLs, account or chat identifiers.
    recordOperationalMetric(metric, dimension, Math.max(0, Math.min(60000, Math.round(value))));
  };
  if (typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes('longtask')) {
    new PerformanceObserver((list) => list.getEntries().forEach((entry) =>
      recordUiMetric('ui_long_task_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', entry.duration)
    )).observe({ type: 'longtask' });
  }

  const uploadErrorDimension = (error) => {
    const status = Number(error?.status || 0);
    if (!status) return 'network';
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    return 'unknown';
  };

  return { flushOperationalMetrics, recordOperationalMetric, recordUiMetric, uploadErrorDimension };
};
})();
