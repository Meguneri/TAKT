(() => {
'use strict';

window.TaktClientMetrics = ({
  requestJson, getUserId, getSessionGeneration, packagedAndroid, packagedMac, packagedDesktop, nativeShellDetected, clientRelease, mobileLayoutPreference,
}) => {
  const operationalMetricQueue = [];
  let operationalMetricFlushTimer = 0;
  let operationalMetricFlushing = false;

  // Keep local diagnostic totals separate from sampled operational metrics.
  // No task attribution, message, file identifier, URL, timer or frame loop.
  const buckets = new Map();
  const clock = () => globalThis.performance?.now?.() ?? Date.now();
  const supports = (type) => typeof PerformanceObserver === 'function' && PerformanceObserver.supportedEntryTypes?.includes(type);
  let frameSource = '', visibleSince = 0;
  document.addEventListener?.('visibilitychange', () => { visibleSince = clock(); });
  let owner, generation, epoch = 0, startedAt = 0;
  const lastUiSampleAt = new Map();
  const syncOwner = () => {
    const user = getUserId(), session = getSessionGeneration?.() ?? 0;
    if (user !== owner || session !== generation) {
      owner = user; generation = session; epoch += 1;
      startedAt = clock();
      buckets.clear(); lastUiSampleAt.clear();
      operationalMetricQueue.length = 0;
      window.clearTimeout(operationalMetricFlushTimer); operationalMetricFlushTimer = 0;
    }
    return Boolean(user);
  };
  const visible = () => syncOwner() && document.visibilityState === 'visible';
  const bucket = (time) => {
    const second = Math.floor(time / 1000);
    if (buckets.has(second)) return buckets.get(second);
    for (const key of buckets.keys()) if (key <= second - 60) buckets.delete(key);
    const row = { slow: 0, longest: 0, sends: 0, maxSend: 0, previews: 0 };
    buckets.set(second, row);
    return row;
  };
  const bounded = value => Math.round(Math.min(60000, Math.max(0, value)));
  const localTiming = {
    retryPreview() {
      if (visible()) bucket(clock()).previews += 1;
    },
    beginSend() {
      if (!visible()) return;
      const start = clock(), scope = epoch;
      return () => {
        if (!visible() || scope !== epoch || start < visibleSince) return;
        const time = clock();
        const row = bucket(time);
        row.sends += 1; row.maxSend = Math.max(row.maxSend, bounded(time - start));
      };
    },
    report() {
      if (!visible()) return null;
      const time = clock(), second = Math.floor(time / 1000);
      const totals = { seconds: Math.min(60, Math.max(1, Math.ceil((time - startedAt) / 1000))),
        source: frameSource, slow: 0, longest: 0, sends: 0, maxSend: 0, previews: 0 };
      for (const [key, row] of buckets) {
        if (key <= second - 60) { buckets.delete(key); continue; }
        totals.slow += row.slow; totals.longest = Math.max(totals.longest, row.longest);
        totals.sends += row.sends; totals.maxSend = Math.max(totals.maxSend, row.maxSend);
        totals.previews += row.previews;
      }
      return totals;
    },
  };

  const flushOperationalMetrics = async (keepalive = false) => {
    window.clearTimeout(operationalMetricFlushTimer);
    operationalMetricFlushTimer = 0;
    if (!syncOwner() || operationalMetricFlushing || !operationalMetricQueue.length || !navigator.onLine) return;
    const scope = epoch;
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
      if (syncOwner() && epoch === scope && (!error?.status || error.status >= 500)) {
        operationalMetricQueue.unshift(...samples);
        trimMetricQueue();
      }
    } finally {
      operationalMetricFlushing = false;
      if (syncOwner() && operationalMetricQueue.length && !operationalMetricFlushTimer) {
        operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 15000);
      }
    }
  };

  const trimMetricQueue = () => {
    if (operationalMetricQueue.length > 50) operationalMetricQueue.splice(0, operationalMetricQueue.length - 50);
  };
  const recordOperationalMetric = (metric, dimension, value = 1) => {
    if (!syncOwner()) return;
    operationalMetricQueue.push({ metric, dimension, value });
    trimMetricQueue();
    if (operationalMetricQueue.length >= 10) void flushOperationalMetrics();
    else if (!operationalMetricFlushTimer) {
      operationalMetricFlushTimer = window.setTimeout(() => { void flushOperationalMetrics(); }, 2000);
    }
  };

  const recordUiMetric = (metric, dimension, value) => {
    if (!Number.isFinite(value) || !visible()) return;
    const key = `${metric}:${dimension}`, now = Date.now();
    if (now - (lastUiSampleAt.get(key) || 0) < 15000) return;
    lastUiSampleAt.set(key, now);
    // Aggregate durations only: no message text, URLs, account or chat identifiers.
    recordOperationalMetric(metric, dimension, Math.max(0, Math.min(60000, Math.round(value))));
  };
  // Keep the existing sampled long-task channel. Only local counts use
  // actual slow animation frames on engines supporting that distinction.
  const observe = type => {
    if (!supports(type)) return false;
    try {
      const observer = new PerformanceObserver(list => {
        if (!visible()) return;
        for (const {startTime, duration} of list.getEntries()) {
          if (!Number.isFinite(duration) || !Number.isFinite(startTime) || startTime < Math.max(startedAt, visibleSince)) continue;
          if (type === 'longtask') recordUiMetric('ui_long_task_ms', mobileLayoutPreference.matches ? 'mobile' : 'desktop', duration);
          if (type !== frameSource || duration < 50) continue;
          const row = bucket(clock());
          row.slow += 1; row.longest = Math.max(row.longest, bounded(duration));
        }
      });
      observer.observe({type});
      return true;
    } catch { return false; }
  };
  syncOwner();
  const tasks = observe('longtask');
  frameSource = observe('long-animation-frame') ? 'long-animation-frame' : tasks ? 'longtask' : '';

  const uploadErrorDimension = (error) => {
    const status = Number(error?.status || 0);
    if (!status) return 'network';
    if (status >= 500) return '5xx';
    if (status >= 400) return '4xx';
    return 'unknown';
  };

  return { localTiming, flushOperationalMetrics, recordOperationalMetric, recordUiMetric, uploadErrorDimension };
};
})();
